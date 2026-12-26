import {
  BillingOverviewSchema,
  DEFAULT_CREDIT_PACKS,
  PlanCode,
  type BillingIntervalDto,
  type GrantCreditsDto,
  type PlanTierDto,
} from '@jobpilot/shared';
import type { JobPreference, Prisma, Subscription, UsageCredit } from '@prisma/client';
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
import { freshSnapshot } from './snapshot.js';
import { readActiveTrialSummarySafe } from './trialCredits.js';
import { cancelStripeAtPeriodEnd, stripeCancelable } from './stripe.js';
import { cancelRazorpaySubscriptionAtPeriodEnd } from './refunds.js';
import { livePaymentsEnabled, razorpayConfigured, stripeConfigured } from './payments.js';
import {
  calculateProration,
  getOverLimitWarnings,
  periodDaysForInterval,
  syntheticPaymentOrderId,
} from './proration.js';
import { createInvoiceForPayment } from './invoices.js';
import { loadPlanPrices, parseBillingInterval } from './planPrices.js';

type Action =
  | {
      kind: 'PLAN';
      planCode: PlanCode;
      billingInterval?: BillingIntervalDto;
      schedule?: boolean;
    }
  | { kind: 'GRANT'; grant: GrantCreditsDto }
  | { kind: 'QUOTA_RESET' };

/** The interval kept when a change names none. Job Sprint exists only on Pro. */
const carriedInterval = (target: PlanCode, current: BillingIntervalDto): BillingIntervalDto =>
  current === 'SPRINT' && target !== PlanCode.PRO ? 'MONTHLY' : current;

