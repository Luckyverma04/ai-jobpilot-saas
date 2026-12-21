import { randomUUID } from 'node:crypto';
import {
  PLAN_RANK,
  PlanCode,
  getPlanBasePaise,
  type BillingIntervalDto,
  type OverLimitWarningDto,
  type PlanEntitlementsDto,
  type ProrationPreviewDto,
} from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';

const DAY_MS = 86_400_000;

export function periodDaysForInterval(interval: BillingIntervalDto): number {
  return interval === 'YEARLY' ? 365 : 30;
}

export function extractGstFromInclusiveTotal(
  totalPaise: number,
  taxRateBps = env.GST_RATE_BPS,
): { subtotalPaise: number; taxPaise: number } {
  const safeTotal = Math.max(0, Math.trunc(totalPaise));
  if (safeTotal === 0 || taxRateBps <= 0) {
    return { subtotalPaise: safeTotal, taxPaise: 0 };
  }
  const taxPaise = Math.round((safeTotal * taxRateBps) / (10000 + taxRateBps));
  return {
    subtotalPaise: safeTotal - taxPaise,
    taxPaise,
  };
}

export function calculateProration(params: {
  currentPlanCode: PlanCode;
  targetPlanCode: PlanCode;
  currentInterval: BillingIntervalDto;
  targetInterval: BillingIntervalDto;
  currentPeriodEnd: Date | null;
  now?: Date;
  taxRateBps?: number;
}): ProrationPreviewDto {
  const now = params.now ?? new Date();
  const taxRateBps = params.taxRateBps ?? env.GST_RATE_BPS;
  const currentRank = PLAN_RANK[params.currentPlanCode];
  const targetRank = PLAN_RANK[params.targetPlanCode];

  const totalPeriodDays = periodDaysForInterval(params.currentInterval);
  const currentBasePaise = getPlanBasePaise(params.currentPlanCode, params.currentInterval);
  const targetBasePaise = getPlanBasePaise(params.targetPlanCode, params.targetInterval);

  const activePaid =
    params.currentPlanCode !== PlanCode.FREE &&
    params.currentPeriodEnd !== null &&
    params.currentPeriodEnd.getTime() > now.getTime();

  const remainingMs = activePaid
    ? Math.max(0, params.currentPeriodEnd!.getTime() - now.getTime())
    : 0;
  const remainingDays = activePaid
    ? Math.min(totalPeriodDays, Math.max(1, Math.ceil(remainingMs / DAY_MS)))
    : 0;

  if (
    params.currentPlanCode === params.targetPlanCode &&
    params.currentInterval === params.targetInterval
  ) {
    return {
      currentPlanCode: params.currentPlanCode,
      targetPlanCode: params.targetPlanCode,
      currentInterval: params.currentInterval,
      targetInterval: params.targetInterval,
      direction: 'SAME',
      immediate: false,
      remainingDays,
      totalPeriodDays,
      unusedCreditPaise: 0,
      targetBasePaise,
      proratedChargePaise: 0,
      taxRateBps,
      taxPaise: 0,
      totalDuePaise: 0,
      effectiveAt: now.toISOString(),
    };
  }

  // Lower tier or yearly -> monthly downgrade schedules for period end with 0 refund.
  const isLowerTier = targetRank < currentRank;
  const isYearlyToMonthlySameTier =
    targetRank === currentRank &&
    params.currentInterval === 'YEARLY' &&
    params.targetInterval === 'MONTHLY';

  if (isLowerTier || isYearlyToMonthlySameTier) {
    const effective =
      params.currentPeriodEnd && params.currentPeriodEnd.getTime() > now.getTime()
        ? params.currentPeriodEnd
        : now;
    return {
      currentPlanCode: params.currentPlanCode,
      targetPlanCode: params.targetPlanCode,
      currentInterval: params.currentInterval,
      targetInterval: params.targetInterval,
      direction: 'DOWNGRADE',
      immediate: false,
      remainingDays,
      totalPeriodDays,
      unusedCreditPaise: 0,
      targetBasePaise,
      proratedChargePaise: 0,
      taxRateBps,
      taxPaise: 0,
      totalDuePaise: 0,
      effectiveAt: effective.toISOString(),
    };
  }

  // Upgrading from FREE starts a fresh period at full plan price.
  if (!activePaid || params.currentPlanCode === PlanCode.FREE) {
    const { taxPaise } = extractGstFromInclusiveTotal(targetBasePaise, taxRateBps);
    return {
      currentPlanCode: params.currentPlanCode,
      targetPlanCode: params.targetPlanCode,
      currentInterval: params.currentInterval,
      targetInterval: params.targetInterval,
      direction: 'UPGRADE',
      immediate: true,
      remainingDays: periodDaysForInterval(params.targetInterval),
      totalPeriodDays: periodDaysForInterval(params.targetInterval),
      unusedCreditPaise: 0,
      targetBasePaise,
      proratedChargePaise: targetBasePaise,
      taxRateBps,
      taxPaise,
      totalDuePaise: targetBasePaise,
      effectiveAt: now.toISOString(),
    };
  }

  // Active paid upgrade within the same billing interval: prorate difference for remaining days.
  const unusedCreditPaise = Math.floor((currentBasePaise * remainingDays) / totalPeriodDays);
  let proratedChargePaise: number;
  let direction: ProrationPreviewDto['direction'] = 'UPGRADE';

  if (params.currentInterval === params.targetInterval) {
    const targetRemainingPaise = Math.floor((targetBasePaise * remainingDays) / totalPeriodDays);
    proratedChargePaise = Math.max(0, targetRemainingPaise - unusedCreditPaise);
  } else {
    // MONTHLY -> YEARLY (same or higher tier): start new annual term minus unused credit.
    direction = targetRank === currentRank ? 'INTERVAL_CHANGE' : 'UPGRADE';
    proratedChargePaise = Math.max(0, targetBasePaise - unusedCreditPaise);
  }

  const { taxPaise } = extractGstFromInclusiveTotal(proratedChargePaise, taxRateBps);
  return {
    currentPlanCode: params.currentPlanCode,
    targetPlanCode: params.targetPlanCode,
    currentInterval: params.currentInterval,
    targetInterval: params.targetInterval,
    direction,
    immediate: true,
    remainingDays,
    totalPeriodDays,
    unusedCreditPaise,
    targetBasePaise,
    proratedChargePaise,
    taxRateBps,
    taxPaise,
    totalDuePaise: proratedChargePaise,
    effectiveAt: now.toISOString(),
  };
}

