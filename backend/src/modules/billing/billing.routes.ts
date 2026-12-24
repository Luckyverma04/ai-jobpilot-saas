import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  ApplyReferralSchema,
  CancelSubscriptionResultSchema,
  ChangePlanSchema,
  CheckoutRequestSchema,
  CouponValidateRequestSchema,
  CreateRefundRequestSchema,
  GrantCreditsSchema,
  ProrationPreviewRequestSchema,
  VerifyRazorpayPaymentSchema,
} from '@jobpilot/shared';
import { requireAuth, requireVerified, actor } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import {
  billing,
  cancelScheduledPlanChange,
  cancelSubscription,
  getProrationPreview,
} from './billing.service.js';
import { getUsageMeter } from './entitlements.js';
import { getUserInvoiceDetail, listUserInvoices } from './invoices.js';
import { createRefundRequest, listUserRefundRequests } from './refunds.js';
import { applyReferralCode, getReferralOverview } from './referrals.js';
import { validateCouponForPlan } from './coupons.js';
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
  '/proration-preview',
  requireAuth,
  endpoint(async (req) => {
    const body = ProrationPreviewRequestSchema.parse(req.body);
    return getProrationPreview(actor(req).id, body.targetPlanCode, body.targetInterval);
  }),
);
billingRouter.post(
  '/cancel-scheduled-change',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return cancelScheduledPlanChange(actor(req).id);
  }),
);
billingRouter.get(
  '/invoices',
  requireAuth,
  endpoint(async (req) => {
    empty.parse(req.query);
    return listUserInvoices(actor(req).id);
  }),
);
billingRouter.get(
  '/invoices/:invoiceId',
  requireAuth,
  endpoint(async (req) => {
    empty.parse(req.query);
    const invoiceId = z.string().uuid().parse(req.params.invoiceId);
    return getUserInvoiceDetail(actor(req).id, invoiceId);
  }),
);
billingRouter.get(
  '/refund-requests',
  requireAuth,
  endpoint(async (req) => {
    empty.parse(req.query);
    return listUserRefundRequests(actor(req).id);
  }),
);
billingRouter.post(
  '/refund-requests',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) =>
    createRefundRequest(actor(req).id, CreateRefundRequestSchema.parse(req.body)),
  ),
);
billingRouter.get(
  '/referral',
  requireAuth,
  endpoint(async (req) => {
    empty.parse(req.query);
    return getReferralOverview(actor(req).id);
  }),
);
billingRouter.post(
  '/referral/apply',
  requireAuth,
  requireVerified,
  throttle,
  endpoint(async (req) => {
    const body = ApplyReferralSchema.parse(req.body);
    return applyReferralCode(actor(req).id, body.code, req.ip, body.deviceId);
  }),
);
billingRouter.post(
  '/coupon/validate',
  requireAuth,
  throttle,
  endpoint(async (req) => {
    const body = CouponValidateRequestSchema.parse(req.body);
    return validateCouponForPlan({
      userId: actor(req).id,
      code: body.code,
      planCode: body.planCode,
      billingInterval: body.billingInterval,
    });
  }),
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
// Payment providers send bursts from a few addresses. The global limit does not count these two
// routes (see app.ts), and every delivery is still signature-checked.
const webhookLimit = limit(1000);
billingRouter.post(
  '/webhooks/stripe',
  webhookLimit,
  endpoint(async (req) =>
    handleStripeWebhook(
      (req as Request & { rawBody?: Buffer }).rawBody,
      req.get('stripe-signature'),
    ),
  ),
);
billingRouter.post(
  '/webhooks/razorpay',
  webhookLimit,
  endpoint(async (req) =>
    handleRazorpayWebhook(
      (req as Request & { rawBody?: Buffer }).rawBody,
      req.get('x-razorpay-signature'),
      req.get('x-razorpay-event-id'),
    ),
  ),
);
