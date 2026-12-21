import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  CancelSubscriptionResultSchema,
  ChangePlanSchema,
  CheckoutRequestSchema,
  GrantCreditsSchema,
  VerifyRazorpayPaymentSchema,
} from '@jobpilot/shared';
import { requireAuth, requireVerified, actor } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { billing, cancelSubscription } from './billing.service.js';
import { getUsageMeter } from './entitlements.js';
import {
  createCheckout,
  handleRazorpayWebhook,
  handleStripeWebhook,
  verifyRazorpayCheckout,
} from './payments.js';
const empty = z.strictObject({});
export const billingRouter = Router();
billingRouter.get(
  '/overview',
  requireAuth,
  endpoint(async (req) => {
    empty.parse(req.query);
    return billing(actor(req).id);
  }),
);
billingRouter.get(
  '/usage-meter',
  requireAuth,
  endpoint(async (req) => {
    empty.parse(req.query);
    return getUsageMeter(actor(req).id);
  }),
);
const throttle = limit(30);
billingRouter.post(
  '/change-plan',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) =>
    billing(actor(req).id, { kind: 'PLAN', ...ChangePlanSchema.parse(req.body) }),
  ),
);
billingRouter.post(
  '/credits/topup',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) =>
    billing(actor(req).id, { kind: 'GRANT', grant: GrantCreditsSchema.parse(req.body) }),
  ),
);
billingRouter.post(
  '/quota/reset-daily',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return billing(actor(req).id, { kind: 'QUOTA_RESET' });
  }),
);
billingRouter.post(
  '/checkout',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) => createCheckout(actor(req).id, CheckoutRequestSchema.parse(req.body))),
);
billingRouter.post(
  '/cancel',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return CancelSubscriptionResultSchema.parse(await cancelSubscription(actor(req).id));
  }),
);
billingRouter.post(
  '/razorpay/verify',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) => {
    await verifyRazorpayCheckout(actor(req).id, VerifyRazorpayPaymentSchema.parse(req.body));
    return billing(actor(req).id);
  }),
);
const webhookThrottle = limit(120);
billingRouter.post(
  '/webhooks/stripe',
  webhookThrottle,
  endpoint(async (req) =>
    handleStripeWebhook(
      (req as Request & { rawBody?: Buffer }).rawBody,
      req.get('stripe-signature'),
    ),
  ),
);
billingRouter.post(
  '/webhooks/razorpay',
  webhookThrottle,
  endpoint(async (req) =>
    handleRazorpayWebhook(
      (req as Request & { rawBody?: Buffer }).rawBody,
      req.get('x-razorpay-signature'),
      req.get('x-razorpay-event-id'),
    ),
  ),
);
