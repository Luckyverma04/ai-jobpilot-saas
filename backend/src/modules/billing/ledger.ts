import { randomUUID } from 'node:crypto';
import {
  PlanCode,
  PlanEntitlementsSchema,
  type PlanEntitlementsDto,
  type PlanTierDto,
} from '@jobpilot/shared';
import type { Prisma, Subscription, UsageCredit } from '@prisma/client';
import { env } from '../../config/env.js';
import { getPrismaClient } from '../../config/prisma.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { db, lock } from '../auth/session.js';

export type Tx = Prisma.TransactionClient;

export const AI_CREDIT_COSTS = {
  BASIC_JOB_DISCOVERY: 0,
  DETERMINISTIC_MATCHING: 0,
  BASIC_RESUME_EXTRACTION: 0,
  AI_RESUME_TAILOR: 1,
  AI_BULLET_REWRITE: 1,
  AI_RESUME_ANALYSIS: 2,
  AI_MATCH_REVIEW_BATCH: 1,
  AI_CAREER_COACH: 1,
  AI_COVER_LETTER: 1,
  AI_APPLICATION_PACKAGE: 2,
  AI_INTERVIEW_QUESTION_BATCH: 1,
  AI_INTERVIEW_PROJECT_GUIDE: 1,
  AI_INTERVIEW_MOCK_SESSION: 1,
  AI_INTERVIEW_ANSWER_EVAL: 1,
  AI_CAREER_AGENT: 1,
} as const;

export const DEFAULT_PLAN_ENTITLEMENTS: Record<PlanCode, PlanEntitlementsDto> = {
  FREE: {
    quickSearchesPerDay: 3,
    matchRunsPerDay: 3,
    maxJobsPerMatchRun: 30,
    maxResumes: 1,
    monthlyAiCredits: 3,
    maxSavedJobs: 20,
    advancedAnalytics: false,
    scheduledMatching: false,
    maxDailyApplications: 10,
  },
  PRO: {
    quickSearchesPerDay: 20,
    matchRunsPerDay: 15,
    maxJobsPerMatchRun: 200,
    maxResumes: 5,
    monthlyAiCredits: 100,
    maxSavedJobs: 200,
    advancedAnalytics: true,
    scheduledMatching: true,
    maxDailyApplications: 30,
  },
  SCALE: {
    quickSearchesPerDay: 50,
    matchRunsPerDay: 30,
    maxJobsPerMatchRun: 500,
    maxResumes: 15,
    monthlyAiCredits: 300,
    maxSavedJobs: null,
    advancedAnalytics: true,
    scheduledMatching: true,
    maxDailyApplications: 75,
  },
};

export const plans: Record<PlanCode, PlanTierDto> = {
  FREE: {
    planCode: PlanCode.FREE,
    name: 'Free',
    tagline: 'Start your search',
    monthlyPriceUsd: 0,
    draftMonthlyPriceInr: 0,
    pricingStatus: 'DRAFT_INACTIVE',
    ...DEFAULT_PLAN_ENTITLEMENTS.FREE,
    features: [
      'Job browsing & plan-based match runs',
      '3 quick searches & 3 match runs per day (up to 30 jobs)',
      '1 resume & up to 20 saved jobs',
    ],
  },
  PRO: {
    planCode: PlanCode.PRO,
    name: 'Pro',
    tagline: 'For an active job search',
    monthlyPriceUsd: 19,
    draftMonthlyPriceInr: 199,
    pricingStatus: 'DRAFT_INACTIVE',
    ...DEFAULT_PLAN_ENTITLEMENTS.PRO,
    features: [
      '20 quick searches & 15 match runs per day (up to 200 jobs)',
      '5 resumes, 200 saved jobs & scheduled matching',
      'Advanced analytics & 100 monthly AI credits',
    ],
  },
  SCALE: {
    planCode: PlanCode.SCALE,
    name: 'Scale',
    tagline: 'For higher volume searches',
    monthlyPriceUsd: 49,
    draftMonthlyPriceInr: 499,
    pricingStatus: 'DRAFT_INACTIVE',
    ...DEFAULT_PLAN_ENTITLEMENTS.SCALE,
    features: [
      '50 quick searches & 30 match runs per day (up to 500 jobs)',
      '15 resumes, unlimited saved jobs & scheduled matching',
      'Advanced analytics & 300 monthly AI credits',
    ],
  },
};

