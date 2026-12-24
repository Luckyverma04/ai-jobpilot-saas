import { Prisma, type Subscription } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  CheckoutSessionSchema,
  DEFAULT_CREDIT_PACKS,
  INR_AMOUNTS_PAISE,
  PlanCode,
  getPlanBasePaise,
  type BillingIntervalDto,
  type CheckoutRequestDto,
  type CreditPackCodeDto,
  type VerifyRazorpayPaymentDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { logger } from '../../config/logger.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { sendSystemEmail } from '../auth/mail.js';
import { serial } from '../applications/applications.service.js';
import { initialize } from '../job-preferences/preferences.service.js';
import { event, getConfiguredPlans, resolvePlanTier } from './ledger.js';
import { parseBillingInterval } from './planPrices.js';
import {
  calculateProration,
  extractGstFromInclusiveTotal,
  periodDaysForInterval,
} from './proration.js';
import { createCreditNoteForRefund, createInvoiceForPayment } from './invoices.js';
import {
  applyRazorpayRefundInTx,
  cancelRefundedSubscription,
  confirmRefundedSubscriptionClosed,
  refundedSubscriptionEventId,
} from './refunds.js';
import { redeemCouponTx, validateCouponForPlan } from './coupons.js';
import { qualifyReferralOnPayment, reverseReferralForRefund } from './referrals.js';

export const livePaymentsEnabled = () => env.ENABLE_LIVE_PAYMENTS;
export const stripeConfigured = () => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
export const razorpayConfigured = () => Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);

function assertPaymentModeSafe(provider: 'STRIPE' | 'RAZORPAY') {
  if (env.ENABLE_LIVE_PAYMENTS) return;
  if (provider === 'STRIPE' && !/^(?:sk|rk)_test_/.test(env.STRIPE_SECRET_KEY ?? '')) {
    throw new AppError(
      503,
      'LIVE_PAYMENTS_DISABLED',
      'Live Stripe keys are blocked while ENABLE_LIVE_PAYMENTS=false. Use test-mode keys.',
    );
  }
  if (provider === 'RAZORPAY' && !env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) {
    throw new AppError(
      503,
      'LIVE_PAYMENTS_DISABLED',
      'Live Razorpay keys are blocked while ENABLE_LIVE_PAYMENTS=false. Use test-mode keys.',
    );
  }
}

// Caller holds the user's billing lock. Write the clock and the state in the same transaction.
async function stale(tx: Prisma.TransactionClient, userId: string, at?: Date, terminal = false) {
  if (!at) return false;
  const [row] = await tx.$queryRaw<
    { providerEventAt: Date | null }[]
  >`SELECT "providerEventAt" FROM "Subscription" WHERE "userId"=${userId}::uuid`;
  return !!(
    row?.providerEventAt && (terminal ? row.providerEventAt >= at : row.providerEventAt > at)
  );
}
async function advance(tx: Prisma.TransactionClient, userId: string, at?: Date) {
  if (at)
    await tx.$executeRaw`UPDATE "Subscription" SET "providerEventAt"=${at} WHERE "userId"=${userId}::uuid`;
}
function fullyRefunded(total: unknown, refunded: unknown) {
  return (
    typeof total === 'number' && Number.isSafeInteger(total) && total > 0 && refunded === total
  );
}

function safeHexEqual(actualHex: string, expectedHex: string): boolean {
  if (actualHex.length !== 64 || expectedHex.length !== 64) return false;
  if (!/^[a-f0-9]+$/i.test(actualHex) || !/^[a-f0-9]+$/i.test(expectedHex)) return false;
  const a = Buffer.from(actualHex.toLowerCase(), 'hex');
  const b = Buffer.from(expectedHex.toLowerCase(), 'hex');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export function verifyStripeSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHeader) return false;
  const parts = signatureHeader.split(',').map((s) => s.trim());
  const timestamp = parts.find((p) => p.startsWith('t='))?.slice(2);
  const v1s = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!timestamp || !/^\d+$/.test(timestamp) || !v1s.length) return false;
  if (Math.abs(nowSec - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret)
    .update(timestamp + '.')
    .update(rawBody)
    .digest('hex');
  return v1s.some((sig) => safeHexEqual(sig, expected));
}

export function verifyRazorpaySignature(
  payload: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader) return false;
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  return safeHexEqual(signatureHeader.trim(), expected);
}

