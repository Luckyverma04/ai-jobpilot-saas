import { Router } from 'express';
import { z } from 'zod';
import { CreateJobSourceSchema, UpdateJobSourceSchema } from '@jobpilot/shared';
import { requireAdmin, requireAuth } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { sources, register, change, syncOne, syncAll } from './sources.service.js';

export const sourceRouter = Router();
sourceRouter.use(requireAuth);
const throttle = limit(40);
sourceRouter.get(
  '/',
  endpoint(async () => sources()),
);
sourceRouter.post(
  '/',
  requireAdmin,
  throttle,
  endpoint(async (req) => register(CreateJobSourceSchema.parse(req.body)), 201),
);
sourceRouter.patch(
  '/:sourceId',
  requireAdmin,
  throttle,
  endpoint(async (req) =>
    change(z.string().uuid().parse(req.params.sourceId), UpdateJobSourceSchema.parse(req.body)),
  ),
);
sourceRouter.post(
  '/sync-all',
  requireAdmin,
  limit(6),
  endpoint(async () => syncAll()),
);
sourceRouter.post(
  '/:sourceId/sync',
  requireAdmin,
  throttle,
  endpoint(async (req) => syncOne(z.string().uuid().parse(req.params.sourceId))),
);
