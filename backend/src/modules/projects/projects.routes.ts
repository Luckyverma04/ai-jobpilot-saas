import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AskRepositorySchema, ConnectRepositorySchema } from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { endpoint, limit, ResilientRateLimitStore } from '../../utils/endpoint.js';
import { actor, requireAuth } from '../auth/session.js';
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
      next(new AppError(429, 'RATE_LIMIT', 'Too many questions. Try again later.')),
  });

const repositoryId = (req: Request) => {
  const parsed = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success) throw new AppError(404, 'REPOSITORY_NOT_CONNECTED', 'Repository not found');
  return parsed.data;
};

projectsRouter.use(requireAuth, loadPolicy, requireInterviewPrepEnabled);

projectsRouter.get('/', limit(60), endpoint((req) => service.listRepositories(actor(req).id)));
projectsRouter.post(
  '/',
  limit(30),
  endpoint((req) => service.connectRepository(actor(req).id, ConnectRepositorySchema.parse(req.body).url), 201),
);
projectsRouter.get('/:id', limit(60), endpoint((req) => service.getRepository(actor(req).id, repositoryId(req))));
projectsRouter.post('/:id/refresh', limit(30), endpoint((req) => service.refreshRepository(actor(req).id, repositoryId(req))));
projectsRouter.delete('/:id', limit(20), endpoint((req) => service.deleteRepository(actor(req).id, repositoryId(req))));
projectsRouter.post(
  '/:id/ask',
  perUserHourly('project-ask', 30),
  endpoint((req) => service.askRepository(actor(req).id, repositoryId(req), AskRepositorySchema.parse(req.body).question)),
);
projectsRouter.post('/:id/ai-summary', limit(30), endpoint((req) => service.aiSummary(actor(req).id, repositoryId(req))));