export async function billing(userId: string, action?: Action) {
  const sandbox = env.NODE_ENV !== 'production' && env.ENABLE_BILLING_SANDBOX;
  if (action && action.kind !== 'PLAN' && !sandbox)
    throw new AppError(403, 'SANDBOX_DISABLED', 'Billing changes require the development sandbox.');
  if (!action) {
    // Viewing the page needs the lock only when a reset or plan change is due.
    const snapshot = await freshSnapshot(userId);
    if (snapshot)
      return overview(
        db(),
        userId,
        sandbox,
        snapshot.plan,
        snapshot.credit,
        snapshot.pref,
        snapshot.catalog,
      );
  }
  const prices = await loadPlanPrices();
  return serial(userId, async (tx) => {
    const where = { userId };
    let pref = await initialize(tx, userId);
    let plan = await tx.subscription.findUniqueOrThrow({ where });
    let usage = await tx.usageCredit.findUniqueOrThrow({ where });
    const catalog = await getConfiguredPlans(tx, prices);
    assertOwnership(userId, plan);
    assertOwnership(userId, pref);
    assertOwnership(userId, usage);
    const before = usage.aiCreditsRemaining;

    if (action?.kind === 'PLAN') {
      const currentCode =
        plan.planCode === PlanCode.SCALE
          ? PlanCode.SCALE
          : plan.planCode === PlanCode.PRO
            ? PlanCode.PRO
            : PlanCode.FREE;
      const currentInterval = parseBillingInterval(plan.billingInterval);
      const targetInterval =
        action.planCode === PlanCode.FREE
          ? ('MONTHLY' as BillingIntervalDto)
          : action.billingInterval
            ? parseBillingInterval(action.billingInterval)
            : carriedInterval(action.planCode, currentInterval);

      const quote = calculateProration({
        currentPlanCode: currentCode,
        targetPlanCode: action.planCode,
        currentInterval,
        targetInterval,
        currentPeriodEnd: plan.currentPeriodEnd,
        currentGracePeriodEndsAt: plan.gracePeriodEndsAt,
        currentComplimentary: plan.complimentary,
        priceCatalog: catalog,
      });
      const shouldScheduleDowngrade =
        quote.direction === 'DOWNGRADE' &&
        (action.schedule === true || plan.provider !== null);

      if (!shouldScheduleDowngrade && !sandbox) {
        throw new AppError(
          403,
          'SANDBOX_DISABLED',
          'Billing changes require the development sandbox.',
        );
      }

      if (shouldScheduleDowngrade) {
        const effectiveAt = plan.currentPeriodEnd ?? tomorrow();
        plan = await tx.subscription.update({
          where,
          data: {
            pendingPlanCode: action.planCode,
            pendingBillingInterval: targetInterval,
            pendingPlanEffectiveAt: effectiveAt,
          },
        });
        await event(
          tx,
          userId,
          'PLAN_CHANGE_SCHEDULED',
          `Scheduled downgrade · ${currentCode} → ${action.planCode} on ${effectiveAt.toISOString().slice(0, 10)}`,
          0,
          before,
        );
      } else if (
        currentCode !== action.planCode ||
        currentInterval !== targetInterval ||
        quote.direction === 'EXTEND'
      ) {
        const target = catalog[action.planCode];
        const currentTier = resolvePlanTier(plan, catalog);
        const limit =
          pref.maxApplicationsPerDay === currentTier.maxDailyApplications
            ? target.maxDailyApplications
            : Math.min(pref.maxApplicationsPerDay, target.maxDailyApplications);
        const balance =
          Math.max(0, target.monthlyAiCredits - usage.monthlyUsed) + usage.bonusRemaining;
        const previous = plan.planCode;
        const now = new Date();
        const isSprintExtension =
          quote.direction === 'EXTEND' &&
          plan.currentPeriodEnd &&
          plan.currentPeriodEnd > now;
        const needsNewPeriodEnd =
          isSprintExtension ||
          currentCode === PlanCode.FREE ||
          currentInterval !== targetInterval ||
          !plan.currentPeriodEnd ||
          plan.currentPeriodEnd <= now;
        const baseAnchor = isSprintExtension && plan.currentPeriodEnd ? plan.currentPeriodEnd : now;
        const nextPeriodEnd =
          action.planCode === PlanCode.FREE
            ? plan.currentPeriodEnd
            : needsNewPeriodEnd
              ? new Date(baseAnchor.getTime() + periodDaysForInterval(targetInterval) * 86_400_000)
              : plan.currentPeriodEnd;

        plan = await tx.subscription.update({
          where,
          data: {
            planCode: action.planCode,
            billingInterval: action.planCode === PlanCode.FREE ? 'MONTHLY' : targetInterval,
            pendingPlanCode: null,
            pendingBillingInterval: null,
            pendingPlanEffectiveAt: null,
            gracePeriodEndsAt: null,
            status: 'ACTIVE',
            complimentary: false,
            provider: null,
            providerSubscriptionId: null,
            providerCustomerId: null,
            providerPaymentId: null,
            providerOrderId: null,
            dailyOverride: null,
            ...(nextPeriodEnd ? { currentPeriodEnd: nextPeriodEnd } : {}),
          },
        });
        pref = await tx.jobPreference.update({ where, data: { maxApplicationsPerDay: limit } });
        usage = await tx.usageCredit.update({ where, data: { aiCreditsRemaining: balance } });
        await event(
          tx,
          userId,
          action.kind,
          quote.direction === 'EXTEND'
            ? `Sandbox Job Sprint extended (+${periodDaysForInterval('SPRINT')} days)`
            : 'Sandbox plan change · ' + previous + ' → ' + action.planCode,
          balance - before,
          balance,
        );
        if (quote.immediate && quote.proratedChargePaise > 0) {
          const periodStart = baseAnchor;
          const periodEnd =
            nextPeriodEnd ??
            new Date(baseAnchor.getTime() + periodDaysForInterval(targetInterval) * 86_400_000);
          await createInvoiceForPayment(tx, {
            userId,
            kind:
              quote.direction === 'UPGRADE' && previous !== PlanCode.FREE && quote.unusedCreditPaise > 0
                ? 'UPGRADE_PRORATION'
                : 'SUBSCRIPTION',
            planCode: action.planCode,
            billingInterval: targetInterval,
            totalPaise: quote.proratedChargePaise,
            prorationCreditPaise: quote.unusedCreditPaise,
            provider: 'SANDBOX',
            providerOrderId: syntheticPaymentOrderId('sbx_ord'),
            providerPaymentId: syntheticPaymentOrderId('sbx_pay'),
            periodStart,
            periodEnd,
            description:
              targetInterval === 'SPRINT'
                ? 'AI JobPilot Job Sprint (30-day pass, sandbox)'
                : previous !== PlanCode.FREE && quote.unusedCreditPaise > 0
                  ? `Plan upgrade · ${previous} → ${action.planCode} (prorated)`
                  : `AI JobPilot ${action.planCode} plan (sandbox)`,
          });
        }
      }
    } else if (action?.kind === 'GRANT') {
      const pack = action.grant.packCode ? DEFAULT_CREDIT_PACKS[action.grant.packCode] : null;
      const amount = pack ? pack.credits : (action.grant.amount ?? 0);
      const reason = pack ? pack.label : action.grant.reason;
      if (amount <= 0) throw new AppError(400, 'INVALID_GRANT', 'Credit grant amount must be positive.');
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

    return overview(tx, userId, sandbox, plan, usage, pref, catalog);
  });
}

/** Builds the billing page from rows that are already up to date. */
async function overview(
  tx: Prisma.TransactionClient,
  userId: string,
  sandbox: boolean,
  plan: Subscription,
  usage: UsageCredit,
  pref: JobPreference,
  catalog: Record<PlanCode, PlanTierDto>,
) {
  const where = { userId };
  const [recent, resumesUsed, savedJobsUsed] = await Promise.all([
    tx.billingEvent.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
    }),
    tx.resume.count({ where: { userId, deletedAt: null } }),
    tx.savedJob.count({ where: { userId } }),
  ]);
  const trialCredits = await readActiveTrialSummarySafe(tx, userId, usage.bonusRemaining);

  const resolvedTier = resolvePlanTier(plan, catalog);
  const entitlements = resolvedTier.effectiveEntitlements;
  const overLimitWarnings = await getOverLimitWarnings(tx, userId, entitlements);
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
      billingInterval: parseBillingInterval(plan.billingInterval),
      pendingPlanCode: (plan.pendingPlanCode as PlanCode | null) ?? null,
      pendingBillingInterval: plan.pendingBillingInterval
        ? parseBillingInterval(plan.pendingBillingInterval)
        : null,
      pendingPlanEffectiveAt: plan.pendingPlanEffectiveAt?.toISOString() ?? null,
      gracePeriodEndsAt: plan.gracePeriodEndsAt?.toISOString() ?? null,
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
      trialCredits,
    },
    availablePlans: Object.values(catalog),
    creditPacks: Object.values(DEFAULT_CREDIT_PACKS),
    recentCreditEvents: recent.map((row) => {
      assertOwnership(userId, row);
      const { userId: _owner, createdAt, externalEventId: _event, ...data } = row;
      return {
        ...data,
        description:
          data.kind === 'ADMIN_ACCESS'
            ? 'Account access updated by an administrator'
            : data.description,
        createdAt: createdAt.toISOString(),
      };
    }),
    overLimitWarnings,
  });
}