export async function createCheckout(userId: string, input: CheckoutRequestDto) {
  if (
    input.provider === 'STRIPE' &&
    (input.billingInterval === 'SPRINT' || input.billingInterval === 'QUARTERLY')
  ) {
    throw new AppError(
      400,
      'PROVIDER_UNSUPPORTED',
      'Job Sprint and quarterly plans are paid through Razorpay.',
    );
  }
  await serial(userId, (tx) => initialize(tx, userId));
  const [catalog, currentSub] = await Promise.all([
    getConfiguredPlans(),
    db().subscription.findUnique({ where: { userId } }),
  ]);

  if (input.creditPackCode) {
    if (input.provider !== 'RAZORPAY') {
      throw new AppError(400, 'PROVIDER_UNSUPPORTED', 'Credit packs are purchased via Razorpay.');
    }
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
      throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay checkout is not configured');
    }
    assertPaymentModeSafe('RAZORPAY');
    const pack = DEFAULT_CREDIT_PACKS[input.creditPackCode];
    const amount = pack.amountPaise;
    const { subtotalPaise, taxPaise } = extractGstFromInclusiveTotal(amount);
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString(
      'base64',
    );
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Basic ' + auth,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount,
        currency: 'INR',
        receipt: `jp_pack_${userId.slice(0, 8)}_${Date.now()}`,
        notes: {
          userId,
          creditPackCode: pack.code,
          expectedTotalPaise: String(amount),
        },
      }),
    });
    if (!response.ok) {
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Unable to create Razorpay order');
    }
    const order = z
      .object({ id: z.string().min(1), amount: z.number().int().positive(), currency: z.string() })
      .parse(await response.json());
    if (order.amount !== amount || order.currency !== 'INR') {
      throw new AppError(502, 'ORDER_MISMATCH', 'Unexpected payment amount');
    }
    await serial(userId, async (tx) => {
      const credit = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      assertOwnership(userId, credit);
      await event(
        tx,
        userId,
        'CHECKOUT_CREATED',
        `Razorpay credit pack · ${pack.code} · credits=${pack.credits} · total=${amount}`,
        0,
        credit.aiCreditsRemaining,
        'razorpay:pack:' + order.id + ':' + pack.code,
      );
    });
    const currentPlan =
      currentSub?.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : currentSub?.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    return CheckoutSessionSchema.parse({
      provider: 'RAZORPAY',
      orderId: order.id,
      keyId: env.RAZORPAY_KEY_ID,
      amount: order.amount,
      currency: order.currency,
      planCode: currentPlan,
      creditPackCode: pack.code,
      subtotalPaise,
      prorationCreditPaise: 0,
      discountPaise: 0,
      taxPaise,
      couponCode: null,
    });
  }

  const targetPlan = input.planCode!;
  const tierInfo = catalog[targetPlan];
  const currentCode =
    currentSub?.planCode === PlanCode.SCALE
      ? PlanCode.SCALE
      : currentSub?.planCode === PlanCode.PRO
        ? PlanCode.PRO
        : PlanCode.FREE;
  const currentInterval = parseBillingInterval(currentSub?.billingInterval);
  const targetInterval = parseBillingInterval(input.billingInterval ?? 'MONTHLY');

  const proration = calculateProration({
    currentPlanCode: currentCode,
    targetPlanCode: targetPlan,
    currentInterval,
    targetInterval,
    currentPeriodEnd: currentSub?.currentPeriodEnd ?? null,
    currentGracePeriodEndsAt: currentSub?.gracePeriodEndsAt,
    currentComplimentary: currentSub?.complimentary,
    priceCatalog: catalog,
  });

  if (proration.direction === 'DOWNGRADE') {
    throw new AppError(
      400,
      'DOWNGRADE_NO_CHECKOUT',
      'Downgrades take effect at period end without checkout.',
    );
  }

  const baseForCoupon =
    proration.proratedChargePaise > 0
      ? proration.proratedChargePaise
      : getPlanBasePaise(targetPlan, targetInterval, tierInfo);

  let discountPaise = 0;
  let couponCode: string | null = null;
  if (input.couponCode) {
    const check = await validateCouponForPlan({
      userId,
      code: input.couponCode,
      planCode: targetPlan,
      billingInterval: targetInterval,
      basePaiseOverride: baseForCoupon,
    });
    if (!check.valid) {
      throw new AppError(400, 'INVALID_COUPON', check.reason ?? 'Coupon is invalid.');
    }
    discountPaise = check.discountPaise;
    couponCode = check.code;
  }

  const finalTotalPaise = Math.max(100, baseForCoupon - discountPaise);
  const { subtotalPaise, taxPaise } = extractGstFromInclusiveTotal(finalTotalPaise);

  if (input.provider === 'STRIPE') {
    if (!stripeConfigured()) {
      throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Stripe checkout is not configured');
    }
    assertPaymentModeSafe('STRIPE');
    const useCustomAmount =
      discountPaise > 0 ||
      proration.unusedCreditPaise > 0 ||
      targetInterval !== 'MONTHLY';
    const priceId =
      !useCustomAmount && targetPlan === PlanCode.PRO
        ? env.STRIPE_PRICE_PRO
        : !useCustomAmount && targetPlan === PlanCode.SCALE
          ? env.STRIPE_PRICE_SCALE
          : undefined;
    const stripeAmount = useCustomAmount
      ? finalTotalPaise
      : tierInfo.monthlyPriceUsd * 100;
    const stripeCurrency = useCustomAmount ? 'inr' : 'usd';
    const params = new URLSearchParams({
      mode: 'subscription',
      client_reference_id: userId,
      success_url: env.APP_BASE_URL + '/billing?checkout=success',
      cancel_url: env.APP_BASE_URL + '/billing?checkout=cancelled',
      'metadata[userId]': userId,
      'metadata[planCode]': targetPlan,
      'metadata[billingInterval]': targetInterval,
      'metadata[expectedTotalPaise]': String(finalTotalPaise),
      'metadata[prorationCreditPaise]': String(proration.unusedCreditPaise),
      'metadata[discountPaise]': String(discountPaise),
      ...(couponCode ? { 'metadata[couponCode]': couponCode } : {}),
      'subscription_data[metadata][userId]': userId,
      'subscription_data[metadata][planCode]': targetPlan,
      'subscription_data[metadata][billingInterval]': targetInterval,
    });
    if (priceId) {
      params.set('line_items[0][price]', priceId);
      params.set('line_items[0][quantity]', '1');
    } else {
      params.set('line_items[0][price_data][currency]', stripeCurrency);
      params.set('line_items[0][price_data][product_data][name]', `AI JobPilot ${tierInfo.name}`);
      params.set('line_items[0][price_data][unit_amount]', String(stripeAmount));
      params.set(
        'line_items[0][price_data][recurring][interval]',
        targetInterval === 'YEARLY' ? 'year' : 'month',
      );
      if (targetInterval === 'QUARTERLY') {
        params.set('line_items[0][price_data][recurring][interval_count]', '3');
      }
      params.set('line_items[0][quantity]', '1');
    }
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    if (!response.ok) {
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Unable to start Stripe checkout');
    }
    const session = z
      .object({ id: z.string().min(1), url: z.string().url() })
      .parse(await response.json());
    return CheckoutSessionSchema.parse({
      provider: 'STRIPE',
      orderId: session.id,
      checkoutUrl: session.url,
      amount: stripeAmount,
      currency: stripeCurrency.toUpperCase(),
      planCode: targetPlan,
      billingInterval: targetInterval,
      subtotalPaise,
      prorationCreditPaise: proration.unusedCreditPaise,
      discountPaise,
      taxPaise,
      couponCode,
    });
  }

  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay checkout is not configured');
  }
  assertPaymentModeSafe('RAZORPAY');
  const amount = finalTotalPaise;
  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: 'Basic ' + auth,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount,
      currency: 'INR',
      receipt: `jp_${userId.slice(0, 8)}_${Date.now()}`,
      notes: {
        userId,
        planCode: targetPlan,
        billingInterval: targetInterval,
        expectedTotalPaise: String(amount),
        prorationCreditPaise: String(proration.unusedCreditPaise),
        discountPaise: String(discountPaise),
        ...(couponCode ? { couponCode } : {}),
      },
    }),
  });
  if (!response.ok) {
    throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Unable to create Razorpay order');
  }
  const order = z
    .object({ id: z.string().min(1), amount: z.number().int().positive(), currency: z.string() })
    .parse(await response.json());
  if (order.amount !== amount || order.currency !== 'INR')
    throw new AppError(502, 'ORDER_MISMATCH', 'Unexpected payment amount');
  await serial(userId, async (tx) => {
    const credit = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
    assertOwnership(userId, credit);
    await event(
      tx,
      userId,
      'CHECKOUT_CREATED',
      'Razorpay order · ' +
        targetPlan +
        (couponCode ? ` · coupon=${couponCode}` : '') +
        ` · interval=${targetInterval} · total=${amount}` +
        ` · discount=${discountPaise} · credit=${proration.unusedCreditPaise}` +
        // Marks an order bought to extend a running Sprint; see sprintConflicts().
        (proration.direction === 'EXTEND' ? ' · sprint=extend' : ''),
      0,
      credit.aiCreditsRemaining,
      'razorpay:order:' + order.id + ':' + targetPlan,
    );
  });
  return CheckoutSessionSchema.parse({
    provider: 'RAZORPAY',
    orderId: order.id,
    keyId: env.RAZORPAY_KEY_ID,
    amount: order.amount,
    currency: order.currency,
    planCode: targetPlan,
    billingInterval: targetInterval,
    subtotalPaise,
    prorationCreditPaise: proration.unusedCreditPaise,
    discountPaise,
    taxPaise,
    couponCode,
  });
}

/**
 * A Sprint order can be paid late, after another plan started. It must not replace that plan.
 * A running Sprint is only extended by an order that was bought as an extension.
 */
function sprintConflicts(
  previous: Subscription,
  orderId: string | null | undefined,
  extendsSprint: boolean,
) {
  const now = Date.now();
  const running =
    previous.planCode !== PlanCode.FREE &&
    ((previous.currentPeriodEnd?.getTime() ?? 0) > now ||
      (previous.gracePeriodEndsAt?.getTime() ?? 0) > now);
  if (!running) return false;
  const onSprint =
    previous.planCode === PlanCode.PRO &&
    previous.billingInterval === 'SPRINT' &&
    !previous.complimentary;
  return !onSprint || (!extendsSprint && previous.providerOrderId !== (orderId ?? null));
}

