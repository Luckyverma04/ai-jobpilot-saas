import type { JobPreference, Subscription, UsageCredit } from '@prisma/client';
import type { PlanCode, PlanEntitlementsDto, PlanTierDto } from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { logger } from '../../config/logger.js';
import { getConfiguredPlans, refreshDue, resolvePlanTier } from './ledger.js';
import { trialExpiryDueSafe } from './trialCredits.js';

export type BillingSnapshot = {
  plan: Subscription;
  credit: UsageCredit;
  pref: JobPreference;
  catalog: Record<PlanCode, PlanTierDto>;
  tier: PlanTierDto & { effectiveEntitlements: PlanEntitlementsDto };
};

/**
 * Reads a user's plan, credits and preferences in one parallel round trip,
 * without the user lock. It returns null whenever the locked path still has
 * work to do (a missing row, a reset that is due, a daily cap above the plan),
 * so callers fall back to it and nothing is ever skipped. Only for reads:
 * requireSession has already checked that the user is active.
 */
export async function freshSnapshot(userId: string, now = new Date()): Promise<BillingSnapshot | null> {
  const client = db();
  try {
    const where = { userId };
    const [plan, credit, pref, catalog] = await Promise.all([
      client.subscription.findUnique({ where }),
      client.usageCredit.findUnique({ where }),
      client.jobPreference.findUnique({ where }),
      getConfiguredPlans(client),
    ]);
    if (!plan || !credit || !pref) return null;
    if (plan.userId !== userId || credit.userId !== userId || pref.userId !== userId) return null;
    if (refreshDue(plan, credit, now)) return null;
    // Only an account with a bonus balance can have trial credits to expire.
    if (credit.bonusRemaining > 0 && (await trialExpiryDueSafe(client, userId, now))) return null;
    const tier = resolvePlanTier(plan, catalog);
    if (pref.maxApplicationsPerDay > tier.maxDailyApplications) return null;
    return { plan, credit, pref, catalog, tier };
  } catch (error) {
    // Any surprise (for example a column the database lacks) takes the locked path instead.
    logger.warn({ err: error, userId }, 'Fast billing read failed; using the locked path');
    return null;
  }
}

/** The same answer getUserEntitlementsAndPool() gives, from a fresh snapshot. */
export function entitlementsOf({ plan, tier }: BillingSnapshot) {
  const activePaid =
    ['ACTIVE', 'TRIALING'].includes(plan.status) &&
    (tier.planCode === 'PRO' || tier.planCode === 'SCALE');
  return {
    entitlements: tier.effectiveEntitlements,
    pool: activePaid ? ('PREMIUM' as const) : ('FREE' as const),
    planCode: tier.planCode as string,
    complimentary: plan.complimentary,
    status: plan.status as string,
    currentPeriodEnd: plan.currentPeriodEnd ?? new Date(),
  };
}
