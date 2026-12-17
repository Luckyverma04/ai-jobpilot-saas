import { z } from 'zod';
import { MatchCandidateJobsRequestSchema, MatchFeedQuerySchema } from '@jobpilot/shared';
import { actor } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import * as service from './matching.service.js';
const id = z.string().uuid();
export const feed = endpoint(async (req) =>
  service.feed(actor(req).id, MatchFeedQuerySchema.parse(req.query)),
);
export const summary = endpoint(async (req) => service.summary(actor(req).id));
export const score = endpoint(async (req) =>
  service.score(actor(req).id, MatchCandidateJobsRequestSchema.parse(req.body ?? {}), {
    operationId: id.optional().parse(req.get('Idempotency-Key')),
  }),
);
export const detail = endpoint(async (req) =>
  service.detail(actor(req).id, id.parse(req.params.jobId)),
);
export const remove = endpoint(async (req) =>
  service.remove(actor(req).id, id.parse(req.params.jobId)),
);
