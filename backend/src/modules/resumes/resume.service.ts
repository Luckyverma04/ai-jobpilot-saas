import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ParsedResumeContent } from '@jobpilot/shared';

import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { afterCommit } from '../../services/storage/cleanup.js';
import { storage, storageKey, eraseFiles } from '../../services/storage/index.js';
import { markCheckpointCompleted, recordRecoverableCheckpoint } from '../ai/checkpoints.js';
import { parseResume } from '../ai/resumeParser.service.js';
import { currentPrivacyReason } from '../ai/privacy.js';
import { db, lock } from '../auth/session.js';
import { assertResumeStorageQuota } from '../billing/entitlements.js';
import { extract } from './upload.js';

export type VersionKey = { userId: string; resumeId: string; id: string };
export function serialized<T>(userId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      return fn(tx);
    },
    { timeout: 30000 },
  );
}
const meta = {
  id: true,
  resumeId: true,
  versionNumber: true,
  originalFileName: true,
  fileType: true,
  mimeType: true,
  fileSizeBytes: true,
  parseStatus: true,
  parseError: true,
  aiModel: true,
  createdAt: true,
  updatedAt: true,
} as const;
function select(userId: string) {
  return {
    id: true,
    userId: true,
    title: true,
    targetRole: true,
    isDefault: true,
    activeVersionId: true,
    createdAt: true,
    updatedAt: true,
    activeVersion: { select: { ...meta, userId: true } },
    _count: { select: { versions: { where: { userId } } } },
  } as const;
}
function present<
  T extends {
    userId: string;
    _count: { versions: number };
    activeVersion: { userId: string } | null;
  },