async function readPlanAllowancesSafe(
  dbClient: Prisma.TransactionClient | NonNullable<ReturnType<typeof getPrismaClient>>,
): Promise<unknown> {
  const isTx = typeof (dbClient as { $transaction?: unknown }).$transaction !== 'function';
  const hasRawExec =
    '$executeRawUnsafe' in dbClient &&
    typeof (dbClient as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === 'function';
  const useSavepoint = isTx && hasRawExec;
  if (useSavepoint) {
    await (dbClient as Prisma.TransactionClient).$executeRawUnsafe('SAVEPOINT sp_plan_allowances');
  }
  try {
    const row = await dbClient.aiGlobalSettings.findUnique({
      where: { id: 'default' },
      select: { planAllowances: true },
    });
    if (useSavepoint) {
      await (dbClient as Prisma.TransactionClient)
        .$executeRawUnsafe('RELEASE SAVEPOINT sp_plan_allowances')
        .catch(() => {});
    }
    return row?.planAllowances;
  } catch (err) {
    if (useSavepoint) {
      // Roll back the failed subtransaction so callers inside db().$transaction do not hit 25P02.
      await (dbClient as Prisma.TransactionClient)
        .$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_plan_allowances')
        .catch(() => {});
    }
    throw err;
  }
}

export async function getConfiguredPlanAllowances(
  client?: Prisma.TransactionClient | ReturnType<typeof getPrismaClient>,
): Promise<Record<PlanCode, PlanEntitlementsDto>> {
  const dbClient = client ?? getPrismaClient();
  if (!dbClient) return { ...DEFAULT_PLAN_ENTITLEMENTS };
  try {
    const raw = await readPlanAllowancesSafe(dbClient);
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_PLAN_ENTITLEMENTS };
    const record = raw as Record<string, unknown>;
    const merge = (code: PlanCode): PlanEntitlementsDto => {
      const candidate = { ...DEFAULT_PLAN_ENTITLEMENTS[code], ...(record[code] as object | undefined) };
      const parsed = PlanEntitlementsSchema.safeParse(candidate);
      return parsed.success ? parsed.data : DEFAULT_PLAN_ENTITLEMENTS[code];
    };
    return {
      FREE: merge(PlanCode.FREE),
      PRO: merge(PlanCode.PRO),
      SCALE: merge(PlanCode.SCALE),
    };
  } catch {
    return { ...DEFAULT_PLAN_ENTITLEMENTS };
  }
}

export async function getConfiguredPlans(
  client?: Prisma.TransactionClient | ReturnType<typeof getPrismaClient>,
): Promise<Record<PlanCode, PlanTierDto>> {
  const allowances = await getConfiguredPlanAllowances(client);
  return {
    FREE: { ...plans.FREE, ...allowances.FREE },
    PRO: { ...plans.PRO, ...allowances.PRO },
    SCALE: { ...plans.SCALE, ...allowances.SCALE },
  };
}

export function resolvePlanTier(
  plan: Subscription,
  catalog: Record<PlanCode, PlanTierDto> = plans,
): PlanTierDto & { effectiveEntitlements: PlanEntitlementsDto } {
  const activeStatus = ['ACTIVE', 'TRIALING'].includes(plan.status);
  const base = activeStatus
    ? (Object.values(catalog).find((p) => p.planCode === plan.planCode) ?? catalog.FREE)
    : catalog.FREE;

  const overrideParsed =
    plan.entitlementOverrides && typeof plan.entitlementOverrides === 'object'
      ? PlanEntitlementsSchema.partial().safeParse(plan.entitlementOverrides)
      : null;
  const overrides = overrideParsed?.success ? overrideParsed.data : {};

  const effectiveEntitlements: PlanEntitlementsDto = {
    quickSearchesPerDay: overrides.quickSearchesPerDay ?? base.quickSearchesPerDay ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].quickSearchesPerDay,
    matchRunsPerDay: overrides.matchRunsPerDay ?? base.matchRunsPerDay ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].matchRunsPerDay,
    maxJobsPerMatchRun: overrides.maxJobsPerMatchRun ?? base.maxJobsPerMatchRun ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].maxJobsPerMatchRun,
    maxResumes: overrides.maxResumes ?? base.maxResumes ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].maxResumes,
    monthlyAiCredits: overrides.monthlyAiCredits ?? base.monthlyAiCredits,
    maxSavedJobs:
      overrides.maxSavedJobs !== undefined
        ? overrides.maxSavedJobs
        : (base.maxSavedJobs ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].maxSavedJobs),
    advancedAnalytics: overrides.advancedAnalytics ?? base.advancedAnalytics ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].advancedAnalytics,
    scheduledMatching: overrides.scheduledMatching ?? base.scheduledMatching ?? DEFAULT_PLAN_ENTITLEMENTS[base.planCode].scheduledMatching,
    maxDailyApplications: plan.dailyOverride ?? overrides.maxDailyApplications ?? base.maxDailyApplications,
  };

  return {
    ...base,
    ...effectiveEntitlements,
    effectiveEntitlements,
  };
}

