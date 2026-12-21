import { BillingOverviewSchema, type GrantCreditsDto, type PlanCode } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { serial } from '../applications/applications.service.js';
import { initialize } from '../job-preferences/preferences.service.js';
import {
  AI_CREDIT_COSTS,
  event,
  getConfiguredPlans,
  resolvePlanTier,
  tomorrow,
} from './ledger.js';
import { db } from '../auth/session.js';
import { cancelStripeAtPeriodEnd, stripeCancelable } from './stripe.js';
import { livePaymentsEnabled, razorpayConfigured, stripeConfigured } from './payments.js';

type Action =
  | { kind: 'PLAN'; planCode: PlanCode }
  | { kind: 'GRANT'; grant: GrantCreditsDto }
  | { kind: 'QUOTA_RESET' };

export async function billing(userId: string, action?: Action) {
  const sandbox = env.NODE_ENV !== 'production' && env.ENABLE_BILLING_SANDBOX;
  if (action && !sandbox)
    throw new AppError(403, 'SANDBOX_DISABLED', 'Billing changes require the development sandbox.');
  return serial(userId, async (tx) => {
    const where = { userId };
    let pref = await initialize(tx, userId);
    let plan = await tx.subscription.findUniqueOrThrow({ where });
    let usage = await tx.usageCredit.findUniqueOrThrow({ where });
    const catalog = await getConfiguredPlans(tx);
    assertOwnership(userId, plan);
    assertOwnership(userId, pref);
    assertOwnership(userId, usage);
    const before = usage.aiCreditsRemaining;
    if (action?.kind === 'PLAN' && plan.planCode !== action.planCode) {
      const target = catalog[action.planCode];
      const currentTier = resolvePlanTier(plan, catalog);
      const limit =
        pref.maxApplicationsPerDay === currentTier.maxDailyApplications
          ? target.maxDailyApplications
          : Math.min(pref.maxApplicationsPerDay, target.maxDailyApplications);
      const balance =
        Math.max(0, target.monthlyAiCredits - usage.monthlyUsed) + usage.bonusRemaining;
      const previous = plan.planCode;
      plan = await tx.subscription.update({
        where,
        data: {
          planCode: action.planCode,
          status: 'ACTIVE',
          complimentary: false,
          provider: null,
          providerSubscriptionId: null,
          providerCustomerId: null,
          providerPaymentId: null,
          providerOrderId: null,
          dailyOverride: null,
        },
      });
      pref = await tx.jobPreference.update({ where, data: { maxApplicationsPerDay: limit } });
      usage = await tx.usageCredit.update({ where, data: { aiCreditsRemaining: balance } });
      await event(
        tx,
        userId,
        action.kind,
        'Sandbox plan change · ' + previous + ' → ' + action.planCode,
        balance - before,
        balance,
      );
    } else if (action?.kind === 'GRANT') {
      const { amount, reason } = action.grant;
      if (before + amount > 1000000)
        throw new AppError(409, 'CREDIT_LIMIT', 'Sandbox balance limit reached.');
      usage = await tx.usageCredit.update({
        where,
        data: { aiCreditsRemaining: { increment: amount }, bonusRemaining: { increment: amount } },
      });
      await event(
        tx,
        userId,
        action.kind,
        'Sandbox grant' + (reason ? ' · ' + reason : ''),
        amount,
        usage.aiCreditsRemaining,
      );
    } else if (action?.kind === 'QUOTA_RESET') {
      if (await tx.application.count({ where: { userId, status: 'IN_PROGRESS' } }))
        throw new AppError(409, 'RUN_ACTIVE', 'Wait for the browser run to finish.');
      usage = await tx.usageCredit.update({
        where,
        data: {
          dailyApplicationsUsed: 0,
          dailySearchesUsed: 0,
          dailyMatchRunsUsed: 0,
          dailyResetAt: tomorrow(),
        },
      });
      await event(tx, userId, action.kind, 'Sandbox daily usage reset', 0, before);
    }

    const [recent, resumesUsed, savedJobsUsed] = await Promise.all([
      tx.billingEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 25,
      }),
      tx.resume.count({ where: { userId, deletedAt: null } }),
      tx.savedJob.count({ where: { userId } }),
    ]);

    const resolvedTier = resolvePlanTier(plan, catalog);
    const entitlements = resolvedTier.effectiveEntitlements;
    const {
      monthlyUsed,
      bonusRemaining,
      aiCreditsRemaining,
      dailyApplicationsUsed,
      dailySearchesUsed,
      dailyMatchRunsUsed,
      dailyResetAt,
    } = usage;

    return BillingOverviewSchema.parse({
      sandbox,
      providers: {
        razorpayEnabled: razorpayConfigured(),
        stripeEnabled: stripeConfigured(),
        livePaymentsEnabled: livePaymentsEnabled(),
        modeLabel: livePaymentsEnabled() ? 'LIVE' : 'TEST_SANDBOX',
      },
      subscription: {
        planCode: plan.planCode,
        complimentary: plan.complimentary,
        provider: plan.provider,
        status: plan.status,
        currentPeriodEnd: plan.currentPeriodEnd?.toISOString(),
        adminNote: plan.adminNote ?? null,
      },
      usage: {
        monthlyUsed,
        bonusRemaining,
        aiCreditsRemaining,
        monthlyAllowance: entitlements.monthlyAiCredits,
        dailyApplicationsUsed,
        dailyResetAt: dailyResetAt.toISOString(),
        maxApplicationsPerDay: Math.min(
          pref.maxApplicationsPerDay,
          entitlements.maxDailyApplications,
        ),
        dailySearchesUsed,
        maxSearchesPerDay: entitlements.quickSearchesPerDay,
        dailyMatchRunsUsed,
        maxMatchRunsPerDay: entitlements.matchRunsPerDay,
        maxJobsPerMatchRun: entitlements.maxJobsPerMatchRun,
        resumesUsed,
        maxResumes: entitlements.maxResumes,
        savedJobsUsed,
        maxSavedJobs: entitlements.maxSavedJobs,
        advancedAnalytics: entitlements.advancedAnalytics,
        scheduledMatching: entitlements.scheduledMatching,
        resetTimezone: env.USAGE_RESET_TIMEZONE,
        creditCosts: AI_CREDIT_COSTS,
      },
      availablePlans: Object.values(catalog),
      recentCreditEvents: recent.map((row) => {
        assertOwnership(userId, row);
        const { userId: owner, createdAt, externalEventId, ...data } = row;
        return {
          ...data,
          description:
            data.kind === 'ADMIN_ACCESS'
              ? 'Account access updated by an administrator'
              : data.description,
          createdAt: createdAt.toISOString(),
        };
      }),
    });
  });
}

