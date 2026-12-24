import { Router } from 'express';
import { actor, requireAuth } from '../auth/session.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { NotificationListQuerySchema, UpdateNotificationPreferenceSchema } from '@jobpilot/shared';
import { getPreferences, unsubscribe, updatePreferences } from './preferences.js';
import { z } from 'zod';
import { list, change, readAll } from './notifications.service.js';
export const notificationsRouter = Router();
// Public, token-authenticated opt-out used by email links. Always answers the same way.
// GET only shows a confirmation form: mail scanners and link previews prefetch GET links,
// so the preference change happens on POST from that form.
const page = (body: string) =>
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI JobPilot</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">' +
  body +
  '</body>';
const unsubscribeToken = (req: { query: Record<string, unknown>; body?: unknown }) => {
  const form = (req.body ?? {}) as Record<string, unknown>;
  // `t` is the short form used in emails (system mail redacts `token=` values).
  const raw = form.t ?? req.query.token ?? req.query.t;
  const token = typeof raw === 'string' ? raw : '';
  // Only a well-formed token is echoed back into the page; it is hex, so it needs no escaping.
  return /^[0-9a-f]{64}$/.test(token) ? token : '';
};
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
notificationsRouter.get(
  '/unsubscribe',
  limit(30),
  asyncHandler(async (req, res) => {
    const token = unsubscribeToken(req);
    res
      .status(200)
      .set(noStore)
      .type('html')
      .send(
        page(
          '<h1>Stop AI JobPilot emails?</h1><p>This turns off digest, follow-up, and weekly summary emails. In-app notifications continue, and you can change this any time in Settings.</p>' +
            '<form method="post" action="unsubscribe"><input type="hidden" name="t" value="' +
            token +
            '"><button type="submit">Unsubscribe</button></form>',
        ),
      );
  }),
);
notificationsRouter.post(
  '/unsubscribe',
  limit(30),
  asyncHandler(async (req, res) => {
    await unsubscribe(unsubscribeToken(req));
    res
      .status(200)
      .set(noStore)
      .type('html')
      .send(
        page(
          '<h1>Email preferences updated</h1><p>If that link was valid, you will no longer receive digest, follow-up, or weekly summary emails from AI JobPilot. You can change this any time in Settings.</p>',
        ),
      );
  }),
);
notificationsRouter.use(requireAuth);
notificationsRouter.get(
  '/preferences',
  endpoint(async (req) => getPreferences(actor(req).id)),
);
notificationsRouter.patch(
  '/preferences',
  limit(60),
  endpoint(async (req) =>
    updatePreferences(actor(req).id, UpdateNotificationPreferenceSchema.parse(req.body)),
  ),
);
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
