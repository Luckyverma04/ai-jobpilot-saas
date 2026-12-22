import type { Prisma } from '@prisma/client';
import {
  type ExtractedJobsQuery,
  ExtractedJobsPageSchema,
  type GmailStatuses,
  IngestionActivitySchema,
  IngestionOverviewSchema,
  IngestionSettingsSchema,
  RecruitmentSourceSchema,
  type UpdateIngestionSettingsDto,
  type UpdateRecruitmentSourceDto,
  defaultIngestionSettings,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { recordAdminAudit } from '../ai/controlCenter.js';
import { isEncryptionConfigured } from '../ai/crypto.js';
import { db } from '../auth/session.js';
import { contains } from '../jobs/jobs.service.js';
import { statedExperience } from './experience.js';
import { oauthConfigured } from './gmailOAuth.js';
import { nextSlot } from './schedule.js';

const PAGE_SIZE = 25;
const DAY = 86400000;
export const AUDIT_TARGET = 'Ingestion';

const tableMissing = (error: unknown) =>
  ['P2021', 'P2022'].includes((error as { code?: string })?.code ?? '');
/** The code can be deployed before the migration is applied. Say so instead of failing with a 500. */
export async function whenReady<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!tableMissing(error)) throw error;
    throw new AppError(
      503,
      'DATABASE_UPDATE_REQUIRED',
      'Apply the latest database migration to use job ingestion.',
    );
  }
}

export async function settingsOf(userId: string) {
  const row = await db().ingestionSettings.findUnique({ where: { userId } });
  if (!row) return defaultIngestionSettings;
  const {
    userId: _userId,
    createdAt: _created,
    updatedAt: _updated,
    lastDigestAt: _digest,
    ...settings
  } = row;
  return IngestionSettingsSchema.parse(settings);
}

const sourceInclude = {
  _count: {
    select: { emails: { where: { isJobAlert: true } }, jobReferences: true },
  },
} satisfies Prisma.RecruitmentSourceInclude;
type SourceRow = Prisma.RecruitmentSourceGetPayload<{
  include: typeof sourceInclude;
}>;

/** Jobs and alert spacing per sender. One job can appear in several emails, so count distinct jobs. */
async function sourceStats(userId: string) {
  const [jobs, alerts] = await Promise.all([
    db().jobEmailReference.groupBy({
      by: ['sourceId', 'jobId'],
      where: { userId },
    }),
    db().emailMessage.groupBy({
      by: ['sourceId'],
      where: { userId, isJobAlert: true, sourceId: { not: null } },
      _min: { receivedAt: true },
      _max: { receivedAt: true },
      _count: true,
    }),
  ]);
  const jobCounts = new Map<string, number>();
  for (const { sourceId } of jobs) jobCounts.set(sourceId, (jobCounts.get(sourceId) ?? 0) + 1);
  const gaps = new Map(
    alerts.map((row) => [
      row.sourceId,
      row._count >= 3
        ? (Number(row._max.receivedAt) - Number(row._min.receivedAt)) / DAY / (row._count - 1)
        : null,
    ]),
  );
  return (row: SourceRow) =>
    RecruitmentSourceSchema.parse({
      id: row.id,
      companyName: row.companyName,
      senderEmail: row.senderEmail,
      senderDomain: row.senderDomain,
      category: row.category,
      reviewed: !!row.reviewedAt,
      enabled: row.enabled,
      alertEmails: row._count.emails,
      jobs: jobCounts.get(row.id) ?? 0,
      directLinks: row.directLinks,
      averageGapDays: gaps.get(row.id) ?? null,
      lastEmailAt: row.lastEmailAt?.toISOString() ?? null,
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    });
}

function empty(accountEmail: string, databaseReady: boolean) {
  return {
    databaseReady,
    encryptionReady: isEncryptionConfigured(),
    oauthReady: oauthConfigured(),
    gmail: {
      status: 'NOT_CONNECTED' as (typeof GmailStatuses)[number],
      emailAddress: null as string | null,
      connectedAt: null as string | null,
    },
    settings: defaultIngestionSettings,
    accountEmail,
    nextSyncAt: null as string | null,
    nextDigestAt: null as string | null,
    lastSyncAt: null as string | null,
    lastDigestAt: null as string | null,
    run: null as unknown,
    totals: {
      jobs: 0,
      jobsThisWeek: 0,
      alertCompanies: 0,
      emailsProcessed: 0,
      emailsFailed: 0,
      duplicatesPrevented: 0,
    },
    sources: [] as unknown[],
  };
}

