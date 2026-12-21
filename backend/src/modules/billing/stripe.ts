import type { Subscription } from '@prisma/client';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

const CANCEL_FAILED = () =>
  new AppError(502, 'SUBSCRIPTION_CANCEL_FAILED', 'We could not cancel your subscription. Please try again.');

/** A recurring Stripe subscription that is still billing the customer. */
export function stripeCancelable(sub: Subscription | null | undefined): sub is Subscription & {
  providerSubscriptionId: string;
} {
  return (
    !!sub &&
    sub.provider === 'STRIPE' &&
    !!sub.providerSubscriptionId &&
    !sub.complimentary &&
    ['ACTIVE', 'PAST_DUE'].includes(sub.status)
  );
}

async function stripeError(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  return body?.error;
}

/** Cancels immediately (account deletion). Already-canceled or missing subscriptions count as success. */
export async function cancelStripeSubscriptionNow(subscriptionId: string): Promise<void> {
  if (!env.STRIPE_SECRET_KEY) throw CANCEL_FAILED();
  let response: Response;
  try {
    response = await fetch(
      'https://api.stripe.com/v1/subscriptions/' + encodeURIComponent(subscriptionId),
      {
        method: 'DELETE',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY },
      },
    );
  } catch {
    throw CANCEL_FAILED();
  }
  if (response.ok) return;
  const error = await stripeError(response);
  if (response.status === 404 && error?.code === 'resource_missing') return;
  if (response.status === 400 && /already.{0,20}cancel/i.test(error?.message ?? '')) return;
  throw CANCEL_FAILED();
}

/** Keeps access until the paid period ends; the subscription.deleted webhook downgrades later. */
export async function cancelStripeAtPeriodEnd(
  subscriptionId: string,
): Promise<{ currentPeriodEnd: Date | null }> {
  if (!env.STRIPE_SECRET_KEY) throw CANCEL_FAILED();
  let response: Response;
  try {
    response = await fetch(
      'https://api.stripe.com/v1/subscriptions/' + encodeURIComponent(subscriptionId),
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ cancel_at_period_end: 'true' }).toString(),
      },
    );
  } catch {
    throw CANCEL_FAILED();
  }
  if (!response.ok) throw CANCEL_FAILED();
  const body = (await response.json().catch(() => null)) as {
    current_period_end?: unknown;
    items?: { data?: { current_period_end?: unknown }[] };
  } | null;
  const end = body?.current_period_end ?? body?.items?.data?.[0]?.current_period_end;
  return {
    currentPeriodEnd:
      typeof end === 'number' && Number.isFinite(end) && end > 0 ? new Date(end * 1000) : null,
  };
}
