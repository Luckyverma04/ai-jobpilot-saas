import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getPrismaClient } from '../../config/prisma.js';

export type EmailProviderId = 'brevo' | 'smtp_primary' | 'smtp_backup';

interface MailTransportConfig {
  key: string;
  transport: ReturnType<typeof nodemailer.createTransport>;
  from: string;
}

const transportCache = new Map<string, MailTransportConfig>();

function resolveSmtpConfig(role: 'smtp_primary' | 'smtp_backup'): MailTransportConfig | null {
  const host = role === 'smtp_primary' ? env.SMTP_HOST : env.SMTP_BACKUP_HOST;
  const port = role === 'smtp_primary' ? env.SMTP_PORT : env.SMTP_BACKUP_PORT;
  const user = role === 'smtp_primary' ? env.SMTP_USER : env.SMTP_BACKUP_USER;
  const pass = role === 'smtp_primary' ? env.SMTP_PASS : env.SMTP_BACKUP_PASS;
  const from = role === 'smtp_primary' ? env.SMTP_FROM : env.SMTP_BACKUP_FROM;
  if (!host || !from) return null;

  const cacheKey = JSON.stringify([role, host, port, user ?? '', pass ?? '', from]);
  const cached = transportCache.get(cacheKey);
  if (cached) return cached;

  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: true,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
    auth: user ? { user, pass } : undefined,
  });
  const entry = { key: cacheKey, transport, from };
  transportCache.set(cacheKey, entry);
  return entry;
}

export function resetMailTransportCacheForTests(): void {
  transportCache.clear();
}

export function redactMailSecrets(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[^\s,"']+/gi, '$1 [REDACTED_TOKEN]')
    .replace(
      /((?:x-goog-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|client_secret|secret|token|[?#&]key)["']?\s*[:=]\s*["']?)[^"'\s&,}]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|gh[pousr]_[\w-]+|github_pat_[\w-]+|ya29\.[\w.-]+|sk_(?:test|live)_[\w-]+|xox[baprs]-[\w-]+)/g,
      '[REDACTED_TOKEN]',
    )
    .replace(/([a-z]+:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/xkeysib-[\w-]+/gi, '[REDACTED_KEY]')
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/sk-or-v1-[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/gsk_[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/\bsk-[0-9A-Za-z\-_]{12,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z.\-_]{12,}/gi, 'Bearer [REDACTED_TOKEN]');
}

function sanitizeErrorReason(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : undefined;
  const responseCode =
    err &&
    typeof err === 'object' &&
    'responseCode' in err &&
    typeof err.responseCode === 'number'
      ? `SMTP ${err.responseCode}`
      : undefined;
  const raw = err instanceof Error ? err.message : 'transport unavailable';
  const stripped = redactMailSecrets(raw)
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 120);
  return [code, responseCode, stripped].filter(Boolean).join(': ') || 'transport unavailable';
}

/**
 * Increments EmailSendDaily after an accepted send. Never throws or blocks mail delivery,
 * and skips quietly if the DB isn't initialized or the Phase 32B migration is pending.
 */
async function recordEmailSendDaily(provider: EmailProviderId, count: number): Promise<void> {
  if (count <= 0) return;
  try {
    const db = getPrismaClient();
    if (!db || typeof db.$executeRaw !== 'function') return;
    const dayStr = new Date().toISOString().slice(0, 10);
    await db.$executeRaw`
      INSERT INTO "EmailSendDaily" ("id", "day", "provider", "count", "updatedAt")
      VALUES (${randomUUID()}::uuid, ${dayStr}::date, ${provider}, ${count}, NOW())
      ON CONFLICT ("day", "provider")
      DO UPDATE SET "count" = "EmailSendDaily"."count" + ${count}, "updatedAt" = NOW()
    `;
  } catch (err) {
    logger.warn?.(
      { provider, code: (err as { code?: string })?.code },
      'Email send counter skipped',
    );
  }
}

type ProviderAttempt =
  | { ok: true; acceptedCount: number; provider: EmailProviderId }
  | { ok: false; provider: EmailProviderId; reason: string; status?: number };

// Use the transactional HTTP API first. Never log recipients, subjects, bodies or credentials.
async function attemptBrevo(
  recipients: string[],
  subject: string,
  textContent: string,
): Promise<ProviderAttempt | null> {
  const key = env.BREVO_API_KEY;
  const email = env.BREVO_FROM || env.SMTP_FROM;
  if (!key || !email) return null;

  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: 'AI JobPilot', email },
        subject,
        textContent,
        // Each recipient gets a separate envelope, never a shared To list.
        ...(recipients.length === 1
          ? { to: [{ email: recipients[0] }] }
          : { messageVersions: recipients.map((address) => ({ to: [{ email: address }] })) }),
      }),
    });
    if (response.ok) {
      return { ok: true, acceptedCount: recipients.length, provider: 'brevo' };
    }
    const reason =
      response.status === 429 ? 'Brevo rate/daily limit (HTTP 429)' : `Brevo HTTP ${response.status}`;
    return { ok: false, provider: 'brevo', status: response.status, reason };
  } catch (err) {
    return { ok: false, provider: 'brevo', reason: sanitizeErrorReason(err) };
  }
}

async function attemptSmtp(
  role: 'smtp_primary' | 'smtp_backup',
  recipients: string[],
  subject: string,
  text: string,
  bccMode: boolean,
): Promise<ProviderAttempt | null> {
  const cfg = resolveSmtpConfig(role);
  if (!cfg) return null;

  try {
    const result = await cfg.transport.sendMail({
      from: cfg.from,
      ...(bccMode ? { bcc: recipients } : { to: recipients[0] }),
      subject,
      text,
    });
    const accepted = Array.isArray(result?.accepted) ? result.accepted.length : 0;
    if (accepted > 0) {
      return { ok: true, acceptedCount: accepted, provider: role };
    }
    return { ok: false, provider: role, reason: 'SMTP rejected recipients (0 accepted)' };
  } catch (err) {
    return { ok: false, provider: role, reason: sanitizeErrorReason(err) };
  }
}