async function activatePaidPlan(params: {
  userId: string;
  provider: 'STRIPE' | 'RAZORPAY';
  planCode: PlanCode;
  billingInterval?: BillingIntervalDto;
  externalEventId: string;
  customerId?: string | null;
  subscriptionId?: string | null;
  orderId?: string | null;
  paymentId?: string | null;
  periodEnd?: Date;
  eventAt?: Date;
  description: string;
  totalPaise?: number;
  prorationCreditPaise?: number;
  discountPaise?: number;
  couponCode?: string | null;
  extendsSprint?: boolean;
}) {
  return serial(params.userId, async (tx) => {
    const existingEvent = await tx.billingEvent.findUnique({
      where: { externalEventId: params.externalEventId },
      select: { id: true, userId: true },
    });
    if (existingEvent) {
      assertOwnership(params.userId, existingEvent);
      if (params.periodEnd && params.provider === 'STRIPE' && params.subscriptionId) {
        await tx.subscription.updateMany({
          where: {
            userId: params.userId,
            providerSubscriptionId: params.subscriptionId,
            provider: 'STRIPE',
            status: 'ACTIVE',
            providerOrderId: { startsWith: 'cs_' },
          },
          data: { currentPeriodEnd: params.periodEnd, providerOrderId: params.orderId },
        });
      }
      return { applied: false, duplicate: true };
    }
    const pref = await initialize(tx, params.userId);
    const previous = await tx.subscription.findUniqueOrThrow({ where: { userId: params.userId } });
    assertOwnership(params.userId, previous);
    // A refunded subscription must not come back, even if cancelling it at Razorpay failed.
    if (
      params.provider === 'RAZORPAY' &&
      params.subscriptionId &&
      (await tx.billingEvent.findUnique({
        where: { externalEventId: refundedSubscriptionEventId(params.subscriptionId) },
        select: { id: true },
      }))
    ) {
      const credit = await tx.usageCredit.findUniqueOrThrow({ where: { userId: params.userId } });
      assertOwnership(params.userId, credit);
      const now = new Date();
      const interval = params.billingInterval ?? 'MONTHLY';
      const totalPaise = params.totalPaise ?? getPlanBasePaise(params.planCode, interval);
      await event(
        tx,
        params.userId,
        'SUBSCRIPTION_CHARGE_AFTER_REFUND',
        `Subscription charge not applied, refund due · payment=${params.paymentId} · total=${totalPaise}`,
        0,
        credit.aiCreditsRemaining,
        params.externalEventId,
      );
      await createInvoiceForPayment(tx, {
        userId: params.userId,
        kind: 'SUBSCRIPTION',
        planCode: params.planCode,
        billingInterval: interval,
        totalPaise,
        provider: params.provider,
        providerOrderId: params.orderId ?? null,
        providerPaymentId: params.paymentId ?? null,
        externalEventId: params.externalEventId,
        periodStart: now,
        periodEnd: now,
        description: 'Subscription charge received after a refund (refund due)',
      });
      await tx.notification.create({
        data: {
          userId: params.userId,
          title: 'Subscription charge to be refunded',
          body: 'A charge arrived for a subscription you were refunded for; we will refund it.',
        },
      });
      return { applied: false, conflict: true };
    }
    // Checked before the event clock: captured money is recorded even if this event is late.
    if (
      params.billingInterval === 'SPRINT' &&
      sprintConflicts(previous, params.orderId, !!params.extendsSprint)
    ) {
      const credit = await tx.usageCredit.findUniqueOrThrow({ where: { userId: params.userId } });
      assertOwnership(params.userId, credit);
      const now = new Date();
      const totalPaise = params.totalPaise ?? getPlanBasePaise(params.planCode, 'SPRINT');
      await event(
        tx,
        params.userId,
        'SPRINT_PAYMENT_CONFLICT',
        `Job Sprint payment not applied, refund due · payment=${params.paymentId} · order=${params.orderId} · total=${totalPaise}`,
        0,
        credit.aiCreditsRemaining,
        params.externalEventId,
      );
      await createInvoiceForPayment(tx, {
        userId: params.userId,
        kind: 'SUBSCRIPTION',
        planCode: params.planCode,
        billingInterval: 'SPRINT',
        totalPaise,
        discountPaise: params.discountPaise ?? 0,
        couponCode: params.couponCode ?? null,
        provider: params.provider,
        providerOrderId: params.orderId ?? null,
        providerPaymentId: params.paymentId ?? null,
        externalEventId: params.externalEventId,
        periodStart: now,
        periodEnd: now,
        description: 'Job Sprint payment received but not applied (refund due)',
      });
      await tx.notification.create({
        data: {
          userId: params.userId,
          title: 'Job Sprint payment to be refunded',
          body: 'Your Job Sprint payment arrived after your plan started; we will refund it.',
        },
      });
      return { applied: false, conflict: true };
    }
    if (
      await stale(
        tx,
        params.userId,
        params.eventAt,
        previous.status === 'CANCELED' &&
          previous.provider === params.provider &&
          !!params.subscriptionId &&
          params.subscriptionId === previous.providerSubscriptionId,
      )
    )
      return { applied: false, ignored: true };
    const catalog = await getConfiguredPlans(tx),
      target = catalog[params.planCode];
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId: params.userId } });
    assertOwnership(params.userId, pref);
    assertOwnership(params.userId, usage);

    const billingInterval = params.billingInterval ?? 'MONTHLY';
    const now = new Date();
    const before = usage.aiCreditsRemaining;
    const balance = target.monthlyAiCredits + usage.bonusRemaining;
    const isSprintExtension =
      billingInterval === 'SPRINT' &&
      previous.planCode === PlanCode.PRO &&
      previous.billingInterval === 'SPRINT' &&
      previous.currentPeriodEnd !== null &&
      previous.currentPeriodEnd.getTime() > now.getTime();
    const anchor = isSprintExtension && previous.currentPeriodEnd ? previous.currentPeriodEnd : now;
    const periodEnd =
      params.periodEnd ??
      new Date(anchor.getTime() + periodDaysForInterval(billingInterval) * 86400000);

    await advance(tx, params.userId, params.eventAt ?? now);
    await tx.subscription.update({
      where: { userId: params.userId },
      data: {
        planCode: params.planCode,
        billingInterval,
        pendingPlanCode: null,
        pendingBillingInterval: null,
        pendingPlanEffectiveAt: null,
        gracePeriodEndsAt: null,
        dunningNotifiedAt: null,
        status: 'ACTIVE',
        complimentary: false,
        dailyOverride: null,
        provider: params.provider,

        entitlementOverrides: Prisma.DbNull,
        providerCustomerId: params.customerId ?? null,
        providerSubscriptionId:
          billingInterval === 'SPRINT' ? null : (params.subscriptionId ?? null),
        providerOrderId: params.orderId ?? null,
        providerPaymentId: params.paymentId ?? null,
        currentPeriodEnd: periodEnd,
      },
    });
    await tx.jobPreference.update({
      where: { userId: params.userId },
      data: {
        maxApplicationsPerDay:
          pref.maxApplicationsPerDay === resolvePlanTier(previous, catalog).maxDailyApplications
            ? target.maxDailyApplications
            : Math.min(pref.maxApplicationsPerDay, target.maxDailyApplications),
      },
    });
    await tx.usageCredit.update({
      where: { userId: params.userId },
      data: { monthlyUsed: 0, aiCreditsRemaining: balance },
    });
    await event(
      tx,
      params.userId,
      'SUBSCRIPTION_PAYMENT',
      params.description,
      balance - before,
      balance,
      params.externalEventId,
    );

    const invoiceTotal =
      typeof params.totalPaise === 'number' && params.totalPaise >= 0
        ? params.totalPaise
        : getPlanBasePaise(params.planCode, billingInterval, target);
    const invoiceKind =
      (params.prorationCreditPaise ?? 0) > 0
        ? 'UPGRADE_PRORATION'
        : previous.planCode === params.planCode &&
            previous.provider === params.provider &&
            billingInterval !== 'SPRINT'
          ? 'RENEWAL'
          : 'SUBSCRIPTION';

    const inv = await createInvoiceForPayment(tx, {
      userId: params.userId,
      kind: invoiceKind,
      planCode: params.planCode,
      billingInterval,
      totalPaise: invoiceTotal,
      prorationCreditPaise: params.prorationCreditPaise ?? 0,
      discountPaise: params.discountPaise ?? 0,
      couponCode: params.couponCode ?? null,
      provider: params.provider,
      providerOrderId: params.orderId ?? null,
      providerPaymentId: params.paymentId ?? null,
      externalEventId: params.externalEventId,
      periodStart: anchor,
      periodEnd,
      description: params.description,
    });

    if (params.couponCode) {
      await redeemCouponTx(tx, {
        userId: params.userId,
        code: params.couponCode,
        invoiceId: inv.id,
        discountPaise: params.discountPaise ?? 0,
      });
    }

    await qualifyReferralOnPayment(tx, params.userId, params.externalEventId);

    await tx.notification.create({
      data: {
        userId: params.userId,
        title: billingInterval === 'SPRINT' ? 'Job Sprint activated' : 'Plan activated',
        body:
          billingInterval === 'SPRINT'
            ? `Job Sprint 30-day pass active until ${periodEnd.toISOString().slice(0, 10)} (${balance} AI credits available).`
            : `${target.name} plan activated (${balance} AI credits available).`,
      },
    });
    return { applied: true, duplicate: false };
  });
}