export async function getProrationPreview(
  userId: string,
  targetPlanCode: PlanCode,
  targetInterval?: BillingIntervalDto,
) {
  const prices = await loadPlanPrices();
  return serial(userId, async (tx) => {
    const pref = await initialize(tx, userId);
    assertOwnership(userId, pref);
    const plan = await tx.subscription.findUniqueOrThrow({ where: { userId } });
    assertOwnership(userId, plan);
    const catalog = await getConfiguredPlans(tx, prices);
    const currentCode =
      plan.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : plan.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    const currentInterval = parseBillingInterval(plan.billingInterval);
    const resolvedTargetInterval = (
      targetPlanCode === PlanCode.FREE
        ? 'MONTHLY'
        : targetInterval
          ? parseBillingInterval(targetInterval)
          : carriedInterval(targetPlanCode, currentInterval)
    ) as BillingIntervalDto;
    return calculateProration({
      currentPlanCode: currentCode,
      targetPlanCode,
      currentInterval,
      targetInterval: resolvedTargetInterval,
      currentPeriodEnd: plan.currentPeriodEnd,
      currentGracePeriodEndsAt: plan.gracePeriodEndsAt,
      currentComplimentary: plan.complimentary,
      priceCatalog: catalog,
    });
  });
}

export async function cancelScheduledPlanChange(userId: string) {
  await serial(userId, async (tx) => {
    const sub = await tx.subscription.findUnique({ where: { userId } });
    if (sub && parseBillingInterval(sub.billingInterval) === 'SPRINT' && !sub.pendingPlanCode) {
      throw new AppError(
        409,
        'NO_CANCELABLE_SUBSCRIPTION',
        'Job Sprint passes expire automatically after 30 days and have no scheduled cancellation to undo.',
      );
    }
    if (!sub || !sub.pendingPlanCode) {
      throw new AppError(404, 'NO_SCHEDULED_CHANGE', 'No scheduled plan change to cancel.');
    }
    assertOwnership(userId, sub);
    await tx.subscription.update({
      where: { userId },
      data: {
        pendingPlanCode: null,
        pendingBillingInterval: null,
        pendingPlanEffectiveAt: null,
      },
    });
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
    await event(
      tx,
      userId,
      'PLAN_CHANGE_CANCELLED',
      `Cancelled scheduled change to ${sub.pendingPlanCode}`,
      0,
      usage.aiCreditsRemaining,
    );
  });
  return billing(userId);
}

