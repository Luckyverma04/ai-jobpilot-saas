import { logger } from '../../config/logger.js';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
const root = fileURLToPath(new URL('../../../storage/private/screenshots/', import.meta.url));
const dir = (u: string) => join(root, z.string().uuid().parse(u));
const path = (u: string, k: string) => join(dir(u), z.string().uuid().parse(k) + '.png');
export async function saveShot(userId: string, buffer: Buffer) {
  const key = randomUUID();
  await mkdir(dir(userId), { recursive: true, mode: 0o700 });
  await writeFile(path(userId, key), buffer, { flag: 'wx', mode: 0o600 });
  return key;
}
export async function discard(userId: string, key: string | null) {
  if (key)
    await rm(path(userId, key), { force: true }).catch(() =>
      logger.warn('Could not remove obsolete screenshot'),
    );
}
export async function discardAll(userId: string) {
  await rm(dir(userId), { recursive: true, force: true });
}
export const readShot = (userId: string, key: string) => readFile(path(userId, key));

import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
function mac(userId: string, key: string, expires: number) {
  return createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(['preview', userId, key, expires].join(':'))
    .digest('hex');
}
export function previewUrl(userId: string, id: string, key: string) {
  const expires = Date.now() + 60000;
  return (
    '/applications/' +
    id +
    '/screenshot?expires=' +
    expires +
    '&signature=' +
    mac(userId, key, expires)
  );
}
export function validPreview(userId: string, key: string, query: unknown) {
  const claim = z
    .strictObject({
      expires: z.coerce.number().int(),
      signature: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .safeParse(query);
  return (
    claim.success &&
    claim.data.expires > Date.now() &&
    timingSafeEqual(
      Buffer.from(mac(userId, key, claim.data.expires)),
      Buffer.from(claim.data.signature),
    )
  );
}