async function grantCreditPackPayment(params: {
  userId: string;
  packCode: CreditPackCodeDto;
  externalEventId: string;
  orderId?: string | null;
  paymentId?: string | null;
  totalPaise: number;
}) {
  const pack = DEFAULT_CREDIT_PACKS[params.packCode];
  return serial(params.userId, async (tx) => {
    const existingEvent = await tx.billingEvent.findUnique({
      where: { externalEventId: params.externalEventId },
      select: { id: true, userId: true },
    });
    if (existingEvent) {
      assertOwnership(params.userId, existingEvent);
      return { applied: false, duplicate: true };
    }
    await initialize(tx, params.userId);
    const sub = await tx.subscription.findUniqueOrThrow({ where: { userId: params.userId } });
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId: params.userId } });
    assertOwnership(params.userId, sub);
    assertOwnership(params.userId, usage);

    const updated = await tx.usageCredit.update({
      where: { userId: params.userId },
      data: {
        bonusRemaining: { increment: pack.credits },
        aiCreditsRemaining: { increment: pack.credits },
      },
    });
    await event(
      tx,
      params.userId,
      'CREDIT_PACK_PURCHASE',
      `Razorpay credit pack · ${pack.label}`,
      pack.credits,
      updated.aiCreditsRemaining,
      params.externalEventId,
    );
    const now = new Date();
    await createInvoiceForPayment(tx, {
      userId: params.userId,
      kind: 'CREDIT_PACK',
      planCode:
        sub.planCode === PlanCode.SCALE
          ? PlanCode.SCALE
          : sub.planCode === PlanCode.PRO
            ? PlanCode.PRO
            : PlanCode.FREE,
      billingInterval: 'MONTHLY',
      totalPaise: params.totalPaise,
      provider: 'RAZORPAY',
      providerOrderId: params.orderId ?? null,
      providerPaymentId: params.paymentId ?? null,
      externalEventId: params.externalEventId,
      periodStart: now,
      periodEnd: sub.currentPeriodEnd ?? now,
      description: `AI JobPilot credit pack (${pack.label})`,
    });
    await tx.notification.create({
      data: {
        userId: params.userId,
        title: 'AI credits added',
        body: `Added ${pack.credits} AI credits (${updated.aiCreditsRemaining} available).`,
      },
    });
    return { applied: true, duplicate: false };
  });
}

async function cancelPaidPlan(
  userId: string,
  externalEventId: string,
  provider: 'STRIPE' | 'RAZORPAY',
  description: string,
  subscriptionId: string | null,
  eventAt?: Date,
) {
  return serial(userId, async (tx) => {
    const existingEvent = await tx.billingEvent.findUnique({
      where: { externalEventId },
      select: { id: true, userId: true },
    });
    if (existingEvent) {
      assertOwnership(userId, existingEvent);
      return { applied: false, duplicate: true };
    }
    const current = await tx.subscription.findUnique({ where: { userId } });
    if (
      !subscriptionId ||
      current?.provider !== provider ||
      (await stale(tx, userId, eventAt)) ||
      current.providerSubscriptionId !== subscriptionId ||
      current.complimentary
    )
      return { ignored: true };
    const pref = await initialize(tx, userId);
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
    assertOwnership(userId, pref);
    assertOwnership(userId, usage);

    const free = (await getConfiguredPlans(tx)).FREE;
    const before = usage.aiCreditsRemaining;
    const balance = Math.max(0, free.monthlyAiCredits - usage.monthlyUsed) + usage.bonusRemaining;
    await advance(tx, userId, eventAt);
    await tx.subscription.update({
      where: { userId },
      data: {
        planCode: PlanCode.FREE,
        status: 'CANCELED',
        gracePeriodEndsAt: null,
        pendingPlanCode: null,
        pendingBillingInterval: null,
        pendingPlanEffectiveAt: null,
        provider,
        dailyOverride: null,
      },
    });
    await tx.jobPreference.update({
      where: { userId },
      data: {
        maxApplicationsPerDay: Math.min(pref.maxApplicationsPerDay, free.maxDailyApplications),
      },
    });
    await tx.usageCredit.update({ where: { userId }, data: { aiCreditsRemaining: balance } });
    await event(
      tx,
      userId,
      'SUBSCRIPTION_CANCELED',
      description,
      balance - before,
      balance,
      externalEventId,
    );
    return { applied: true, duplicate: false };
  });
}

