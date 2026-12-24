import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { NotificationPreferenceDto } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';

type Client = Prisma.TransactionClient | ReturnType<typeof db>;
const newToken = () => randomBytes(32).toString('hex');
/** Rows are created lazily; defaults are opt-in with a private unsubscribe token. */
export async function ensurePreference(userId: string, client: Client = db()) {
  const existing = await client.notificationPreference.findUnique({ where: { userId } });
  if (existing) return assertOwned(userId, existing);
  const row = await client.notificationPreference.upsert({
    where: { userId },
    create: { userId, unsubscribeToken: newToken() },
    update: {},
  });
  return assertOwned(userId, row);
}
function assertOwned<T extends { userId: string }>(userId: string, row: T) {
  assertOwnership(userId, row);
  return row;
}
export async function getPreferences(userId: string): Promise<NotificationPreferenceDto> {
  const { digestEmail, followUpEmail, weeklyEmail } = await ensurePreference(userId);
  return { digestEmail, followUpEmail, weeklyEmail };
}
export async function updatePreferences(
  userId: string,
  data: Partial<NotificationPreferenceDto>,
): Promise<NotificationPreferenceDto> {
  await ensurePreference(userId);
  const patch: Prisma.NotificationPreferenceUpdateInput = { ...data };
  if (
    data.digestEmail === false ||
    data.followUpEmail === false ||
    data.weeklyEmail === false
  ) {
    patch.unsubscribedAt = new Date();
  }
  const row = await db().notificationPreference.update({ where: { userId }, data: patch });
  assertOwnership(userId, row);
  return {
    digestEmail: row.digestEmail,
    followUpEmail: row.followUpEmail,
    weeklyEmail: row.weeklyEmail,
  };
}
/** Public one-click opt-out. Unknown tokens are indistinguishable from valid ones to the caller. */
export async function unsubscribe(token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return;
  await db().notificationPreference.updateMany({
    where: { unsubscribeToken: token },
    data: {
      digestEmail: false,
      followUpEmail: false,
      weeklyEmail: false,
      unsubscribedAt: new Date(),
    },
  });
}
