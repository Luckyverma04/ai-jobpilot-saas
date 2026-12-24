import { QueueName } from '@jobpilot/shared';
import { actor } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { enqueue, status } from '../../queues/tasks.js';
import { Router } from 'express';
import { requireAuth, requireVerified, requireAdmin } from '../auth/session.js';
import { limit } from '../../utils/endpoint.js';
import * as c from './applications.controller.js';
export const applicationsRouter = Router();
applicationsRouter.get('/outcome-tap', limit(60), c.outcomeTapPreview);
applicationsRouter.post('/outcome-tap', limit(60), c.outcomeTapSubmit);
applicationsRouter.use(requireAuth);
applicationsRouter.get('/', c.list);
applicationsRouter.post('/generate', requireVerified, limit(30), c.generate);
applicationsRouter.get('/calendar.ics', c.calendar);
applicationsRouter.get('/:applicationId/calendar.ics', c.calendarOne);
applicationsRouter.get('/:applicationId', c.detail);
applicationsRouter.put('/:applicationId', c.update);
applicationsRouter.patch('/:applicationId/status', c.status);
applicationsRouter.patch('/:applicationId/tracking', limit(120), c.track);
applicationsRouter.delete('/:applicationId', c.remove);
const throttle = limit(30);
applicationsRouter.post('/:applicationId/automate', requireVerified, throttle, c.automate);
applicationsRouter.post('/:applicationId/approve-submit', requireVerified, throttle, c.approve);
applicationsRouter.post('/:applicationId/resume', requireVerified, throttle, c.resumeDraft);
applicationsRouter.get('/:applicationId/screenshot', c.screenshot);
export const automationRouter = Router();
automationRouter.get('/logs', requireAuth, c.activity);
automationRouter.get(
  '/queue-status',
  requireAuth,
  endpoint(async (req) => status(actor(req).id)),
);
const queueLimit = limit(30);
for (const [path, name] of Object.entries({
  'job-sync': QueueName.JOB_SYNC,
  matching: QueueName.JOB_MATCHING,
  'application-prep': QueueName.APPLICATION_PREP,
  'browser-run': QueueName.BROWSER_AUTOMATION,
})) {
  automationRouter.post(
    '/enqueue/' + path,
    requireAuth,
    requireVerified,
    ...(name === QueueName.JOB_SYNC ? [requireAdmin] : []),
    queueLimit,
    endpoint(async (req) => enqueue(actor(req).id, name, req.body ?? {}), 202),
  );
}
