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
apiV1Router.use(['/auth', '/profile', '/resumes', '/job-preferences'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('origin');
  if (origin && !env.corsOrigins.includes(origin))
    return next(new AppError(403, 'INVALID_ORIGIN', 'Origin denied'));
  next();
});
apiV1Router.use('/auth', authRouter);
apiV1Router.use('/profile', profileRouter);
apiV1Router.use('/resumes', resumeRouter);
apiV1Router.use('/job-preferences', preferenceRouter);
