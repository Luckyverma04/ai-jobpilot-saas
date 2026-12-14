import { Router } from 'express';
import { z } from 'zod';
import { JobSearchQuerySchema } from '@jobpilot/shared';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { search, detail, bookmark } from './jobs.service.js';
export const jobsRouter = Router();
jobsRouter.use(requireAuth);
const id = z.string().uuid();
jobsRouter.get(
  '/',
  endpoint(async (req) => search(actor(req).id, JobSearchQuerySchema.parse(req.query))),
);
jobsRouter.get(
  '/:jobId',
  endpoint(async (req) => detail(actor(req).id, id.parse(req.params.jobId))),
);
jobsRouter.post(
  '/:jobId/save',
  endpoint(async (req) => bookmark(actor(req).id, id.parse(req.params.jobId), true)),
);
jobsRouter.delete(
  '/:jobId/save',
  endpoint(async (req) => bookmark(actor(req).id, id.parse(req.params.jobId), false)),
);
