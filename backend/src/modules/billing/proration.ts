import { randomUUID } from 'node:crypto';
import {
  PLAN_RANK,
  PlanCode,
  getPlanBasePaise,
  type BillingIntervalDto,
  type OverLimitWarningDto,
  type PlanEntitlementsDto,
  type PlanTierDto,
  type ProrationPreviewDto,
} from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

const DAY_MS = 86_400_000;

export function periodDaysForInterval(interval: BillingIntervalDto): number {
  if (interval === 'YEARLY') return 365;
  if (interval === 'QUARTERLY') return 90;
  return 30;
}

const INTERVAL_RANK: Record<BillingIntervalDto, number> = {
  SPRINT: 0,
  MONTHLY: 1,
  QUARTERLY: 2,
  YEARLY: 3,
};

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
  priceCatalog?: Record<PlanCode, PlanTierDto>;
  currentPaidPaiseOverride?: number | null;
  currentGracePeriodEndsAt?: Date | null;
  currentComplimentary?: boolean;
}): ProrationPreviewDto {
  const now = params.now ?? new Date();
  const taxRateBps = params.taxRateBps ?? env.GST_RATE_BPS;
  const currentRank = PLAN_RANK[params.currentPlanCode];
  const targetRank = PLAN_RANK[params.targetPlanCode];

  const totalPeriodDays = periodDaysForInterval(params.currentInterval);
  const catalogCurrentBase = getPlanBasePaise(
    params.currentPlanCode,
    params.currentInterval,
    params.priceCatalog?.[params.currentPlanCode],
  );
  const currentBasePaise =
    params.currentPaidPaiseOverride !== undefined && params.currentPaidPaiseOverride !== null
      ? params.currentPaidPaiseOverride
      : catalogCurrentBase;
  const targetBasePaise = getPlanBasePaise(
    params.targetPlanCode,
    params.targetInterval,
    params.priceCatalog?.[params.targetPlanCode],
  );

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

  // Job Sprint is a one-time pass: buyable without a running plan, or to extend a running Sprint.
  // It is never a scheduled change, and never replaces a plan that is still running or renewing.
  if (params.targetInterval === 'SPRINT') {
    if (params.targetPlanCode !== PlanCode.PRO) {
      throw new AppError(400, 'INVALID_PRICE_SLOT', 'Job Sprint is only available on Pro.');
    }
    const running =
      params.currentPlanCode !== PlanCode.FREE &&
      (activePaid || (params.currentGracePeriodEndsAt?.getTime() ?? 0) > now.getTime());
    const onSprint =
      params.currentPlanCode === PlanCode.PRO &&
      params.currentInterval === 'SPRINT' &&
      !params.currentComplimentary;
    if (running && !onSprint) {
      throw new AppError(
        409,
        'SPRINT_NOT_AVAILABLE',
        'Job Sprint is for accounts without an active plan. Your current plan already includes these allowances.',
      );
    }
    if (!running) {
      const { taxPaise } = extractGstFromInclusiveTotal(targetBasePaise, taxRateBps);
      return {
        currentPlanCode: params.currentPlanCode,
        targetPlanCode: params.targetPlanCode,
        currentInterval: params.currentInterval,
        targetInterval: params.targetInterval,
        direction: 'UPGRADE',
        immediate: true,
        remainingDays: periodDaysForInterval('SPRINT'),
        totalPeriodDays: periodDaysForInterval('SPRINT'),
        unusedCreditPaise: 0,
        targetBasePaise,
        proratedChargePaise: targetBasePaise,
        taxRateBps,
        taxPaise,
        totalDuePaise: targetBasePaise,
        effectiveAt: now.toISOString(),
      };
    }
  }

  // Buying a second Job Sprint extends from the current active end date at full Sprint price.
  if (
    activePaid &&
    params.currentPlanCode === PlanCode.PRO &&
    params.currentInterval === 'SPRINT' &&
    params.targetPlanCode === PlanCode.PRO &&
    params.targetInterval === 'SPRINT'
  ) {
    const { taxPaise } = extractGstFromInclusiveTotal(targetBasePaise, taxRateBps);
    return {
      currentPlanCode: params.currentPlanCode,
      targetPlanCode: params.targetPlanCode,
      currentInterval: params.currentInterval,
      targetInterval: params.targetInterval,
      direction: 'EXTEND',
      immediate: true,
      remainingDays: periodDaysForInterval('SPRINT'),
      totalPeriodDays: periodDaysForInterval('SPRINT'),
      unusedCreditPaise: 0,
      targetBasePaise,
      proratedChargePaise: targetBasePaise,
      taxRateBps,
      taxPaise,
      totalDuePaise: targetBasePaise,
      effectiveAt: params.currentPeriodEnd!.toISOString(),
    };
  }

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

  // Lower tier or shorter interval (e.g. yearly -> quarterly/monthly) schedules for period end with 0 refund.
  const isLowerTier = targetRank < currentRank;
  const isShorterIntervalSameTier =
    targetRank === currentRank &&
    INTERVAL_RANK[params.targetInterval] < INTERVAL_RANK[params.currentInterval];

  if (isLowerTier || isShorterIntervalSameTier) {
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
    // Shorter -> longer interval (e.g. Sprint -> Monthly, Monthly -> Quarterly/Yearly): start new term minus unused credit.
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
