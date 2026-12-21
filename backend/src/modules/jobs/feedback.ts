import {
  maxHiddenCompanies,
  type HiddenCompanyDto,
  type JobFeedbackInput,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { normalizeKey } from '../job-sources/connectors.js';
import { catalog } from './jobs.service.js';

export async function setFeedback(userId: string, jobId: string, input: JobFeedbackInput) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      // Feedback is only accepted for jobs the user can see (shared catalog or their own imports).
      const job = await tx.job.findFirst({
        where: { id: jobId, ...catalog(userId) },
        select: { id: true },
      });
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found');
      const data = { kind: input.kind, reason: input.reason ?? null };
      const row = await tx.jobFeedback.upsert({
        where: { userId_jobId: { userId, jobId } },
        create: { userId, jobId, ...data },
        update: data,
      });
      assertOwnership(userId, row);
      return { jobId, kind: row.kind, reason: row.reason };
    },
    { timeout: 15000 },
  );
}
export async function clearFeedback(userId: string, jobId: string) {
  const { count } = await db().jobFeedback.deleteMany({ where: { userId, jobId } });
  return { removed: count > 0 };
}
const present = (userId: string, row: { id: string; userId: string; label: string; createdAt: Date }) => {
  assertOwnership(userId, row);
  return { id: row.id, company: row.label, createdAt: row.createdAt.toISOString() };
};
export async function listHiddenCompanies(userId: string): Promise<HiddenCompanyDto[]> {
  const rows = await db().hiddenCompany.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: maxHiddenCompanies,
  });
  return rows.map((row) => present(userId, row));
}
export async function hideCompany(userId: string, company: string) {
  const companyKey = normalizeKey(company);
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const existing = await tx.hiddenCompany.findUnique({
        where: { userId_companyKey: { userId, companyKey } },
      });
      if (existing) return present(userId, existing);
      if ((await tx.hiddenCompany.count({ where: { userId } })) >= maxHiddenCompanies)
        throw new AppError(409, 'HIDDEN_COMPANY_LIMIT', 'Too many hidden companies');
      return present(
        userId,
        await tx.hiddenCompany.create({ data: { userId, companyKey, label: company.trim() } }),
      );
    },
    { timeout: 15000 },
  );
}
export async function unhideCompany(userId: string, company: string) {
  const { count } = await db().hiddenCompany.deleteMany({
    where: { userId, companyKey: normalizeKey(company) },
  });
  return { removed: count > 0 };
}
