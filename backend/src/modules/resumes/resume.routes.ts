import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  ApplyResumeToProfileSchema,
  SetDefaultResumeSchema,
  UpdateParsedResumeSchema,
  ResumeUploadSchema,
} from '@jobpilot/shared';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { storage, readSigned } from '../../services/storage/index.js';
import { env } from '../../config/env.js';
import { upload } from './upload.js';
import {
  list,
  detail,
  version,
  create,
  remove,
  setDefault,
  edit,
  reparse,
} from './resume.service.js';
import { apply } from './sync.service.js';

export const resumeRouter = Router();
resumeRouter.use(requireAuth);
const id = (req: Request) => z.string().uuid().parse(req.params.resumeId);
const key = (req: Request) => ({
  userId: actor(req).id,
  resumeId: id(req),
  id: z.string().uuid().parse(req.params.versionId),
});
const path = '/:resumeId/versions/:versionId';
const throttle = limit(30);
resumeRouter.get(
  '/limits',
  endpoint(async () => ({ maxMB: env.MAX_RESUME_SIZE_MB })),
);
resumeRouter.get(
  '/',
  endpoint(async (req) => list(actor(req).id)),
);
resumeRouter.get(
  '/:resumeId',
  endpoint(async (req) => detail(actor(req).id, id(req))),
);
resumeRouter.post(
  '/',
  throttle,
  upload,
  endpoint(async (req) => create(actor(req).id, req.file, ResumeUploadSchema.parse(req.body)), 201),
);
resumeRouter.post(
  '/:resumeId/versions',
  throttle,
  upload,
  endpoint(async (req) => {
    z.object({}).strict().parse(req.body);
    return create(actor(req).id, req.file, { resumeId: id(req) });
  }, 201),
);
resumeRouter.patch(
  '/:resumeId/default',
  endpoint(async (req) => {
    SetDefaultResumeSchema.parse(req.body ?? {});
    return setDefault(actor(req).id, id(req));
  }),
);
resumeRouter.delete(
  '/:resumeId',
  endpoint(async (req) => remove(actor(req).id, id(req))),
);
resumeRouter.get(
  path + '/download-url',
  endpoint(async (req) => storage.sign(actor(req).id, await version(key(req)))),
);
resumeRouter.get(
  path + '/download',
  asyncHandler(async (req, res) => {
    const row = await version(key(req));
    const content = await readSigned(
      actor(req).id,
      row,
      z.coerce.number().parse(req.query.expires),
      z.string().parse(req.query.signature),
    );
    res.attachment(row.originalFileName).type(row.mimeType).send(content);
  }),
);
resumeRouter.put(
  path + '/parsed-data',
  endpoint(async (req) => edit(key(req), UpdateParsedResumeSchema.parse(req.body).structuredData)),
);
resumeRouter.post(
  path + '/reparse',
  requireVerified,
  throttle,
  endpoint(async (req) => reparse(key(req))),
);
resumeRouter.post(
  path + '/apply-to-profile',
  endpoint(async (req) => apply(key(req), ApplyResumeToProfileSchema.parse(req.body))),
);
