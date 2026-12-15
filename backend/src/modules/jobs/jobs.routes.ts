import { Router } from 'express';
import { z } from 'zod';
import { JobSearchQuerySchema } from '@jobpilot/shared';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { search, detail, bookmark } from './jobs.service.js';
export const jobsRouter = Router();
jobsRouter.use(requireAuth);
import {
  ImportJobSchema,
  ImportPreviewRequestSchema,
  QuickSearchJobsSchema,
} from '@jobpilot/shared';
import { manual, previewImportUrl, quickSearch, seed, workflow } from './imports.js';
jobsRouter.post(
  '/sources/seed-curated',
  limit(10),
  endpoint(async (req) => seed(actor(req).id)),
);
jobsRouter.post(
  '/quick-search',
  requireVerified,
  limit(20),
  endpoint(async (req) => quickSearch(actor(req).id, QuickSearchJobsSchema.parse(req.body))),
);
jobsRouter.post(
  '/import-preview',
  limit(20),
  endpoint(async (req) => previewImportUrl(ImportPreviewRequestSchema.parse(req.body).url)),
);
jobsRouter.post(
  '/import',
  (req, res, next) => (req.body?.match === true ? requireVerified(req, res, next) : next()),
  limit(40),
  endpoint(async (req) => manual(actor(req).id, ImportJobSchema.parse(req.body))),
);
jobsRouter.get(
  '/workflow',
  endpoint(async (req) => workflow(actor(req).id)),
);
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
