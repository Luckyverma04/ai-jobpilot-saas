import * as github from './githubApp.js';
import { GitHubCallbackSchema, PrivateRepositorySchema } from '@jobpilot/shared';
import { consistency, gaps } from './reports.js';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AskRepositorySchema, ConnectRepositorySchema } from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { endpoint, limit, ResilientRateLimitStore } from '../../utils/endpoint.js';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import { loadPolicy } from '../interview/controls.js';
import { requireInterviewPrepEnabled } from '../interview/interview.policy.js';
import * as service from './projects.service.js';

export const projectsRouter = Router();

// Per-user hourly allowance (the shared `limit` helper uses fixed 15 minute windows per IP).
const perUserHourly = (name: string, max: number) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new ResilientRateLimitStore(name),
    keyGenerator: (req) => actor(req).id,
    handler: (_req, _res, next) =>
      next(
        new AppError(
          429,
          'RATE_LIMIT',
          name === 'project-ask'
            ? 'Too many questions. Try again later.'
            : 'Too many requests. Try again later.',
        ),
      ),
  });

const repositoryId = (req: Request) => {
  const parsed = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success) throw new AppError(404, 'REPOSITORY_NOT_CONNECTED', 'Repository not found');
  return parsed.data;
};

projectsRouter.use(requireAuth, loadPolicy, requireInterviewPrepEnabled);

projectsRouter.get(
  '/',
  limit(60),
  endpoint((req) => service.listRepositories(actor(req).id)),
);
projectsRouter.post(
  '/',
  limit(30),
  endpoint(
    (req) => service.connectRepository(actor(req).id, ConnectRepositorySchema.parse(req.body).url),
    201,
  ),
);
projectsRouter.get(
  '/:id',
  limit(60),
  endpoint((req) => service.getRepository(actor(req).id, repositoryId(req))),
);
projectsRouter.post(
  '/:id/refresh',
  limit(30),
  endpoint((req) => service.refreshRepository(actor(req).id, repositoryId(req))),
);
projectsRouter.delete(
  '/:id',
  limit(20),
  endpoint((req) => service.deleteRepository(actor(req).id, repositoryId(req))),
);
projectsRouter.post(
  '/:id/ask',
  perUserHourly('project-ask', 30),
  endpoint((req) =>
    service.askRepository(
      actor(req).id,
      repositoryId(req),
      AskRepositorySchema.parse(req.body).question,
    ),
  ),
);
projectsRouter.post(
  '/:id/ai-summary',
  limit(30),
  endpoint((req) => service.aiSummary(actor(req).id, repositoryId(req))),
);

export const depthRouter = Router();
depthRouter.use('/github', (_req, _res, next) =>
  github.configured() ? next() : next(new AppError(404, 'NOT_FOUND', 'Not found')),
);
depthRouter.use(requireAuth, requireVerified, loadPolicy, requireInterviewPrepEnabled);
depthRouter.get(
  '/consistency',
  limit(40),
  perUserHourly('consistency', 80),
  endpoint((req) => consistency(actor(req).id)),
);
depthRouter.get(
  '/knowledge-gaps',
  limit(40),
  perUserHourly('gaps', 80),
  endpoint((req) => gaps(actor(req).id)),
);
depthRouter.use('/github', limit(40), perUserHourly('github-app', 80));
depthRouter.post(
  '/github/start',
  endpoint((req) => github.start(actor(req).id)),
);
depthRouter.post(
  '/github/callback',
  endpoint((req) => {
    const { code, state } = GitHubCallbackSchema.parse(req.body);
    return github.finish(actor(req).id, state, code);
  }),
);
const page = z.coerce.number().int().min(1).max(10000).default(1);
depthRouter.get(
  '/github/repositories',
  endpoint((req) =>
    github.choices(actor(req).id, page.parse(req.query.installation), page.parse(req.query.page)),
  ),
);
depthRouter.post(
  '/github/repositories',
  limit(20),
  endpoint(
    (req) =>
      service.connectRepository(
        actor(req).id,
        'https://github.com/' + PrivateRepositorySchema.parse(req.body).fullName,
        true,
      ),
    201,
  ),
);
depthRouter.delete(
  '/github',
  limit(10),
  endpoint((req) => github.disconnect(actor(req).id)),
);
