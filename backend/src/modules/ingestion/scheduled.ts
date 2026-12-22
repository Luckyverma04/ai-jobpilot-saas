import { logger } from '../../config/logger.js';
import { db, isAdmin } from '../auth/session.js';
import { sendJobDigest } from './digest.js';
import { settingsOf } from './ingestion.service.js';
import { previousSlot } from './schedule.js';
import { applyRetention, dueEmails, syncGmail } from './sync.js';

/** Vercel may start a scheduled request up to half an hour before the time shown in the settings. */
const EARLY_MS = 35 * 60000;
const MAX_FAILURES = 3;
/** The digest waits for a synchronization that is still working, but not forever. */
const DIGEST_WAIT_MS = 12 * 3600000;

/** Called several times a day. It does nothing unless a configured slot has passed. */
export async function runDueIngestion(deadlineMs: number, now = new Date()) {
  const until = Date.now() + deadlineMs;
  const summary = { synchronized: 0, digests: 0, failed: 0 };
  const connections = await db().gmailConnection.findMany({
    where: { user: { accountStatus: 'ACTIVE', deletedAt: null } },
    include: { user: true },
    orderBy: { userId: 'asc' },
  });
  const at = new Date(+now + EARLY_MS);
  for (const connection of connections) {
    const { userId, connectedAt, user } = connection;
    // Someone who is no longer an administrator loses the feature with the role.
    if (!isAdmin(user)) continue;
    const left = until - Date.now();
    if (left < 10000) break;
    try {
      const settings = await settingsOf(userId);
      await applyRetention(userId, now);
      const open = await db().gmailSyncRun.count({
        where: { userId, status: 'RUNNING' },
      });
      // Emails that failed for a moment are tried again at the next check, not at the next slot.
      const retries = await db().emailMessage.count({ where: dueEmails(userId, now) });
      const slot = previousSlot(settings.syncDays, settings.syncTime, at);
      let due = false;
      if (slot && slot > connectedAt) {
        const since = new Date(+slot - EARLY_MS);
        const runs = await db().gmailSyncRun.groupBy({
          by: ['status'],
          where: { userId, sourceId: null, startedAt: { gte: since } },
          _count: true,
        });
        const count = (status: string) => runs.find((run) => run.status === status)?._count ?? 0;
        due = !count('SUCCEEDED') && !count('PARTIAL') && count('FAILED') < MAX_FAILURES;
      }
      let settled = !due && !open;
      if (!connection.needsReauth && !settings.syncPaused && (due || open || retries)) {
        const run = await syncGmail(userId, {
          trigger: 'SCHEDULED',
          sliceMs: Math.min(38000, left - 7000),
        });
        settled = run.status === 'SUCCEEDED' || run.status === 'PARTIAL';
        if (run.status === 'FAILED') summary.failed++;
        else summary.synchronized++;
      }
      const digest =
        settings.digestEnabled && previousSlot([settings.digestDay], settings.digestTime, at);
      if (!digest || digest <= connectedAt) continue;
      const row = await db().ingestionSettings.findUnique({
        where: { userId },
        select: { lastDigestAt: true },
      });
      if (row?.lastDigestAt && +row.lastDigestAt >= +digest - EARLY_MS) continue;
      if (
        !settled &&
        !settings.syncPaused &&
        !connection.needsReauth &&
        +now - +digest < DIGEST_WAIT_MS
      )
        continue;
      const result = await sendJobDigest(userId, now);
      if (result.status === 'SENT') summary.digests++;
      if (result.status === 'FAILED') summary.failed++;
    } catch (error) {
      // One mailbox must not stop the others.
      summary.failed++;
      logger.warn({ code: (error as { code?: string })?.code }, 'Scheduled ingestion failed');
    }
  }
  return summary;
}