export function tier(plan: Subscription) {
  return resolvePlanTier(plan, plans);
}

export function tomorrow(now = new Date(), tz = env.USAGE_RESET_TIMEZONE): Date {
  if (tz.toUpperCase() === 'UTC') {
    const d = new Date(now);
    d.setUTCHours(24, 0, 0, 0);
    return d;
  }
  try {
    // Compute next local midnight in documented timezone
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const localUtcMs = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    const offsetMs = localUtcMs - now.getTime();
    const nextLocalMidnight = Date.UTC(get('year'), get('month') - 1, get('day') + 1, 0, 0, 0);
    return new Date(nextLocalMidnight - offsetMs);
  } catch {
    const d = new Date(now);
    d.setUTCHours(24, 0, 0, 0);
    return d;
  }
}

export async function event(
  tx: Tx,
  userId: string,
  kind: string,
  description: string,
  delta: number,
  balance: number,
  externalEventId?: string,
) {
  const row = await tx.billingEvent.create({
    data: { userId, kind, description, delta, balance, externalEventId },
  });
  assertOwnership(userId, row);
}

// Caller holds the account row lock. Preserve existing balances when first adopting the ledger.
export async function refresh(tx: Tx, userId: string, plan: Subscription, credit: UsageCredit, configured?:Record<PlanCode, PlanTierDto>) {
  assertOwnership(userId, plan);
  assertOwnership(userId, credit);
  const where = { userId };
  const now = new Date();
  const catalog = configured ?? await getConfiguredPlans(tx);

  // Paid access is renewed by a captured payment, never by a calendar reset.
  if (
    plan.provider &&
    !plan.complimentary &&
    plan.planCode !== 'FREE' &&
    plan.currentPeriodEnd &&
    plan.currentPeriodEnd <= now
  ) {
    Object.assign(
      plan,
      await tx.subscription.update({
        where,
        data: { planCode: 'FREE', status: 'PAST_DUE', dailyOverride: null },
      }),
    );
  } else if (
    plan.complimentary &&
    plan.planCode !== 'FREE' &&
    plan.currentPeriodEnd &&
    plan.currentPeriodEnd <= now
  ) {
    // Complimentary premium grants with an explicit expiry revert to FREE upon expiry.
    Object.assign(
      plan,
      await tx.subscription.update({
        where,
        data: {
          planCode: 'FREE',
          status: 'ACTIVE',
          complimentary: false,
          dailyOverride: null,
        },
      }),
    );
  }

  const allowance = resolvePlanTier(plan, catalog).monthlyAiCredits;
  if (!plan.currentPeriodEnd || plan.currentPeriodEnd <= now) {
    const first = !plan.currentPeriodEnd;
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const before = credit.aiCreditsRemaining;
    const monthlyUsed = first ? Math.max(0, allowance - before) : 0;
    const bonusRemaining = first ? Math.max(0, before - allowance) : credit.bonusRemaining;
    const balance = Math.max(0, allowance - monthlyUsed) + bonusRemaining;
    await tx.subscription.update({ where, data: { currentPeriodEnd: end } });
    credit = await tx.usageCredit.update({
      where,
      data: {
        aiCreditsRemaining: balance,
        monthlyUsed,
        bonusRemaining,
        monthlyResetAt: end,
      },
    });
    await event(
      tx,
      userId,
      first ? 'OPENING' : 'RENEWAL',
      first ? 'Opening balance' : 'Monthly allowance refreshed',
      first ? 0 : balance - before,
      balance,
    );
  }

  if (credit.dailyResetAt <= now) {
    const nextReset = tomorrow(now);
    credit = await tx.usageCredit.update({
      where,
      data: {
        dailyApplicationsUsed: 0,
        dailySearchesUsed: 0,
        dailyMatchRunsUsed: 0,
        dailyResetAt: nextReset,
      },
    });
    await event(
      tx,
      userId,
      'DAILY_RESET',
      `New ${env.USAGE_RESET_TIMEZONE} day`,
      0,
      credit.aiCreditsRemaining,
    );
  }
  return credit;
}

