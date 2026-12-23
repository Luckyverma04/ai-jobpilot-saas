import { UsageMeterSchema, type PlanEntitlementsDto, type TrialCreditsSummaryDto, type UsageMeterDto } from '@jobpilot/shared';
import type { Prisma, UsageCredit } from '@prisma/client';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { initialize } from '../job-preferences/preferences.service.js';
import {
  findSubscriptionOrThrowSafe,
  findSubscriptionSafe,
  getConfiguredPlans,
  refresh,
  resolvePlanTier,
} from './ledger.js';
import type { BudgetPool } from '../ai/budget.js';
import { freshSnapshot } from './snapshot.js';
import { readActiveTrialSummarySafe } from './trialCredits.js';

export async function getUserEntitlementsAndPool(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<{
  entitlements: PlanEntitlementsDto;
  pool: BudgetPool;
  planCode: string;
  complimentary: boolean;
  status: string;
  currentPeriodEnd: Date;
}> {
  await initialize(tx, userId);
  const plan = await findSubscriptionOrThrowSafe(tx, userId);
  const catalog = await getConfiguredPlans(tx);
  assertOwnership(userId, plan);
  const resolved = resolvePlanTier(plan, catalog);
  const activePaid =
    ['ACTIVE', 'TRIALING'].includes(plan.status) &&
    (resolved.planCode === 'PRO' || resolved.planCode === 'SCALE');
  return {
    entitlements: resolved.effectiveEntitlements,
    pool: activePaid ? 'PREMIUM' : 'FREE',
    planCode: resolved.planCode,
    complimentary: plan.complimentary,
    status: plan.status,
    currentPeriodEnd: plan.currentPeriodEnd ?? new Date(),
  };
}

export async function getPoolForUser(userId: string, tx: Prisma.TransactionClient = db()): Promise<BudgetPool> {
  const plan = await findSubscriptionSafe(tx, userId);
  if (!plan) return 'FREE';
  assertOwnership(userId, plan);
  if (
    ['ACTIVE', 'TRIALING'].includes(plan.status) &&
    (plan.planCode === 'PRO' || plan.planCode === 'SCALE') &&
    (!plan.currentPeriodEnd || plan.currentPeriodEnd > new Date())
  ) {
    return 'PREMIUM';
  }
  return 'FREE';
}

export async function consumeQuickSearchQuota(userId: string) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const { entitlements, pool } = await getUserEntitlementsAndPool(tx, userId);
      const plan = await findSubscriptionOrThrowSafe(tx, userId);
      const rawCredit = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      const credit = await refresh(tx, userId, plan, rawCredit);
      if (credit.dailySearchesUsed >= entitlements.quickSearchesPerDay) {
        throw new AppError(
          429,
          'QUOTA_EXCEEDED',
          `Daily quick search limit reached (${credit.dailySearchesUsed}/${entitlements.quickSearchesPerDay}). Resets at ${credit.dailyResetAt.toISOString()} (${env.USAGE_RESET_TIMEZONE}). Upgrade your plan for higher daily allowances.`,
        );
      }
      const updated = await tx.usageCredit.update({
        where: { userId },
        data: { dailySearchesUsed: { increment: 1 } },
      });
      return {
        entitlements,
        pool,
        dailySearchesUsed: updated.dailySearchesUsed,
        dailyResetAt: updated.dailyResetAt,
      };
    },
    { timeout: 15000 },
  );
}

export async function consumeMatchRunQuota(
  userId: string,
  options?: { skipRunCount?: boolean; requireScheduled?: boolean },
) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const { entitlements, pool } = await getUserEntitlementsAndPool(tx, userId);
      if (options?.requireScheduled && !entitlements.scheduledMatching) {
        throw new AppError(
          403,
          'PLAN_LIMIT',
          'Scheduled matching requires a Pro or Scale plan.',
        );
      }
      const plan = await tx.subscription.findUniqueOrThrow({ where: { userId } });
      const rawCredit = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      const credit = await refresh(tx, userId, plan, rawCredit);
      if (!options?.skipRunCount) {
        if (credit.dailyMatchRunsUsed >= entitlements.matchRunsPerDay) {
          throw new AppError(
            429,
            'QUOTA_EXCEEDED',
            `Daily match run limit reached (${credit.dailyMatchRunsUsed}/${entitlements.matchRunsPerDay}). Resets at ${credit.dailyResetAt.toISOString()} (${env.USAGE_RESET_TIMEZONE}). Your existing matches remain available.`,
          );
        }
        await tx.usageCredit.update({
          where: { userId },
          data: { dailyMatchRunsUsed: { increment: 1 } },
        });
      }
      return {
        entitlements,
        pool,
        dailyMatchRunsUsed: credit.dailyMatchRunsUsed + (options?.skipRunCount ? 0 : 1),
        dailyResetAt: credit.dailyResetAt,
      };
    },
    { timeout: 15000 },
  );
}

export async function assertResumeStorageQuota(tx: Prisma.TransactionClient, userId: string) {
  const { entitlements } = await getUserEntitlementsAndPool(tx, userId);
  const currentResumes = await tx.resume.count({ where: { userId, deletedAt: null } });
  if (currentResumes >= entitlements.maxResumes) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      `Resume storage limit reached (${currentResumes}/${entitlements.maxResumes}). Delete an existing resume or upgrade your plan.`,
    );
  }
  return entitlements;
}

