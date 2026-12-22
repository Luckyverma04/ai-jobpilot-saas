import { Router } from 'express';
import { z } from 'zod';
import {
  ExtractedJobsQuerySchema,
  UpdateIngestionSettingsSchema,
  UpdateRecruitmentSourceSchema,
} from '@jobpilot/shared';
import { endpoint, limit } from '../../utils/endpoint.js';
import { actor } from '../auth/session.js';
import {
  extractedJobs,
  ingestionActivity,
  ingestionOverview,
  updateIngestionSettings,
  updateRecruitmentSource,
} from './ingestion.service.js';

// Mounted inside adminRouter, which already requires a signed-in administrator.
// Every query is also limited to the administrator's own mailbox data.
export const ingestionRouter = Router();
const read = limit(300);
const write = limit(60);

ingestionRouter.get(
  '/',
  read,
  endpoint(async (req) => ingestionOverview(actor(req))),
);
ingestionRouter.patch(
  '/settings',
  write,
  endpoint(async (req) =>
    updateIngestionSettings(actor(req).id, UpdateIngestionSettingsSchema.parse(req.body)),
  ),
);
ingestionRouter.patch(
  '/sources/:id',
  write,
  endpoint(async (req) =>
    updateRecruitmentSource(
      actor(req).id,
      z.string().uuid().parse(req.params.id),
      UpdateRecruitmentSourceSchema.parse(req.body),
    ),
  ),
);
ingestionRouter.get(
  '/jobs',
  read,
  endpoint(async (req) => extractedJobs(actor(req).id, ExtractedJobsQuerySchema.parse(req.query))),
);
ingestionRouter.get(
  '/activity',
  read,
  endpoint(async (req) => ingestionActivity(actor(req).id)),
);
