import {
  ANALYTICS_RETENTION_DAYS,
  AdminRetentionReportSchema,
  IngestAnalyticsEventSchema,
  type AdminAnalyticsFunnel,
  type AdminRetentionCohortDto,
  type AdminRetentionReportDto,
} from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { isoWeekKey } from '../notifications/weekly.js';

const UUID_SEG_RE = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;
const NUM_SEG_RE = /\/\d{3,}(?=\/|$)/g;
const MAX_SEGMENT_LENGTH = 64;

/** Strip query strings, hash fragments, and dynamic entity IDs from paths before storage. */
export function sanitizeAnalyticsPath(rawPath: string): string {
  const withoutQuery = rawPath.split('?')[0]?.split('#')[0] ?? '/';
  let clean = withoutQuery.trim().replace(/\/{2,}/g, '/');
  if (!clean.startsWith('/')) clean = '/' + clean;
  // The endpoint is anonymous, so keep emails and long tokens out of the table.
  if (/@|%40/i.test(clean) || clean.split('/').some((s) => s.length > MAX_SEGMENT_LENGTH))
    return '/:redacted';
  clean = clean.replace(UUID_SEG_RE, '/:id').replace(NUM_SEG_RE, '/:id');
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  return clean.slice(0, 200) || '/';
}

export async function recordFirstPartyAnalyticsEvent(payload: unknown) {
  let obj: unknown = payload;
  if (typeof payload === 'string') {
    try {
      obj = JSON.parse(payload);
    } catch {
      obj = null;
    }
  }
  const parsed = IngestAnalyticsEventSchema.parse(obj);
  const path = sanitizeAnalyticsPath(parsed.path);
  await db().analyticsEvent.create({
    data: {
      eventType: parsed.eventType,
      path,
    },
  });
  return { accepted: true };
}

export async function cleanupOldAnalyticsEvents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ANALYTICS_RETENTION_DAYS * 86_400_000);
  const res = await db().analyticsEvent.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return res.count;
}

export async function getAdminAnalyticsFunnel(daysInput = 30): Promise<AdminAnalyticsFunnel> {
  const windowDays = Math.min(90, Math.max(1, Math.trunc(Number(daysInput) || 30)));
  const since = new Date(Date.now() - windowDays * 86_400_000);

  const [totalEvents, pathGroups, funnelGroups] = await Promise.all([
    db().analyticsEvent.count({ where: { createdAt: { gte: since } } }),
    db().analyticsEvent.groupBy({
      by: ['path'],
      where: { createdAt: { gte: since }, eventType: 'PAGE_VIEW' },
      _count: { _all: true },
    }),
    db().analyticsEvent.groupBy({
      by: ['eventType'],
      where: {
        createdAt: { gte: since },
        eventType: {
          in: ['SIGNUP_START', 'SIGNUP_COMPLETE', 'FIRST_MATCH', 'FIRST_APPLICATION'],
        },
      },
      _count: { _all: true },
    }),
  ]);

  const topPaths = pathGroups
    .map((g) => ({ path: g.path, views: g._count._all }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 12);

  const funnelMap = new Map(funnelGroups.map((g) => [g.eventType, g._count._all]));

  return {
    retentionDays: ANALYTICS_RETENTION_DAYS,
    windowDays,
    totalEvents,
    topPaths,
    funnel: {
      signupStart: funnelMap.get('SIGNUP_START') ?? 0,
      signupComplete: funnelMap.get('SIGNUP_COMPLETE') ?? 0,
      firstMatch: funnelMap.get('FIRST_MATCH') ?? 0,
      firstApplication: funnelMap.get('FIRST_APPLICATION') ?? 0,
    },
  };
}

const DAY_MS = 86_400_000;

function mondayUtcStart(date: Date): Date {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() - (dayNum - 1));
  return utc;
}

/**
 * Aggregate weekly signup-cohort D1/D7/D30 retention plus outcome/email/unsubscribe totals.
 * Never returns user IDs, emails, or names.
 */
