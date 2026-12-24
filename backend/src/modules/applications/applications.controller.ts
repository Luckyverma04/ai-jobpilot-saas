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
import {
  outcomeLabel,
  previewOutcomeTap,
  redeemOutcomeTap,
  type OutcomeTapAction,
} from './outcomes.js';
import { env } from '../../config/env.js';
const uid = (req: Request) => actor(req).id;
const tapPage = (body: string) =>
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI JobPilot</title><body style="font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem">' +
  body +
  '</body>';
const escHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tapTokenFrom = (req: Request) => {
  const form = (req.body ?? {}) as Record<string, unknown>;
  const raw = form.ot ?? req.query.ot;
  return typeof raw === 'string' ? raw : '';
};
const noStoreHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

const alreadyUpdatedPage = () =>
  tapPage(
    '<p>This application was already updated. Open <a href="' +
      escHtml(env.APP_BASE_URL.replace(/\/$/, '') + '/applications') +
      '">Applications</a> to change it.</p>',
  );

export const outcomeTapPreview = asyncHandler(async (req, res) => {
  const preview = await previewOutcomeTap(tapTokenFrom(req));
  if (!preview.valid) {
    if ('reason' in preview) {
      res.status(200).set(noStoreHeaders).type('html').send(alreadyUpdatedPage());
      return;
    }
    res
      .status(200)
      .set(noStoreHeaders)
      .type('html')
      .send(
        tapPage(
          '<h1>Link expired or already used</h1><p>This one-tap outcome link is invalid, expired, or already used. Open <a href="' +
            escHtml(env.APP_BASE_URL.replace(/\/$/, '') + '/applications') +
            '">Applications</a> while signed in to update your tracker.</p>',
        ),
      );
    return;
  }
  const label = outcomeLabel(preview.action as OutcomeTapAction);
  res
    .status(200)
    .set(noStoreHeaders)
    .type('html')
    .send(
      tapPage(
        '<h1>Any update on ' +
          escHtml(preview.jobTitle) +
          ' at ' +
          escHtml(preview.companyName) +
          '?</h1><p>Confirm updating this application outcome to <strong>' +
          escHtml(label) +
          '</strong>. This does not sign you in.</p>' +
          '<form method="post" action="outcome-tap"><input type="hidden" name="ot" value="' +
          escHtml(preview.rawToken) +
          '"><button type="submit">Confirm: ' +
          escHtml(label) +
          '</button></form>',
      ),
    );
});

export const outcomeTapSubmit = asyncHandler(async (req, res) => {
  const result = await redeemOutcomeTap(tapTokenFrom(req));
  const appsUrl = env.APP_BASE_URL.replace(/\/$/, '') + '/applications';
  if (!result.updated) {
    if ('reason' in result) {
      res.status(200).set(noStoreHeaders).type('html').send(alreadyUpdatedPage());
      return;
    }
    res
      .status(200)
      .set(noStoreHeaders)
      .type('html')
      .send(
        tapPage(
          '<h1>No changes made</h1><p>This outcome link has already been used or expired. Visit <a href="' +
            escHtml(appsUrl) +
            '">Applications</a> anytime to update your tracker.</p>',
        ),
      );
    return;
  }
  const label = outcomeLabel(result.action);
  res
    .status(200)
    .set(noStoreHeaders)
    .type('html')
    .send(
      tapPage(
        '<h1>Application updated</h1><p>' +
          escHtml(result.jobTitle) +
          ' at ' +
          escHtml(result.companyName) +
          ' recorded as <strong>' +
          escHtml(label) +
          '</strong>.</p><p><a href="' +
          escHtml(appsUrl) +
          '">Open Applications</a></p>',
      ),
    );
});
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
