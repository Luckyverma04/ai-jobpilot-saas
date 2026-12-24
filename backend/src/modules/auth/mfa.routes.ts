import { Router } from 'express';
import { MfaCodeSchema, MfaVerifySchema } from '@jobpilot/shared';
import { endpoint, limit } from '../../utils/endpoint.js';
import { actor, requireAdminIdentity, requireAuth, requireFreshLogin } from './session.js';
import * as mfa from './mfa.service.js';

/** Administrators only, and reachable without a second factor: this is where it is given. */
export const mfaRouter = Router();
mfaRouter.use(requireAuth, requireAdminIdentity);
const perUser = { keyGenerator: (req: Parameters<typeof actor>[0]) => actor(req).id };
const setupLimit = limit(5, false, perUser);
// One allowance for every place a code can be guessed.
const codeLimit = limit(5, false, perUser);

mfaRouter.get('/status', limit(60, false, perUser), endpoint(mfa.status));
mfaRouter.post('/setup', requireFreshLogin, setupLimit, endpoint(mfa.setup));
mfaRouter.post(
  '/enable',
  codeLimit,
  endpoint((req) => mfa.enable(req, MfaCodeSchema.parse(req.body).code)),
);
mfaRouter.post(
  '/verify',
  codeLimit,
  endpoint((req) => mfa.verify(req, MfaVerifySchema.parse(req.body))),
);
mfaRouter.post(
  '/recovery-codes/regenerate',
  requireFreshLogin,
  codeLimit,
  endpoint((req) => mfa.regenerate(req, MfaCodeSchema.parse(req.body).code)),
);
mfaRouter.post(
  '/disable',
  requireFreshLogin,
  codeLimit,
  endpoint((req) => mfa.disable(req, MfaCodeSchema.parse(req.body).code)),
);
