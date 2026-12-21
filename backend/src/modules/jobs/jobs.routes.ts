import { Router } from 'express';
import { z } from 'zod';
import {
  CompanyWatchInputSchema,
  HiddenCompanyInputSchema,
  JobFeedbackSchema,
  JobReportInputSchema,
  JobSearchQuerySchema,
} from '@jobpilot/shared';
import { getDiscoveryProfile, resetDiscoveryProfile } from './discoveryProfile.js';
import { listWatched, unwatchCompany, watchCompany } from './watch.js';
import { reportJob } from './reports.js';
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
jobsRouter.get(
  '/discovery-profile',
  endpoint(async (req) => getDiscoveryProfile(actor(req).id)),
);
jobsRouter.delete(
  '/discovery-profile',
  limit(30),
  endpoint(async (req) => resetDiscoveryProfile(actor(req).id)),
);
jobsRouter.get(
  '/companies/watched',
  endpoint(async (req) => listWatched(actor(req).id)),
);
jobsRouter.post(
  '/companies/:key/watch',
  limit(120),
  endpoint(async (req) =>
    watchCompany(
      actor(req).id,
      z.string().min(1).max(400).parse(req.params.key),
      CompanyWatchInputSchema.parse(req.body ?? {}).displayName,
    ),
  ),
);
jobsRouter.delete(
  '/companies/:key/watch',
  limit(120),
  endpoint(async (req) => unwatchCompany(actor(req).id, z.string().min(1).max(400).parse(req.params.key))),
);
jobsRouter.post(
  '/:jobId/report',
  limit(30),
  endpoint(async (req) =>
    reportJob(actor(req).id, id.parse(req.params.jobId), JobReportInputSchema.parse(req.body)),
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
