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
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    })
  : null;

export async function deliver(
  to: string,
  action: 'verify-email' | 'reset-password',
  token: string,
) {
  const link = env.APP_BASE_URL + '/' + action + '#token=' + token;
  if (smtp) {
    await smtp.sendMail({
      from: env.SMTP_FROM,
      to,
      subject: 'AI JobPilot • ' + action,
      text: 'Open this private link to continue: ' + link,
    });
  } else if (env.NODE_ENV === 'development') {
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
        .end(link);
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
