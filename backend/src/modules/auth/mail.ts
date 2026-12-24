import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { keepAlive } from '../../config/monitoring.js';
import { getPrismaClient } from '../../config/prisma.js';

export type EmailProviderId = 'brevo' | 'smtp_primary' | 'smtp_backup';

interface MailTransportConfig {
  key: string;
  transport: ReturnType<typeof nodemailer.createTransport>;
  from: string;
}

const transportCache = new Map<string, MailTransportConfig>();

/**
 * Nodemailer pipes the message into the socket only once the server has answered DATA with 354,
 * so the first pipe() marks the point after which a lost connection may still have delivered.
 */
const trackDataPhase: Parameters<ReturnType<typeof nodemailer.createTransport>['use']>[1] = (
  mail,
  done,
) => {
  const onDataStart = (mail.data as { onDataStart?: () => void }).onDataStart;
  const message = mail.message;
  if (onDataStart && message) {
    const createReadStream = message.createReadStream.bind(message);
    message.createReadStream = (...args) => {
      const stream = createReadStream(...args);
      const pipe = stream.pipe.bind(stream);
      stream.pipe = ((destination, options) => {
        onDataStart();
        return pipe(destination, options);
      }) as typeof stream.pipe;
      return stream;
    };
  }
  done();
};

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
  // Optional call: test doubles may provide only sendMail.
  transport.use?.('stream', trackDataPhase);
  const entry = { key: cacheKey, transport, from };
  transportCache.set(cacheKey, entry);
  return entry;
}