export async function verifyRazorpayCheckout(userId: string, input: VerifyRazorpayPaymentDto) {
  if (!env.RAZORPAY_KEY_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay is not configured');
  }
  const ok = verifyRazorpaySignature(
    `${input.orderId}|${input.paymentId}`,
    input.signature,
    env.RAZORPAY_KEY_SECRET,
  );
  if (!ok) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid payment verification signature');
  }
  if (input.creditPackCode) {
    const pack = DEFAULT_CREDIT_PACKS[input.creditPackCode];
    const receipt = await db().billingEvent.findUnique({
      where: { externalEventId: 'razorpay:pack:' + input.orderId + ':' + pack.code },
    });
    if (receipt?.userId !== userId || receipt.kind !== 'CHECKOUT_CREATED') {
      throw new AppError(403, 'ORDER_MISMATCH', 'Order or pack does not belong to this account');
    }
    assertOwnership(userId, receipt);
    if (!env.RAZORPAY_KEY_ID || !/^pay_[a-zA-Z0-9_]+$/.test(input.paymentId)) {
      throw new AppError(400, 'PAYMENT_INVALID', 'Invalid payment');
    }
    const terms = razorpayReceiptTerms(receipt.description);
    const expectedAmount = terms.totalPaise ?? pack.amountPaise;
    const payment = await fetch('https://api.razorpay.com/v1/payments/' + input.paymentId, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization:
          'Basic ' +
          Buffer.from(env.RAZORPAY_KEY_ID + ':' + env.RAZORPAY_KEY_SECRET).toString('base64'),
      },
    });
    const details = payment.ok ? await payment.json() : null;
    if (
      details?.id !== input.paymentId ||
      details?.order_id !== input.orderId ||
      details.status !== 'captured' ||
      details.amount !== expectedAmount ||
      details.currency !== 'INR'
    ) {
      throw new AppError(
        409,
        'PAYMENT_PENDING',
        'Payment capture not confirmed. Check billing again shortly.',
      );
    }
    await grantCreditPackPayment({
      userId,
      packCode: pack.code,
      externalEventId: `razorpay:${input.paymentId}`,
      orderId: input.orderId,
      paymentId: input.paymentId,
      totalPaise: details.amount,
    });
    return { verified: true };
  }

  const targetPlan = input.planCode === PlanCode.SCALE ? PlanCode.SCALE : PlanCode.PRO;
  const receipt = await db().billingEvent.findUnique({
    where: { externalEventId: 'razorpay:order:' + input.orderId + ':' + targetPlan },
  });
  if (receipt?.userId !== userId || receipt.kind !== 'CHECKOUT_CREATED')
    throw new AppError(403, 'ORDER_MISMATCH', 'Order or plan does not belong to this account');
  assertOwnership(userId, receipt);
  if (!env.RAZORPAY_KEY_ID || !/^pay_[a-zA-Z0-9_]+$/.test(input.paymentId))
    throw new AppError(400, 'PAYMENT_INVALID', 'Invalid payment');
  // Never trust the client's interval or coupon: use the server-written receipt only.
  const terms = razorpayReceiptTerms(receipt.description);
  const expectedAmount =
    terms.totalPaise ?? getPlanBasePaise(targetPlan, terms.billingInterval);
  const billingInterval = terms.billingInterval;
  const couponCode = terms.couponCode;

  const payment = await fetch('https://api.razorpay.com/v1/payments/' + input.paymentId, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization:
        'Basic ' +
        Buffer.from(env.RAZORPAY_KEY_ID + ':' + env.RAZORPAY_KEY_SECRET).toString('base64'),
    },
  });
  const details = payment.ok ? await payment.json() : null;
  if (
    details?.id !== input.paymentId ||
    details?.order_id !== input.orderId ||
    details.status !== 'captured' ||
    details.amount !== expectedAmount ||
    details.currency !== 'INR'
  )
    throw new AppError(
      409,
      'PAYMENT_PENDING',
      'Payment capture not confirmed. Check billing again shortly.',
    );
  await activatePaidPlan({
    userId,
    provider: 'RAZORPAY',
    planCode: targetPlan,
    billingInterval,
    externalEventId: `razorpay:${input.paymentId}`,
    orderId: input.orderId,
    paymentId: input.paymentId,
    totalPaise: details.amount,
    couponCode,
    extendsSprint: terms.extendsSprint,
    description:
      billingInterval === 'SPRINT'
        ? `Razorpay Job Sprint · ${targetPlan}`
        : `Razorpay payment · ${targetPlan}`,
  });
  return { verified: true };
}

/**
 * Razorpay payment notes can be set by the customer's browser at checkout, so the plan terms
 * (interval, total, coupon, discount, proration credit) are read only from the receipt this
 * server wrote when it created the order.
 */
function razorpayReceiptTerms(description: string) {
  const num = (key: string) => {
    const m = new RegExp(`${key}=(\\d+)`).exec(description);
    return m ? Number(m[1]) : null;
  };
  const intervalMatch = /interval=(MONTHLY|QUARTERLY|YEARLY|SPRINT)/.exec(description);
  return {
    billingInterval: parseBillingInterval(intervalMatch?.[1] ?? 'MONTHLY'),
    totalPaise: num('total'),
    discountPaise: num('discount') ?? 0,
    prorationCreditPaise: num('credit') ?? 0,
    couponCode: /coupon=([A-Z0-9_-]+)/.exec(description)?.[1] ?? null,
    extendsSprint: description.includes('sprint=extend'),
  };
}

async function paymentOwner(provider: 'STRIPE' | 'RAZORPAY', providerPaymentId: string) {
  const rows = await db().subscription.findMany({
    where: { provider, providerPaymentId },
    select: { userId: true },
    take: 2,
  });
  if (rows.length === 1) return rows[0]!.userId;
  if (rows.length > 1) return null;
  const invOwners = await db().invoice.findMany({
    where: { provider, providerPaymentId, userId: { not: null } },
    distinct: ['userId'],
    select: { userId: true },
    take: 2,
  });
  return invOwners.length === 1 ? invOwners[0]!.userId : null;
}

// Webhooks for erased or unknown accounts are acknowledged without writing anything, so the
// provider stops retrying and no handler hits a missing row.
async function accountLive(userId: string) {
  const [user, credit] = await Promise.all([
    db().user.findUnique({ where: { id: userId }, select: { deletedAt: true } }),
    db().usageCredit.findUnique({ where: { userId }, select: { userId: true } }),
  ]);
  return !!user && !user.deletedAt && !!credit;
}

