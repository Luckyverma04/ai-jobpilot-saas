import type { PaymentsModeDto } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

// Only a recognised prefix is ever returned. No other part of a key leaves the server.
function describeKey(key: string | undefined, secretConfigured: boolean, webhook: boolean) {
  const match = /^(?:rzp|sk|rk)_(test|live)_/.exec(key ?? '');
  return {
    configured: Boolean(key) && secretConfigured,
    keyPrefix: match?.[0] ?? null,
    mode: !key ? null : match?.[1] === 'test' ? 'TEST' : match?.[1] === 'live' ? 'LIVE' : 'UNKNOWN',
    webhookSecretConfigured: webhook,
  } as const;
}

export function getPaymentsMode(): PaymentsModeDto {
  const live = env.ENABLE_LIVE_PAYMENTS;
  const razorpay = describeKey(
    env.RAZORPAY_KEY_ID,
    Boolean(env.RAZORPAY_KEY_SECRET),
    Boolean(env.RAZORPAY_WEBHOOK_SECRET),
  );
  const stripe = describeKey(
    env.STRIPE_SECRET_KEY,
    Boolean(env.STRIPE_SECRET_KEY),
    Boolean(env.STRIPE_WEBHOOK_SECRET),
  );
  const warnings: string[] = [];
  for (const [name, key] of [
    ['Razorpay', razorpay],
    ['Stripe', stripe],
  ] as const) {
    if (live && key.mode === 'TEST')
      warnings.push(`ENABLE_LIVE_PAYMENTS=true but the ${name} key is a test key.`);
    if (!live && key.mode === 'LIVE')
      warnings.push(
        `A live ${name} key is set while ENABLE_LIVE_PAYMENTS=false. ${name} checkout is blocked.`,
      );
  }
  return { livePaymentsEnabled: live, razorpay, stripe, warnings };
}

export function warnOnPaymentModeMismatch() {
  for (const warning of getPaymentsMode().warnings) logger.warn(warning);
}
