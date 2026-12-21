import type { AdminJobReportPageDto, JobReportInput } from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { recordAdminAudit } from '../ai/controlCenter.js';
import { promoteDuplicates } from './dedupe.js';
import { catalog } from './jobs.service.js';
import { REPORTED_REASON } from './quality.js';

/** Distinct reporters (one report per user and job) needed to treat a scam report as established. */
export const SCAM_THRESHOLD = 3;
type Tx = Parameters<Parameters<ReturnType<typeof db>['$transaction']>[0]>[0];
// Raw SQL keeps updatedAt untouched (it drives aggregator expiry).
async function escalate(tx: Tx, jobId: string) {
  await tx.$executeRaw`UPDATE "Job" SET "riskEscalated"=true,"riskLevel"='HIGH',
 "riskReasons"=array_append(array_remove("riskReasons",${REPORTED_REASON}::text),${REPORTED_REASON}::text) WHERE id=${jobId}::uuid`;
}
export async function reportJob(userId: string, jobId: string, input: JobReportInput) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const job = await tx.job.findFirst({
        where: { id: jobId, ...catalog(userId) },
        select: { id: true, importedById: true },
      });
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found');
      // Private imports are the reporter's own data: hide them, but keep them out of the admin queue.
      const data = {
        reason: input.reason,
        note: input.note ?? null,
        status: job.importedById ? ('DISMISSED' as const) : ('OPEN' as const),
      };
      const row = await tx.jobReport.upsert({
        where: { userId_jobId: { userId, jobId } },
        create: { userId, jobId, ...data },
        update: data,
      });
      assertOwnership(userId, row);
      if (!job.importedById) {
        const scams = await tx.jobReport.count({
          where: { jobId, reason: 'SCAM', status: { not: 'DISMISSED' } },
        });
        if (scams >= SCAM_THRESHOLD) await escalate(tx, jobId);
      }
      return { jobId, reported: true, reason: row.reason };
    },
    { timeout: 15000 },
  );
}
export async function listReports(query: {
  page: number;
  limit: number;
  status?: 'OPEN' | 'CONFIRMED' | 'DISMISSED';
}): Promise<AdminJobReportPageDto> {
  const where = { ...(query.status ? { status: query.status } : {}), job: { importedById: null } };
  const [total, rows] = await Promise.all([
    db().jobReport.count({ where }),
    db().jobReport.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: {
        job: {
          select: {
            title: true,
            jobUrl: true,
            sourcePlatform: true,
            riskLevel: true,
            importedCompany: true,
            company: { select: { name: true } },
          },
        },
      },
    }),
  ]);
  const counts = await db().jobReport.groupBy({
    by: ['jobId'],
    where: { jobId: { in: rows.map((r) => r.jobId) } },
    _count: { _all: true },
  });
  const byJob = new Map(counts.map((c) => [c.jobId, c._count._all]));
  return {
    total,
    page: query.page,
    limit: query.limit,
    items: rows.map((r) => ({
      id: r.id,
      jobId: r.jobId,
      jobTitle: r.job.title,
      companyName: r.job.importedCompany ?? r.job.company?.name ?? null,
      sourcePlatform: r.job.sourcePlatform,
      jobUrl: r.job.jobUrl,
      riskLevel: (['LOW', 'MEDIUM', 'HIGH'] as const).find((l) => l === r.job.riskLevel) ?? null,
      reason: r.reason,
      note: r.note,
      status: r.status,
      reporterCount: byJob.get(r.jobId) ?? 1,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}
export async function resolveReport(adminId: string, id: string, action: 'CONFIRM' | 'DISMISS') {
  const result = await db().$transaction(
    async (tx) => {
      const report = await tx.jobReport.findUnique({ where: { id } });
      if (!report) throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found');
      const status = action === 'CONFIRM' ? ('CONFIRMED' as const) : ('DISMISSED' as const);
      await tx.jobReport.update({ where: { id }, data: { status, resolvedAt: new Date() } });
      if (action === 'CONFIRM') {
        if (report.reason === 'SCAM') await escalate(tx, report.jobId);
        if (report.reason === 'EXPIRED') {
          await tx.job.updateMany({
            where: { id: report.jobId, isExpired: false },
            data: { isExpired: true, expiresAt: new Date() },
          });
          await promoteDuplicates(tx);
        }
      }
      return { id, jobId: report.jobId, status, reason: report.reason };
    },
    { timeout: 15000 },
  );
  await recordAdminAudit({
    adminUserId: adminId,
    action: action === 'CONFIRM' ? 'JOB_REPORT_CONFIRMED' : 'JOB_REPORT_DISMISSED',
    targetType: 'JOB_REPORT',
    targetId: id,
    summary: `${action === 'CONFIRM' ? 'Confirmed' : 'Dismissed'} ${result.reason} report`,
    metadata: { jobId: result.jobId },
  });
  return result;
}
