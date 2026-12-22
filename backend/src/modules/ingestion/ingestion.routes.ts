import { Router } from 'express';
import { z } from 'zod';
import {
  DigestResultSchema,
  ExtractedJobsQuerySchema,
  GmailCallbackSchema,
  GmailDisconnectSchema,
  SyncRequestSchema,
  SyncResultSchema,
  UpdateIngestionSettingsSchema,
  UpdateRecruitmentSourceSchema,
} from '@jobpilot/shared';
import { endpoint, limit } from '../../utils/endpoint.js';
import { recordAdminAudit } from '../ai/controlCenter.js';
import { actor } from '../auth/session.js';
import {
  AUDIT_TARGET,
  extractedJobs,
  ingestionActivity,
  ingestionOverview,
  updateIngestionSettings,
  updateRecruitmentSource,
  whenReady,
} from './ingestion.service.js';
import { sendJobDigest } from './digest.js';
import { disconnect, finishConnection, startConnection } from './gmailOAuth.js';
import { syncGmail } from './sync.js';

// Mounted inside adminRouter, which already requires a signed-in administrator.
// Every query is also limited to the administrator's own mailbox data.
export const ingestionRouter = Router();
const read = limit(300);
const write = limit(60);
// A long first scan is one request per slice.
const slices = limit(120);

ingestionRouter.get(
  '/',
  read,
  endpoint(async (req) => ingestionOverview(actor(req))),
);
ingestionRouter.patch(
  '/settings',
  write,
  endpoint(async (req) =>
    updateIngestionSettings(actor(req).id, UpdateIngestionSettingsSchema.parse(req.body)),
  ),
);
ingestionRouter.patch(
  '/sources/:id',
  write,
  endpoint(async (req) =>
    updateRecruitmentSource(
      actor(req).id,
      z.string().uuid().parse(req.params.id),
      UpdateRecruitmentSourceSchema.parse(req.body),
    ),
  ),
);
ingestionRouter.get(
  '/jobs',
  read,
  endpoint(async (req) => extractedJobs(actor(req).id, ExtractedJobsQuerySchema.parse(req.query))),
);
ingestionRouter.get(
  '/activity',
  read,
  endpoint(async (req) => ingestionActivity(actor(req).id)),
);

const audit = (adminUserId: string, action: string, summary: string) =>
  recordAdminAudit({
    adminUserId,
    action,
    targetType: AUDIT_TARGET,
    targetId: adminUserId,
    summary,
  });
ingestionRouter.post(
  '/gmail/start',
  write,
  endpoint(async (req) => whenReady(() => startConnection(actor(req).id))),
);
ingestionRouter.post(
  '/gmail/callback',
  write,
  endpoint(async (req) => {
    const { state, code } = GmailCallbackSchema.parse(req.body);
    const { id } = actor(req);
    const result = await finishConnection(id, state, code);
    await audit(id, 'GMAIL_CONNECTED', 'Gmail connected with read-only access');
    return result;
  }),
);
ingestionRouter.post(
  '/gmail/disconnect',
  write,
  endpoint(async (req) => {
    const { deleteData } = GmailDisconnectSchema.parse(req.body);
    const { id } = actor(req);
    const result = await whenReady(() => disconnect(id, deleteData));
    await audit(
      id,
      'GMAIL_DISCONNECTED',
      deleteData ? 'Gmail disconnected and its data deleted' : 'Gmail disconnected',
    );
    return result;
  }),
);
ingestionRouter.post(
  '/sync',
  slices,
  endpoint(async (req) => {
    const { sourceId, history } = SyncRequestSchema.parse(req.body);
    return SyncResultSchema.parse(
      await whenReady(() =>
        syncGmail(actor(req).id, {
          sourceId,
          trigger: history ? 'HISTORICAL' : 'MANUAL',
        }),
      ),
    );
  }),
);
ingestionRouter.post(
  '/digest',
  limit(10),
  endpoint(async (req) =>
    DigestResultSchema.parse(await whenReady(() => sendJobDigest(actor(req).id))),
  ),
);
