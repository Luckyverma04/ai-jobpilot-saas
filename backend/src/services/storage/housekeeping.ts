import { Prisma, type PrismaClient } from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

const DAY = 86_400_000;
const BATCH = 2_000;

/**
 * Storage housekeeping for the daily maintenance run. Deletes data that only grows and is no
 * longer useful: expired sign-in tokens, old logs and run histories, read notifications and
 * delivery receipts. Billing records (invoices, credit notes, billing events, credit ledger),
 * the admin audit trail and anything a user created or saved are never touched here.
 * Expired job listings are pruned separately by cleanupStaleJobs (JOB_RETENTION_DAYS).
 */
type Rule = { table: string; where: (ago: (days: number) => Date, now: Date) => Prisma.Sql };

const RULES: Rule[] = [
  { table: 'RefreshToken', where: (_, now) => Prisma.sql`"expiresAt" < ${now}` },
  { table: 'VerificationToken', where: (ago) => Prisma.sql`"expiresAt" < ${ago(1)}` },
  { table: 'GitHubAuthState', where: (_, now) => Prisma.sql`"expiresAt" < ${now}` },
  { table: 'GmailAuthState', where: (_, now) => Prisma.sql`"expiresAt" < ${now}` },
  { table: 'AiRequestLog', where: (ago) => Prisma.sql`"createdAt" < ${ago(logDays())}` },
  { table: 'AutomationLog', where: (ago) => Prisma.sql`"createdAt" < ${ago(logDays())}` },
  {
    table: 'Notification',
    where: (ago) =>
      Prisma.sql`("isRead" AND "createdAt" < ${ago(logDays())}) OR "createdAt" < ${ago(logDays() * 4)}`,
  },
  {
    table: 'AiTaskCheckpoint',
    where: (ago) => Prisma.sql`"completedAt" IS NOT NULL AND "updatedAt" < ${ago(logDays())}`,
  },
  { table: 'GeminiQuotaNoticeLog', where: (ago) => Prisma.sql`"lastNotifiedAt" < ${ago(logDays())}` },
  // Monthly AI budgets read the current month only; keep a little over three months.
  { table: 'AiProviderUsage', where: (ago) => Prisma.sql`"updatedAt" < ${ago(Math.max(100, logDays()))}` },
  {
    table: 'MaintenanceRun',
    where: (ago) => Prisma.sql`"status" <> 'RUNNING' AND "startedAt" < ${ago(logDays())}`,
  },
  {
    table: 'GmailSyncRun',
    where: (ago) => Prisma.sql`"finishedAt" IS NOT NULL AND "finishedAt" < ${ago(logDays())}`,
  },
  // Receipts that stop repeat digests; listings expire long before these are removed.
  { table: 'DigestDelivery', where: (ago) => Prisma.sql`"sentAt" < ${ago(logDays() * 2)}` },
  { table: 'JobAlertDelivery', where: (ago) => Prisma.sql`"sentAt" < ${ago(logDays() * 2)}` },
  // Daily aggregate email send counters mirror AiProviderUsage retention.
  { table: 'EmailSendDaily', where: (ago) => Prisma.sql`"day" < ${ago(Math.max(100, logDays()))}` },
];

let pressure = 1;
/** Retention for logs, shortened (never below 14 days) while the database is near its limit. */
export const logDays = () => Math.max(14, Math.round(env.LOG_RETENTION_DAYS * pressure));
/** Retention for expired job listings, shortened the same way. */
export const jobRetentionDays = () => Math.max(14, Math.round(env.JOB_RETENTION_DAYS * pressure));

/** Measures database size and halves retention above 80% of DB_STORAGE_LIMIT_MB. */
export async function checkStorage(db: PrismaClient) {
  const limitMb = env.DB_STORAGE_LIMIT_MB;
  const [row] = await db.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`;
  const usedMb = Math.round(Number(row?.bytes ?? 0) / 1_048_576);
  const percent = limitMb ? Math.round((usedMb / limitMb) * 100) : null;
  pressure = percent !== null && percent >= 80 ? 0.5 : 1;
  if (percent !== null && percent >= 80)
    logger.warn({ usedMb, limitMb, percent }, 'Database storage above 80% of its limit; retention halved');
  return { usedMb, limitMb: limitMb || null, percent, tightened: pressure < 1 };
}

/** Deletes in small batches so the live site is never slowed; leftovers carry to the next run. */
export async function housekeep(db: PrismaClient, deadline?: number, now = new Date()) {
  const ago = (days: number) => new Date(+now - days * DAY);
  const deleted: Record<string, number> = {};
  let stoppedEarly = false;
  for (const rule of RULES) {
    let total = 0;
    for (;;) {
      if (deadline !== undefined && Date.now() >= deadline) {
        stoppedEarly = true;
        break;
      }
      const table = Prisma.raw(`"${rule.table}"`);
      let count: number;
      try {
        count = await db.$executeRaw`DELETE FROM ${table} WHERE ctid = ANY(ARRAY(
          SELECT ctid FROM ${table} WHERE ${rule.where(ago, now)} LIMIT ${BATCH}))`;
      } catch (error) {
        // A table missing before its migration is applied must not stop the other rules.
        logger.warn({ table: rule.table, code: (error as { code?: string })?.code }, 'Housekeeping skipped a table');
        break;
      }
      total += count;
      if (count < BATCH) break;
    }
    if (total) deleted[rule.table] = total;
    if (stoppedEarly) break;
  }
  const removed = Object.values(deleted).reduce((a, b) => a + b, 0);
  if (removed) logger.info({ deleted, logDays: logDays() }, `Housekeeping removed ${removed} old row(s)`);
  return { removed, deleted, logDays: logDays(), stoppedEarly };
}
