import { Router } from 'express';
import { z } from 'zod';
import { HiddenCompanyInputSchema, JobFeedbackSchema, JobSearchQuerySchema } from '@jobpilot/shared';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { search, detail, bookmark } from './jobs.service.js';
import {
  clearFeedback,
  hideCompany,
  listHiddenCompanies,
  setFeedback,
  unhideCompany,
} from './feedback.js';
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
  '/hidden-companies',
  endpoint(async (req) => listHiddenCompanies(actor(req).id)),
);
jobsRouter.post(
  '/hidden-companies',
  limit(60),
  endpoint(async (req) => hideCompany(actor(req).id, HiddenCompanyInputSchema.parse(req.body).company)),
);
jobsRouter.delete(
  '/hidden-companies',
  limit(60),
  endpoint(async (req) =>
    unhideCompany(actor(req).id, HiddenCompanyInputSchema.parse(req.body).company),
  ),
);
jobsRouter.put(
  '/:jobId/feedback',
  limit(300),
  endpoint(async (req) =>
    setFeedback(actor(req).id, id.parse(req.params.jobId), JobFeedbackSchema.parse(req.body)),
  ),
);
jobsRouter.delete(
  '/:jobId/feedback',
  limit(300),
  endpoint(async (req) => clearFeedback(actor(req).id, id.parse(req.params.jobId))),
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
