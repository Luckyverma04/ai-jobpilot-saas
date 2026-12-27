import { setTimeout as wait } from 'node:timers/promises';
import { backfillBatch } from '../jobs/search.js';
import { runDailyRazorpayReconcile } from '../billing/reconcile.js';
import { runIndiaFieldsBackfill } from '../jobs/indiaFields.js';
import { checkStorage, housekeep, jobRetentionDays } from '../../services/storage/housekeeping.js';
import { searchTargets } from './searchTargets.js';
import { expireDueTrialCredits, releaseStaleReservations } from '../billing/ledger.js';
import { processScheduledBillingTransitions } from '../billing/billing.service.js';
import { settleMaturedReferrals } from '../billing/referrals.js';
import { z } from 'zod';
import {
  CHANNEL_POSTS_URL,
  fixedFeeds,
  DiscoveryPlatform,
  JobSourceHealth,
  type CreateJobSourceDto,
  type UpdateJobSourceDto,
  type JobSyncSummaryDto,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { recordMaintenanceOutcome } from '../monitoring/alerts.js';
import { checkFreeLimitsAndAlert } from '../monitoring/limits.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { db } from '../auth/session.js';
import { registry, boardOf, adzunaMissing, careerjetMissing, getBatchStats } from './connectors.js';
import { reserveExternalApiQuota } from '../ai/budget.js';
import { destination, FeedError, publicUrl } from './http.js';
import { ingest } from './ingest.js';
import { withDistributedLock } from '../../queues/locks.js';
import { score } from '../matching/matching.service.js';
import { drainStorage } from '../../services/storage/cleanup.js';
import { cleanupOldAnalyticsEvents } from '../analytics/analytics.events.js';
import { runDigests, type DigestSummary } from '../notifications/digest.js';
import { runWeeklyProgressEmails, type WeeklySummary } from '../notifications/weekly.js';
import { promoteDuplicates } from '../jobs/dedupe.js';

const supported = { type: { in: DiscoveryPlatform.options } };
const counts = { _count: { select: { jobs: { where: { isExpired: false } } } } };
const missing = () => new AppError(404, 'SOURCE_NOT_FOUND', 'Source not found');
const invalid = () =>
  new AppError(400, 'INVALID_BOARD', 'Use a board identifier or the official board API URL');
const running = new Set<string>();
let batchRunning = false;
function canonical(type: DiscoveryPlatform, input: { baseUrl?: string; boardIdentifier?: string }) {
  if (fixedFeeds.includes(type)) return registry[type].url('');
  if (type === 'PUBLIC_FEED') {
    if (!input.baseUrl || input.boardIdentifier) throw invalid();
    const url = publicUrl(input.baseUrl);
    if (
      [...url.searchParams.keys()].some((k) => /key|token|secret|password|signature|auth/i.test(k))
    )
      throw invalid();
    url.searchParams.sort();
    return url.href;
  }
  if (input.boardIdentifier && !input.baseUrl) return registry[type].url(input.boardIdentifier);
  if (!input.baseUrl || input.boardIdentifier) throw invalid();
  const url = publicUrl(input.baseUrl);
  const token = boardOf({ type, name: '', baseUrl: url.href });
  if (!/^[a-zA-Z0-9][\w.-]{0,119}$/.test(token)) throw invalid();
  const expected = new URL(registry[type].url(token));
  if (url.origin !== expected.origin || url.pathname.replace(/\/$/, '') !== expected.pathname)
    throw invalid();
  return expected.href;
}
/**
 * Why a sync is skipped instead of run: an optional key or the Remotive approval is off. Such a
 * source is a setting, not a failure, so a scheduled sync passes over it.
 */
function skipReason(type: string, baseUrl: string): string | null {
  const missing = missingCredentialFor(type, baseUrl);
  return missing && ['PUBLIC_FEED', 'JOOBLE', 'JSEARCH', 'REMOTIVE'].includes(type) ? missing : null;
}
function missingCredentialFor(type: string, baseUrl: string): string | null {
  if (type === 'ADZUNA_IN' && (!env.ADZUNA_APP_ID || !env.ADZUNA_APP_KEY)) return adzunaMissing;
  if (type === 'CAREERJET_IN' && !env.CAREERJET_API_KEY) return careerjetMissing;
  if (
    (type === 'JOOBLE' || (type === 'PUBLIC_FEED' && /jooble\.org/i.test(baseUrl))) &&
    !env.JOOBLE_IN_API_KEY &&
    !env.JOOBLE_API_KEY
  ) {
    return 'Jooble requires JOOBLE_IN_API_KEY (India) or JOOBLE_API_KEY.';
  }
  if (
    (type === 'JSEARCH' ||
      (type === 'PUBLIC_FEED' &&
        /(?:jsearch\.p\.rapidapi\.com|api\.openwebninja\.com\/jsearch)/i.test(baseUrl))) &&
    !env.OPENWEBNINJA_API_KEY &&
    !env.JSEARCH_API_KEY
  ) {
    return 'JSearch requires OPENWEBNINJA_API_KEY or JSEARCH_API_KEY.';
  }
  if (type === 'REMOTIVE' && env.NODE_ENV === 'production' && !env.ENABLE_REMOTIVE) {
    return 'Disabled in production unless ENABLE_REMOTIVE=true under an authorized agreement.';
  }
  return null;
}

function dto(row: {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  isActive: boolean;
  healthStatus: string;
  lastSyncedAt: Date | null;
  lastSuccessAt?: Date | null;
  lastError: string | null;
  successfulSyncCount?: number;
  failedSyncCount?: number;
  lastFetchedCount?: number;
  lastInvalidCount?: number;
  lastDuplicateCount?: number;
  quotaUsedToday?: number;
  missingCredentialState?: string | null;
  _count: { jobs: number };
}) {
  const {
    _count,
    id,
    name,
    type,
    baseUrl,
    isActive,
    lastSyncedAt,
    lastSuccessAt,
    lastError,
    successfulSyncCount,
    failedSyncCount,
    lastFetchedCount,
    lastInvalidCount,
    lastDuplicateCount,
    quotaUsedToday,
    missingCredentialState,
  } = row;
  const credState = missingCredentialFor(type, baseUrl) ?? missingCredentialState ?? null;
  return {
    id,
    name,
    type,
    baseUrl,
    isActive,
    lastSyncedAt,
    lastSuccessAt: lastSuccessAt ?? null,
    lastError: credState ?? lastError,
    healthStatus:
      z.enum(JobSourceHealth).safeParse(row.healthStatus).data ?? JobSourceHealth.UNCHECKED,
    activeJobCount: _count.jobs,
    successfulSyncCount: successfulSyncCount ?? 0,
    failedSyncCount: failedSyncCount ?? 0,
    lastFetchedCount: lastFetchedCount ?? 0,
    lastInvalidCount: lastInvalidCount ?? 0,
    lastDuplicateCount: lastDuplicateCount ?? 0,
    quotaUsedToday: quotaUsedToday ?? 0,
    missingCredentialState: credState,
  };
}
export async function sources() {
  return (
    await db().jobSource.findMany({ where: supported, include: counts, orderBy: { name: 'asc' } })
  ).map(dto);
}
export async function register(input: CreateJobSourceDto) {
  const baseUrl = canonical(input.type, input);
  await destination(baseUrl);
  return dto(
    await db().jobSource.create({
      data: {
        name: input.name,
        type: input.type,
        isActive: input.isActive,
        baseUrl,
        healthStatus: 'UNCHECKED',
      },
      include: counts,
    }),
  );
}
export async function change(id: string, input: UpdateJobSourceDto) {
  const row = await db().jobSource.findFirst({ where: { id, ...supported } });
  if (!row) throw missing();
  if (row.baseUrl === CHANNEL_POSTS_URL)
    throw new AppError(409, 'MANUAL_SOURCE', 'Channel posts are added by pasting them, not by syncing');
  const type = input.type ?? DiscoveryPlatform.parse(row.type);
  const baseUrl =
    input.baseUrl || input.boardIdentifier
      ? canonical(type, input)
      : canonical(type, { baseUrl: row.baseUrl });
  const changed = baseUrl !== row.baseUrl || type !== row.type;
  if (changed || input.isActive) await destination(baseUrl);
  if (changed && (await db().job.count({ where: { sourceId: id } })))
    throw new AppError(
      409,
      'BOARD_IN_USE',
      'Disable this source and register the new board separately',
    );
  return dto(
    await db().jobSource.update({
      where: { id, updatedAt: row.updatedAt },
      data: {
        type,
        baseUrl,
        name: input.name,
        isActive: input.isActive,
        ...(changed ? { healthStatus: 'UNCHECKED', lastSyncedAt: null, lastError: null } : {}),
      },
      include: counts,
    }),
  );
}
export async function syncOne(id: string): Promise<JobSyncSummaryDto> {
  const start = Date.now();
  const summary = {
    sourceId: id,
    fetchedCount: 0,
    createdCount: 0,
    updatedCount: 0,
    deduplicatedCount: 0,
    expiredCount: 0,
    durationMs: 0,
    errors: [] as string[],
  };
  const row = await db().jobSource.findFirst({ where: { id, ...supported } });
  if (!row) throw missing();
  if (!row.isActive) throw new AppError(409, 'INACTIVE_SOURCE', 'Enable the source before syncing');
  if (row.type === 'REMOTIVE' && row.lastSyncedAt && start - row.lastSyncedAt.getTime() < 21600000)
    throw new AppError(429, 'SYNC_BUSY', 'Remotive refreshes every six hours.');
  if (running.has(id) || (row.lastSyncedAt && start - row.lastSyncedAt.getTime() < 5000))
    throw new AppError(
      429,
      'SYNC_BUSY',
      'Sync already running or recently completed. Retry in five seconds.',
    );
  running.add(id);
  try {
    const type = DiscoveryPlatform.parse(row.type);
    const baseUrl = canonical(type, { baseUrl: row.baseUrl });
    const missingCred = skipReason(type, baseUrl);
    if (missingCred) {
      logger.info(
        { sourceId: id, name: row.name },
        'Optional API key or compliance gate inactive; skipping sync',
      );
      await db().jobSource.updateMany({
        where: { id, updatedAt: row.updatedAt },
        data: { missingCredentialState: missingCred },
      });
      summary.errors.push(missingCred);
      summary.durationMs = Date.now() - start;
      return summary;
    }
    const isJSearch =
      type === 'JSEARCH' ||
      (type === 'PUBLIC_FEED' &&
        /(?:jsearch\.p\.rapidapi\.com|api\.openwebninja\.com\/jsearch)/i.test(baseUrl));
    const isAdzuna = type === 'ADZUNA_IN';
    const isJooble = type === 'JOOBLE' || (type === 'PUBLIC_FEED' && /jooble\.org/i.test(baseUrl));

    const reserveRequest = async () => {
      if (!isJSearch && !isJooble && !isAdzuna) throw new FeedError('Unknown metered source');
      const now = new Date();
      const quota = await reserveExternalApiQuota({
        sourceKey: isJSearch ? 'jsearch' : isAdzuna ? 'adzuna_in' : 'jooble_in',
        units: 1,
        dailyLimit: isJSearch
          ? env.JSEARCH_DAILY_BUDGET
          : isAdzuna
            ? env.ADZUNA_DAILY_BUDGET
            : env.JOOBLE_DAILY_BUDGET,
        monthlyLimit: isJSearch ? env.JSEARCH_MONTHLY_BUDGET : null,
        now,
      });
      if (!quota.allowed) {
        const source = isJSearch ? 'JSearch' : isAdzuna ? 'Adzuna India' : 'Jooble India';
        const period = quota.reason === 'MONTHLY_LIMIT' ? 'monthly' : 'daily';
        throw new FeedError(source + ' ' + period + ' quota reached. Existing jobs preserved.');
      }
      // Keep the source version used by ingest's optimistic concurrency check.
      const updated = await db().jobSource.updateMany({
        where: { id, updatedAt: row.updatedAt, isActive: true },
        data: {
          quotaUsedToday: quota.dailyUsed,
          quotaResetAt: new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
          ),
          updatedAt: row.updatedAt,
        },
      });
      if (!updated.count) throw new FeedError('Source changed during sync');
    };
    // Keyword APIs search the roles users actually asked for, not one fixed role.
    const queries =
      isJSearch || isJooble || isAdzuna || type === 'CAREERJET_IN' ? await searchTargets() : undefined;
    if (queries)
      logger.info(
        { source: row.name, roles: queries.map((q) => `${q.keywords} @ ${q.location} (${q.users})`) },
        `Job sync searching ${queries.length} role(s)`,
      );
    const jobs = await registry[type].fetch({ ...row, type, baseUrl, reserveRequest, queries });
    if (jobs.length > 10000) throw new FeedError('Source exceeds 10,000 job snapshot limit');
    const batchStats = getBatchStats(jobs);
    summary.fetchedCount = jobs.length;
    Object.assign(
      summary,
      await ingest(row, jobs, {
        allowExpiration: !batchStats.partial,
        invalidCount: batchStats.invalidCount,
      }),
    );
  } catch (error) {
    const message =
      error instanceof FeedError || error instanceof AppError
        ? error.message
        : error instanceof z.ZodError
          ? 'Unsupported job payload. Existing jobs preserved.'
          : 'Sync failed. Existing jobs preserved.';
    summary.errors.push(message);
    await db().jobSource.updateMany({
      where: { id, updatedAt: row.updatedAt },
      data: {
        healthStatus: row.healthStatus === 'HEALTHY' ? 'DEGRADED' : 'FAILING',
        lastError: message,
        lastSyncedAt: new Date(),
        failedSyncCount: { increment: 1 },
      },
    });
  } finally {
    running.delete(id);
  }
  summary.durationMs = Date.now() - start;
  return summary;
}
/** A source is only started when at least this much time is left before the deadline. */
export const SOURCE_SYNC_RESERVE_MS = 20_000;
export async function syncAll(dueOnly = false, deadline?: number) {
  if (batchRunning) throw new AppError(409, 'SYNC_BUSY', 'A batch is already running');
  batchRunning = true;
  try {
    const cutoff = new Date(Date.now() - env.JOB_SYNC_INTERVAL_MINUTES * 60000);
    const rows = await db().jobSource.findMany({
      where: {
        ...supported,
        isActive: true,
        ...(dueOnly ? { OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lte: cutoff } }] } : {}),
      },
      select: { id: true, name: true, type: true, baseUrl: true },
      // Most overdue first, so a run cut short by its time limit is continued by the next one
      // instead of starting again with the same sources.
      orderBy: [{ lastSyncedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    });
    const results: JobSyncSummaryDto[] = [];
    for (const { id, name, type, baseUrl } of rows) {
      // Fetching and saving one source can take ~20 s, so never start one that cannot finish.
      if (deadline !== undefined && deadline - Date.now() < SOURCE_SYNC_RESERVE_MS) break;
      // A source whose key or approval is off is skipped quietly: the Admin panel shows why.
      if (skipReason(type, baseUrl)) continue;
      if (results.length) await wait(750);
      try {
        const summary = await syncOne(id);
        results.push(summary);
        logger.info(
          {
            source: name,
            ms: summary.durationMs,
            fetched: summary.fetchedCount,
            created: summary.createdCount,
            updated: summary.updatedCount,
            errors: summary.errors,
          },
          `Job sync: ${name} took ${Math.round(summary.durationMs / 1000)}s`,
        );
      } catch (e) {
        results.push({
          sourceId: id,
          fetchedCount: 0,
          createdCount: 0,
          updatedCount: 0,
          deduplicatedCount: 0,
          expiredCount: 0,
          durationMs: 0,
          errors: [e instanceof AppError ? e.message : 'Source unavailable'],
        });
      }
    }
    return results;
  } finally {
    batchRunning = false;
  }
}
const MOVING_AGGREGATORS = [
  'ADZUNA_IN',
  'JOOBLE',
  'JSEARCH',
  'CAREERJET_IN',
  'THE_MUSE',
  'ARBEITNOW',
  'HIMALAYAS',
  'JOBICY',
  'REMOTEOK',
  'WEWORKREMOTELY',
  'HN_HIRING',
] as const;

