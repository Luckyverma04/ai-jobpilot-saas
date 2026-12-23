import {
  DashboardAnalyticsSchema,
  ApplicationStatus,
  type AnalyticsQuery,
  type DashboardAnalyticsDto,
} from '@jobpilot/shared';
import { db, lock } from '../auth/session.js';
import { getUserEntitlementsAndPool } from '../billing/entitlements.js';
import { entitlementsOf, freshSnapshot } from '../billing/snapshot.js';
import { AppError } from '../../utils/AppError.js';
import { catalog } from '../jobs/jobs.service.js';
import { preferences } from '../job-preferences/preferences.service.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { effectiveMode } from '../automation/killSwitch.js';

const day = 86400000;
const round = (x: number) => Math.round(x * 10) / 10;
export async function dashboard(
  userId: string,
  { rangeDays }: AnalyticsQuery,
): Promise<DashboardAnalyticsDto> {
  const client = db(),
    where = { userId };
  // One parallel read covers both when no reset is due; otherwise the locked path runs first.
  const snapshot = await freshSnapshot(userId);
  const pref = snapshot ? snapshot.pref : await preferences(userId);
  const credit = snapshot?.credit ?? (await client.usageCredit.findUniqueOrThrow({ where }));
  assertOwnership(userId, credit);
  const now = Date.now(),
    start = new Date(Math.floor(now / day) * day - (rangeDays - 1) * day);
  const [
    totalDiscoveredJobs,
    matches,
    strongMatchesCount,
    savedJobsCount,
    groups,
    submittedApplications,
    resumes,
    apps,
    events,
    topMissingSkills,
    buckets,
  ] = await Promise.all([
    client.job.count({ where: { ...catalog(userId), isExpired: false } }),
    client.jobMatch.aggregate({ where, _count: true, _avg: { score: true } }),
    client.jobMatch.count({ where: { userId, score: { gte: 80 } } }),
    client.savedJob.count({ where }),
    client.application.groupBy({ where, by: ['status'], _count: true }),
    client.application.count({ where: { userId, appliedAt: { not: null } } }),
    client.resume.count({ where: { userId, deletedAt: null } }),
    client.application.findMany({
      where,
      take: 5,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        userId: true,
        status: true,
        updatedAt: true,
        job: { select: { title: true, company: { select: { name: true } } } },
      },
    }),
    client.automationLog.findMany({
      where,
      take: 8,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, userId: true, level: true, message: true, createdAt: true },
    }),
    client.$queryRaw<DashboardAnalyticsDto['topMissingSkills']>`
 SELECT min(trim(label)) AS skill,count(DISTINCT m.id)::int AS "demandCount"
 FROM "JobMatch" m CROSS JOIN LATERAL unnest(m."missingSkills") AS label
 WHERE m."userId"=${userId}::uuid AND trim(label)<>''
 GROUP BY lower(trim(label)) ORDER BY 2 DESC,1 ASC LIMIT 8`,
    client.$queryRaw<DashboardAnalyticsDto['dailyActivity']>`
 SELECT to_char(stamp,'YYYY-MM-DD') AS date,
 count(*) FILTER (WHERE kind=1)::int AS "matchedCount",
 count(*) FILTER (WHERE kind=2)::int AS "applicationsCreated",
 count(*) FILTER (WHERE kind=3)::int AS "applicationsSubmitted"
 FROM (
 SELECT "createdAt" stamp,1 kind FROM "JobMatch" WHERE "userId"=${userId}::uuid AND "createdAt">=${start}
 UNION ALL SELECT "createdAt",2 FROM "Application" WHERE "userId"=${userId}::uuid AND "createdAt">=${start}
 UNION ALL SELECT "appliedAt",3 FROM "Application" WHERE "userId"=${userId}::uuid AND "appliedAt">=${start}
 ) activity GROUP BY 1`,
  ]);
  const byDate = new Map(buckets.map((b) => [b.date, b]));
  const dailyActivity = Array.from({ length: rangeDays }, (_, i) => {
    const date = new Date(start.getTime() + i * day).toISOString().slice(0, 10);
    return (
      byDate.get(date) ?? {
        date,
        matchedCount: 0,
        applicationsCreated: 0,
        applicationsSubmitted: 0,
      }
    );
  });
  const count = (status: ApplicationStatus) => groups.find((g) => g.status === status)?._count ?? 0;
  const interviewCount = count(ApplicationStatus.INTERVIEW);
  return DashboardAnalyticsSchema.parse({
    kpis: {
      totalDiscoveredJobs,
      matchedJobsCount: matches._count,
      strongMatchesCount,
      savedJobsCount,
      totalApplications: groups.reduce((n, g) => n + g._count, 0),
      submittedApplications,
      needsManualActionCount: count(ApplicationStatus.NEEDS_MANUAL_ACTION),
      interviewCount,
      offerCount: count(ApplicationStatus.OFFER),
      rejectedCount: count(ApplicationStatus.REJECTED),
      interviewRatePct: submittedApplications
        ? Math.min(100, Math.max(0, round((100 * interviewCount) / submittedApplications)))
        : 0,
      averageMatchScore: Math.min(100, Math.max(0, round(matches._avg.score ?? 0))),
      dailyApplicationsUsed:
        credit.dailyResetAt.getTime() <= now ? 0 : Math.max(0, credit.dailyApplicationsUsed),
      maxApplicationsPerDay: Math.max(0, pref.maxApplicationsPerDay),
      aiCreditsRemaining: Math.max(0, credit.aiCreditsRemaining),
      automationState: pref.automationState,
      submissionMode: effectiveMode(pref.submissionMode),
    },
    hasResume: resumes > 0,
    statusBreakdown: Object.values(ApplicationStatus).map((status) => ({
      status,
      count: count(status),
    })),
    dailyActivity,
    topMissingSkills,
    recentApplications: apps.map((row) => {
      assertOwnership(userId, row);
      return {
        id: row.id,
        title: row.job.title,
        companyName: row.job.company?.name ?? null,
        status: row.status,
        updatedAt: row.updatedAt.toISOString(),
      };
    }),
    recentAutomationEvents: events.map((row) => {
      assertOwnership(userId, row);
      return {
        id: row.id,
        level: row.level,
        message: row.message,
        createdAt: row.createdAt.toISOString(),
      };
    }),
  });
}

export async function advancedAnalytics(userId: string) {
  const client = db();
  const snapshot = await freshSnapshot(userId);
  const { entitlements, planCode } = snapshot
    ? entitlementsOf(snapshot)
    : await client.$transaction(async (tx) => {
        await lock(tx, userId);
        return getUserEntitlementsAndPool(tx, userId);
      });
  if (!entitlements.advancedAnalytics) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      'Advanced analytics is available on Pro and Scale plans. Upgrade to unlock source conversion and score distribution insights.',
    );
  }
  const [byPlatform, matchDistribution] = await Promise.all([
    client.$queryRaw<{ platform: string; total: number; avgScore: number }[]>`
      SELECT j."sourcePlatform"::text AS platform, count(*)::int AS total, round(avg(m.score))::int AS "avgScore"
      FROM "JobMatch" m
      JOIN "Job" j ON j.id = m."jobId"
      WHERE m."userId" = ${userId}::uuid
      GROUP BY j."sourcePlatform"
      ORDER BY total DESC
      LIMIT 10
    `,
    client.jobMatch.groupBy({
      by: ['recommendation'],
      where: { userId },
      _count: true,
    }),
  ]);
  return {
    planCode,
    byPlatform,
    matchDistribution: matchDistribution.map((r) => ({
      recommendation: r.recommendation,
      count: r._count,
    })),
  };
}
