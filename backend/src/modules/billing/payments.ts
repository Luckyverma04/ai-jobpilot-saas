import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  CheckoutSessionSchema,
  PlanCode,
  type CheckoutRequestDto,
  type VerifyRazorpayPaymentDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { serial } from '../applications/applications.service.js';
import { initialize } from '../job-preferences/preferences.service.js';
import { event, plans } from './ledger.js';

export const stripeConfigured = () => Boolean(env.STRIPE_SECRET_KEY);
export const razorpayConfigured = () => Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);

const INR_AMOUNTS_PAISE: Record<'PRO' | 'SCALE', number> = {
  PRO: 149900,
  SCALE: 399900,
};

function safeHexEqual(actualHex: string, expectedHex: string): boolean {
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
  const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expected = createHmac('sha256', secret).update(signedPayload).digest('hex');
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
  await serial(userId, (tx) => initialize(tx, userId));
  const tierInfo = plans[input.planCode];

  if (input.provider === 'STRIPE') {
    if (!env.STRIPE_SECRET_KEY) {
      throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Stripe checkout is not configured');
    }
    const priceId =
      input.planCode === PlanCode.PRO ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_SCALE;
    const params = new URLSearchParams({
      mode: 'subscription',
      client_reference_id: userId,
      success_url: env.APP_BASE_URL + '/billing?checkout=success',
      cancel_url: env.APP_BASE_URL + '/billing?checkout=cancelled',
      'metadata[userId]': userId,
      'metadata[planCode]': input.planCode,
      'subscription_data[metadata][userId]': userId,
      'subscription_data[metadata][planCode]': input.planCode,
    });
    if (priceId) {
      params.set('line_items[0][price]', priceId);
      params.set('line_items[0][quantity]', '1');
    } else {
      params.set('line_items[0][price_data][currency]', 'usd');
      params.set('line_items[0][price_data][product_data][name]', `AI JobPilot ${tierInfo.name}`);
      params.set('line_items[0][price_data][unit_amount]', String(tierInfo.monthlyPriceUsd * 100));
      params.set('line_items[0][price_data][recurring][interval]', 'month');
      params.set('line_items[0][quantity]', '1');
    }
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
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
      amount: tierInfo.monthlyPriceUsd * 100,
      currency: 'USD',
      planCode: input.planCode,
    });
  }

  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay checkout is not configured');
  }
  const amount = INR_AMOUNTS_PAISE[input.planCode];
  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: 'Basic ' + auth,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount,
      currency: 'INR',
      receipt: `jp_${userId.slice(0, 8)}_${Date.now()}`,
      notes: { userId, planCode: input.planCode },
    }),
  });
  if (!response.ok) {
    throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Unable to create Razorpay order');
  }
  const order = z
    .object({ id: z.string().min(1), amount: z.number().int().positive(), currency: z.string() })
    .parse(await response.json());
  await serial(userId, async (tx) => {
    await tx.subscription.update({
      where: { userId },
      data: { provider: 'RAZORPAY', providerOrderId: order.id },
    });
  });
  return CheckoutSessionSchema.parse({
    provider: 'RAZORPAY',
    orderId: order.id,
    keyId: env.RAZORPAY_KEY_ID,
    amount: order.amount,
    currency: order.currency,
    planCode: input.planCode,
  });
}

