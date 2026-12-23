/**
 * Per-account backoff after wrong passwords, on top of the per-address rate limit. From the fifth
 * consecutive failure the account is locked for 1, 2, 4, 8 and then 15 minutes.
 *
 * A storage failure never locks anyone out: a missing table means nothing was ever counted, and
 * any other error falls back to the locks this server instance has itself seen, so those stay.
 */
import { logger } from '../../config/logger.js';
import { db } from './session.js';

const seen = new Map<string, number>();

function remember(userId: string, until: Date | null | undefined) {
  if (!until || until.getTime() <= Date.now()) return void seen.delete(userId);
  // Locks last minutes, so dropping the expired ones keeps this small.
  if (seen.size >= 10_000)
    for (const [id, end] of seen) if (end <= Date.now()) seen.delete(id);
  seen.set(userId, until.getTime());
}

export async function isLoginLocked(userId: string): Promise<boolean> {
  try {
    const row = await db().loginThrottle.findUnique({ where: { userId } });
    remember(userId, row?.lockedUntil);
  } catch {
    logger.warn('Login backoff could not be read');
  }
  return (seen.get(userId) ?? 0) > Date.now();
}

/** One statement, so that concurrent wrong attempts are all counted. */
export async function recordLoginFailure(userId: string) {
  const now = Date.now();
  try {
    const [row] = await db().$queryRaw<{ lockedUntil: Date | null }[]>`
      INSERT INTO "LoginThrottle" AS t ("userId", "failedCount")
      VALUES (${userId}::uuid, 1)
      ON CONFLICT ("userId") DO UPDATE SET
        "failedCount" = t."failedCount" + 1,
        "lockedUntil" = CASE WHEN t."failedCount" + 1 >= 5 THEN
          (to_timestamp(${now}::double precision / 1000) AT TIME ZONE 'UTC')
            + LEAST(POWER(2, LEAST(t."failedCount" + 1 - 5, 4)), 15) * INTERVAL '1 minute'
        END
      RETURNING "lockedUntil"`;
    remember(userId, row?.lockedUntil);
  } catch {
    logger.warn('Login failure could not be counted');
  }
}

/** After a successful sign-in or a new password. */
export async function clearLoginFailures(userId: string) {
  seen.delete(userId);
  try {
    await db().loginThrottle.updateMany({
      where: { userId, failedCount: { gt: 0 } },
      data: { failedCount: 0, lockedUntil: null },
    });
  } catch {
    logger.warn('Login backoff could not be cleared');
  }
}
