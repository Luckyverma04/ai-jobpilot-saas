import { Router, type Request } from 'express';
import * as studio from './studio.service.js';
import {
  AnalysisInput,
  TailorInput,
  ImproveInput,
  DerivedInput,
  DerivedPatch,
  CompareInput,
  CompareDraftInput,
  LinkDerivedInput,
} from '@jobpilot/shared';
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
// Studio reads and writes must not consume upload or generation capacity.
const studioReads = limit(60);
const studioWrites = limit(30);
const wording = limit(15);
const uid = (req: Request) => actor(req).id;
const derivedId = (req: Request) => z.string().uuid().parse(req.params.id);
resumeRouter.get(
  '/compare',
  studioReads,
  endpoint(async (req) => {
    const { a, b, jobId } = CompareInput.parse(req.query);
    return studio.compare(uid(req), a, b, jobId);
  }),
);
resumeRouter.post(
  path + '/compare-draft',
  studioReads,
  endpoint(async (req) => {
    const { jobId, acceptedLines } = CompareDraftInput.parse(req.body);
    return studio.compareDraft(key(req), acceptedLines, jobId);
  }),
);
resumeRouter.post(
  '/bullets/improve',
  requireVerified,
  wording,
  endpoint(async (req) => {
    const { versionId, text, useAi } = ImproveInput.parse(req.body);
    return studio.improveLine(uid(req), versionId, text, useAi);
  }),
);
resumeRouter.post(
  path + '/analysis',
  studioReads,
  endpoint(async (req) => studio.analyze(key(req), AnalysisInput.parse(req.body ?? {}).jobId)),
);
resumeRouter.get(
  path + '/keywords',
  studioReads,
  endpoint(
    async (req) =>
      (await studio.analyze(key(req), AnalysisInput.required().parse(req.query).jobId)).keywords,
  ),
);
resumeRouter.post(
  path + '/tailor',
  requireVerified,
  wording,
  endpoint(async (req) => {
    const { jobId, useAi } = TailorInput.parse(req.body);
    return studio.tailor(key(req), jobId, useAi);
  }),
);
resumeRouter.get(
  '/:resumeId/improvement-plan',
  studioReads,
  endpoint(async (req) => {
    const q = AnalysisInput.extend({ versionId: z.string().uuid().optional() }).parse(req.query);
    return studio.plan(uid(req), id(req), q.jobId, q.versionId);
  }),
);
resumeRouter.get(
  '/:resumeId/derived',
  studioReads,
  endpoint(async (req) => studio.listDerived(uid(req), id(req))),
);
resumeRouter.post(
  '/:resumeId/derived',
  studioWrites,
  endpoint(async (req) => studio.save(uid(req), id(req), DerivedInput.parse(req.body)), 201),
);
resumeRouter.get(
  '/derived/:id',
  studioReads,
  endpoint(async (req) => studio.derived(uid(req), derivedId(req))),
);
resumeRouter.patch(
  '/derived/:id',
  studioWrites,
  endpoint(async (req) =>
    studio.change(uid(req), derivedId(req), DerivedPatch.partial().parse(req.body)),
  ),
);
resumeRouter.delete(
  '/derived/:id',
  studioWrites,
  endpoint(async (req) => studio.change(uid(req), derivedId(req))),
);
resumeRouter.post(
  '/derived/:id/application',
  studioWrites,
  endpoint(async (req) =>
    studio.link(uid(req), derivedId(req), LinkDerivedInput.parse(req.body).applicationId),
  ),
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