export async function ingestionOverview(user: { id: string; email: string }, now = new Date()) {
  const userId = user.id;
  try {
    const settings = await settingsOf(userId);
    const jobWhere = { emailReferences: { some: { userId } } };
    const [connection, rows, stats, jobs, jobsThisWeek, emails, runs, lastRun, latest, digest] =
      await Promise.all([
        // Tokens are never selected here.
        db().gmailConnection.findUnique({
          where: { userId },
          select: { emailAddress: true, needsReauth: true, connectedAt: true },
        }),
        db().recruitmentSource.findMany({
          where: { userId },
          include: sourceInclude,
          orderBy: [{ lastEmailAt: { sort: 'desc', nulls: 'last' } }, { companyName: 'asc' }],
        }),
        sourceStats(userId),
        db().job.count({ where: jobWhere }),
        db().job.count({
          where: {
            emailReferences: {
              some: {
                userId,
                createdAt: { gte: new Date(now.getTime() - 7 * DAY) },
              },
            },
          },
        }),
        db().emailMessage.groupBy({
          by: ['status'],
          where: { userId },
          _count: true,
        }),
        db().gmailSyncRun.aggregate({
          where: { userId },
          _sum: { duplicateCount: true },
        }),
        db().gmailSyncRun.findFirst({
          where: {
            userId,
            status: { in: ['SUCCEEDED', 'PARTIAL'] },
            errorCode: null,
          },
          orderBy: { startedAt: 'desc' },
          select: { finishedAt: true },
        }),
        db().gmailSyncRun.findFirst({
          where: { userId },
          orderBy: { startedAt: 'desc' },
          select: {
            status: true,
            errorCode: true,
            sourceId: true,
            emailsChecked: true,
            jobsAdded: true,
          },
        }),
        db().ingestionSettings.findUnique({
          where: { userId },
          select: { lastDigestAt: true },
        }),
      ]);
    const active = !!connection && !connection.needsReauth;
    const emailCount = (status: string) => emails.find((row) => row.status === status)?._count ?? 0;
    return IngestionOverviewSchema.parse({
      ...empty(user.email, true),
      gmail: {
        status: !connection ? 'NOT_CONNECTED' : active ? 'CONNECTED' : 'NEEDS_RECONNECT',
        emailAddress: connection?.emailAddress ?? null,
        connectedAt: connection?.connectedAt.toISOString() ?? null,
      },
      settings,
      nextSyncAt:
        active && !settings.syncPaused
          ? (nextSlot(settings.syncDays, settings.syncTime, now)?.toISOString() ?? null)
          : null,
      nextDigestAt:
        active && settings.digestEnabled
          ? (nextSlot([settings.digestDay], settings.digestTime, now)?.toISOString() ?? null)
          : null,
      lastSyncAt: lastRun?.finishedAt?.toISOString() ?? null,
      lastDigestAt: digest?.lastDigestAt?.toISOString() ?? null,
      run: latest,
      totals: {
        jobs,
        jobsThisWeek,
        // One company can send from several addresses.
        alertCompanies: new Set(
          rows
            .filter((row) => row.category === 'CONFIRMED_ALERTS')
            .map((row) => row.companyName.trim().toLowerCase()),
        ).size,
        emailsProcessed: emailCount('PROCESSED'),
        emailsFailed: emailCount('FAILED'),
        duplicatesPrevented: runs._sum.duplicateCount ?? 0,
      },
      sources: rows.map(stats),
    });
  } catch (error) {
    if (!tableMissing(error)) throw error;
    return IngestionOverviewSchema.parse(empty(user.email, false));
  }
}

export function updateIngestionSettings(userId: string, input: UpdateIngestionSettingsDto) {
  return whenReady(async () => {
    await db().ingestionSettings.upsert({
      where: { userId },
      create: { ...defaultIngestionSettings, ...input, userId },
      update: input,
    });
    // Field names only: the recipient address does not belong in the audit log.
    const fields = Object.keys(input);
    await recordAdminAudit({
      adminUserId: userId,
      action: 'INGESTION_SETTINGS_UPDATED',
      targetType: AUDIT_TARGET,
      targetId: userId,
      summary: 'Ingestion settings changed: ' + fields.join(', '),
      metadata: { fields },
    });
    return settingsOf(userId);
  });
}

