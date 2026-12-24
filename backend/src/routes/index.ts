import { billingRouter } from '../modules/billing/billing.routes.js';
import { interviewRouter } from '../modules/interview/interview.routes.js';
import { analyticsRouter } from '../modules/analytics/analytics.routes.js';
import { notificationsRouter } from '../modules/notifications/notifications.routes.js';
import {
  applicationsRouter,
  automationRouter,
} from '../modules/applications/applications.routes.js';
import { matchingRouter } from '../modules/matching/matching.routes.js';
import { jobsRouter } from '../modules/jobs/jobs.routes.js';
import { sourceRouter } from '../modules/job-sources/sources.routes.js';
import { preferenceRouter } from '../modules/job-preferences/preferences.routes.js';
import { resumeRouter } from '../modules/resumes/resume.routes.js';
import { savedSearchRouter } from '../modules/saved-searches/savedSearches.routes.js';
import { onboardingRouter } from '../modules/onboarding/onboarding.routes.js';
import { cohortRouter } from '../modules/growth/cohort.routes.js';
import { Router } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';
import { publicJobsRouter } from '../modules/public/publicJobs.routes.js';

import { authRouter } from '../modules/auth/auth.routes.js';
import { agentRouter } from '../modules/agent/agent.routes.js';
import { depthRouter, projectsRouter } from '../modules/projects/projects.routes.js';
import { profileRouter } from '../modules/profiles/profile.routes.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

export const apiV1Router = Router();

apiV1Router.use('/health', healthRouter);
apiV1Router.use('/public', publicJobsRouter);
apiV1Router.use(
  [
    '/admin',
    '/ai',
    '/billing',
    '/interview',
    '/projects',
    '/analytics',
    '/cohorts',
    '/activity',
    '/coach',
    '/notifications',
    '/saved-searches',
    '/onboarding',
    '/applications',
    '/automation',
    '/agent',
    '/matches',
    '/auth',
    '/profile',
    '/resumes',
    '/job-preferences',
    '/jobs',
    '/job-sources',
  ],
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin && !env.isAllowedCorsOrigin(origin))
      return next(new AppError(403, 'INVALID_ORIGIN', 'Origin denied'));
    next();
  },
);
import { adminRouter } from '../modules/admin/admin.routes.js';
import { maintenanceRouter } from '../modules/internal/maintenance.routes.js';
import { scheduledIngestionRouter } from '../modules/internal/ingestion.routes.js';
import { aiRouter } from '../modules/ai/ai.routes.js';
import { recordActivity, activityReport } from '../modules/admin/activity.js';
import { coach } from '../modules/ai/coach.js';
import { requireAuth, requireAdmin, requireVerified, actor } from '../modules/auth/session.js';
import { endpoint, limit } from '../utils/endpoint.js';
import { CoachRequest } from '@jobpilot/shared';
apiV1Router.post('/activity', requireAuth, limit(120), endpoint(recordActivity));
apiV1Router.get('/admin/activity', requireAuth, requireAdmin, limit(60), endpoint(activityReport));
apiV1Router.post(
  '/coach',
  requireAuth,
  requireVerified,
  limit(10),
  endpoint((req) => coach(actor(req).id, CoachRequest.parse(req.body), req.get('Idempotency-Key'))),
);
apiV1Router.use('/internal/maintenance', maintenanceRouter);
apiV1Router.use('/internal/ingestion', scheduledIngestionRouter);
apiV1Router.use('/admin', adminRouter);
apiV1Router.use('/ai', aiRouter);
apiV1Router.use('/auth', authRouter);
apiV1Router.use('/profile', profileRouter);
apiV1Router.use('/resumes', resumeRouter);
apiV1Router.use('/job-preferences', preferenceRouter);
apiV1Router.use('/jobs', jobsRouter);
apiV1Router.use('/job-sources', sourceRouter);
apiV1Router.use('/matches', matchingRouter);
apiV1Router.use('/applications', applicationsRouter);
apiV1Router.use('/automation', automationRouter);
apiV1Router.use('/agent', agentRouter);
apiV1Router.use('/billing', billingRouter);
apiV1Router.use('/interview', interviewRouter);
apiV1Router.use('/projects/repositories', projectsRouter);
apiV1Router.use('/projects', depthRouter);
apiV1Router.use('/analytics', analyticsRouter);
apiV1Router.use('/cohorts', cohortRouter);
apiV1Router.use('/notifications', notificationsRouter);
apiV1Router.use('/saved-searches', savedSearchRouter);
apiV1Router.use('/onboarding', onboardingRouter);
