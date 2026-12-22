import { Router } from 'express';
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
    return runDueIngestion(50_000);
  }),
);
