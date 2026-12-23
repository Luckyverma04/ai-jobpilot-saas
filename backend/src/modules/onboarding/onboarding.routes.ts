import { Router } from 'express';
import { z } from 'zod';
import { SaveOnboardingStepSchema } from '@jobpilot/shared';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import {
  completeOnboarding,
  onboarding,
  saveOnboardingStep,
  skipOnboarding,
} from './onboarding.service.js';

const empty = z.strictObject({});
// Per account, not per address: many people can share one IP. requireAuth runs first.
const readLimit = limit(60, false, { keyGenerator: (req) => actor(req).id });
const writeLimit = limit(30);

export const onboardingRouter = Router();
onboardingRouter.use(requireAuth);

onboardingRouter.get(
  '/',
  readLimit,
  endpoint(async (req) => onboarding(actor(req).id)),
);

onboardingRouter.post(
  '/step',
  writeLimit,
  endpoint(async (req) => {
    const { step } = SaveOnboardingStepSchema.parse(req.body ?? {});
    return saveOnboardingStep(actor(req).id, step);
  }),
);

onboardingRouter.post(
  '/complete',
  writeLimit,
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return completeOnboarding(actor(req).id);
  }),
);

onboardingRouter.post(
  '/skip',
  writeLimit,
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return skipOnboarding(actor(req).id);
  }),
);
