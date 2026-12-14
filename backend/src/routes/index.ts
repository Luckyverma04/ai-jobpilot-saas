import { billingRouter } from '../modules/billing/billing.routes.js';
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
import { Router } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';

import { authRouter } from '../modules/auth/auth.routes.js';
import { profileRouter } from '../modules/profiles/profile.routes.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

export const apiV1Router = Router();

apiV1Router.use('/health', healthRouter);
apiV1Router.use(
  [
    '/admin',
    '/billing',
    '/analytics',
    '/notifications',
    '/applications',
    '/automation',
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
    if (origin && !env.corsOrigins.includes(origin))
      return next(new AppError(403, 'INVALID_ORIGIN', 'Origin denied'));
    next();
  },
);
import { adminRouter } from '../modules/admin/admin.routes.js';
apiV1Router.use('/admin', adminRouter);
apiV1Router.use('/auth', authRouter);
apiV1Router.use('/profile', profileRouter);
apiV1Router.use('/resumes', resumeRouter);
apiV1Router.use('/job-preferences', preferenceRouter);
apiV1Router.use('/jobs', jobsRouter);
apiV1Router.use('/job-sources', sourceRouter);
apiV1Router.use('/matches', matchingRouter);
apiV1Router.use('/applications', applicationsRouter);
apiV1Router.use('/automation', automationRouter);
apiV1Router.use('/billing', billingRouter);
apiV1Router.use('/analytics', analyticsRouter);
apiV1Router.use('/notifications', notificationsRouter);
