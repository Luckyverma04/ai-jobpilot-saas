import { Router } from 'express';
import { env } from '../../config/env.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { runDueIngestion } from '../ingestion/scheduled.js';
import { authorizeCron } from './maintenance.routes.js';

/** Separate from maintenance, so Gmail synchronization never starts the job provider sync. */
export const scheduledIngestionRouter = Router();
scheduledIngestionRouter.all(
  '/run',
  limit(30),
  endpoint(async (req, res) => {
    authorizeCron(req, res);
    if (env.DISABLE_SCHEDULED_JOBS) return { status: 'DISABLED' };
    return runDueIngestion(50_000);
  }),
);
