import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import type { ResumeVersion } from '@prisma/client';
import type { Prisma } from '@prisma/client';

type Stored = Pick<
  ResumeVersion,
  'id' | 'userId' | 'resumeId' | 'storageKey' | 'fileType' | 'mimeType'
>;
const root = fileURLToPath(new URL('../../../storage/private/', import.meta.url));
const ttl = 60;
const s3 =
  env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
    ? new S3Client({
        region: env.S3_REGION,
        endpoint: env.S3_ENDPOINT || undefined,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
      })
    : null;
export interface StorageService {
  put(userId: string, v: Stored, content: Buffer): Promise<void>;
  remove(userId: string, v: Omit<Stored, 'mimeType'>): Promise<void>;
  sign(
    userId: string,
    v: Stored,
    expiresIn?: number,
  ): Promise<{ url: string; local: boolean; expiresIn: number }>;
}
function key(v: Omit<Stored, 'storageKey' | 'mimeType'>) {
  return [v.userId, v.resumeId, v.id + '.' + v.fileType.toLowerCase()].join('/');
}
export function storageKey(v: Omit<Stored, 'storageKey'>) {
  return (s3 ? 's3:' : 'local:') + key(v);
}
function resolve(userId: string, v: Omit<Stored, 'mimeType'>) {
  assertOwnership(userId, v);
  if (![v.resumeId, v.id].every((id) => /^[a-f0-9-]{36}$/i.test(id)))
    throw new Error('Invalid key');
  if (v.storageKey === 'local:' + key(v) && env.NODE_ENV !== 'production')
    return { path: join(root, key(v)) };
  if (v.storageKey === 's3:' + key(v) && s3)
    return { client: s3, params: { Bucket: env.S3_BUCKET, Key: key(v) } };
  throw new AppError(409, 'STORAGE_UNAVAILABLE', 'Original storage is unavailable');
}
function mac(v: Stored, expiry: number) {
  return createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update('resume-download:' + v.storageKey + ':' + expiry)
    .digest();
}
export const storage: StorageService = {
  async put(uid, v, content) {
    const dest = resolve(uid, v);
    if (dest.client) {
      await dest.client.send(
        new PutObjectCommand({
          ...dest.params,
          ContentType: v.mimeType,
          Body: content,
          ContentDisposition: 'attachment',
        }),
        { abortSignal: AbortSignal.timeout(30000) },
      );
      return;
    }
    await mkdir(dirname(dest.path), { recursive: true, mode: 0o700 });
    await writeFile(dest.path, content, { flag: 'wx', mode: 0o600 });
  },
  async remove(uid, v) {
    const dest = resolve(uid, v);
    if (dest.client)
      await dest.client.send(new DeleteObjectCommand(dest.params), {
        abortSignal: AbortSignal.timeout(4000),
      });
    else await rm(dest.path, { force: true });
  },
  async sign(uid, v, seconds = ttl) {
    const dest = resolve(uid, v);
    if (dest.client) {
      const url = await getSignedUrl(
        dest.client,
        new GetObjectCommand({
          ...dest.params,
          ResponseContentDisposition:
            'attachment; filename="resume.' + v.fileType.toLowerCase() + '"',
        }),
        { expiresIn: seconds },
      );
      return { url, local: false, expiresIn: seconds };
    }
    const expiry = Date.now() + seconds * 1000;
    return {
      url:
        '/api/v1/resumes/' +
        v.resumeId +
        '/versions/' +
        v.id +
        '/download?expires=' +
        expiry +
        '&signature=' +
        mac(v, expiry).toString('hex'),
      local: true,
      expiresIn: seconds,
    };
  },
};
export async function readSigned(uid: string, v: Stored, expiry: number, signature: string) {
  const dest = resolve(uid, v);
  if (
    !dest.path ||
    !Number.isSafeInteger(expiry) ||
    expiry < Date.now() ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(mac(v, expiry), Buffer.from(signature, 'hex'))
  )
    throw new AppError(403, 'INVALID_LINK', 'Download link invalid or expired');
  return readFile(dest.path);
}
export async function eraseFiles(tx: Prisma.TransactionClient, userId: string, resumeId?: string) {
  const versions = await tx.resumeVersion.findMany({
    where: { userId, resumeId },
    select: {
      id: true,
      userId: true,
      resumeId: true,
      fileType: true,
      mimeType: true,
      storageKey: true,
    },
  });
  if (resumeId) {
    await tx.jobPreference.updateMany({
      where: { userId, defaultResumeId: resumeId },
      data: { defaultResumeId: null },
    });
    await tx.application.updateMany({
      where: { userId, resumeId },
      data: { resumeId: null, resumeVersionId: null },
    });
    await tx.interviewSession.updateMany({
      where: { userId, resumeId },
      data: { resumeId: null },
    });
    await tx.interviewProfile.updateMany({
      where: { userId, resumeId },
      data: { resumeId: null, resumeVersionId: null },
    });
    await tx.interviewQuestionSet.updateMany({
      where: { userId, resumeId },
      data: { resumeId: null, resumeVersionId: null },
    });
  }
  if (versions.length) {
    await tx.storageDeletionTask.createMany({
      data: versions.map(({ id, resumeId, storageKey, fileType }) => ({
        userId,
        resumeId,
        versionId: id,
        dueAt: new Date(),
        storageKey,
        fileType,
      })),
    });
  }
  await tx.resume.deleteMany({ where: { userId, id: resumeId } });
}
export async function readResume(userId: string, v: Stored) {
  const dest = resolve(userId, v);
  if (dest.client) {
    const result = await dest.client.send(new GetObjectCommand(dest.params));
    if (!result.Body) throw new AppError(409, 'RESUME_MISSING', 'Resume file unavailable');
    return Buffer.from(await result.Body.transformToByteArray());
  }
  return readFile(dest.path);
}