export async function processScheduledBillingTransitions(limit = 50): Promise<number> {
  const now = new Date();
  const due = await db().subscription.findMany({
    where: {
      OR: [
        { pendingPlanCode: { not: null }, pendingPlanEffectiveAt: { lte: now } },
        { status: 'PAST_DUE', gracePeriodEndsAt: { lte: now } },
      ],
    },
    select: { userId: true },
    take: limit,
  });
  let processed = 0;
  for (const row of due) {
    try {
      await billing(row.userId);
      processed++;
    } catch {
      /* Suspended/erased accounts are skipped. */
    }
  }
  return processed;
}

const noCancelable = () =>
  new AppError(
    409,
    'NO_CANCELABLE_SUBSCRIPTION',
    'There is no active recurring subscription to cancel.',
  );

function razorpayCancelable(sub: Subscription | null | undefined): sub is Subscription {
  return (
    !!sub &&
    sub.provider === 'RAZORPAY' &&
    !sub.complimentary &&
    ['ACTIVE', 'PAST_DUE'].includes(sub.status) &&
    sub.planCode !== PlanCode.FREE &&
    parseBillingInterval(sub.billingInterval) !== 'SPRINT'
  );
}

/**
 * Ends renewal of the caller's own paid subscription at period end (Stripe recurring,
 * Razorpay recurring with cancel_at_cycle_end, or Razorpay order-based renewal stop).
 * Job Sprint passes expire automatically and have nothing to cancel.
 */
