/**
 * Administrator alerts by email, using the existing mailer and ADMIN_EMAILS. The SystemAlert
 * table holds the cooldown so it applies across server instances. Nothing here throws, and a
 * failure while alerting is only logged: it never raises another report or alert.
 * Alert text is fixed wording: no user data, addresses, identifiers or request content.
 */
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { keepAlive } from '../../config/monitoring.js';
import { getPrismaClient } from '../../config/prisma.js';
import { sendSystemEmail } from '../auth/mail.js';

export const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const STREAK_KEY = 'maintenance-fail-streak';
const sending = new Set<string>();

/** Takes the 6-hour slot for a key. Atomic: only one caller, on any instance, gets true. */
async function claim(key: string, now: Date): Promise<boolean> {
  const db = getPrismaClient();
  if (!db) return false;
  const reused = await db.systemAlert.updateMany({
    where: { key, lastSentAt: { lte: new Date(now.getTime() - ALERT_COOLDOWN_MS) } },
    data: { lastSentAt: now, count: { increment: 1 } },
  });
  if (reused.count) return true;
  const first = await db.systemAlert.createMany({
    data: [{ key, lastSentAt: now, count: 1 }],
    skipDuplicates: true,
  });
  return first.count > 0;
}

export async function sendAdminAlert(
  key: string,
  subject: string,
  safeText: string,
): Promise<boolean> {
  if (!env.ADMIN_EMAILS.length || sending.has(key)) return false;
  sending.add(key);
  try {
    // A failed delivery keeps the slot, so a broken mail provider is not retried in a loop.
    if (!(await claim(key, new Date()))) return false;
    const result = await sendSystemEmail({ to: env.ADMIN_EMAILS, subject, text: safeText });
    return result.delivered;
  } catch {
    logger.warn({ alert: key }, 'Admin alert could not be sent');
    return false;
  } finally {
    sending.delete(key);
  }
}

export const ALERT_TIMEOUT_MS = 8000;

/** Waits for an alert at most 8 seconds, so a slow mail provider cannot hold maintenance open. */
export async function boundedAlert(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work,
    new Promise((resolve) => {
      timer = setTimeout(resolve, ALERT_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Alerts when two maintenance runs in a row fail. A successful run resets the streak. */
export async function recordMaintenanceOutcome(succeeded: boolean): Promise<void> {
  try {
    const db = getPrismaClient();
    if (!db) return;
    if (succeeded) {
      await db.systemAlert.updateMany({ where: { key: STREAK_KEY }, data: { count: 0 } });
      return;
    }
    await db.systemAlert.createMany({
      data: [{ key: STREAK_KEY, lastSentAt: new Date(), count: 0 }],
      skipDuplicates: true,
    });
    const streak = await db.systemAlert.update({
      where: { key: STREAK_KEY },
      data: { count: { increment: 1 }, lastSentAt: new Date() },
    });
    if (streak.count < 2) return;
    await boundedAlert(
      sendAdminAlert(
        'maintenance',
        'AI JobPilot: maintenance is failing',
        'The last two or more maintenance runs did not succeed. Check the server logs and the maintenance history in the Admin panel.',
      ),
    );
  } catch {
    logger.warn('Maintenance outcome could not be recorded');
  }
}

let nextSignal = 0;
/**
 * The shared rate-limit store is unavailable. Returns at once: it runs inside requests, so the
 * work happens in the background, at most once a minute per instance.
 */
export function signalRateLimitFallback(): void {
  try {
    if (Date.now() < nextSignal) return;
    nextSignal = Date.now() + 60_000;
    keepAlive(
      sendAdminAlert(
        'rate-limit-fallback',
        'AI JobPilot: rate limiting is using memory',
        'The shared rate-limit store (Redis) could not be reached, so limits are being counted separately on each server instance. Check the Redis service and its connection settings.',
      ),
    );
  } catch {
    /* An alert must never affect the request. */
  }
}

export function resetAlertThrottleForTests(): void {
  nextSignal = 0;
}
