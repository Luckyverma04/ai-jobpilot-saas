import { Router } from 'express';
import { z } from 'zod';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { listUserCheckpoints, resumeCheckpoint } from './checkpoints.js';

export const aiRouter = Router();
aiRouter.use(requireAuth);

aiRouter.get(
  '/checkpoints',
  limit(60),
  endpoint(async (req) => listUserCheckpoints(actor(req).id)),
);

aiRouter.post(
  '/checkpoints/:checkpointId/resume',
  requireVerified,
  limit(20),
  endpoint(async (req) => {
    z.strictObject({}).parse(req.body ?? {});
    return resumeCheckpoint(actor(req).id, z.string().uuid().parse(req.params.checkpointId));
  }),
);
