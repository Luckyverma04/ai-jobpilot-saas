import { approvalKey, loadApprovals } from './approvals.js';
import { reserveProviderBudget, type ReservationResult } from './budget.js';
import { randomUUID } from 'node:crypto';

import type { GeminiPoolKeyCardDto } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getPrismaClient } from '../../config/prisma.js';
import { withConnection } from '../../queues/redis.js';
import { AppError } from '../../utils/AppError.js';
import { sendSystemEmail, redactMailSecrets } from '../auth/mail.js';
export const poolDay = (now = new Date()) => now.toISOString().slice(0, 10);
import { decryptSecret, maskSecret } from './crypto.js';

const ADMIN_ALERT_COOLDOWN_MS = 6 * 3_600_000;
const USER_NOTICE_COOLDOWN_MS = 3_600_000; // 1 hour cooldown per user

const envAdminAlertDedup = new Map<string, number>();

export function resetGeminiNotificationStateForTests() {
  envAdminAlertDedup.clear();
}

export class GeminiPoolExhaustedError extends AppError {
  constructor() {
    super(
      503,
      'AI_CAPACITY_EXHAUSTED',
      'AI requests are temporarily at capacity. Please try again shortly.',
    );
    this.name = 'GeminiPoolExhaustedError';
    Object.setPrototypeOf(this, GeminiPoolExhaustedError.prototype);
  }
}

export interface ActiveGeminiPoolKey {
  id: string;
  label: string;
  key: string;
  fingerprint: string;
  keyMask: string;
  priority: number;
  dailyLimit: number;
  requestsToday: number;
  personalDataApproved: boolean;
  personalDataTermsRef: string | null;
}

export async function listActiveGeminiPoolKeys(): Promise<ActiveGeminiPoolKey[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  const today = poolDay();
  const now = new Date();
  try {
    const rows = await prisma.geminiApiKey.findMany({
      where: {
        enabled: true,
        OR: [{ cooldownUntil: null }, { cooldownUntil: { lte: now } }],
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });

    const approvals = await loadApprovals();
    const usable: ActiveGeminiPoolKey[] = [];
    for (const row of rows) {
      const effectiveRequests = row.dateKey === today ? row.requestsToday : 0;
      if (effectiveRequests >= row.dailyLimit) continue;
      if (row.healthStatus === 'INVALID_CREDENTIALS') continue;
      try {
        const key = decryptSecret(row.encryptedApiKey);
        if (!key) continue;
        usable.push({
          id: row.id,
          label: redactMailSecrets(row.label),
          key,
          fingerprint: row.keyFingerprint,
          keyMask: row.keyMask,
          priority: row.priority,
          dailyLimit: row.dailyLimit,
          requestsToday: effectiveRequests,
          personalDataApproved: approvals.has(approvalKey('GEMINI_KEY', row.id)),
          personalDataTermsRef: approvals.get(approvalKey('GEMINI_KEY', row.id)) ?? null,
        });
      } catch {
        logger.warn({ keyId: row.id }, 'Could not decrypt Gemini pool key, skipping');
      }
    }
    return usable;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'P2021') return [];
    return [];
  }
}

export async function listGeminiPoolOverview(): Promise<GeminiPoolKeyCardDto[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  const today = poolDay();
  const now = new Date();
  try {
    const rows = await prisma.geminiApiKey.findMany({
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
    const approvals = await loadApprovals();
    return rows.map((row) => {
      const requestsToday = row.dateKey === today ? row.requestsToday : 0;
      const healthStatus: GeminiPoolKeyCardDto['healthStatus'] = !row.enabled
        ? 'DISABLED'
        : row.healthStatus === 'INVALID_CREDENTIALS'
          ? 'INVALID_CREDENTIALS'
          : requestsToday >= row.dailyLimit ||
              (row.healthStatus === 'QUOTA_EXHAUSTED' &&
                row.cooldownUntil &&
                row.cooldownUntil > now)
            ? 'QUOTA_EXHAUSTED'
            : row.cooldownUntil && row.cooldownUntil > now
              ? 'RATE_LIMIT'
              : 'HEALTHY';

      return {
        id: row.id,
        label: redactMailSecrets(row.label),
        keyMask: row.keyMask,
        enabled: row.enabled,
        priority: row.priority,
        dailyLimit: row.dailyLimit,
        requestsToday,
        healthStatus,
        cooldownUntil:
          row.cooldownUntil && row.cooldownUntil > now ? row.cooldownUntil.toISOString() : null,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        lastErrorKind: row.lastErrorKind ?? null,
        lastAdminAlertAt: row.lastAdminAlertAt?.toISOString() ?? null,
        personalDataApproved: approvals.has(approvalKey('GEMINI_KEY', row.id)),
        personalDataTermsRef: approvals.get(approvalKey('GEMINI_KEY', row.id)) ?? null,
      };
    });
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err.code === 'P2021' || err.code === 'P2022')
    ) {
      return [];
    }
    throw err;
  }
}

