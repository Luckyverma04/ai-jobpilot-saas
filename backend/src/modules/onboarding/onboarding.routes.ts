import { Router } from 'express';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { onboarding } from './onboarding.service.js';

export const onboardingRouter = Router();
onboardingRouter.use(requireAuth);
onboardingRouter.get(
  '/',
  endpoint(async (req) => onboarding(actor(req).id)),
);