export async function handleStripeWebhook(
  rawBody: Buffer | undefined,
  signature: string | undefined,
) {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Stripe webhook is not configured');
  }
  if (!rawBody || !verifyStripeSignature(rawBody, signature, env.STRIPE_WEBHOOK_SECRET)) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid Stripe webhook signature');
  }
  const payload = z
    .object({
      id: z.string().min(1),
      created: z.number().int().nonnegative().max(8640000000000).optional(),
      livemode: z.boolean().optional(),
      type: z.string().min(1),
      data: z.object({ object: z.record(z.string(), z.unknown()) }),
    })
    .parse(JSON.parse(rawBody.toString('utf8')));

  if (payload.livemode && !env.ENABLE_LIVE_PAYMENTS) return { received: true, ignored: true };
  const obj = payload.data.object;
  const eventAt = payload.created === undefined ? undefined : new Date(payload.created * 1000);
  const details = (
    obj.parent as
      | { subscription_details?: { subscription?: string; metadata?: Record<string, unknown> } }
      | undefined
  )?.subscription_details;
  const meta = { ...details?.metadata, ...(obj.metadata as Record<string, unknown> | undefined) };
  const userIdFromMeta =
    typeof obj.client_reference_id === 'string'
      ? obj.client_reference_id
      : typeof meta.userId === 'string'
        ? meta.userId
        : null;
  const subscriptionId =
    typeof details?.subscription === 'string'
      ? details.subscription
      : typeof obj.subscription === 'string'
        ? obj.subscription
        : typeof obj.id === 'string' && payload.type.startsWith('customer.subscription')
          ? obj.id
          : null;
  const customerId = typeof obj.customer === 'string' ? obj.customer : null;

  let userId = userIdFromMeta;
  if (payload.type === 'charge.refunded') {
    if (typeof obj.payment_intent !== 'string' || !obj.payment_intent)
      return { received: true, ignored: true };
    const owner = await paymentOwner('STRIPE', obj.payment_intent);
    if (!owner || (userId && userId !== owner)) return { received: true, ignored: true };
    userId = owner;
  }
  if (!userId && subscriptionId) {
    const row = await db().subscription.findUnique({
      where: { providerSubscriptionId: subscriptionId },
      select: { userId: true },
    });
    userId = row?.userId ?? null;
  }
  if (!userId || !z.string().uuid().safeParse(userId).success) {
    return { received: true, ignored: true };
  }
  if (!(await accountLive(userId))) return { received: true, ignored: true };

  const externalEventId = `stripe:${payload.id}`;
  if (payload.type === 'checkout.session.completed' || payload.type === 'invoice.paid') {
    const checkout = payload.type === 'checkout.session.completed';
    if (
      !subscriptionId ||
      (checkout && obj.payment_status !== 'paid') ||
      (!checkout && obj.paid === false)
    )
      return { received: true, ignored: true };
    const current = await db().subscription.findUnique({ where: { userId } });
    if (!checkout && current?.providerSubscriptionId !== subscriptionId && current?.provider)
      return { received: true, ignored: true };
    const rawPlan =
      meta.planCode ??
      (current?.providerSubscriptionId === subscriptionId ? current.planCode : null);
    if (rawPlan !== 'PRO' && rawPlan !== 'SCALE') return { received: true, ignored: true };
    const planCode = rawPlan === 'SCALE' ? PlanCode.SCALE : PlanCode.PRO;
    const invoice = checkout ? obj.invoice : obj.id;
    const end = (obj.lines as { data?: { period?: { end?: number } }[] } | undefined)?.data?.[0]
      ?.period?.end;
    // Stripe only sells monthly and yearly. Sessions without the field keep the interval already
    // stored for this subscription.
    const interval =
      meta.billingInterval ??
      (current?.providerSubscriptionId === subscriptionId ? current.billingInterval : 'MONTHLY');
    if (interval !== 'MONTHLY' && interval !== 'YEARLY') {
      logger.warn(
        { eventId: payload.id, billingInterval: String(interval).slice(0, 20) },
        'Stripe payment ignored: unsupported billing interval',
      );
      return { received: true, ignored: true };
    }
    const billingInterval: BillingIntervalDto = interval;
    const expectedTotal = Number(meta.expectedTotalPaise);
    const prorationCredit = Number(meta.prorationCreditPaise);
    const discountPaise = Number(meta.discountPaise);
    const res = await activatePaidPlan({
      eventAt,
      userId,
      provider: 'STRIPE',
      planCode,
      billingInterval,
      externalEventId: typeof invoice === 'string' ? 'stripe:invoice:' + invoice : externalEventId,
      periodEnd: typeof end === 'number' ? new Date(end * 1000) : undefined,
      customerId,
      subscriptionId,
      orderId: typeof obj.id === 'string' ? obj.id : null,
      paymentId: typeof obj.payment_intent === 'string' ? obj.payment_intent : null,
      totalPaise:
        Number.isSafeInteger(expectedTotal) && expectedTotal >= 0
          ? expectedTotal
          : getPlanBasePaise(planCode, billingInterval),
      prorationCreditPaise:
        Number.isSafeInteger(prorationCredit) && prorationCredit > 0 ? prorationCredit : 0,
      discountPaise: Number.isSafeInteger(discountPaise) && discountPaise > 0 ? discountPaise : 0,
      couponCode: typeof meta.couponCode === 'string' ? meta.couponCode : null,
      description: `Stripe subscription · ${planCode}`,
    });
    return { received: true, ...res };
  }
  if (payload.type === 'customer.subscription.deleted') {
    const res = await cancelPaidPlan(
      userId,
      externalEventId,
      'STRIPE',
      'Stripe subscription canceled',
      subscriptionId,
      eventAt,
    );
    return { received: true, ...res };
  }
  if (payload.type === 'invoice.payment_failed') {
    let dunningEmailTo: string | null = null;
    const graceEnds = new Date(Date.now() + env.DUNNING_GRACE_DAYS * 86_400_000);
    const res = await serial(userId, async (tx) => {
      const existingEvent = await tx.billingEvent.findUnique({
        where: { externalEventId },
        select: { id: true, userId: true },
      });
      if (existingEvent) {
        assertOwnership(userId, existingEvent);
        return { applied: false, duplicate: true };
      }
      const current = await tx.subscription.findUnique({ where: { userId } });
      if (
        current?.provider === 'STRIPE' &&
        current.providerSubscriptionId === subscriptionId &&
        subscriptionId &&
        current.status !== 'CANCELED' &&
        !(await stale(tx, userId, eventAt)) &&
        !current.complimentary
      ) {
        await advance(tx, userId, eventAt);
        const now = new Date();
        await tx.subscription.update({
          where: { userId },
          data: {
            status: 'PAST_DUE',
            gracePeriodEndsAt: current.gracePeriodEndsAt ?? graceEnds,
            dunningNotifiedAt: current.dunningNotifiedAt ?? now,
          },
        });
        if (!current.dunningNotifiedAt) {
          const user = await tx.user.findUnique({
            where: { id: userId },
            select: { email: true },
          });
          dunningEmailTo = user?.email ?? null;
        }
      }
      const credit = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      await event(
        tx,
        userId,
        'PAYMENT_FAILED',
        'Stripe invoice payment failed',
        0,
        credit.aiCreditsRemaining,
        externalEventId,
      );
      return { applied: true, duplicate: false };
    });
    if (dunningEmailTo) {
      void sendSystemEmail({
        to: dunningEmailTo,
        subject: 'AI JobPilot · Action needed: payment failed',
        text: `Your recent subscription renewal payment failed. Your paid access remains active during a ${env.DUNNING_GRACE_DAYS}-day grace period until ${graceEnds.toISOString().slice(0, 10)}. Update your payment method in Billing to avoid downgrade.`,
      }).catch(() => {});
    }
    return { received: true, ...res };
  }
  if (payload.type === 'charge.refunded') {
    const paymentIntent = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
    const isFullRefund =
      obj.refunded === true || fullyRefunded(obj.amount, obj.amount_refunded);
    const refundAmountPaise =
      typeof obj.amount_refunded === 'number' && obj.amount_refunded > 0
        ? Math.trunc(obj.amount_refunded)
        : typeof obj.amount === 'number' && obj.amount > 0
          ? Math.trunc(obj.amount)
          : null;
    let shouldReverseReferral = false;
    const res = await serial(userId, async (tx) => {
      const existingEvent = await tx.billingEvent.findUnique({
        where: { externalEventId },
        select: { id: true, userId: true },
      });
      if (existingEvent) {
        assertOwnership(userId, existingEvent);
        return { applied: false, duplicate: true };
      }
      const current = await tx.subscription.findUnique({ where: { userId } });
      const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      const free = (await getConfiguredPlans(tx)).FREE;
      let balance = usage.aiCreditsRemaining;
      const matchesCharge =
        current?.provider === 'STRIPE' &&
        !current.complimentary &&
        !(await stale(tx, userId, eventAt)) &&
        paymentIntent &&
        current.providerPaymentId === paymentIntent;

      if (matchesCharge) {
        await createCreditNoteForRefund(tx, {
          userId,
          providerPaymentId: paymentIntent,
          providerRefundId: typeof obj.id === 'string' ? obj.id : null,
          externalEventId,
          refundAmountPaise,
          isFullRefund,
          reason: isFullRefund ? 'Stripe full refund' : 'Stripe partial refund',
        });
      }

      if (matchesCharge && isFullRefund) {
        balance = Math.max(0, free.monthlyAiCredits - usage.monthlyUsed) + usage.bonusRemaining;
        await advance(tx, userId, eventAt);
        await tx.subscription.update({
          where: { userId },
          data: {
            planCode: PlanCode.FREE,
            status: 'CANCELED',
            gracePeriodEndsAt: null,
            pendingPlanCode: null,
            pendingBillingInterval: null,
            pendingPlanEffectiveAt: null,
            dailyOverride: null,
          },
        });
        await tx.usageCredit.update({ where: { userId }, data: { aiCreditsRemaining: balance } });
        shouldReverseReferral = true;
      }
      await event(
        tx,
        userId,
        'PAYMENT_REFUNDED',
        isFullRefund ? 'Stripe charge refunded' : 'Stripe partial refund',
        balance - usage.aiCreditsRemaining,
        balance,
        externalEventId,
      );
      return { applied: true, duplicate: false };
    });
    if (shouldReverseReferral) {
      await reverseReferralForRefund(userId);
    }
    return { received: true, ...res };
  }
  return { received: true, ignored: true };
}

