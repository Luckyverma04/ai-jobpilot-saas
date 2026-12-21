import type { Request } from 'express';
import { z } from 'zod';
import {
  GenerateApplicationPackageSchema,
  UpdateApplicationDraftSchema,
  ManualStatusSchema,
  LogQuerySchema,
  ApplicationListQuerySchema,
  TriggerBrowserApplySchema,
  ApplicationTrackingSchema,
} from '@jobpilot/shared';
import { actor } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { AppError } from '../../utils/AppError.js';
import * as service from './applications.service.js';
import { interviewCalendar } from './calendar.js';
import { run, logs } from '../automation/automation.service.js';
import { readShot, validPreview } from '../automation/screenshots.js';
import { resumeApplicationFromCheckpoint } from '../ai/checkpoints.js';
const uid = (req: Request) => actor(req).id;
const id = (req: Request) => z.string().uuid().parse(req.params.applicationId);
export const list = endpoint(async (req) =>
  service.list(uid(req), ApplicationListQuerySchema.parse(req.query)),
);
export const detail = endpoint(async (req) => service.detail(uid(req), id(req)));
export const generate = endpoint(async (req) =>
  service.generate(uid(req), GenerateApplicationPackageSchema.parse(req.body)),
);
export const update = endpoint(async (req) =>
  service.update(uid(req), id(req), UpdateApplicationDraftSchema.parse(req.body)),
);
export const status = endpoint(async (req) =>
  service.status(uid(req), id(req), ManualStatusSchema.parse(req.body).status),
);
export const track = endpoint(async (req) =>
  service.track(uid(req), id(req), ApplicationTrackingSchema.parse(req.body)),
);
const sendCalendar = (single: boolean) =>
  asyncHandler(async (req, res) => {
    const body = await interviewCalendar(uid(req), single ? id(req) : undefined);
    res
      .set({
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'attachment; filename="interviews.ics"',
        'Cache-Control': 'no-store',
      })
      .send(body);
  });
export const calendar = sendCalendar(false);
export const calendarOne = sendCalendar(true);
export const remove = endpoint(async (req) => service.remove(uid(req), id(req)));
export const automate = endpoint(async (req) => {
  const body = TriggerBrowserApplySchema.partial({ applicationId: true }).parse(req.body ?? {});
  if (body.applicationId && body.applicationId !== id(req))
    throw new AppError(400, 'INVALID_ID', 'Application ID mismatch');
  return run(uid(req), { ...body, applicationId: id(req) });
});
export const approve = endpoint(async (req) => {
  z.strictObject({}).parse(req.body ?? {});
  return run(uid(req), { applicationId: id(req) }, true);
});
export const resumeDraft = endpoint(async (req) => {
  z.strictObject({}).parse(req.body ?? {});
  return resumeApplicationFromCheckpoint(uid(req), id(req));
});
export const activity = endpoint(async (req) => logs(uid(req), LogQuerySchema.parse(req.query)));
export const screenshot = asyncHandler(async (req, res) => {
  const userId = uid(req);
  const row = await service.find(userId, id(req));
  const missing = () => new AppError(404, 'NO_IMAGE', 'Preview unavailable');
  if (!row.screenshotKey || !validPreview(userId, row.screenshotKey, req.query)) throw missing();
  const bytes = await readShot(userId, row.screenshotKey).catch(() => {
    throw missing();
  });
  res.set('Cache-Control', 'private, no-store').type('png').send(bytes);
});