export async function getAdminRetentionAnalytics(
  weeksInput = 8,
  now = new Date(),
): Promise<AdminRetentionReportDto> {
  const weeks = Math.min(26, Math.max(1, Math.trunc(Number(weeksInput) || 8)));
  const windowDays = weeks * 7;
  const earliestCohortStart = new Date(mondayUtcStart(now).getTime() - (weeks - 1) * 7 * DAY_MS);
  const totalsSince = new Date(now.getTime() - 30 * DAY_MS);

  const fetchCohortUsers = async (): Promise<
    { id: string; createdAt: Date; lastSeenAt: Date | null }[]
  > => {
    try {
      return await db().$queryRaw<{ id: string; createdAt: Date; lastSeenAt: Date | null }[]>`
        SELECT "id", "createdAt", "lastSeenAt"
        FROM "User"
        WHERE "deletedAt" IS NULL
          AND "createdAt" >= ${earliestCohortStart}
          AND "createdAt" <= ${now}
        ORDER BY "createdAt" DESC, "id" ASC
        LIMIT 10000
      `;
    } catch {
      const rows = await db().user.findMany({
        where: { deletedAt: null, createdAt: { gte: earliestCohortStart, lte: now } },
        select: { id: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 10_000,
      });
      return rows.map((u) => ({ ...u, lastSeenAt: null }));
    }
  };

  const [users, activityMax, outcomeUpdates, dailyEmailsSent, weeklyEmailsSent, unsubscribes] =
    await Promise.all([
      fetchCohortUsers(),
      db().workspaceActivity.groupBy({
        by: ['userId'],
        where: { createdAt: { gte: earliestCohortStart, lte: now } },
        _max: { createdAt: true },
      }),
      db().application.count({
        where: { outcomeUpdatedAt: { gte: totalsSince, lte: now } },
      }),
      db().digestDelivery.count({
        where: { kind: 'DAILY', sentAt: { gte: totalsSince, lte: now } },
      }),
      db().digestDelivery.count({
        where: { kind: 'WEEKLY', sentAt: { gte: totalsSince, lte: now } },
      }),
      db().notificationPreference.count({
        where: {
          OR: [
            { unsubscribedAt: { gte: totalsSince, lte: now } },
            {
              digestEmail: false,
              followUpEmail: false,
              weeklyEmail: false,
              updatedAt: { gte: totalsSince, lte: now },
            },
          ],
        },
      }),
    ]);

  const maxActivityByUser = new Map<string, number>();
  for (const row of activityMax) {
    if (row._max.createdAt) maxActivityByUser.set(row.userId, row._max.createdAt.getTime());
  }

  const buckets = new Map<
    string,
    {
      weekStart: string;
      signups: number;
      d1Eligible: number;
      d1Count: number;
      d7Eligible: number;
      d7Count: number;
      d30Eligible: number;
      d30Count: number;
    }
  >();

  for (let i = 0; i < weeks; i++) {
    const start = new Date(mondayUtcStart(now).getTime() - i * 7 * DAY_MS);
    const key = isoWeekKey(start);
    buckets.set(key, {
      weekStart: start.toISOString().slice(0, 10),
      signups: 0,
      d1Eligible: 0,
      d1Count: 0,
      d7Eligible: 0,
      d7Count: 0,
      d30Eligible: 0,
      d30Count: 0,
    });
  }

  for (const u of users) {
    const start = mondayUtcStart(u.createdAt);
    const key = isoWeekKey(start);
    const bucket = buckets.get(key);
    if (!bucket) continue;
    bucket.signups++;

    const createdMs = u.createdAt.getTime();
    const ageMs = now.getTime() - createdMs;
    const activeMs = Math.max(u.lastSeenAt?.getTime() ?? 0, maxActivityByUser.get(u.id) ?? 0);

    if (ageMs >= DAY_MS) {
      bucket.d1Eligible++;
      if (activeMs >= createdMs + DAY_MS) bucket.d1Count++;
    }
    if (ageMs >= 7 * DAY_MS) {
      bucket.d7Eligible++;
      if (activeMs >= createdMs + 7 * DAY_MS) bucket.d7Count++;
    }
    if (ageMs >= 30 * DAY_MS) {
      bucket.d30Eligible++;
      if (activeMs >= createdMs + 30 * DAY_MS) bucket.d30Count++;
    }
  }

  const pctOrNull = (count: number, eligibleCount: number): number | null =>
    eligibleCount > 0 ? Math.round((count / eligibleCount) * 1000) / 10 : null;

  const cohorts: AdminRetentionCohortDto[] = Array.from(buckets.entries()).map(([weekKey, b]) => ({
    weekKey,
    weekStart: b.weekStart,
    signups: b.signups,
    d1Eligible: b.d1Eligible,
    d1Count: b.d1Count,
    d1Pct: pctOrNull(b.d1Count, b.d1Eligible),
    d7Eligible: b.d7Eligible,
    d7Count: b.d7Count,
    d7Pct: pctOrNull(b.d7Count, b.d7Eligible),
    d30Eligible: b.d30Eligible,
    d30Count: b.d30Count,
    d30Pct: pctOrNull(b.d30Count, b.d30Eligible),
  }));

  return AdminRetentionReportSchema.parse({
    windowDays,
    cohorts,
    totals: {
      outcomeUpdates,
      dailyEmailsSent,
      weeklyEmailsSent,
      unsubscribes,
    },
  });
}