export function resetMailTransportCacheForTests(): void {
  transportCache.clear();
  missingCounterTableLogged = false;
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
    // Negated classes, so non-ASCII addresses (josé@…) are removed whole.
    .replace(/[^\s@<>()"']+@[^\s@<>()"']+/gu, '[REDACTED_EMAIL]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 120);
  return [code, responseCode, stripped].filter(Boolean).join(': ') || 'transport unavailable';
}

let missingCounterTableLogged = false;

/**
 * Increments EmailSendDaily after a send that was accepted, or was ambiguous (it probably was
 * sent, and over-counting a free limit is the safer mistake). Callers do not await it. Never
 * throws, and skips if the DB isn't initialized or the Phase 32B migration is pending.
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
    const failure = err as { code?: string; meta?: { code?: string } };
    // 42P01 = the table does not exist yet. Say so once, not on every email.
    if (failure?.meta?.code === '42P01') {
      if (missingCounterTableLogged) return;
      missingCounterTableLogged = true;
    }
    logger.warn?.({ provider, code: failure?.code }, 'Email send counter skipped');
  }
}

/**
 * ambiguous: the provider may have accepted the message but never told us. It is not retried
 * anywhere, because a missing email can be requested again and a duplicate cannot be recalled.
 */
type ProviderAttempt =
  | { outcome: 'accepted'; acceptedCount: number; provider: EmailProviderId }
  | { outcome: 'ambiguous'; provider: EmailProviderId }
  | { outcome: 'failed'; provider: EmailProviderId; reason: string; status?: number };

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
      return { outcome: 'accepted', acceptedCount: recipients.length, provider: 'brevo' };
    }
    const reason =
      response.status === 429 ? 'Brevo rate/daily limit (HTTP 429)' : `Brevo HTTP ${response.status}`;
    return { outcome: 'failed', provider: 'brevo', status: response.status, reason };
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { outcome: 'ambiguous', provider: 'brevo' };
    }
    return { outcome: 'failed', provider: 'brevo', reason: sanitizeErrorReason(err) };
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

  let dataStarted = false;
  try {
    const options = {
      from: cfg.from,
      ...(bccMode ? { bcc: recipients } : { to: recipients[0] }),
      subject,
      text,
      onDataStart: () => {
        dataStarted = true;
      },
    };
    const result = await cfg.transport.sendMail(options);
    const accepted = Array.isArray(result?.accepted) ? result.accepted.length : 0;
    if (accepted > 0) {
      return { outcome: 'accepted', acceptedCount: accepted, provider: role };
    }
    return { outcome: 'failed', provider: role, reason: 'SMTP rejected recipients (0 accepted)' };
  } catch (err) {
    // A server reply code is a definite answer. Without one, a failure once the message body
    // was on its way (including a socket timeout, which nodemailer labels CONN) is ambiguous.
    const failure = err as { command?: string; responseCode?: number };
    if (!failure?.responseCode && (dataStarted || failure?.command === 'DATA')) {
      return { outcome: 'ambiguous', provider: role };
    }
    return { outcome: 'failed', provider: role, reason: sanitizeErrorReason(err) };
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
  ambiguous?: true;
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

    if (attempt.outcome === 'ambiguous') {
      logger.warn?.(
        { provider: attempt.provider, priorFailures: failures },
        `provider ${attempt.provider}: ambiguous (timeout), not retrying to avoid a duplicate`,
      );
      keepAlive(recordEmailSendDaily(attempt.provider, params.recipients.length));
      // Reported as delivered so no caller releases its claim and sends it again.
      return {
        configured: true,
        delivered: true,
        ambiguous: true,
        recipients: params.recipients.length,
        provider: attempt.provider,
      };
    }

    if (attempt.outcome === 'accepted') {
      logger.info?.(
        {
          provider: attempt.provider,
          fallbackUsed: failures.length > 0,
          priorFailures: failures,
        },
        'Email accepted by delivery provider',
      );
      // Not awaited: a slow database must not hold up the email.
      keepAlive(recordEmailSendDaily(attempt.provider, attempt.acceptedCount));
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

/** `ambiguous` comes with `delivered: true`: treat it as sent and do not send it again. */
export interface SystemEmailResult {
  delivered: boolean;
  recipients: number;
  ambiguous?: true;
}

export async function isDailyEmailCapReached(now = new Date()): Promise<boolean> {
  if (env.EMAIL_DAILY_LIMIT <= 0) return false;
  try {
    const db = getPrismaClient();
    if (!db || typeof db.$queryRaw !== 'function') return false;
    const dayStr = now.toISOString().slice(0, 10);
    const rows = await db.$queryRaw<{ total: bigint | number | null }[]>`
      SELECT COALESCE(SUM("count"), 0) AS total FROM "EmailSendDaily" WHERE "day" = ${dayStr}::date
    `;
    const used = Number(rows?.[0]?.total ?? 0);
    return Number.isFinite(used) && used >= env.EMAIL_DAILY_LIMIT;
  } catch {
    return false;
  }
}

const pendingMail = new Map<string, Promise<SystemEmailResult>>();
export async function sendSystemEmail(params: {
  to: string | string[];
  subject: string;
  text: string;
  respectDailyCap?: boolean;
}): Promise<SystemEmailResult> {
  const recipients = [
    ...new Set(
      (Array.isArray(params.to) ? params.to : [params.to])
        .map((v) => v.trim().toLowerCase())
        .filter((v) => /^[^\s,;<>@]+@[^\s,;<>@]+$/.test(v)),
    ),
  ];
  if (!recipients.length) return { delivered: false, recipients: 0 };

  if (params.respectDailyCap && (await isDailyEmailCapReached())) {
    logger.warn?.(
      { recipientCount: recipients.length },
      'Daily email send cap reached; system email skipped',
    );
    return { delivered: false, recipients: 0 };
  }

  const safeSubject = redactMailSecrets(params.subject).replace(/[\r\n]/g, ' ');
  const safeText = redactMailSecrets(params.text);

  const id = JSON.stringify([recipients.slice().sort(), safeSubject, safeText]);
  const existing = pendingMail.get(id);
  if (existing) return existing;

  const work = (async (): Promise<SystemEmailResult> => {
    const outcome = await sendViaFallbackChain({
      recipients,
      subject: safeSubject,
      text: safeText,
      bccMode: true,
    });
    if (outcome.delivered) {
      return {
        delivered: true,
        recipients: outcome.recipients,
        ...(outcome.ambiguous ? { ambiguous: true as const } : {}),
      };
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