export async function reserveGeminiPoolKeySlot(
  keyId: string,
  fingerprint?: string,
  budget?: Parameters<typeof reserveProviderBudget>[0],
  requirePersonalApproval = false,
) {
  const db = getPrismaClient();
  const denied = {
    allowed: false,
    requestsToday: 0,
    dailyLimit: 0,
    dateKey: '',
    reservation: undefined as ReservationResult | undefined,
  };
  if (!db) return denied;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "GeminiApiKey" WHERE "id"=${keyId}::uuid FOR UPDATE`;
    const row = await tx.geminiApiKey.findUnique({ where: { id: keyId } });
    const now = new Date(),
      dateKey = poolDay(now);
    const approval = requirePersonalApproval
      ? await tx.aiPersonalDataApproval.findUnique({
          where: { targetType_targetId: { targetType: 'GEMINI_KEY', targetId: keyId } },
        })
      : null;
    if (
      !row ||
      !row.enabled ||
      (fingerprint && row.keyFingerprint !== fingerprint) ||
      row.healthStatus === 'INVALID_CREDENTIALS' ||
      (row.cooldownUntil && row.cooldownUntil > now) ||
      // Re-checked under the row lock so a revocation cannot race a personal request.
      (requirePersonalApproval && !approval?.termsRef.trim())
    )
      return denied;
    const current = row.dateKey === dateKey ? row.requestsToday : 0;
    const reservation =
      current < row.dailyLimit && budget
        ? await reserveProviderBudget({ ...budget, now }, tx)
        : undefined;
    const allowed = current < row.dailyLimit && reservation?.allowed !== false;
    const requestsToday = current + Number(allowed);
    if (allowed)
      await tx.geminiApiKey.update({
        where: { id: keyId },
        data: {
          dateKey,
          requestsToday,
          lastUsedAt: now,
          cooldownUntil: null,
          healthStatus: requestsToday >= row.dailyLimit ? 'QUOTA_EXHAUSTED' : 'HEALTHY',
        },
      });
    return { allowed, requestsToday, dailyLimit: row.dailyLimit, dateKey, reservation };
  });
}

export async function markGeminiPoolKeyOutcome(params: {
  keyId: string;
  success: boolean;
  fingerprint?: string;
  dateKey?: string;
  errorKind?: string;
  cooldownMs?: number;
}) {
  const prisma = getPrismaClient();
  if (!prisma) return;
  const now = new Date();
  try {
    const where = {
      id: params.keyId,
      keyFingerprint: params.fingerprint,
      dateKey: params.dateKey,
      healthStatus: { not: 'INVALID_CREDENTIALS' },
    };
    if (params.success) {
      await prisma.geminiApiKey.updateMany({
        where: { ...where, cooldownUntil: null },
        data: { lastErrorKind: null },
      });
      return;
    }
    const isQuota = params.errorKind === 'QUOTA';
    const isRate = params.errorKind === 'RATE_LIMIT';
    const isAuth = params.errorKind === 'AUTH';
    const cooldownMs =
      (params.cooldownMs && params.cooldownMs > 0 ? params.cooldownMs : undefined) ??
      (isQuota || isAuth ? 15 * 60_000 : isRate ? 60_000 : 2 * 60_000);
    const healthStatus = isAuth
      ? 'INVALID_CREDENTIALS'
      : isQuota
        ? 'QUOTA_EXHAUSTED'
        : isRate
          ? 'RATE_LIMIT'
          : 'HEALTHY';

    await prisma.geminiApiKey.updateMany({
      where: {
        ...where,
        ...(isAuth
          ? {}
          : {
              OR: [
                { cooldownUntil: null },
                { cooldownUntil: { lt: new Date(now.getTime() + cooldownMs) } },
              ],
            }),
      },
      data: {
        healthStatus,
        lastErrorKind: params.errorKind ?? 'SERVER_ERROR',
        cooldownUntil: cooldownMs > 0 ? new Date(now.getTime() + cooldownMs) : null,
      },
    });
  } catch {
    // Non-fatal telemetry update
  }
}

export async function resolveAdminAlertRecipients(): Promise<string[]> {
  const prisma = getPrismaClient();
  let overrideEmail: string | null = null;
  const recipients = new Set<string>();

  if (prisma) {
    try {
      const settings = await prisma.aiGlobalSettings.findUnique({
        where: { id: 'default' },
        select: { geminiAdminAlertEmail: true },
      });
      overrideEmail = settings?.geminiAdminAlertEmail?.trim().toLowerCase() || null;
      if (overrideEmail) return [overrideEmail];

      const verifiedAdmins = await prisma.user.findMany({
        where: {
          deletedAt: null,
          accountStatus: 'ACTIVE',
          emailVerified: true,
          OR: [
            { role: 'ADMIN' },
            ...(env.ADMIN_EMAILS.length ? [{ email: { in: env.ADMIN_EMAILS } }] : []),
          ],
        },
        select: { email: true },
      });
      for (const admin of verifiedAdmins) {
        recipients.add(admin.email.toLowerCase());
      }
    } catch {
      // Fallback cleanly to env ADMIN_EMAILS below
    }
  }

  if (recipients.size === 0) {
    for (const email of env.ADMIN_EMAILS) recipients.add(email.toLowerCase());
  }
  return [...recipients];
}

async function claimAdminQuotaAlertDedup(
  dedupId: string,
  today: string,
  now: Date,
): Promise<boolean> {
  const prisma = getPrismaClient();
  const cutoff = new Date(now.getTime() - ADMIN_ALERT_COOLDOWN_MS);

  // For DB pool keys, persist dedup atomically so multi-replica & retry bursts never spam
  if (prisma && /^[0-9a-f-]{36}$/i.test(dedupId)) {
    try {
      const claimed = await prisma.geminiApiKey.updateMany({
        where: {
          id: dedupId,
          OR: [
            { lastAdminAlertDateKey: null },
            { lastAdminAlertDateKey: { not: today } },
            { lastAdminAlertAt: { lt: cutoff } },
          ],
        },
        data: {
          lastAdminAlertAt: now,
          lastAdminAlertDateKey: today,
        },
      });
      if (claimed.count === 1) return true;
      return false;
    } catch {
      return false;
    }
  }

  const key = `jobpilot:gemini:admin_alert:${dedupId}:${today}`;
  if (env.REDIS_URL || process.env.REDIS_HOST) {
    try {
      const acquired = await withConnection((redis) =>
        redis.set(key, '1', 'EX', Math.ceil(ADMIN_ALERT_COOLDOWN_MS / 1000), 'NX'),
      );
      return acquired === 'OK';
    } catch {
      // Fallback to in-memory
    }
  }

  const lastSent = envAdminAlertDedup.get(key) ?? 0;
  if (lastSent > now.getTime() - ADMIN_ALERT_COOLDOWN_MS) return false;
  envAdminAlertDedup.set(key, now.getTime());
  return true;
}

export async function notifyAdminGeminiQuotaExhausted(params: {
  keyId?: string;
  label: string;
  keyMask: string;
  reason: string;
  requestsToday?: number;
  dailyLimit?: number;
  failoverOutcome: string;
}): Promise<boolean> {
  const today = poolDay();
  const dedupKey = params.keyId ?? `env:${params.keyMask}`;
  const recipients = await resolveAdminAlertRecipients();
  if (!recipients.length) return false;
  const now = new Date();
  if (!(await claimAdminQuotaAlertDedup(dedupKey, today, now))) return false;

  const safeLabel = redactMailSecrets(params.label);
  const safeMask = redactMailSecrets(params.keyMask);
  const usageLine =
    params.requestsToday !== undefined && params.dailyLimit !== undefined
      ? `Observed requests today: ${params.requestsToday} / ${params.dailyLimit}`
      : 'Limit window: America/Los_Angeles daily quota';

  const result = await sendSystemEmail({
    to: recipients,
    subject: `[AI JobPilot Alert] Gemini key "${safeLabel}" (${safeMask}) hit quota limit`,
    text: [
      `Gemini API key alert for AI JobPilot`,
      ``,
      `Key label: ${safeLabel}`,
      `Masked credential: ${safeMask}`,
      `Trigger reason: ${params.reason}`,
      usageLine,
      `Failover outcome: ${params.failoverOutcome}`,
      ``,
      `Action recommended: Open Admin -> AI Control Center (${env.APP_BASE_URL}/admin) to rotate, add a backup Gemini key, or adjust budgets.`,
    ].join('\n'),
  }).catch(() => ({ delivered: false }));
  if (!result.delivered && params.keyId)
    await getPrismaClient()?.geminiApiKey.updateMany({
      where: { id: params.keyId, lastAdminAlertAt: now },
      data: { lastAdminAlertAt: null, lastAdminAlertDateKey: null },
    });
  return result.delivered;
}

export async function notifyUserGeminiQuotaReached(userId: string): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return false;
  const now = new Date();
  const today = poolDay(now);
  const cooldownCutoff = new Date(now.getTime() - USER_NOTICE_COOLDOWN_MS);

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true, deletedAt: true, accountStatus: true },
    });
    if (
      !user ||
      user.deletedAt ||
      user.accountStatus !== 'ACTIVE' ||
      !user.emailVerified ||
      !user.email
    )
      return false;

    const claimed = await prisma.$executeRaw`
 INSERT INTO "GeminiQuotaNoticeLog" ("userId","lastNotifiedAt","dateKey")
 VALUES (${userId}::uuid,${now},${today})
 ON CONFLICT ("userId") DO UPDATE SET "lastNotifiedAt"=EXCLUDED."lastNotifiedAt","dateKey"=EXCLUDED."dateKey"
 WHERE "GeminiQuotaNoticeLog"."lastNotifiedAt" <= ${cooldownCutoff}`;
    if (claimed !== 1) return false;

    const greeting = 'Hello,';
    // Strictly never expose key names, limits, or admin email addresses to end users.
    const result = await sendSystemEmail({
      to: user.email,
      subject: 'AI JobPilot — AI requests temporarily at capacity',
      text: [
        greeting,
        ``,
        `Your latest AI-assisted request could not be completed because AI generation capacity is temporarily full.`,
        'Please try again later.',
        `Non-AI job discovery, deterministic matching, and saved items remain fully available — please try your AI request again soon.`,
      ].join('\n'),
    }).catch(() => ({ delivered: false }));
    if (!result.delivered)
      await prisma.geminiQuotaNoticeLog.deleteMany({ where: { userId, lastNotifiedAt: now } });
    return result.delivered;
  } catch {
    return false;
  }
}

export async function sendDailyGeminiRotationReminder(options?: {
  force?: boolean;
  overrideRecipients?: string[];
  kind?: 'DAILY_REMINDER' | 'QUOTA_ALERT';
}): Promise<{ sent: boolean; recipients: number; keyCount: number }> {
  const prisma = getPrismaClient();
  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);

  let enabled = true;
  let reminderHourUtc = 9;
  if (prisma) {
    try {
      const settings = await prisma.aiGlobalSettings.findUnique({ where: { id: 'default' } });
      if (settings) {
        enabled = settings.geminiDailyReminderEnabled;
        reminderHourUtc = settings.geminiDailyReminderHourUtc;
      }
    } catch {
      if (!options?.force) return { sent: false, recipients: 0, keyCount: 0 };
    }
  }

  if (!options?.force && (!prisma || !enabled || now.getUTCHours() < reminderHourUtc))
    return { sent: false, recipients: 0, keyCount: 0 };
  const recipients = options?.overrideRecipients?.length
    ? options.overrideRecipients
    : await resolveAdminAlertRecipients();
  const skipped = { sent: false, recipients: 0, keyCount: 0 };
  if (!recipients.length) return skipped;
  const poolKeys = await listGeminiPoolOverview();
  if (!options?.force) {
    if (prisma) {
      const claimed = await prisma.aiGlobalSettings.updateMany({
        where: {
          id: 'default',
          OR: [
            { lastGeminiReminderDateKey: null },
            { lastGeminiReminderDateKey: { not: todayUtc } },
          ],
        },
        data: { lastGeminiReminderDateKey: todayUtc },
      });
      if (!claimed.count) {
        const created = await prisma.aiGlobalSettings.createMany({
          data: [{ id: 'default', lastGeminiReminderDateKey: todayUtc }],
          skipDuplicates: true,
        });
        if (!created.count) return skipped;
      }
    }
  }
  const summaryLines = poolKeys.length
    ? poolKeys.map(
        (k) =>
          `- #${k.priority} ${k.label} (${k.keyMask}): ${k.requestsToday}/${k.dailyLimit} today · status: ${k.healthStatus}`,
      )
    : [
        env.GEMINI_API_KEY
          ? `- Environment primary Gemini key (${maskSecret(env.GEMINI_API_KEY)}): active env fallback · budget ${env.GEMINI_DAILY_BUDGET}/day`
          : '- No Gemini keys configured in the key pool or environment.',
      ];

  const isTestQuota = options?.kind === 'QUOTA_ALERT';
  const subject = isTestQuota
    ? '[AI JobPilot Test] Gemini quota-exhaustion alert'
    : `[AI JobPilot] Daily Gemini API key rotation & quota summary (${todayUtc})`;

  const text = isTestQuota
    ? [
        `This is a test Gemini quota-exhaustion alert triggered from Admin -> AI Control Center.`,
        ``,
        `Current Gemini key pool summary:`,
        ...summaryLines,
        ``,
        `Manage keys at: ${env.APP_BASE_URL}/admin`,
      ].join('\n')
    : [
        `Daily Gemini API key rotation and capacity check for AI JobPilot (${todayUtc} UTC):`,
        ``,
        ...summaryLines,
        ``,
        `If any key is near its dailyLimit or marked QUOTA_EXHAUSTED / INVALID_CREDENTIALS, rotate or add backup keys in Admin -> AI Control Center:`,
        `${env.APP_BASE_URL}/admin`,
      ].join('\n');

  const res = await sendSystemEmail({ to: recipients, subject, text }).catch(() => ({
    delivered: false,
    recipients: recipients.length,
  }));
  if (!res.delivered && !options?.force)
    await prisma?.aiGlobalSettings.updateMany({
      where: { id: 'default', lastGeminiReminderDateKey: todayUtc },
      data: { lastGeminiReminderDateKey: null },
    });
  return {
    sent: res.delivered,
    recipients: res.recipients,
    keyCount: poolKeys.length || (env.GEMINI_API_KEY ? 1 : 0),
  };
}