async function activatePaidPlan(params: {
  userId: string;
  provider: 'STRIPE' | 'RAZORPAY';
  planCode: PlanCode;
  externalEventId: string;
  customerId?: string | null;
  subscriptionId?: string | null;
  orderId?: string | null;
  paymentId?: string | null;
  description: string;
}) {
  const target = plans[params.planCode];
  return serial(params.userId, async (tx) => {
    const existingEvent = await tx.billingEvent.findUnique({
      where: { externalEventId: params.externalEventId },
      select: { id: true, userId: true },
    });
    if (existingEvent) {
      assertOwnership(params.userId, existingEvent);
      return { applied: false, duplicate: true };
    }
    const pref = await initialize(tx, params.userId);
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId: params.userId } });
    assertOwnership(params.userId, pref);
    assertOwnership(params.userId, usage);

    const before = usage.aiCreditsRemaining;
    const balance = target.monthlyAiCredits + usage.bonusRemaining;
    const periodEnd = new Date(Date.now() + 30 * 86400000);

    await tx.subscription.update({
      where: { userId: params.userId },
      data: {
        planCode: params.planCode,
        status: 'ACTIVE',
        complimentary: false,
        dailyOverride: null,
        provider: params.provider,
        ...(params.customerId ? { providerCustomerId: params.customerId } : {}),
        ...(params.subscriptionId ? { providerSubscriptionId: params.subscriptionId } : {}),
        ...(params.orderId ? { providerOrderId: params.orderId } : {}),
        ...(params.paymentId ? { providerPaymentId: params.paymentId } : {}),
        currentPeriodEnd: periodEnd,
      },
    });
    await tx.jobPreference.update({
      where: { userId: params.userId },
      data: {
        maxApplicationsPerDay: Math.max(
          Math.min(pref.maxApplicationsPerDay, target.maxDailyApplications),
          target.maxDailyApplications,
        ),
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
    await tx.notification.create({
      data: {
        userId: params.userId,
        title: 'Plan activated',
        body: `${target.name} plan activated (${balance} AI credits available).`,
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
    const pref = await initialize(tx, userId);
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
    assertOwnership(userId, pref);
    assertOwnership(userId, usage);

    const free = plans.FREE;
    const before = usage.aiCreditsRemaining;
    const balance = Math.max(0, free.monthlyAiCredits - usage.monthlyUsed) + usage.bonusRemaining;
    await tx.subscription.update({
      where: { userId },
      data: { planCode: PlanCode.FREE, status: 'CANCELED', provider, dailyOverride: null },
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
  const sub = await db().subscription.findUnique({ where: { userId } });
  if (sub?.providerOrderId && sub.providerOrderId !== input.orderId) {
    throw new AppError(403, 'ORDER_MISMATCH', 'Order does not belong to this account');
  }
  await activatePaidPlan({
    userId,
    provider: 'RAZORPAY',
    planCode: input.planCode,
    externalEventId: `razorpay:${input.paymentId}`,
    orderId: input.orderId,
    paymentId: input.paymentId,
    description: `Razorpay payment · ${input.planCode}`,
  });
  return { verified: true };
}

export async function handleStripeWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Stripe webhook is not configured');
  }
  if (!rawBody || !verifyStripeSignature(rawBody, signature, env.STRIPE_WEBHOOK_SECRET)) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid Stripe webhook signature');
  }
  const payload = z
    .object({
      id: z.string().min(1),
      type: z.string().min(1),
      data: z.object({ object: z.record(z.string(), z.unknown()) }),
    })
    .parse(JSON.parse(rawBody.toString('utf8')));

  const obj = payload.data.object;
  const meta = (obj.metadata as Record<string, unknown> | undefined) ?? {};
  const userIdFromMeta =
    typeof obj.client_reference_id === 'string'
      ? obj.client_reference_id
      : typeof meta.userId === 'string'
        ? meta.userId
        : null;
  const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : typeof obj.id === 'string' && payload.type.startsWith('customer.subscription') ? obj.id : null;
  const customerId = typeof obj.customer === 'string' ? obj.customer : null;

  let userId = userIdFromMeta;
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

  const externalEventId = `stripe:${payload.id}`;
  if (payload.type === 'checkout.session.completed' || payload.type === 'invoice.paid') {
    const rawPlan = typeof meta.planCode === 'string' ? meta.planCode : PlanCode.PRO;
    const planCode = rawPlan === PlanCode.SCALE ? PlanCode.SCALE : PlanCode.PRO;
    const res = await activatePaidPlan({
      userId,
      provider: 'STRIPE',
      planCode,
      externalEventId,
      customerId,
      subscriptionId,
      orderId: typeof obj.id === 'string' ? obj.id : null,
      paymentId: typeof obj.payment_intent === 'string' ? obj.payment_intent : null,
      description: `Stripe subscription · ${planCode}`,
    });
    return { received: true, ...res };
  }
  if (payload.type === 'customer.subscription.deleted') {
    const res = await cancelPaidPlan(userId, externalEventId, 'STRIPE', 'Stripe subscription canceled');
    return { received: true, ...res };
  }
  return { received: true, ignored: true };
}

export async function handleRazorpayWebhook(
  rawBody: Buffer | undefined,
  signature: string | undefined,
  eventIdHeader?: string,
) {
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay webhook is not configured');
  }
  if (!rawBody || !verifyRazorpaySignature(rawBody, signature, env.RAZORPAY_WEBHOOK_SECRET)) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid Razorpay webhook signature');
  }
  const parsed = z
    .object({
      event: z.string().min(1),
      payload: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(rawBody.toString('utf8')));

  const paymentEntity = (parsed.payload.payment as { entity?: Record<string, unknown> } | undefined)
    ?.entity;
  const orderEntity = (parsed.payload.order as { entity?: Record<string, unknown> } | undefined)
    ?.entity;
  const subEntity = (
    parsed.payload.subscription as { entity?: Record<string, unknown> } | undefined
  )?.entity;
  const notes =
    (paymentEntity?.notes as Record<string, unknown> | undefined) ??
    (orderEntity?.notes as Record<string, unknown> | undefined) ??
    (subEntity?.notes as Record<string, unknown> | undefined) ??
    {};
  const userId = typeof notes.userId === 'string' ? notes.userId : null;
  if (!userId || !z.string().uuid().safeParse(userId).success) {
    return { received: true, ignored: true };
  }

  const paymentId = typeof paymentEntity?.id === 'string' ? paymentEntity.id : null;
  const orderId =
    typeof paymentEntity?.order_id === 'string'
      ? paymentEntity.order_id
      : typeof orderEntity?.id === 'string'
        ? orderEntity.id
        : null;
  const subId = typeof subEntity?.id === 'string' ? subEntity.id : null;
  const dedupKey = eventIdHeader?.trim() || paymentId || orderId || subId;
  if (!dedupKey) return { received: true, ignored: true };
  const externalEventId = `razorpay:${dedupKey}`;

  if (
    parsed.event === 'payment.captured' ||
    parsed.event === 'order.paid' ||
    parsed.event === 'subscription.charged'
  ) {
    const rawPlan = typeof notes.planCode === 'string' ? notes.planCode : PlanCode.PRO;
    const planCode = rawPlan === PlanCode.SCALE ? PlanCode.SCALE : PlanCode.PRO;
    const res = await activatePaidPlan({
      userId,
      provider: 'RAZORPAY',
      planCode,
      externalEventId,
      subscriptionId: subId,
      orderId,
      paymentId,
      description: `Razorpay payment · ${planCode}`,
    });
    return { received: true, ...res };
  }
  if (parsed.event === 'subscription.cancelled' || parsed.event === 'subscription.halted') {
    const res = await cancelPaidPlan(
      userId,
      externalEventId,
      'RAZORPAY',
      'Razorpay subscription canceled',
    );
    return { received: true, ...res };
  }
  return { received: true, ignored: true };
}
