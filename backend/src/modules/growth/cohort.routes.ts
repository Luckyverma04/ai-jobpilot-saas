import { Router } from 'express';
import { CreateCohortSchema, JoinCohortSchema } from '@jobpilot/shared';
import { actor, requireAdmin, requireAuth, requireVerified } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import {
  createCohort,
  getMyCohort,
  joinCohort,
  leaveCohort,
  listAdminCohorts,
} from './cohort.service.js';

export const cohortRouter = Router();

cohortRouter.get(
  '/me',
  requireAuth,
  endpoint(async (req) => getMyCohort(actor(req).id)),
);

cohortRouter.post(
  '/join',
  requireAuth,
  requireVerified,
  limit(20),
  endpoint(async (req) => joinCohort(actor(req).id, JoinCohortSchema.parse(req.body))),
);

cohortRouter.delete(
  '/me',
  requireAuth,
  limit(20),
  endpoint(async (req) => leaveCohort(actor(req).id)),
);

cohortRouter.get(
  '/admin',
  requireAuth,
  requireAdmin,
  limit(60),
  endpoint(async () => listAdminCohorts()),
);

cohortRouter.post(
  '/admin',
  requireAuth,
  requireAdmin,
  limit(30),
  endpoint(async (req) => createCohort(CreateCohortSchema.parse(req.body)), 201),
);
