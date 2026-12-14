import { Router } from 'express';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { AnalyticsQuerySchema } from '@jobpilot/shared';
import { dashboard } from './analytics.service.js';
export const analyticsRouter = Router();
analyticsRouter.get(
  '/dashboard',
  requireAuth,
  endpoint(async (req) => dashboard(actor(req).id, AnalyticsQuerySchema.parse(req.query))),
);