export function startAiNotificationScheduler(disabled = env.DISABLE_SCHEDULED_JOBS): () => void {
  if (disabled || env.NODE_ENV === 'test') return () => {};
  const runCheck = () => {
    void sendDailyGeminiRotationReminder().catch(() => {
      logger.warn('Daily Gemini reminder check failed');
    });
  };
  const warmup = setTimeout(runCheck, 30_000);
  warmup.unref();
  const timer = setInterval(runCheck, 15 * 60_000);
  timer.unref();
  return () => {
    clearTimeout(warmup);
    clearInterval(timer);
  };
}

export function safePoolKeyAuditSummary(label: string, mask: string): string {
  return redactMailSecrets(`${label} (${mask})`).slice(0, 120);
}

export async function createGeminiPoolKeyRecord(params: {
  label: string;
  encryptedApiKey: string;
  keyMask: string;
  keyFingerprint: string;
  dailyLimit: number;
  priority: number;
}) {
  return getPrismaClient()!.geminiApiKey.create({
    data: {
      id: randomUUID(),
      label: params.label,
      encryptedApiKey: params.encryptedApiKey,
      keyMask: params.keyMask,
      keyFingerprint: params.keyFingerprint,
      dailyLimit: params.dailyLimit,
      priority: params.priority,
      healthStatus: 'HEALTHY',
    },
  });
}