export async function getOverLimitWarnings(
  tx: Prisma.TransactionClient,
  userId: string,
  entitlements: PlanEntitlementsDto,
): Promise<OverLimitWarningDto[]> {
  const [resumesUsed, savedJobsUsed] = await Promise.all([
    tx.resume.count({ where: { userId, deletedAt: null } }),
    tx.savedJob.count({ where: { userId } }),
  ]);

  const warnings: OverLimitWarningDto[] = [];
  if (resumesUsed > entitlements.maxResumes) {
    warnings.push({
      resource: 'RESUMES',
      current: resumesUsed,
      limit: entitlements.maxResumes,
      message: `You have ${resumesUsed} resumes saved, which is above your current plan limit of ${entitlements.maxResumes}. Existing resumes are preserved; remove extra resumes or upgrade before adding new ones.`,
    });
  }
  if (entitlements.maxSavedJobs !== null && savedJobsUsed > entitlements.maxSavedJobs) {
    warnings.push({
      resource: 'SAVED_JOBS',
      current: savedJobsUsed,
      limit: entitlements.maxSavedJobs,
      message: `You have ${savedJobsUsed} saved jobs, which is above your current plan limit of ${entitlements.maxSavedJobs}. Existing saved jobs are preserved; unsave jobs or upgrade before saving more.`,
    });
  }
  return warnings;
}

export function syntheticPaymentOrderId(prefix: string): string {
  return `${prefix}:${randomUUID()}`;
}
