import { Router } from 'express';
import { z } from 'zod';
import { CreateSavedSearchSchema, UpdateSavedSearchSchema } from '@jobpilot/shared';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { create, list, remove, update } from './savedSearches.service.js';

export const savedSearchRouter = Router();
savedSearchRouter.use(requireAuth);
const id = z.string().uuid();
savedSearchRouter.get(
  '/',
  endpoint(async (req) => list(actor(req).id)),
);
savedSearchRouter.post(
  '/',
  limit(60),
  endpoint(async (req) => create(actor(req).id, CreateSavedSearchSchema.parse(req.body)), 201),
);
savedSearchRouter.patch(
  '/:id',
  limit(120),
  endpoint(async (req) =>
    update(actor(req).id, id.parse(req.params.id), UpdateSavedSearchSchema.parse(req.body)),
  ),
);
savedSearchRouter.delete(
  '/:id',
  limit(120),
  endpoint(async (req) => remove(actor(req).id, id.parse(req.params.id))),
);