export async function cancelSubscription(userId: string) {
  const current = await db().subscription.findUnique({ where: { userId } });
  if (current) assertOwnership(userId, current);

  if (
    current &&
    current.planCode !== PlanCode.FREE &&
    !current.complimentary &&
    parseBillingInterval(current.billingInterval) === 'SPRINT'
  ) {
    throw new AppError(
      409,
      'NO_CANCELABLE_SUBSCRIPTION',
      'Job Sprint passes expire automatically after 30 days and do not auto-renew.',
    );
  }

  if (stripeCancelable(current)) {
    const subscriptionId = current.providerSubscriptionId;
    const stripe = await cancelStripeAtPeriodEnd(subscriptionId);
    return serial(userId, async (tx) => {
      const latest = await tx.subscription.findUnique({ where: { userId } });
      if (latest) assertOwnership(userId, latest);
      if (!stripeCancelable(latest) || latest.providerSubscriptionId !== subscriptionId)
        throw new AppError(
          409,
          'SUBSCRIPTION_CHANGED',
          'Your subscription changed. Please review it and retry.',
        );
      const externalEventId = 'stripe:cancel-requested:' + subscriptionId;
      const seen = await tx.billingEvent.findUnique({
        where: { externalEventId },
        select: { id: true, userId: true },
      });
      if (seen && latest.pendingPlanCode === PlanCode.FREE) {
        assertOwnership(userId, seen);
      } else {
        const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
        assertOwnership(userId, usage);
        await event(
          tx,
          userId,
          'CANCEL_REQUESTED',
          'Subscription set to cancel at period end',
          0,
          usage.aiCreditsRemaining,
          seen ? undefined : externalEventId,
        );
      }
      const end = stripe.currentPeriodEnd ?? latest.currentPeriodEnd;
      await tx.subscription.update({
        where: { userId },
        data: {
          pendingPlanCode: PlanCode.FREE,
          pendingBillingInterval: 'MONTHLY',
          pendingPlanEffectiveAt: end ?? null,
        },
      });
      return { cancelAtPeriodEnd: true as const, currentPeriodEnd: end ? end.toISOString() : null };
    });
  }

  if (!razorpayCancelable(current)) throw noCancelable();

  const recurringSubId = current.providerSubscriptionId ?? null;
  let gatewayPeriodEnd: Date | null = null;
  if (recurringSubId && current.pendingPlanCode !== PlanCode.FREE) {
    const razorpay = await cancelRazorpaySubscriptionAtPeriodEnd(recurringSubId);
    gatewayPeriodEnd = razorpay.currentPeriodEnd;
  }

  return serial(userId, async (tx) => {
    const latest = await tx.subscription.findUnique({ where: { userId } });
    if (latest) assertOwnership(userId, latest);
    if (!razorpayCancelable(latest) || (latest.providerSubscriptionId ?? null) !== recurringSubId) {
      throw new AppError(
        409,
        'SUBSCRIPTION_CHANGED',
        'Your subscription changed. Please review it and retry.',
      );
    }
    const end = gatewayPeriodEnd ?? latest.currentPeriodEnd;
    if (latest.pendingPlanCode !== PlanCode.FREE) {
      const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      assertOwnership(userId, usage);
      const externalEventId = recurringSubId
        ? `razorpay:cancel-requested:${recurringSubId}`
        : undefined;
      const seen = externalEventId
        ? await tx.billingEvent.findUnique({
            where: { externalEventId },
            select: { id: true, userId: true },
          })
        : null;
      await event(
        tx,
        userId,
        'CANCEL_REQUESTED',
        recurringSubId
          ? 'Razorpay subscription set to cancel at period end'
          : 'Razorpay renewal stopped; plan ends at period end',
        0,
        usage.aiCreditsRemaining,
        seen ? undefined : externalEventId,
      );
      await tx.subscription.update({
        where: { userId },
        data: {
          pendingPlanCode: PlanCode.FREE,
          pendingBillingInterval: 'MONTHLY',
          pendingPlanEffectiveAt: end ?? tomorrow(),
        },
      });
    }
    const resolvedEnd = end ?? latest.pendingPlanEffectiveAt;
    return {
      cancelAtPeriodEnd: true as const,
      currentPeriodEnd: resolvedEnd ? resolvedEnd.toISOString() : null,
    };
  });
}
