import { Router } from 'express';
import { z } from 'zod';
import { ChangePlanSchema, GrantCreditsSchema } from '@jobpilot/shared';
import { requireAuth, actor } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { billing } from './billing.service.js';
const empty = z.strictObject({});
export const billingRouter = Router();
billingRouter.use(requireAuth);
billingRouter.get(
  '/overview',
  endpoint(async (req) => {
    empty.parse(req.query);
    return billing(actor(req).id);
  }),
);
const throttle = limit(30);
billingRouter.post(
  '/change-plan',
  throttle,
  endpoint(async (req) =>
    billing(actor(req).id, { kind: 'PLAN', ...ChangePlanSchema.parse(req.body) }),
  ),
);
billingRouter.post(
  '/credits/topup',
  throttle,
  endpoint(async (req) =>
    billing(actor(req).id, { kind: 'GRANT', grant: GrantCreditsSchema.parse(req.body) }),
  ),
);
billingRouter.post(
  '/quota/reset-daily',
  throttle,
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return billing(actor(req).id, { kind: 'QUOTA_RESET' });
  }),
);