export async function cleanupStaleJobs(now = new Date(), deadline?: number) {
  const staleCutoff = new Date(now.getTime() - 14 * 86400000);
  // JOB_RETENTION_DAYS (default 30), halved while the database is near its storage limit.
  const pruneCutoff = new Date(now.getTime() - jobRetentionDays() * 86400000);
  const expired = await db().job.updateMany({
    where: {
      isExpired: false,
      sourcePlatform: { in: [...MOVING_AGGREGATORS] },
      updatedAt: { lt: staleCutoff },
    },
    data: { isExpired: true, expiresAt: now },
  });
  // Reviewed channel posts are never synced, so nothing else would tell us they have closed.
  const channel = await db().job.updateMany({
    where: {
      isExpired: false,
      source: { type: 'PUBLIC_FEED', baseUrl: CHANNEL_POSTS_URL },
      lastSeenAt: { lt: new Date(now.getTime() - 30 * 86400000) },
    },
    data: { isExpired: true, expiresAt: now },
  });
  // A passed closing date always ends the listing, whatever the source still reports.
  const closed = await db().job.updateMany({
    where: { isExpired: false, applicationDeadline: { lt: now } },
    data: { isExpired: true, expiresAt: now },
  });
  // A canonical posting that just closed hands over to the next live duplicate.
  await promoteDuplicates(db());
  // Listings closed long ago are deleted with their match scores (cascade). A job someone saved
  // or applied to is kept; tailored resumes and interview prep only lose their link to it.
  let prunedCount = 0;
  for (;;) {
    if (deadline !== undefined && Date.now() >= deadline) break;
    const batch = await db().job.findMany({
      where: {
        isExpired: true,
        expiresAt: { lt: pruneCutoff },
        saves: { none: {} },
        applications: { none: {} },
      },
      select: { id: true },
      take: 500,
    });
    if (!batch.length) break;
    const pruned = await db().job.deleteMany({
      where: {
        id: { in: batch.map((job) => job.id) },
        saves: { none: {} },
        applications: { none: {} },
      },
    });
    prunedCount += pruned.count;
    if (batch.length < 500) break;
  }
  return { expiredCount: expired.count + channel.count + closed.count, prunedCount };
}