export async function debit(
  tx: Tx,
  userId: string,
  amount: number,
  description: string,
  options?: {
    idempotencyKey?: string;
    operation?: string;
    vendor?: string;
    model?: string;
  },
): Promise<boolean> {
  if (!Number.isSafeInteger(amount) || amount < 1)
    throw new AppError(400, 'INVALID_DEBIT', 'Invalid credit amount');
  const where = { userId };

  if (options?.idempotencyKey) {
    const existing = await tx.aiOperationLedger.findUnique({
      where: {
        userId_idempotencyKey: { userId, idempotencyKey: options.idempotencyKey },
      },
    });
    if (existing) {
      assertOwnership(userId, existing);
      return true;
    }
  }

  const plan = await tx.subscription.findUnique({ where });
  const current = await tx.usageCredit.findUnique({ where });
  assertOwnership(userId, plan);
  assertOwnership(userId, current);
  const credit = await refresh(tx, userId, plan, current);
  if (credit.aiCreditsRemaining < amount) return false;
  const fromBonus = Math.max(0, amount - (credit.aiCreditsRemaining - credit.bonusRemaining));
  const updated = await tx.usageCredit.update({
    where,
    data: {
      aiCreditsRemaining: { decrement: amount },
      monthlyUsed: { increment: amount - fromBonus },
      bonusRemaining: { decrement: fromBonus },
    },
  });
  assertOwnership(userId, updated);
  await event(tx, userId, 'AI_USAGE', description, -amount, updated.aiCreditsRemaining);

  if (options?.idempotencyKey) {
    await tx.aiOperationLedger.create({
      data: {
        id: randomUUID(),
        userId,
        idempotencyKey: options.idempotencyKey,
        operation: options.operation ?? 'AI_USAGE',
        creditsCharged: amount,
        vendor: options.vendor ?? 'unknown',
        model: options.model ?? 'unknown',
      },
    });
  }
  return true;
}

export const RESERVATION_STALE_MS = 15 * 60 * 1000;

export type Reservation = { reserved: boolean; existing?: boolean };

/**
 * Reserve credits BEFORE a paid provider call. The user row lock serialises concurrent
 * reservations, so a balance can never be spent twice. Callers must later settle or release.
 * `existing: true` means the key was already reserved/charged: the caller does not own it
 * and must not settle or release it.
 */
