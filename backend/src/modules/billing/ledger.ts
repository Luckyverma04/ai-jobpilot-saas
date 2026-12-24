import { randomUUID } from 'node:crypto';
import {
  BASE_PLAN_CATALOG,
  DEFAULT_PLAN_ENTITLEMENTS,
  PlanCode,
  PlanEntitlementsSchema,
  buildPlanFeatures,
  type PlanEntitlementsDto,
  type PlanTierDto,
} from '@jobpilot/shared';
import type { Prisma, Subscription, UsageCredit } from '@prisma/client';
import { env } from '../../config/env.js';
import { getPrismaClient } from '../../config/prisma.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { db, lock } from '../auth/session.js';
import {
  applyPriceRowsToTier,
  loadPlanPrices,
  parseBillingInterval,
  peekPlanPrices,
  type StoredPlanPriceRow,
} from './planPrices.js';
import {
  clampTrialToBonusInTx,
  consumeTrialPortionInTx,
  recordTrialHoldInTx,
  returnTrialHoldInTx,
  takeTrialHoldInTx,
  expireTrialGrantInTx,
  insertTrialGrantSafe,
  isMissingSchema,
  TRIAL_CREDITS_AMOUNT,
  TRIAL_CREDITS_DAYS,
} from './trialCredits.js';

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

export { DEFAULT_PLAN_ENTITLEMENTS };
export const plans: Record<PlanCode, PlanTierDto> = BASE_PLAN_CATALOG;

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
  prices?: StoredPlanPriceRow[],
): Promise<Record<PlanCode, PlanTierDto>> {
  const dbClient = client ?? getPrismaClient();
  // Sequential inside a transaction so SAVEPOINT / RELEASE SAVEPOINT never interleave on one connection.
  const allowances = await getConfiguredPlanAllowances(dbClient);
  // Inside a transaction, never wait for a second pooled connection (deadlock with a small pool).
  // Entitlement checks do not use prices; callers that quote a price load them first and pass them in.
  const inTransaction =
    !!dbClient && typeof (dbClient as { $transaction?: unknown }).$transaction !== 'function';
  const priceRows = prices ?? (inTransaction ? peekPlanPrices() : await loadPlanPrices());
  const build = (code: PlanCode) =>
    applyPriceRowsToTier(
      {
        ...plans[code],
        ...allowances[code],
        features: buildPlanFeatures(allowances[code]),
      },
      priceRows,
    );
  return {
    FREE: build(PlanCode.FREE),
    PRO: build(PlanCode.PRO),
    SCALE: build(PlanCode.SCALE),
  };
}

export const SUBSCRIPTION_CORE_SELECT = {
  id: true,
  userId: true,
  planCode: true,
  status: true,
  complimentary: true,
  dailyOverride: true,
  entitlementOverrides: true,
  grantedByAdminId: true,
  adminNote: true,
  provider: true,
  providerCustomerId: true,
  providerSubscriptionId: true,
  providerOrderId: true,
  providerPaymentId: true,
  currentPeriodEnd: true,
  createdAt: true,
  updatedAt: true,
} as const;

type SubscriptionExtras = {
  billingInterval: string;
  pendingPlanCode: string | null;
  pendingBillingInterval: string | null;
  pendingPlanEffectiveAt: Date | null;
  gracePeriodEndsAt: Date | null;
  dunningNotifiedAt: Date | null;
};

const DEFAULT_SUB_EXTRAS: SubscriptionExtras = {
  billingInterval: 'MONTHLY',
  pendingPlanCode: null,
  pendingBillingInterval: null,
  pendingPlanEffectiveAt: null,
  gracePeriodEndsAt: null,
  dunningNotifiedAt: null,
};

