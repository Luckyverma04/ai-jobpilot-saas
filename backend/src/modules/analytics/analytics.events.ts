import {
  ANALYTICS_RETENTION_DAYS,
  IngestAnalyticsEventSchema,
  type AdminAnalyticsFunnel,
} from '@jobpilot/shared';
import { db } from '../auth/session.js';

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