const noCancelable = () =>
  new AppError(
    409,
    'NO_CANCELABLE_SUBSCRIPTION',
    'There is no active recurring subscription to cancel.',
  );

/**
 * Ends renewal of the caller's own recurring Stripe subscription at period end.
 * Access and credits are untouched; the customer.subscription.deleted webhook downgrades later.
 */
export async function cancelSubscription(userId: string) {
  const current = await db().subscription.findUnique({ where: { userId } });
  if (current) assertOwnership(userId, current);
  if (!stripeCancelable(current)) throw noCancelable();
  const subscriptionId = current.providerSubscriptionId;
  const stripe = await cancelStripeAtPeriodEnd(subscriptionId);
  return serial(userId, async (tx) => {
    const latest = await tx.subscription.findUnique({ where: { userId } });
    if (latest) assertOwnership(userId, latest);
    if (!stripeCancelable(latest) || latest.providerSubscriptionId !== subscriptionId)
      throw new AppError(409, 'SUBSCRIPTION_CHANGED', 'Your subscription changed. Please review it and retry.');
    const externalEventId = 'stripe:cancel-requested:' + subscriptionId;
    const seen = await tx.billingEvent.findUnique({
      where: { externalEventId },
      select: { id: true, userId: true },
    });
    if (seen) assertOwnership(userId, seen);
    else {
      const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      assertOwnership(userId, usage);
      await event(
        tx,
        userId,
        'CANCEL_REQUESTED',
        'Subscription set to cancel at period end',
        0,
        usage.aiCreditsRemaining,
        externalEventId,
      );
    }
    const end = stripe.currentPeriodEnd ?? latest.currentPeriodEnd;
    return { cancelAtPeriodEnd: true as const, currentPeriodEnd: end ? end.toISOString() : null };
  });
}