const SCHEDULE_MS: Record<string, number> = {
  EVERY_6_HOURS: 6 * 3600 * 1000,
  EVERY_12_HOURS: 12 * 3600 * 1000,
  DAILY: 24 * 3600 * 1000,
};

export async function runScheduledUserMatching(now = new Date(), deadline?: number) {
  let cursor: string | undefined;
  let processed = 0,
    failed = 0;
  const expired = () => deadline !== undefined && Date.now() >= deadline;
  while (!expired()) {
    const prefs: { userId: string; searchSchedule: string }[] = await db().jobPreference.findMany({
      orderBy: { userId: 'asc' },
      ...(cursor ? { cursor: { userId: cursor }, skip: 1 } : {}),
      where: {
        automationState: 'ACTIVE',
        searchSchedule: { in: ['EVERY_6_HOURS', 'EVERY_12_HOURS', 'DAILY'] },
        user: { emailVerified: true, accountStatus: 'ACTIVE', deletedAt: null },
      },
      select: { userId: true, searchSchedule: true },
      take: 25,
    });
    for (const pref of prefs) {
      if (expired()) break;
      const interval = SCHEDULE_MS[pref.searchSchedule];
      if (!interval) continue;
      const { userId } = pref;
      const lease = new Date(now.getTime() + 30 * 60000);
      const claimed = await db()
        .$executeRaw`INSERT INTO "MatchSchedule" ("userId","lastAttemptAt","nextRunAt") SELECT ${userId}::uuid,${now},${lease}
WHERE EXISTS(SELECT 1 FROM "User" WHERE id=${userId}::uuid AND "deletedAt" IS NULL)
ON CONFLICT ("userId") DO UPDATE SET "lastAttemptAt"=EXCLUDED."lastAttemptAt","nextRunAt"=EXCLUDED."nextRunAt"
WHERE "MatchSchedule"."nextRunAt"<=${now} OR ("MatchSchedule"."lastSuccessAt"="MatchSchedule"."lastAttemptAt" AND "MatchSchedule"."lastSuccessAt"<=${new Date(now.getTime() - interval)})`;
      if (!claimed) continue;
      const where = { userId, lastAttemptAt: now };
      try {
        await score(
          pref.userId,
          { limit: 500, forceRecalculate: false },
          { skipRunCount: true, requireScheduled: true },
        );
        await db().matchSchedule.updateMany({
          where,
          data: { lastSuccessAt: now, nextRunAt: new Date(now.getTime() + interval), failures: 0 },
        });
        processed++;
      } catch (error) {
        const denied = error instanceof AppError && error.code === 'PLAN_LIMIT';
        if (!denied) failed++;
        await db().matchSchedule.updateMany({
          where,
          data: {
            nextRunAt: denied ? now : new Date(now.getTime() + Math.min(interval, 900000)),
            failures: denied ? 0 : { increment: 1 },
          },
        });
        if (denied) continue;
        logger.warn({ userId: pref.userId }, 'Scheduled user match skipped or failed');
      }
    }
    if (prefs.length < 25) break;
    cursor = prefs.at(-1)!.userId;
  }
  return { processed, failed };
}

