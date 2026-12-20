import { createServer } from 'node:http';
import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

const smtp = env.SMTP_HOST
  ? nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      requireTLS: true,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    })
  : null;

const backup = env.SMTP_BACKUP_HOST
  ? nodemailer.createTransport({
      host: env.SMTP_BACKUP_HOST,
      port: env.SMTP_BACKUP_PORT,
      secure: env.SMTP_BACKUP_PORT === 465,
      requireTLS: true,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      auth: env.SMTP_BACKUP_USER
        ? { user: env.SMTP_BACKUP_USER, pass: env.SMTP_BACKUP_PASS }
        : undefined,
    })
  : null;
// Use the transactional HTTP API first. Never log payloads, credentials or provider responses.
async function sendBrevo(recipients: string[], subject: string, textContent: string) {
  const key = env.BREVO_API_KEY;
  const email = env.BREVO_FROM || env.SMTP_FROM;
  if (!key || !email) return false;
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
    if (response.ok) return true;
    logger.warn({ status: response.status }, 'Brevo rejected email');
  } catch {
    logger.warn('Brevo connection unavailable');
  }
  return false;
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
  if (await sendBrevo([to], subject, message)) return;
  if (smtp) {
    const primary = { transport: smtp, from: env.SMTP_FROM };
    const senders = [primary];
    if (backup && action === 'verify-email') {
      const alternate = { transport: backup, from: env.SMTP_BACKUP_FROM };
      if (preferBackup) senders.unshift(alternate);
      else senders.push(alternate);
    }
    for (const { transport, from } of senders) {
      try {
        const result = await transport.sendMail({
          from,
          to,
          subject,
          text: message,
        });
        if (result.accepted.length) return;
      } catch {
        logger.warn('Email transport unavailable');
      }
    }
    throw new Error('Mail not accepted');
  } else if (env.BREVO_API_KEY || env.NODE_ENV !== 'development') {
    throw new Error('Mail not accepted');
  } else {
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
    preview.on('error', () => logger.warn('Local preview unavailable'));
    preview.listen(0, '127.0.0.1', () => {
      const addr = preview.address();
      if (addr && typeof addr !== 'string')
        logger.info(
          'Local development mail: open http://127.0.0.1:' +
            addr.port +
            '/ once within five minutes',
        );
    });
    preview.unref();
    setTimeout(() => preview.close(), 300000).unref();
  }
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

  if (env.BREVO_API_KEY || smtp) {
    const id = JSON.stringify([recipients.sort(), safeSubject, safeText]);
    const existing = pendingMail.get(id);
    if (existing) return existing;
    const work = (async () => {
      if (await sendBrevo(recipients, safeSubject, safeText))
        return { delivered: true, recipients: recipients.length };
      if (!smtp) return { delivered: false, recipients: 0 };
      const info = await smtp.sendMail({
        from: env.SMTP_FROM,
        bcc: recipients,
        subject: safeSubject,
        text: safeText,
      });
      return { delivered: info.accepted.length > 0, recipients: info.accepted.length };
    })();
    pendingMail.set(id, work);
    try {
      return await work;
    } finally {
      pendingMail.delete(id);
    }
  }

  logger.info({ recipientCount: recipients.length }, 'Email delivery not configured; system email skipped');
  return { delivered: false, recipients: recipients.length };
}
