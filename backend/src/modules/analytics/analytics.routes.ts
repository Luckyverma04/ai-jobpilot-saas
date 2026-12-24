import express, { Router } from 'express';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { AnalyticsQuerySchema } from '@jobpilot/shared';
import { advancedAnalytics, dashboard } from './analytics.service.js';
import { recordFirstPartyAnalyticsEvent } from './analytics.events.js';
export const analyticsRouter = Router();
analyticsRouter.post(
  '/events',
  limit(120),
  express.text({ type: 'text/plain', limit: '4kb' }),
  endpoint(async (req) => recordFirstPartyAnalyticsEvent(req.body), 202),
);
analyticsRouter.get(
  '/dashboard',
  requireAuth,
  endpoint(async (req) => dashboard(actor(req).id, AnalyticsQuerySchema.parse(req.query))),
);
analyticsRouter.get(
  '/advanced',
  requireAuth,
  endpoint(async (req) => advancedAnalytics(actor(req).id)),
);