const MAINTENANCE_DEFAULT_LEASE_MS = 30 * 60_000;
/** The most the Razorpay reconcile may take out of a run's time budget. */
export const RECONCILE_BUDGET_MS = 10_000;

/**
 * Database-backed single-runner claim. A transaction-scoped advisory lock serialises claimants
 * (safe behind pooled connections); a RUNNING row with a live lease blocks everyone else.
 */
export async function claimMaintenanceRun(trigger: string, leaseMs: number) {
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jobpilot:maintenance:claim'))`;
    const now = new Date();
    const stale = new Date(+now - 3600000);
    await tx.maintenanceRun.updateMany({
      where: {
        status: 'RUNNING',
        OR: [
          { leaseUntil: { lt: now } },
          { leaseUntil: null, startedAt: { lt: stale } },
        ],
      },
      data: { status: 'INTERRUPTED', finishedAt: now },
    });
    const live = await tx.maintenanceRun.count({
      where: {
        status: 'RUNNING',
        OR: [{ leaseUntil: { gt: now } }, { leaseUntil: null }],
      },
    });
    if (live) return null;
    await tx.maintenanceRun.deleteMany({ where: { startedAt: { lt: new Date(+now - 30 * 86400000) } } });
    const row = await tx.maintenanceRun.create({
      data: { status: 'RUNNING', trigger, leaseUntil: new Date(+now + leaseMs) },
      select: { id: true },
    });
    return row.id;
  });
}