export function updateRecruitmentSource(
  userId: string,
  id: string,
  input: UpdateRecruitmentSourceDto,
) {
  return whenReady(async () => {
    const changed = await db().recruitmentSource.updateMany({
      where: { id, userId },
      data: { ...input, ...(input.category ? { reviewedAt: new Date() } : {}) },
    });
    if (!changed.count) throw new AppError(404, 'NOT_FOUND', 'Company not found');
    const row = await db().recruitmentSource.findFirstOrThrow({
      where: { id, userId },
      include: sourceInclude,
    });
    await recordAdminAudit({
      adminUserId: userId,
      action: 'RECRUITMENT_SOURCE_UPDATED',
      targetType: AUDIT_TARGET,
      targetId: id,
      // Other administrators can read the audit log, so it must not name companies from this mailbox.
      summary:
        'Recruitment sender ' +
        [
          input.enabled === undefined ? '' : input.enabled ? 'enabled' : 'disabled',
          input.category ? 'marked as ' + input.category.toLowerCase().replaceAll('_', ' ') : '',
        ]
          .filter(Boolean)
          .join(', '),
      metadata: { ...input },
    });
    return (await sourceStats(userId))(row);
  });
}

export function extractedJobs(userId: string, { page, q, sourceId }: ExtractedJobsQuery) {
  return whenReady(async () => {
    const text = contains(q);
    const where: Prisma.JobWhereInput = {
      emailReferences: { some: { userId, ...(sourceId ? { sourceId } : {}) } },
      ...(q
        ? {
            OR: [
              { title: text },
              { importedCompany: text },
              { company: { name: text } },
              { location: text },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      db().job.count({ where }),
      db().job.findMany({
        where,
        orderBy: [
          { isExpired: 'asc' },
          { lastSeenAt: { sort: 'desc', nulls: 'last' } },
          { id: 'asc' },
        ],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          title: true,
          importedCompany: true,
          company: { select: { name: true } },
          location: true,
          skills: true,
          requirements: true,
          description: true,
          applicationDeadline: true,
          applyUrl: true,
          isExpired: true,
          lastSeenAt: true,
          createdAt: true,
          emailReferences: {
            where: { userId },
            orderBy: { confidence: 'desc' },
            take: 1,
            select: {
              externalJobId: true,
              confidence: true,
              loginRequired: true,
            },
          },
          matches: {
            where: { userId },
            orderBy: { score: 'desc' },
            take: 1,
            select: { score: true, matchedSkills: true, missingSkills: true },
          },
        },
      }),
    ]);
    return ExtractedJobsPageSchema.parse({
      total,
      page,
      pageSize: PAGE_SIZE,
      items: rows.map((job) => ({
        id: job.id,
        title: job.title,
        companyName: job.importedCompany ?? job.company?.name ?? null,
        experience: statedExperience(job),
        skills: job.skills.slice(0, 8),
        deadline: job.applicationDeadline?.toISOString() ?? null,
        location: job.location,
        applyUrl: job.applyUrl,
        externalJobId: job.emailReferences[0]?.externalJobId ?? null,
        confidence: job.emailReferences[0]?.confidence ?? 0,
        loginRequired: job.emailReferences[0]?.loginRequired ?? false,
        matchScore: job.matches[0]?.score ?? null,
        matchedSkills: job.matches[0]?.matchedSkills ?? [],
        missingSkills: job.matches[0]?.missingSkills ?? [],
        closed: job.isExpired,
        foundAt: (job.lastSeenAt ?? job.createdAt).toISOString(),
      })),
    });
  });
}

export function ingestionActivity(userId: string) {
  return whenReady(async () => {
    const [runs, events, sources] = await Promise.all([
      db().gmailSyncRun.findMany({
        where: { userId },
        orderBy: { startedAt: 'desc' },
        take: 50,
        include: { source: { select: { companyName: true } } },
      }),
      db().adminAuditEvent.findMany({
        where: { adminUserId: userId, targetType: AUDIT_TARGET },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, createdAt: true, summary: true, targetId: true },
      }),
      db().recruitmentSource.findMany({
        where: { userId },
        select: { id: true, companyName: true },
      }),
    ]);
    const names = new Map(sources.map((row) => [row.id, row.companyName]));
    return IngestionActivitySchema.parse({
      items: [
        ...runs.map((run) => ({
          id: run.id,
          at: run.startedAt.toISOString(),
          kind: 'SYNC',
          status: run.status,
          summary: `${run.source?.companyName ?? 'All companies'}: ${run.emailsChecked} emails checked, ${run.jobsAdded} jobs added, ${run.duplicateCount} duplicates, ${run.failedCount} failed`,
        })),
        ...events.map((event) => ({
          id: event.id,
          at: event.createdAt.toISOString(),
          kind: 'ADMIN',
          status: null,
          summary: [names.get(event.targetId), event.summary].filter(Boolean).join(': '),
        })),
      ]
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, 50),
    });
  });
}