async function sendViaFallbackChain(params: {
  recipients: string[];
  subject: string;
  text: string;
  bccMode: boolean;
  preferBackup?: boolean;
}): Promise<{
  configured: boolean;
  delivered: boolean;
  recipients: number;
  provider: EmailProviderId | null;
}> {
  const order: EmailProviderId[] = params.preferBackup
    ? ['brevo', 'smtp_backup', 'smtp_primary']
    : ['brevo', 'smtp_primary', 'smtp_backup'];

  let configuredCount = 0;
  const failures: Array<{ provider: EmailProviderId; reason: string; status?: number }> = [];

  for (const provider of order) {
    const attempt =
      provider === 'brevo'
        ? await attemptBrevo(params.recipients, params.subject, params.text)
        : await attemptSmtp(
            provider,
            params.recipients,
            params.subject,
            params.text,
            params.bccMode,
          );

    if (!attempt) continue;
    configuredCount += 1;

    if (attempt.ok) {
      logger.info?.(
        {
          provider: attempt.provider,
          fallbackUsed: failures.length > 0,
          priorFailures: failures,
        },
        'Email accepted by delivery provider',
      );
      await recordEmailSendDaily(attempt.provider, attempt.acceptedCount);
      return {
        configured: true,
        delivered: true,
        recipients: attempt.acceptedCount,
        provider: attempt.provider,
      };
    }

    failures.push({
      provider: attempt.provider,
      reason: attempt.reason,
      ...(attempt.status !== undefined ? { status: attempt.status } : {}),
    });
    logger.warn?.(
      {
        provider: attempt.provider,
        status: attempt.status,
        reason: attempt.reason,
      },
      'Email provider failed before accepting message; trying next provider',
    );
  }

  if (configuredCount > 0) {
    logger.warn?.(
      { providersAttempted: configuredCount, failures },
      'All configured email providers failed before accepting message',
    );
  }

  return { configured: configuredCount > 0, delivered: false, recipients: 0, provider: null };
}

export async function deliver(
  to: string,
  action: 'verify-email' | 'reset-password',
  token: string,
  code?: string,
  preferBackup = false,
) {
  const link = env.APP_BASE_URL + '/' + action + '#token=' + token;
  const message = code
    ? 'Your AI JobPilot verification code is ' +
      code +
      '. It expires in 10 minutes. Never share this code.\n\nAlternatively, use this private verification link within 24 hours: ' +
      link
    : 'Open this private link to continue: ' + link;
  const subject = code ? 'Verify your AI JobPilot email' : 'AI JobPilot • ' + action;

  const outcome = await sendViaFallbackChain({
    recipients: [to],
    subject,
    text: message,
    bccMode: false,
    preferBackup,
  });
  if (outcome.delivered) return;
  if (outcome.configured || env.NODE_ENV !== 'development') {
    throw new Error('Mail not accepted');
  }

  // Single-use local mail preview. No token in the console, request URL or on disk.
  const preview = createServer((req, res) => {
    const addr = preview.address();
    if (
      !addr ||
      typeof addr === 'string' ||
      req.headers.host !== '127.0.0.1:' + addr.port ||
      req.url !== '/' ||
      req.method !== 'GET' ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'none')
    ) {
      res.writeHead(403).end();
      return;
    }
    res
      .writeHead(200, {
        'Content-Type': 'text/plain',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(message);
    preview.close();
  });
  preview.on('error', () => logger.warn?.('Local preview unavailable'));
  preview.listen(0, '127.0.0.1', () => {
    const addr = preview.address();
    if (addr && typeof addr !== 'string')
      logger.info?.(
        'Local development mail: open http://127.0.0.1:' +
          addr.port +
          '/ once within five minutes',
      );
  });
  preview.unref();
  setTimeout(() => preview.close(), 300000).unref();
}

const pendingMail = new Map<string, Promise<{ delivered: boolean; recipients: number }>>();
export async function sendSystemEmail(params: {
  to: string | string[];
  subject: string;
  text: string;
}): Promise<{ delivered: boolean; recipients: number }> {
  const recipients = [
    ...new Set(
      (Array.isArray(params.to) ? params.to : [params.to])
        .map((v) => v.trim().toLowerCase())
        .filter((v) => /^[^\s,;<>@]+@[^\s,;<>@]+$/.test(v)),
    ),
  ];
  if (!recipients.length) return { delivered: false, recipients: 0 };

  const safeSubject = redactMailSecrets(params.subject).replace(/[\r\n]/g, ' ');
  const safeText = redactMailSecrets(params.text);

  const id = JSON.stringify([recipients.slice().sort(), safeSubject, safeText]);
  const existing = pendingMail.get(id);
  if (existing) return existing;

  const work = (async () => {
    const outcome = await sendViaFallbackChain({
      recipients,
      subject: safeSubject,
      text: safeText,
      bccMode: true,
    });
    if (outcome.delivered) {
      return { delivered: true, recipients: outcome.recipients };
    }
    if (!outcome.configured) {
      logger.info?.(
        { recipientCount: recipients.length },
        'Email delivery not configured; system email skipped',
      );
      return { delivered: false, recipients: recipients.length };
    }
    return { delivered: false, recipients: 0 };
  })();

  pendingMail.set(id, work);
  try {
    return await work;
  } finally {
    pendingMail.delete(id);
  }
}