export async function runMaintenanceCycle(
  options: { trigger?: string; deadlineMs?: number; leaseMs?: number } = {},
) {
  let outcome: Awaited<ReturnType<typeof lockedMaintenanceCycle>>;
  try {
    outcome = await lockedMaintenanceCycle(options);
  } catch (error) {
    await recordMaintenanceOutcome(false);
    throw error;
  }
  // A skipped run (another one holds the lock) says nothing about health. Nor does a run that
  // only ran out of time: it neither adds to the failure streak nor ends it.
  if (outcome.result && outcome.result.problems.join() !== 'STOPPED_EARLY')
    await recordMaintenanceOutcome(outcome.result.status === 'SUCCESS');
  return outcome;
}

async function lockedMaintenanceCycle(
  options: { trigger?: string; deadlineMs?: number; leaseMs?: number },
) {
  const started = Date.now();
  const deadline = options.deadlineMs === undefined ? undefined : started + options.deadlineMs;
  const leaseMs = options.leaseMs ?? MAINTENANCE_DEFAULT_LEASE_MS;
  // The lock is renewed while the run is alive, so a killed run must not hold it past its lease.
  const lockMs = Math.min(300_000, leaseMs);
  const lock = await withDistributedLock('jobpilot:maintenance', lockMs, async () => {
    const history = db().maintenanceRun;
    const id = await claimMaintenanceRun(options.trigger ?? 'cli', leaseMs);
    if (!id) return null;
    const passed = () => deadline !== undefined && Date.now() >= deadline;
    try {
      let stoppedEarly = false;
      // Money first, so a slow sync or email step can never crowd it out. Each step is safe to
      // repeat, and a failure in one does not stop the others or the rest of the run.
      let billingFailed = false;
      const billingStep = async (work: () => Promise<number>) => {
        try {
          return await work();
        } catch (error) {
          billingFailed = true;
          logger.warn({ code: (error as { code?: string })?.code }, 'Billing maintenance step failed');
          return 0;
        }
      };
      let reservations = { released: 0 };
      let billingMaintenance = { scheduledTransitions: 0, settledReferrals: 0, expiredTrials: 0 };
      if (passed()) stoppedEarly = true;
      else {
        reservations = { released: await billingStep(() => releaseStaleReservations()) };
        billingMaintenance = {
          scheduledTransitions: await billingStep(() => processScheduledBillingTransitions(50)),
          settledReferrals: await billingStep(() => settleMaturedReferrals(50)),
          expiredTrials: await billingStep(() => expireDueTrialCredits(100)),
        };
      }
      // Report only, once a day, with its own slice of the budget. It handles its own errors so
      // maintenance carries on.
      const razorpayReconcile = passed()
        ? undefined
        : await runDailyRazorpayReconcile(
            deadline === undefined ? undefined : Math.min(deadline, Date.now() + RECONCILE_BUDGET_MS),
          );
      let syncResults: JobSyncSummaryDto[] = [];
      if (passed()) stoppedEarly = true;
      else if (!batchRunning) syncResults = await syncAll(true, deadline);
      let cleanup = { expiredCount: 0, prunedCount: 0 };
      let housekeeping: Awaited<ReturnType<typeof housekeep>> & {
        database?: Awaited<ReturnType<typeof checkStorage>>;
      } = { removed: 0, deleted: {}, logDays: 0, stoppedEarly: false };
      let indexed = 0;
      let indiaBackfill = { scanned: 0, updated: 0, done: true, nextCursor: null as string | null };
      if (passed()) stoppedEarly = true;
      else {
        // Measure first: near the storage limit every retention period below is halved.
        const database = await checkStorage(db()).catch(() => undefined);
        cleanup = await cleanupStaleJobs(new Date(), deadline);
        await cleanupOldAnalyticsEvents(new Date()).catch(() => 0);
        housekeeping = { ...(await housekeep(db(), deadline)), database };
        // Index listings that no page view has indexed yet, so search never waits for them.
        while (!passed() && (await backfillBatch()) === 200) indexed += 200;
        if (!passed()) {
          const prevRun = await history
            .findFirst({
              where: { id: { not: id }, status: { in: ['SUCCESS', 'PARTIAL'] } },
              orderBy: { startedAt: 'desc' },
              select: { summary: true },
            })
            .catch(() => null);
          const prevCursor =
            prevRun?.summary &&
            typeof prevRun.summary === 'object' &&
            'indiaBackfill' in prevRun.summary
              ? ((prevRun.summary as { indiaBackfill?: { nextCursor?: string | null } })
                  .indiaBackfill?.nextCursor ?? null)
              : null;
          indiaBackfill = await runIndiaFieldsBackfill({
            after: prevCursor,
            maxRows: 400,
            deadline,
          }).catch((err) => {
            logger.warn({ code: (err as { code?: string })?.code }, 'India fields backfill skipped');
            return { scanned: 0, updated: 0, done: false, nextCursor: prevCursor };
          });
          indexed += indiaBackfill.updated;
        }
      }
      let rematch = { processed: 0, failed: 0 };
      if (passed()) stoppedEarly = true;
      else rematch = await runScheduledUserMatching(new Date(), deadline);
      // Daily and weekly emails share one per-run allowance.
      const allowance = { remaining: env.DIGEST_MAX_EMAILS_PER_RUN };
      let digests: DigestSummary = { users: 0, emails: 0, notifications: 0, skipped: 0, failed: 0 };
      if (passed()) stoppedEarly = true;
      else digests = await runDigests({ deadline, allowance });
      let weeklyEmails: WeeklySummary = { users: 0, emails: 0, skipped: 0, failed: 0 };
      if (passed()) stoppedEarly = true;
      else weeklyEmails = await runWeeklyProgressEmails({ deadline, allowance });
      let storage = { removed: 0, failed: 0 };
      if (passed()) stoppedEarly = true;
      else {
        const drained = await drainStorage(db());
        storage = { removed: drained.removed, failed: drained.failed };
      }
      let freeLimits = { checked: 0, warned: 0, full: 0, errors: 0 };
      if (passed()) stoppedEarly = true;
      else freeLimits = await checkFreeLimitsAndAlert(db(), new Date(), deadline);
      if (passed()) stoppedEarly = true;
      const summary = {
        syncCount: syncResults.length,
        syncErrors: syncResults.filter((r) => r.errors.length > 0).length,
        cleanup,
        housekeeping,
        indexed,
        indiaBackfill,
        rematch,
        digests,
        weeklyEmails,
        storage,
        reservations,
        billingMaintenance,
        freeLimits,
        ...(razorpayReconcile ? { razorpayReconcile } : {}),
        stoppedEarly,
      };
      const problems = [
        stoppedEarly && 'STOPPED_EARLY',
        summary.syncErrors > 0 && 'SYNC_ERRORS',
        rematch.failed > 0 && 'MATCHING_FAILED',
        digests.failed > 0 && 'DIGEST_FAILED',
        weeklyEmails.failed > 0 && 'WEEKLY_FAILED',
        storage.failed > 0 && 'STORAGE_FAILED',
        billingFailed && 'BILLING_FAILED',
        razorpayReconcile && 'failed' in razorpayReconcile && 'RAZORPAY_RECONCILE_FAILED',
        freeLimits.errors > 0 && 'FREE_LIMIT_CHECK_FAILED',
      ].filter((p): p is string => typeof p === 'string');
      const status = problems.length ? 'PARTIAL' : 'SUCCESS';
      await history.update({
        where: { id },
        data: { finishedAt: new Date(), status, summary: { ...summary, problems } },
      });
      return { ...summary, problems, runId: id, status };
    } catch (error) {
      await history.update({ where: { id }, data: { finishedAt: new Date(), status: 'FAILED' } });
      throw error;
    }
  });
  if (lock.result === null) return { acquired: false as const, mode: lock.mode, result: undefined };
  return lock;
}

export function startScheduler(disabled = env.DISABLE_SCHEDULED_JOBS) {
  if (disabled || !env.ENABLE_JOB_SYNC_SCHEDULER || env.NODE_ENV === 'test') return () => {};
  const intervalMs = Math.max(60_000, Math.min(5 * 60_000, env.JOB_SYNC_INTERVAL_MINUTES * 60_000));
  const warmup = setTimeout(() => {
    void runMaintenanceCycle().catch(() => logger.warn('Scheduled maintenance cycle failed'));
  }, 15_000);
  warmup.unref();
  const timer = setInterval(() => {
    void runMaintenanceCycle().catch(() => logger.warn('Scheduled maintenance cycle failed'));
  }, intervalMs);
  timer.unref();
  return () => {
    clearTimeout(warmup);
    clearInterval(timer);
  };
}