async function readSubscriptionExtrasSafe(tx: Tx, userId: string): Promise<SubscriptionExtras> {
  const hasRaw =
    '$queryRaw' in tx &&
    typeof (tx as { $queryRaw?: unknown }).$queryRaw === 'function' &&
    '$executeRawUnsafe' in tx &&
    typeof (tx as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === 'function';
  if (!hasRaw) return { ...DEFAULT_SUB_EXTRAS };
  await tx.$executeRawUnsafe('SAVEPOINT sp_sub_extras').catch(() => {});
  try {
    const rows = await tx.$queryRaw<SubscriptionExtras[]>`
      SELECT "billingInterval", "pendingPlanCode", "pendingBillingInterval",
             "pendingPlanEffectiveAt", "gracePeriodEndsAt", "dunningNotifiedAt"
      FROM "Subscription"
      WHERE "userId" = ${userId}::uuid
      LIMIT 1
    `;
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_sub_extras').catch(() => {});
    return rows[0] ?? { ...DEFAULT_SUB_EXTRAS };
  } catch {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_sub_extras').catch(() => {});
    return { ...DEFAULT_SUB_EXTRAS };
  }
}

export async function upsertSubscriptionSafe(tx: Tx, userId: string): Promise<Subscription> {
  // Prisma's create() writes every defaulted column (e.g. billingInterval), which fails while the
  // Phase 28 migration is still pending. Insert only the original columns, then read the core set.
  await tx.$executeRaw`
    INSERT INTO "Subscription" ("id", "userId", "createdAt", "updatedAt")
    VALUES (${randomUUID()}::uuid, ${userId}::uuid, NOW(), NOW())
    ON CONFLICT ("userId") DO NOTHING
  `;
  const core = await tx.subscription.findUniqueOrThrow({
    where: { userId },
    select: SUBSCRIPTION_CORE_SELECT,
  });
  const extras = await readSubscriptionExtrasSafe(tx, userId);
  return { ...core, ...extras };
}

export async function findSubscriptionSafe(tx: Tx, userId: string): Promise<Subscription | null> {
  const core = await tx.subscription.findUnique({
    where: { userId },
    select: SUBSCRIPTION_CORE_SELECT,
  });
  if (!core) return null;
  const extras = await readSubscriptionExtrasSafe(tx, userId);
  return { ...core, ...extras };
}

export async function findSubscriptionOrThrowSafe(tx: Tx, userId: string): Promise<Subscription> {
  const row = await findSubscriptionSafe(tx, userId);
  if (!row) throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found');
  return row;
}

export function resolvePlanTier(
  plan: Pick<Subscription, 'planCode' | 'status' | 'dailyOverride' | 'entitlementOverrides'> &
    Partial<Subscription>,
  catalog: Record<PlanCode, PlanTierDto> = plans,
): PlanTierDto & { effectiveEntitlements: PlanEntitlementsDto } {
  const inGrace =
    plan.status === 'PAST_DUE' &&
    Boolean(plan.gracePeriodEndsAt && plan.gracePeriodEndsAt.getTime() > Date.now());
  const activeStatus = ['ACTIVE', 'TRIALING'].includes(plan.status) || inGrace;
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

  const dueAt = plan.pendingPlanEffectiveAt ?? plan.currentPeriodEnd;
  if (plan.pendingPlanCode && dueAt && dueAt <= now) {
    const nextPlanCode =
      plan.pendingPlanCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : plan.pendingPlanCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    const nextInterval =
      nextPlanCode === PlanCode.FREE
        ? 'MONTHLY'
        : parseBillingInterval(plan.pendingBillingInterval);
    Object.assign(
      plan,
      await tx.subscription.update({
        where,
        data: {
          planCode: nextPlanCode,
          billingInterval: nextInterval,
          status: 'ACTIVE',
          pendingPlanCode: null,
          pendingBillingInterval: null,
          pendingPlanEffectiveAt: null,
          gracePeriodEndsAt: null,
          dailyOverride: null,
          ...(nextPlanCode === PlanCode.FREE
            ? { provider: null, providerSubscriptionId: null }
            : {}),
        },
      }),
    );
    await event(
      tx,
      userId,
      'PLAN_CHANGE',
      `Scheduled plan change applied: ${nextPlanCode}`,
      0,
      credit.aiCreditsRemaining,
    );
  } else if (
    plan.status === 'PAST_DUE' &&
    plan.gracePeriodEndsAt &&
    plan.gracePeriodEndsAt > now
  ) {
    // Dunning grace period keeps current paid entitlements active until gracePeriodEndsAt.
  } else if (
    plan.status === 'PAST_DUE' &&
    plan.gracePeriodEndsAt &&
    plan.gracePeriodEndsAt <= now &&
    plan.planCode !== 'FREE'
  ) {
    Object.assign(
      plan,
      await tx.subscription.update({
        where,
        data: {
          planCode: 'FREE',
          status: 'PAST_DUE',
          gracePeriodEndsAt: null,
          dailyOverride: null,
        },
        select: SUBSCRIPTION_CORE_SELECT,
      }),
    );
  } else if (
    plan.billingInterval === 'SPRINT' &&
    plan.planCode !== 'FREE' &&
    plan.currentPeriodEnd &&
    plan.currentPeriodEnd <= now
  ) {
    // Job Sprint is a one-time 30-day pass with no auto-renew; expire cleanly back to Free.
    Object.assign(
      plan,
      await tx.subscription.update({
        where,
        data: {
          planCode: 'FREE',
          billingInterval: 'MONTHLY',
          status: 'ACTIVE',
          provider: null,
          providerSubscriptionId: null,
          gracePeriodEndsAt: null,
          dailyOverride: null,
        },
        select: SUBSCRIPTION_CORE_SELECT,
      }),
    );
  } else if (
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
        select: SUBSCRIPTION_CORE_SELECT,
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
        select: SUBSCRIPTION_CORE_SELECT,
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
    await tx.subscription.update({
      where,
      data: { currentPeriodEnd: end },
      select: { id: true },
    });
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
  // With no bonus balance there is nothing a trial could remove; maintenance closes the grant.
  if (credit.bonusRemaining > 0 && (await expireTrialGrantInTx(tx, userId, now)) > 0) {
    credit = await tx.usageCredit.findUniqueOrThrow({ where });
  }
  return credit;
}

/**
 * True when refresh() would change something: a scheduled plan change, an
 * expired grace period or billing period, or a new usage day. Keep this in
 * step with refresh() above. Read-only screens use it to skip the locked path.
 */
export function refreshDue(
  plan: Pick<
    Subscription,
    'planCode' | 'status' | 'currentPeriodEnd' | 'pendingPlanCode' | 'pendingPlanEffectiveAt' | 'gracePeriodEndsAt'
  >,
  credit: Pick<UsageCredit, 'dailyResetAt'>,
  now = new Date(),
): boolean {
  const dueAt = plan.pendingPlanEffectiveAt ?? plan.currentPeriodEnd;
  if (plan.pendingPlanCode && dueAt && dueAt <= now) return true;
  if (
    plan.status === 'PAST_DUE' &&
    plan.gracePeriodEndsAt &&
    plan.gracePeriodEndsAt <= now &&
    plan.planCode !== 'FREE'
  )
    return true;
  // Also covers the paid and complimentary expiries, which need the period to have ended.
  if (!plan.currentPeriodEnd || plan.currentPeriodEnd <= now) return true;
  return credit.dailyResetAt <= now;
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
  if (fromBonus > 0) await consumeTrialPortionInTx(tx, userId, fromBonus);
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
      const fromTrial = await consumeTrialPortionInTx(tx, userId, fromBonus);
      await recordTrialHoldInTx(tx, userId, options.idempotencyKey, fromTrial);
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
    // The charge is final: the trial part stays spent.
    if (done.count === 1) await takeTrialHoldInTx(tx, userId, idempotencyKey);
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
  const bonusTaken = Math.min(row.bonusPortion, row.creditsCharged);
  const monthly = Math.min(row.creditsCharged - bonusTaken, usage.monthlyUsed);
  const held =
    bonusTaken > 0
      ? Math.min(await takeTrialHoldInTx(tx, userId, idempotencyKey), bonusTaken)
      : 0;
  // Trial credits whose trial has since expired are not refunded as permanent bonus.
  const bonus = bonusTaken - (await returnTrialHoldInTx(tx, userId, held));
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

/** Idempotently grants bonus AI credits inside the user's locked billing transaction. */
export async function grantBonusCredits(
  tx: Tx,
  userId: string,
  amount: number,
  kind: string,
  description: string,
  externalEventId: string,
): Promise<boolean> {
  if (amount <= 0) return false;
  const seen = await tx.billingEvent.findUnique({
    where: { externalEventId },
    select: { id: true, userId: true },
  });
  if (seen) {
    assertOwnership(userId, seen);
    return false;
  }
  const usage = await tx.usageCredit.findUnique({ where: { userId } });
  if (!usage) return false;
  const updated = await tx.usageCredit.update({
    where: { userId },
    data: {
      bonusRemaining: { increment: amount },
      aiCreditsRemaining: { increment: amount },
    },
  });
  await event(tx, userId, kind, description, amount, updated.aiCreditsRemaining, externalEventId);
  return true;
}

/** Idempotently claws back previously granted bonus credits without going negative. */
export async function clawbackBonusCredits(
  tx: Tx,
  userId: string,
  amount: number,
  kind: string,
  description: string,
  externalEventId: string,
): Promise<boolean> {
  if (amount <= 0) return false;
  const seen = await tx.billingEvent.findUnique({
    where: { externalEventId },
    select: { id: true, userId: true },
  });
  if (seen) {
    assertOwnership(userId, seen);
    return false;
  }
  const usage = await tx.usageCredit.findUnique({ where: { userId } });
  if (!usage) return false;
  const clawBonus = Math.min(amount, usage.bonusRemaining);
  const clawTotal = Math.min(amount, usage.aiCreditsRemaining);
  const updated = await tx.usageCredit.update({
    where: { userId },
    data: {
      bonusRemaining: Math.max(0, usage.bonusRemaining - clawBonus),
      aiCreditsRemaining: Math.max(0, usage.aiCreditsRemaining - clawTotal),
    },
  });
  await clampTrialToBonusInTx(tx, userId);
  await event(
    tx,
    userId,
    kind,
    description,
    -clawTotal,
    updated.aiCreditsRemaining,
    externalEventId,
  );
  return true;
}

/**
 * Grants the one-time 15-credit welcome trial on email verification for eligible new accounts.
 * Safe when the TrialCreditGrant table has not been migrated yet.
 */
export async function grantTrialCreditsIfEligible(userId: string): Promise<boolean> {
  // Thrown to roll back the grant row when its credits were already recorded.
  const alreadyRecorded = new Error('trial credits already recorded');
  const granting = db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const now = new Date();
      const status = await insertTrialGrantSafe(tx, userId, now);
      if (status !== 'GRANTED') return false;

      const plan = await upsertSubscriptionSafe(tx, userId);
      const resetAt = tomorrow(now);
      const rawCredit = await tx.usageCredit.upsert({
        where: { userId },
        create: { userId, dailyResetAt: resetAt },
        update: {},
      });
      const current = await refresh(tx, userId, plan, rawCredit);
      const externalEventId = `trial-grant:${userId}`;
      const seen = await tx.billingEvent.findUnique({
        where: { externalEventId },
        select: { id: true, userId: true },
      });
      if (seen) {
        assertOwnership(userId, seen);
        throw alreadyRecorded;
      }
      const updated = await tx.usageCredit.update({
        where: { userId },
        data: {
          bonusRemaining: current.bonusRemaining + TRIAL_CREDITS_AMOUNT,
          aiCreditsRemaining: current.aiCreditsRemaining + TRIAL_CREDITS_AMOUNT,
        },
      });
      assertOwnership(userId, updated);
      await event(
        tx,
        userId,
        'TRIAL_GRANT',
        `${TRIAL_CREDITS_AMOUNT} welcome trial credits (valid ${TRIAL_CREDITS_DAYS} days)`,
        TRIAL_CREDITS_AMOUNT,
        updated.aiCreditsRemaining,
        externalEventId,
      );
      return true;
    },
    { timeout: 15000 },
  );
  return granting.catch((error) => {
    if (error === alreadyRecorded) return false;
    throw error;
  });
}

/** Expires overdue trial credit grants in batches without touching purchased or paid credits. */
export async function expireDueTrialCredits(limit = 100): Promise<number> {
  const now = new Date();
  let rows: Array<{ userId: string }> = [];
  try {
    // Deleted accounts can never be locked: leave them out so they cannot fill every batch.
    rows = await db().$queryRaw<Array<{ userId: string }>>`
      SELECT g."userId"
      FROM "TrialCreditGrant" g
      JOIN "User" u ON u."id" = g."userId" AND u."deletedAt" IS NULL
      WHERE g."expiredAt" IS NULL
        AND g."expiresAt" <= ${now}
      ORDER BY g."expiresAt" ASC
      LIMIT ${limit}
    `;
  } catch (error) {
    if (isMissingSchema(error)) return 0;
    throw error;
  }
  let expiredUsers = 0;
  for (const row of rows) {
    try {
      await db().$transaction(
        async (tx) => {
          await lock(tx, row.userId, true);
          await expireTrialGrantInTx(tx, row.userId, now);
        },
        { timeout: 15000 },
      );
      expiredUsers++;
    } catch {
      /* Suspended/erased accounts or concurrent locks are retried on the next maintenance run. */
    }
  }
  return expiredUsers;
}
