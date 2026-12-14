import { Router } from 'express';
import { actor, requireAuth } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { NotificationListQuerySchema } from '@jobpilot/shared';
import { z } from 'zod';
import { list, change, readAll } from './notifications.service.js';
export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);
const id = z.string().uuid();
const empty = z.strictObject({});
notificationsRouter.get(
  '/',
  endpoint(async (req) => list(actor(req).id, NotificationListQuerySchema.parse(req.query))),
);
notificationsRouter.post(
  '/read-all',
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return readAll(actor(req).id);
  }),
);
notificationsRouter.patch(
  '/:notificationId/read',
  endpoint(async (req) => {
    empty.parse(req.body ?? {});
    return change(actor(req).id, id.parse(req.params.notificationId));
  }),
);
notificationsRouter.delete(
  '/:notificationId',
  endpoint(async (req) => change(actor(req).id, id.parse(req.params.notificationId), true)),
);