export async function assertSavedJobQuota(tx: Prisma.TransactionClient, userId: string, jobId: string) {
  const { entitlements } = await getUserEntitlementsAndPool(tx, userId);
  if (entitlements.maxSavedJobs === null) return entitlements;
  const alreadySaved = await tx.savedJob.findUnique({ where: { userId_jobId: { userId, jobId } } });
  if (alreadySaved) return entitlements;
  const currentSaved = await tx.savedJob.count({ where: { userId } });
  if (currentSaved >= entitlements.maxSavedJobs) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      `Saved jobs limit reached (${currentSaved}/${entitlements.maxSavedJobs}). Unsave a job or upgrade your plan.`,
    );
  }
  return entitlements;
}

type MeterParts = {
  entitlements: PlanEntitlementsDto;
  planCode: string;
  complimentary: boolean;
  status: string;
  currentPeriodEnd: Date;
  credit: UsageCredit;
  prefCap: number | undefined;
  resumesUsed: number;
  savedJobsUsed: number;
  trialCredits: TrialCreditsSummaryDto | null;
};

function meter(p: MeterParts): UsageMeterDto {
  const { entitlements, credit } = p;
  const prefCap = Math.max(1, p.prefCap ?? entitlements.maxDailyApplications);
  return UsageMeterSchema.parse({
    planCode: p.planCode,
    complimentary: p.complimentary,
    status: p.status,
    aiCreditsRemaining: Math.max(0, credit.aiCreditsRemaining),
    monthlyAllowance: Math.max(0, entitlements.monthlyAiCredits),
    monthlyUsed: Math.max(0, credit.monthlyUsed),
    bonusRemaining: Math.max(0, credit.bonusRemaining),
    dailySearchesUsed: Math.max(0, credit.dailySearchesUsed),
    maxSearchesPerDay: entitlements.quickSearchesPerDay,
    dailyMatchRunsUsed: Math.max(0, credit.dailyMatchRunsUsed),
    maxMatchRunsPerDay: entitlements.matchRunsPerDay,
    maxJobsPerMatchRun: entitlements.maxJobsPerMatchRun,
    resumesUsed: p.resumesUsed,
    maxResumes: entitlements.maxResumes,
    savedJobsUsed: p.savedJobsUsed,
    maxSavedJobs: entitlements.maxSavedJobs,
    dailyApplicationsUsed: Math.max(0, credit.dailyApplicationsUsed),
    maxApplicationsPerDay: Math.min(prefCap, entitlements.maxDailyApplications),
    advancedAnalytics: entitlements.advancedAnalytics,
    scheduledMatching: entitlements.scheduledMatching,
    dailyResetAt: credit.dailyResetAt.toISOString(),
    currentPeriodEnd: p.currentPeriodEnd.toISOString(),
    resetTimezone: env.USAGE_RESET_TIMEZONE,
    trialCredits: p.trialCredits,
  });
}

const usageCounts = (client: Prisma.TransactionClient, userId: string) =>
  Promise.all([
    client.resume.count({ where: { userId, deletedAt: null } }),
    client.savedJob.count({ where: { userId } }),
  ]);

export async function getUsageMeter(userId: string): Promise<UsageMeterDto> {
  // Most visits need no reset, so read everything at once without the lock.
  const [snapshot, [resumesUsed, savedJobsUsed]] = await Promise.all([
    freshSnapshot(userId),
    usageCounts(db(), userId),
  ]);
  const trialCredits = snapshot
    ? await readActiveTrialSummarySafe(db(), userId, snapshot.credit.bonusRemaining)
    : null;
  if (snapshot)
    return meter({
      entitlements: snapshot.tier.effectiveEntitlements,
      planCode: snapshot.tier.planCode,
      complimentary: snapshot.plan.complimentary,
      status: snapshot.plan.status,
      currentPeriodEnd: snapshot.plan.currentPeriodEnd ?? new Date(),
      credit: snapshot.credit,
      prefCap: snapshot.pref.maxApplicationsPerDay,
      resumesUsed,
      savedJobsUsed,
      trialCredits,
    });
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const { entitlements, planCode, complimentary, status, currentPeriodEnd } =
        await getUserEntitlementsAndPool(tx, userId);
      const plan = await findSubscriptionOrThrowSafe(tx, userId);
      const rawCredit = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      const credit = await refresh(tx, userId, plan, rawCredit);
      const pref = await tx.jobPreference.findUnique({
        where: { userId },
        select: { maxApplicationsPerDay: true },
      });
      const [resumes, saved] = await usageCounts(tx, userId);
      const activeTrial = await readActiveTrialSummarySafe(tx, userId, credit.bonusRemaining);
      return meter({
        entitlements,
        planCode,
        complimentary,
        status,
        currentPeriodEnd,
        credit,
        prefCap: pref?.maxApplicationsPerDay,
        resumesUsed: resumes,
        savedJobsUsed: saved,
        trialCredits: activeTrial,
      });
    },
    { timeout: 15000 },
  );
}