export async function handleRazorpayWebhook(
  rawBody: Buffer | undefined,
  signature: string | undefined,
  _eventIdHeader?: string,
) {
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay webhook is not configured');
  }
  if (!rawBody || !verifyRazorpaySignature(rawBody, signature, env.RAZORPAY_WEBHOOK_SECRET)) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid Razorpay webhook signature');
  }
  const parsed = z
    .object({
      created_at: z.number().int().nonnegative().max(8640000000000).optional(),
      event: z.string().min(1),
      payload: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(rawBody.toString('utf8')));

  const eventAt = parsed.created_at === undefined ? undefined : new Date(parsed.created_at * 1000);
  const paymentEntity = (parsed.payload.payment as { entity?: Record<string, unknown> } | undefined)
    ?.entity;
  const orderEntity = (parsed.payload.order as { entity?: Record<string, unknown> } | undefined)
    ?.entity;
  const subEntity = (
    parsed.payload.subscription as { entity?: Record<string, unknown> } | undefined
  )?.entity;
  const notes = {
    ...(paymentEntity?.notes as Record<string, unknown>),
    ...(orderEntity?.notes as Record<string, unknown>),
    ...(subEntity?.notes as Record<string, unknown>),
  };
  const refund =
    parsed.event === 'refund.processed' ||
    parsed.event === 'refund.created' ||
    parsed.event === 'payment.refunded';
  const refundEntity = (parsed.payload.refund as { entity?: Record<string, unknown> } | undefined)
    ?.entity;
  if (refund && refundEntity?.status === 'failed') return { received: true, ignored: true };
  const paymentId =
    typeof paymentEntity?.id === 'string'
      ? paymentEntity.id
      : refund && typeof refundEntity?.payment_id === 'string'
        ? refundEntity.payment_id
        : null;
  if (refund && refundEntity?.payment_id && refundEntity.payment_id !== paymentId)
    return { received: true, ignored: true };
  const orderId =
    typeof paymentEntity?.order_id === 'string'
      ? paymentEntity.order_id
      : typeof orderEntity?.id === 'string'
        ? orderEntity.id
        : null;
  const subId = typeof subEntity?.id === 'string' ? subEntity.id : null;
  const paid = ['payment.captured', 'order.paid', 'subscription.charged'].includes(parsed.event);
  const receipt = orderId
    ? await db().billingEvent.findFirst({
        where: {
          kind: 'CHECKOUT_CREATED',
          externalEventId: {
            in: [
              ...['PRO', 'SCALE'].map((p) => 'razorpay:order:' + orderId + ':' + p),
              ...['PACK_50', 'PACK_200'].map((p) => 'razorpay:pack:' + orderId + ':' + p),
            ],
          },
        },
      })
    : null;
  const userId =
    refund && paymentId
      ? await paymentOwner('RAZORPAY', paymentId)
      : (receipt?.userId ?? z.string().uuid().safeParse(notes.userId).data);
  if (!userId) return { received: true, ignored: true };
  if (!(await accountLive(userId))) return { received: true, ignored: true };
  const dedupKey =
    paid || refund || parsed.event === 'payment.failed' ? paymentId : subId && 'cancel:' + subId;
  if (!dedupKey) return { received: true, ignored: true };
  const externalEventId = `razorpay:${dedupKey}`;

  if (
    parsed.event === 'payment.captured' ||
    parsed.event === 'order.paid' ||
    parsed.event === 'subscription.charged'
  ) {
    if (receipt?.externalEventId?.startsWith('razorpay:pack:')) {
      const rawPack = receipt.externalEventId.split(':').at(-1);
      if (rawPack !== 'PACK_50' && rawPack !== 'PACK_200') return { received: true, ignored: true };
      const pack = DEFAULT_CREDIT_PACKS[rawPack];
      const receiptTerms = razorpayReceiptTerms(receipt.description);
      const expectedAmount = receiptTerms.totalPaise ?? pack.amountPaise;
      if (
        paymentEntity?.amount !== expectedAmount ||
        paymentEntity?.currency !== 'INR' ||
        paymentEntity?.status !== 'captured'
      ) {
        return { received: true, ignored: true };
      }
      const res = await grantCreditPackPayment({
        userId,
        packCode: pack.code,
        externalEventId,
        orderId,
        paymentId,
        totalPaise: paymentEntity.amount,
      });
      return { received: true, ...res };
    }

    const rawPlan = receipt?.externalEventId?.split(':').at(-1) ?? notes.planCode;
    if (rawPlan !== 'PRO' && rawPlan !== 'SCALE') return { received: true, ignored: true };
    // Order payments: terms come from our own receipt. Subscription charges: from the
    // subscription's notes (set server-side), never from customer-settable payment notes.
    const subNotes = (subEntity?.notes as Record<string, unknown> | undefined) ?? {};
    const receiptTerms = receipt ? razorpayReceiptTerms(receipt.description) : null;
    const billingInterval: BillingIntervalDto = receiptTerms
      ? receiptTerms.billingInterval
      : parseBillingInterval(typeof subNotes.billingInterval === 'string' ? subNotes.billingInterval : 'MONTHLY');
    const planCode = rawPlan === PlanCode.SCALE ? PlanCode.SCALE : PlanCode.PRO;
    // Existing recurring subscribers keep the price on their last paid subscription invoice until renewal rules change.
    const priorSubInvoice =
      !receiptTerms && parsed.event === 'subscription.charged'
        ? await db().invoice.findFirst({
            where: {
              userId,
              planCode,
              billingInterval,
              kind: { in: ['SUBSCRIPTION', 'RENEWAL'] },
              status: 'PAID',
            },
            orderBy: { createdAt: 'desc' },
            select: { totalPaise: true },
          })
        : null;
    const expectedAmount =
      receiptTerms?.totalPaise ??
      priorSubInvoice?.totalPaise ??
      getPlanBasePaise(planCode, billingInterval);
    // Money taken on a refunded subscription is recorded for refund whatever the amount.
    const chargedAfterRefund =
      parsed.event === 'subscription.charged' &&
      !!subId &&
      !!(await db().billingEvent.findUnique({
        where: { externalEventId: refundedSubscriptionEventId(subId) },
        select: { id: true },
      }));
    if (
      typeof paymentEntity?.amount !== 'number' ||
      (!chargedAfterRefund && paymentEntity.amount !== expectedAmount) ||
      paymentEntity.currency !== 'INR' ||
      paymentEntity.status !== 'captured'
    )
      return { received: true, ignored: true };
    if (!receipt && !subId) return { received: true, ignored: true };
    const isRecurringSub = parsed.event === 'subscription.charged' && !!subId;
    const prorationCredit = receiptTerms?.prorationCreditPaise ?? 0;
    const discountPaise = receiptTerms?.discountPaise ?? 0;
    const res = await activatePaidPlan({
      eventAt,
      userId,
      provider: 'RAZORPAY',
      planCode,
      billingInterval,
      externalEventId,
      subscriptionId: subId,
      orderId,
      paymentId,
      totalPaise: paymentEntity.amount,
      prorationCreditPaise:
        Number.isSafeInteger(prorationCredit) && prorationCredit > 0 ? prorationCredit : 0,
      discountPaise: Number.isSafeInteger(discountPaise) && discountPaise > 0 ? discountPaise : 0,
      couponCode: receiptTerms?.couponCode ?? null,
      extendsSprint: receiptTerms?.extendsSprint,
      description: isRecurringSub
        ? `Razorpay subscription renewal · ${planCode}`
        : billingInterval === 'SPRINT'
          ? `Razorpay Job Sprint · ${planCode}`
          : `Razorpay one-time order · ${planCode}`,
    });
    return { received: true, ...res };
  }
  if (parsed.event === 'payment.failed') {
    if (!paymentId) return { received: true, ignored: true };
    const failEventId = `razorpay:failed:${paymentId}`;
    let dunningEmailTo: string | null = null;
    const graceEnds = new Date(Date.now() + env.DUNNING_GRACE_DAYS * 86_400_000);
    const res = await serial(userId, async (tx) => {
      const existingEvent = await tx.billingEvent.findUnique({
        where: { externalEventId: failEventId },
        select: { id: true, userId: true },
      });
      if (existingEvent) {
        assertOwnership(userId, existingEvent);
        return { applied: false, duplicate: true };
      }
      const current = await tx.subscription.findUnique({ where: { userId } });
      if (
        current?.provider === 'RAZORPAY' &&
        !current.complimentary &&
        current.status !== 'CANCELED' &&
        current.planCode !== PlanCode.FREE &&
        !(await stale(tx, userId, eventAt))
      ) {
        await advance(tx, userId, eventAt);
        const now = new Date();
        await tx.subscription.update({
          where: { userId },
          data: {
            status: 'PAST_DUE',
            gracePeriodEndsAt: current.gracePeriodEndsAt ?? graceEnds,
            dunningNotifiedAt: current.dunningNotifiedAt ?? now,
          },
        });
        if (!current.dunningNotifiedAt) {
          const user = await tx.user.findUnique({
            where: { id: userId },
            select: { email: true },
          });
          dunningEmailTo = user?.email ?? null;
        }
      }
      const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
      await event(
        tx,
        userId,
        'PAYMENT_FAILED',
        'Razorpay payment failed',
        0,
        usage.aiCreditsRemaining,
        failEventId,
      );
      return { applied: true, duplicate: false };
    });
    if (dunningEmailTo) {
      void sendSystemEmail({
        to: dunningEmailTo,
        subject: 'AI JobPilot · Action needed: payment failed',
        text: `Your recent Razorpay payment failed. Your paid access remains active during a ${env.DUNNING_GRACE_DAYS}-day grace period until ${graceEnds.toISOString().slice(0, 10)}. Please retry checkout in Billing to keep your plan active.`,
      }).catch(() => {});
    }
    return { received: true, ...res };
  }
  if (refund) {
    const refundId = typeof refundEntity?.id === 'string' ? refundEntity.id : paymentId;
    if (!refundId || !paymentId) return { received: true, ignored: true };
    const refundEventId = `razorpay:refund:${refundId}`;
    const res = await serial(userId, async (tx) => {
      const current = await tx.subscription.findUnique({ where: { userId } });
      const matchingInvoice = await tx.invoice.findFirst({
        where: { userId, providerPaymentId: paymentId },
        orderBy: { createdAt: 'desc' },
        select: { totalPaise: true },
      });
      const isFullRefund = Boolean(
        paymentEntity?.status === 'refunded' ||
          fullyRefunded(paymentEntity?.amount, paymentEntity?.amount_refunded) ||
          (refundEntity?.currency === 'INR' &&
            (fullyRefunded(matchingInvoice?.totalPaise, refundEntity.amount) ||
              ((current?.planCode === 'PRO' || current?.planCode === 'SCALE') &&
                fullyRefunded(INR_AMOUNTS_PAISE[current.planCode], refundEntity.amount)))),
      );
      const refundAmountPaise =
        typeof refundEntity?.amount === 'number' && refundEntity.amount > 0
          ? Math.trunc(refundEntity.amount)
          : typeof paymentEntity?.amount_refunded === 'number' && paymentEntity.amount_refunded > 0
            ? Math.trunc(paymentEntity.amount_refunded)
            : (matchingInvoice?.totalPaise ?? null);

      return applyRazorpayRefundInTx(tx, {
        userId,
        paymentId,
        refundId,
        refundAmountPaise,
        isFullRefund,
        reason: isFullRefund ? 'Razorpay full refund' : 'Razorpay partial refund',
        refundEventId,
        eventAt,
        targetRequestStatus: 'REFUNDED',
      });
    });
    if (res.cancelSubscriptionId) {
      await cancelRefundedSubscription({
        userId,
        subscriptionId: res.cancelSubscriptionId,
        refundRequestId: res.refundRequestId,
        adminUserId: res.decidedByAdminId,
      });
    }
    if (res.reverseReferral) {
      await reverseReferralForRefund(userId);
    }
    return { received: true, applied: res.applied, duplicate: res.duplicate };
  }
  if (parsed.event === 'subscription.cancelled' || parsed.event === 'subscription.halted') {
    const res = await cancelPaidPlan(
      userId,
      externalEventId,
      'RAZORPAY',
      'Razorpay subscription canceled',
      subId,
      eventAt,
    );
    // Also covers an admin finishing a failed cancel in the Razorpay dashboard.
    if (parsed.event === 'subscription.cancelled' && subId) {
      const refunded = await db().billingEvent.findUnique({
        where: { externalEventId: refundedSubscriptionEventId(subId) },
        select: { userId: true },
      });
      if (refunded?.userId === userId) await confirmRefundedSubscriptionClosed(userId, subId);
    }
    return { received: true, ...res };
  }
  return { received: true, ignored: true };
}