>(uid: string, row: T) {
  assertOwnership(uid, row);
  const { userId: _userId, _count, activeVersion, ...rest } = row;
  if (!activeVersion) return { ...rest, versionCount: _count.versions, activeVersion: null };
  assertOwnership(uid, activeVersion);
  const { userId: _owner, ...metadata } = activeVersion;
  return { ...rest, versionCount: _count.versions, activeVersion: metadata };
}
export async function list(userId: string) {
  const rows = await db().resume.findMany({
    where: { userId, deletedAt: null },
    select: select(userId),
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
  });
  return rows.map((row) => present(userId, row));
}
export async function detail(userId: string, id: string) {
  const row = await db().resume.findFirst({
    where: { userId, id, deletedAt: null },
    select: {
      ...select(userId),
      versions: {
        where: { userId, resumeId: id },
        orderBy: { versionNumber: 'desc' },
        select: {
          ...meta,
          extractedText: true,
          parsedData: { select: { userId: true, structuredData: true, userEdited: true } },
        },
      },
    },
  });
  assertOwnership(userId, row);
  const { versions, ...rest } = row;
  // Explain a built-in-rules extraction when AI is currently off for this user's data.
  const privacyReason = versions.some((v) => v.aiModel === 'DETERMINISTIC_FALLBACK')
    ? await currentPrivacyReason(userId)
    : null;
  return {
    ...present(userId, rest),
    ...(privacyReason ? { privacyReason } : {}),
    versions: versions.map(({ parsedData, ...version }) => {
      if (parsedData) assertOwnership(userId, parsedData);
      return {
        ...version,
        parsedData: parsedData
          ? { structuredData: parsedData.structuredData, userEdited: parsedData.userEdited }
          : null,
      };
    }),
  };
}
export async function version(key: VersionKey, tx: Prisma.TransactionClient = db()) {
  const row = await tx.resumeVersion.findFirst({
    where: { ...key, resume: { userId: key.userId, deletedAt: null } },
  });
  assertOwnership(key.userId, row);
  return row;
}
export async function owned(tx: Prisma.TransactionClient, userId: string, id: string) {
  const row = await tx.resume.findFirst({ where: { userId, id, deletedAt: null } });
  assertOwnership(userId, row);
  return row;
}
async function unset(tx: Prisma.TransactionClient, userId: string) {
  await tx.resume.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
}
export async function setDefault(userId: string, id: string) {
  await serialized(userId, async (tx) => {
    await owned(tx, userId, id);
    await unset(tx, userId);
    await tx.resume.update({ where: { id, userId }, data: { isDefault: true } });
  });
  return { ok: true };
}
export async function remove(userId: string, id: string) {
  await serialized(userId, async (tx) => {
    await owned(tx, userId, id);
    await eraseFiles(tx, userId, id);
  });
  await afterCommit(db(), userId);
  return { ok: true };
}
async function save(
  tx: Prisma.TransactionClient,
  key: VersionKey,
  structuredData: ParsedResumeContent,
  userEdited: boolean,
) {
  const where = { resumeVersionId: key.id, userId: key.userId };
  const data = { structuredData: structuredData as Prisma.InputJsonObject, userEdited };
  await tx.resumeParsedData.upsert({
    where: { resumeVersionId_userId: where },
    create: { ...where, ...data },
    update: data,
  });
}
export async function edit(key: VersionKey, data: ParsedResumeContent) {
  await serialized(key.userId, async (tx) => {
    await version(key, tx);
    await tx.resumeVersion.update({
      where: { ...key },
      data: { parseStatus: 'COMPLETED', parseError: null },
    });
    await save(tx, key, data, true);
  });
  return detail(key.userId, key.resumeId);
}
export async function reparse(key: VersionKey, allowAI = true) {
  const row = await serialized(key.userId, async (tx) => {
    const v = await version(key, tx);
    if (v.parseStatus === 'PROCESSING' && Date.now() - v.updatedAt.getTime() < 90000)
      throw new AppError(409, 'BUSY', 'Parsing is already in progress');
    return tx.resumeVersion.update({
      where: { ...key },
      data: {
        parseStatus: 'PROCESSING',
        parseError: null,
        aiModel: null,
      },
    });
  });
  const result = await parseResume(row.extractedText, allowAI, {
    userId: key.userId,
    idempotencyKey: `resume-parse:${key.id}:${row.updatedAt.getTime()}`,
  });
  await serialized(key.userId, async (tx) => {
    const changed = await tx.resumeVersion.updateMany({
      where: { ...key, updatedAt: row.updatedAt, parseStatus: 'PROCESSING' },
      data: {
        parseStatus: result.data ? 'COMPLETED' : 'FAILED',
        aiModel: result.model,
        parseError: result.error,
      },
    });
    if (
      result.model === 'DETERMINISTIC_FALLBACK' &&
      (await tx.resumeParsedData.findFirst({
        where: { resumeVersionId: key.id, userId: key.userId },
      }))
    )
      return;
    if (changed.count && result.data) await save(tx, key, result.data, false);
  });
  if (result.vendor) {
    await markCheckpointCompleted(key.userId, 'RESUME_PARSE', key.id);
  } else if (result.aiFailure) {
    await recordRecoverableCheckpoint({
      userId: key.userId,
      operation: 'RESUME_PARSE',
      targetId: key.id,
      completedSteps: ['EXTRACT_TEXT', 'DETERMINISTIC_FALLBACK'],
      failedStep: 'AI_PARSE',
      errorKind: result.aiFailure.errorKind,
      httpStatus: result.aiFailure.httpStatus,
      vendor: result.aiFailure.vendor,
      errorMessage: result.aiFailure.message,
      context: { resumeId: key.resumeId, versionId: key.id },
    });
  }
  return detail(key.userId, key.resumeId);
}
type Upload = { title: string; targetRole?: string; isDefault: boolean } | { resumeId: string };
export async function create(
  userId: string,
  file: Express.Multer.File | undefined,
  params: Upload,
) {
  if ('resumeId' in params) await owned(db(), userId, params.resumeId);
  if (!file) throw new AppError(400, 'FILE_REQUIRED', 'Select a file');
  const resumeId = 'resumeId' in params ? params.resumeId : randomUUID();
  const key = { userId, resumeId, id: randomUUID() };
  const raw = { ...key, ...(await extract(file)) };
  const stored = { ...raw, storageKey: storageKey(raw) };
  // Stage cleanup before upload. A crash or rolled-back insert leaves a durable retry.
  const staged = await db().storageDeletionTask.create({
    data: {
      userId,
      resumeId,
      versionId: key.id,
      fileType: stored.fileType,
      storageKey: stored.storageKey,
      dueAt: new Date(Date.now() + 3600000),
    },
  });
  try {
    await storage.put(userId, stored, file.buffer);
    await serialized(userId, async (tx) => {
      const cancelled = await tx.storageDeletionTask.deleteMany({
        where: { id: staged.id, userId, attempts: 0 },
      });
      if (!cancelled.count) throw new AppError(409, 'UPLOAD_EXPIRED', 'Please upload again.');
      if ('resumeId' in params) await owned(tx, userId, resumeId);
      else {
        await assertResumeStorageQuota(tx, userId);
        if (params.isDefault) await unset(tx, userId);
        await tx.resume.create({
          data: {
            userId,
            id: resumeId,
            title: params.title,
            targetRole: params.targetRole || null,
            isDefault: params.isDefault,
          },
        });
      }
      const last = await tx.resumeVersion.findFirst({
        where: { userId, resumeId },
        orderBy: { versionNumber: 'desc' },
        select: { versionNumber: true },
      });
      await tx.resumeVersion.create({
        data: { ...stored, versionNumber: (last?.versionNumber ?? 0) + 1 },
      });
      await tx.resume.update({
        where: { id: resumeId, userId },
        data: { activeVersionId: key.id },
      });
    });
  } catch (error) {
    await db()
      .storageDeletionTask.updateMany({
        where: { id: staged.id, attempts: 0 },
        data: { dueAt: new Date() },
      })
      .catch(() => undefined);
    await afterCommit(db(), userId);
    throw error;
  }
  const owner = await db().user.findUniqueOrThrow({
    where: { id: userId },
    select: { emailVerified: true },
  });
  return reparse(key, owner.emailVerified);
}