export async function reserveCredits(
  userId: string,
  amount: number,
  options: { idempotencyKey: string; operation: string; description: string },
): Promise<Reservation> {
  if (!Number.isSafeInteger(amount) || amount < 1)
    throw new AppError(400, 'INVALID_DEBIT', 'Invalid credit amount');
  const where = { userId };
  const key = { userId_idempotencyKey: { userId, idempotencyKey: options.idempotencyKey } };
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const existing = await tx.aiOperationLedger.findUnique({ where: key });
      if (existing) {
        assertOwnership(userId, existing);
        if (existing.status !== 'RELEASED') return { reserved: true, existing: true };
      }
      const plan = await tx.subscription.findUnique({ where });
      const current = await tx.usageCredit.findUnique({ where });
      assertOwnership(userId, plan);
      assertOwnership(userId, current);
      const credit = await refresh(tx, userId, plan, current);
      if (credit.aiCreditsRemaining < amount) return { reserved: false };
      const fromBonus = Math.max(0, amount - (credit.aiCreditsRemaining - credit.bonusRemaining));
      const updated = await tx.usageCredit.update({
        where,
        data: {
          aiCreditsRemaining: { decrement: amount },
          monthlyUsed: { increment: amount - fromBonus },
          bonusRemaining: { decrement: fromBonus },
        },
      });
      assertOwnership(userId, updated);
      await event(tx, userId, 'AI_USAGE', options.description, -amount, updated.aiCreditsRemaining);
      const now = new Date();
      const data = {
        operation: options.operation,
        creditsCharged: amount,
        vendor: 'unknown',
        model: 'unknown',
        status: 'RESERVED',
        reservedAt: now,
        settledAt: null,
        bonusPortion: fromBonus,
      };
      if (existing)
        // A previously released key is safely re-reserved under the same user lock.
        await tx.aiOperationLedger.update({ where: key, data });
      else
        await tx.aiOperationLedger.create({
          data: { id: randomUUID(), userId, idempotencyKey: options.idempotencyKey, ...data },
        });
      return { reserved: true, existing: false };
    },
    { timeout: 15000 },
  );
}

/** RESERVED -> CHARGED. No balance change; no-op for any other state. */
export async function settleCredits(
  userId: string,
  idempotencyKey: string,
  meta: { vendor?: string | null; model?: string | null } = {},
): Promise<boolean> {
  return db().$transaction(async (tx) => {
    await lock(tx, userId, true);
    const done = await tx.aiOperationLedger.updateMany({
      where: { userId, idempotencyKey, status: 'RESERVED' },
      data: {
        status: 'CHARGED',
        settledAt: new Date(),
        ...(meta.vendor ? { vendor: meta.vendor } : {}),
        ...(meta.model ? { model: meta.model } : {}),
      },
    });
    return done.count === 1;
  });
}

async function releaseIn(tx: Tx, userId: string, idempotencyKey: string): Promise<boolean> {
  const row = await tx.aiOperationLedger.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
  });
  if (!row || row.status !== 'RESERVED') return false;
  assertOwnership(userId, row);
  const where = { userId };
  const usage = await tx.usageCredit.findUnique({ where });
  assertOwnership(userId, usage);
  // Refund exactly what was taken. If the monthly period rolled over since the reservation
  // the expired monthly portion is not restored (monthlyUsed was already reset to 0).
  const bonus = Math.min(row.bonusPortion, row.creditsCharged);
  const monthly = Math.min(row.creditsCharged - bonus, usage.monthlyUsed);
  const refund = bonus + monthly;
  const updated = await tx.usageCredit.update({
    where,
    data: {
      aiCreditsRemaining: { increment: refund },
      monthlyUsed: { decrement: monthly },
      bonusRemaining: { increment: bonus },
    },
  });
  assertOwnership(userId, updated);
  await tx.aiOperationLedger.update({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    data: { status: 'RELEASED', settledAt: new Date() },
  });
  await event(
    tx,
    userId,
    'AI_REFUND',
    'AI credit released · ' + row.operation,
    refund,
    updated.aiCreditsRemaining,
  );
  return true;
}

/** RESERVED -> RELEASED with an exact refund. No-op for any other state. */
export async function releaseCredits(userId: string, idempotencyKey: string): Promise<boolean> {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId, true);
      return releaseIn(tx, userId, idempotencyKey);
    },
    { timeout: 15000 },
  );
}

/** Releases reservations whose provider call never settled (crashed or timed-out requests). */
export async function releaseStaleReservations(
  olderThanMs = RESERVATION_STALE_MS,
  limit = 100,
): Promise<number> {
  const rows = await db().aiOperationLedger.findMany({
    where: { status: 'RESERVED', reservedAt: { lt: new Date(Date.now() - olderThanMs) } },
    select: { userId: true, idempotencyKey: true },
    orderBy: { reservedAt: 'asc' },
    take: limit,
  });
  let released = 0;
  for (const row of rows) {
    try {
      if (await releaseCredits(row.userId, row.idempotencyKey)) released++;
    } catch {
      /* Suspended or deleted accounts are skipped; the next cycle retries. */
    }
  }
  return released;
}
