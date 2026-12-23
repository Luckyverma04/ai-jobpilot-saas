import { randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { FreeLimitsResponseSchema } from '@jobpilot/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';
import {
  deliver,
  resetMailTransportCacheForTests,
  sendSystemEmail,
} from '../src/modules/auth/mail.js';
import * as alerts from '../src/modules/monitoring/alerts.js';
import { resetAlertThrottleForTests } from '../src/modules/monitoring/alerts.js';
import {
  checkFreeLimitsAndAlert,
  collectFreeLimitMeters,
  evaluateAndAlertMeters,
} from '../src/modules/monitoring/limits.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

const { smtpPrimarySend, smtpBackupSend } = vi.hoisted(() => ({
  smtpPrimarySend: vi.fn(),
  smtpBackupSend: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: ({ host }: { host: string }) => ({
      sendMail: host === 'primary-smtp.invalid' ? smtpPrimarySend : smtpBackupSend,
    }),
  },
}));

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

const app = createApp();
const api = request(app);

const savedEnv = {
  BREVO_API_KEY: env.BREVO_API_KEY,
  BREVO_FROM: env.BREVO_FROM,
  SMTP_HOST: env.SMTP_HOST,
  SMTP_PORT: env.SMTP_PORT,
  SMTP_FROM: env.SMTP_FROM,
  SMTP_BACKUP_HOST: env.SMTP_BACKUP_HOST,
  SMTP_BACKUP_PORT: env.SMTP_BACKUP_PORT,
  SMTP_BACKUP_FROM: env.SMTP_BACKUP_FROM,
  ADMIN_EMAILS: env.ADMIN_EMAILS,
  EMAIL_DAILY_LIMIT: env.EMAIL_DAILY_LIMIT,
  DB_STORAGE_LIMIT_MB: env.DB_STORAGE_LIMIT_MB,
  GEMINI_API_KEY: env.GEMINI_API_KEY,
  GROQ_API_KEY: env.GROQ_API_KEY,
};

beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort()) {
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
}, 60000);

afterAll(async () => {
  Object.assign(env, savedEnv);
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(async () => {
  resetMailTransportCacheForTests();
  resetAlertThrottleForTests();
  smtpPrimarySend.mockReset();
  smtpBackupSend.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  env.BREVO_API_KEY = 'xkeysib-test-only-key';
  env.BREVO_FROM = 'noreply@jobpilot.invalid';
  env.SMTP_HOST = 'primary-smtp.invalid';
  env.SMTP_PORT = 587;
  env.SMTP_FROM = 'primary@jobpilot.invalid';
  env.SMTP_BACKUP_HOST = 'backup-smtp.invalid';
  env.SMTP_BACKUP_PORT = 587;
  env.SMTP_BACKUP_FROM = 'backup@jobpilot.invalid';
  env.ADMIN_EMAILS = ['ops-admin@jobpilot.invalid'];
  env.EMAIL_DAILY_LIMIT = 300;
  env.DB_STORAGE_LIMIT_MB = 500;
  env.GEMINI_API_KEY = savedEnv.GEMINI_API_KEY;
  env.GROQ_API_KEY = savedEnv.GROQ_API_KEY;

  await db.aiProviderConfig.deleteMany();
  await db.systemAlert.deleteMany();
  await db.$executeRaw`
    CREATE TABLE IF NOT EXISTS "EmailSendDaily" (
      "id" UUID NOT NULL,
      "day" DATE NOT NULL,
      "provider" VARCHAR(32) NOT NULL,
      "count" INTEGER NOT NULL DEFAULT 0,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "EmailSendDaily_pkey" PRIMARY KEY ("id")
    );
  `;
  await db.$executeRaw`
    CREATE UNIQUE INDEX IF NOT EXISTS "EmailSendDaily_day_provider_key"
    ON "EmailSendDaily"("day", "provider");
  `;
  await db.emailSendDaily.deleteMany();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Phase 32B unified email fallback chain & counters', () => {
  it('falls back across Brevo -> SMTP primary -> SMTP backup for verify, reset-password, and system emails without double-sending', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // 1. Brevo fails with 429 -> SMTP primary accepts (backup must NOT be called)
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429 });
    smtpPrimarySend.mockResolvedValueOnce({ accepted: ['alice@private.invalid'] });
    await deliver('alice@private.invalid', 'verify-email', 'tok-1', '123456');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(smtpPrimarySend).toHaveBeenCalledTimes(1);
    expect(smtpBackupSend).not.toHaveBeenCalled();

    // 2. Brevo network error + SMTP primary failure -> SMTP backup accepts reset-password
    fetchMock.mockRejectedValueOnce(new Error('network timeout'));
    smtpPrimarySend.mockRejectedValueOnce(new Error('550 <bob@private.invalid> blocked'));
    smtpBackupSend.mockResolvedValueOnce({ accepted: ['bob@private.invalid'] });
    await deliver('bob@private.invalid', 'reset-password', 'tok-2');
    expect(smtpBackupSend).toHaveBeenCalledTimes(1);
    expect(smtpBackupSend.mock.calls[0]![0]).toMatchObject({
      from: 'backup@jobpilot.invalid',
      to: 'bob@private.invalid',
    });

    // 3. Brevo network error + SMTP primary rejected 0 recipients -> SMTP backup accepts system email
    fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
    smtpPrimarySend.mockResolvedValueOnce({ accepted: [] });
    smtpBackupSend.mockResolvedValueOnce({ accepted: ['ops-admin@jobpilot.invalid'] });
    const sysRes = await sendSystemEmail({
      to: 'ops-admin@jobpilot.invalid',
      subject: 'Alert test',
      text: 'Test system body',
    });
    expect(sysRes).toEqual({ delivered: true, recipients: 1 });
    expect(smtpBackupSend).toHaveBeenCalledTimes(2);

    // 4. Brevo succeeds (201) -> neither SMTP transport runs (accepted send never retried)
    fetchMock.mockResolvedValueOnce({ ok: true, status: 201 });
    await sendSystemEmail({
      to: 'ops-admin@jobpilot.invalid',
      subject: 'Second system alert',
      text: 'Second body',
    });
    expect(smtpPrimarySend).toHaveBeenCalledTimes(3);
    expect(smtpBackupSend).toHaveBeenCalledTimes(2);

    // The counter is written after the send returns, so wait for it.
    await vi.waitFor(async () => {
      const rows = await db.emailSendDaily.findMany({ orderBy: { provider: 'asc' } });
      expect(rows.map((r) => [r.provider, r.count])).toEqual([
        ['brevo', 1],
        ['smtp_backup', 2],
        ['smtp_primary', 1],
      ]);
    });
  });

  it('never logs recipient addresses or bodies when providers fail', async () => {
    const infoSpy = vi.spyOn(logger, 'info');
    const warnSpy = vi.spyOn(logger, 'warn');
    const secretEmail = 'sensitive-candidate@private-domain.test';

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    smtpPrimarySend.mockRejectedValueOnce(new Error(`550 Mailbox full for ${secretEmail}`));
    smtpBackupSend.mockResolvedValueOnce({ accepted: [secretEmail] });

    await deliver(secretEmail, 'verify-email', 'secret-token-xyz', '999888');

    const serializedLogs = JSON.stringify([infoSpy.mock.calls, warnSpy.mock.calls]);
    expect(serializedLogs).not.toContain(secretEmail);
    expect(serializedLogs).not.toContain('secret-token-xyz');
    expect(serializedLogs).not.toContain('999888');
  });

  it('delivers normally and skips counting when EmailSendDaily table is missing (schema lag)', async () => {
    await db.$executeRaw`DROP TABLE "EmailSendDaily"`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));

    await expect(deliver('lag@example.org', 'reset-password', 'tok-lag')).resolves.toBeUndefined();
    const res = await sendSystemEmail({
      to: 'ops-admin@jobpilot.invalid',
      subject: 'Lag resilience',
      text: 'Body',
    });
    expect(res).toEqual({ delivered: true, recipients: 1 });
  });
});

describe('Phase 32B free-limit monitoring, alerts, and admin endpoint', () => {
  it('enforces 79% (no alert), 80% (warning), 100% (separate full alert), disabled limit=0 skip, and error isolation', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));
    smtpPrimarySend.mockClear();

    // 79% -> no alert
    const res79 = await evaluateAndAlertMeters([
      { key: 'email', name: 'Emails today', unit: 'emails', used: 237, limit: 300, percent: 79, status: 'ok' },
    ]);
    expect(res79).toEqual({ checked: 1, warned: 0, full: 0, errors: 0 });
    expect(await db.systemAlert.count()).toBe(0);

    // 80% -> warning alert under free-limit:email
    const res80 = await evaluateAndAlertMeters([
      { key: 'email', name: 'Emails today', unit: 'emails', used: 240, limit: 300, percent: 80, status: 'warning' },
    ]);
    expect(res80).toEqual({ checked: 1, warned: 1, full: 0, errors: 0 });
    expect(await db.systemAlert.findUnique({ where: { key: 'free-limit:email' } })).toBeTruthy();

    // 100% -> separate full alert under free-limit-full:email even within 6h of warning
    const res100 = await evaluateAndAlertMeters([
      { key: 'email', name: 'Emails today', unit: 'emails', used: 300, limit: 300, percent: 100, status: 'full' },
    ]);
    expect(res100).toEqual({ checked: 1, warned: 0, full: 1, errors: 0 });
    expect(
      await db.systemAlert.findUnique({ where: { key: 'free-limit-full:email' } }),
    ).toBeTruthy();

    // Limit 0 / disabled -> skipped
    env.EMAIL_DAILY_LIMIT = 0;
    env.DB_STORAGE_LIMIT_MB = 0;
    const disabledRes = await evaluateAndAlertMeters([
      { key: 'db_storage', name: 'Database storage', unit: 'MB', used: 12, limit: null, percent: null, status: 'unknown' },
    ]);
    expect(disabledRes).toEqual({ checked: 0, warned: 0, full: 0, errors: 0 });
  });

  it('isolates individual meter query failures without stopping remaining meters or maintenance', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));
    await db.emailSendDaily.create({
      data: {
        day: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())),
        provider: 'brevo',
        count: 250,
      },
    });
    env.EMAIL_DAILY_LIMIT = 300;
    const querySpy = vi
      .spyOn(db, '$queryRaw')
      .mockRejectedValueOnce(new Error('pg_database_size unavailable'));

    const summary = await checkFreeLimitsAndAlert(db);
    expect(summary.warned).toBeGreaterThanOrEqual(1);
    // The one meter that could not be measured is counted.
    expect(summary.errors).toBe(1);
    expect(await db.systemAlert.findUnique({ where: { key: 'free-limit:email' } })).toBeTruthy();

    querySpy.mockRestore();
  });

  it('gates GET /api/v1/admin/free-limits to admins and returns valid meter schema', async () => {
    await api.get('/api/v1/admin/free-limits').expect(401);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));
    // A free AI vendor is only listed once it has a key.
    env.GEMINI_API_KEY = 'test-only-gemini-key';
    const userRes = await api
      .post('/api/v1/auth/signup')
      .send({
        email: 'regular-user@example.org',
        fullName: 'Regular User',
        password: 'test-only-password',
        acceptedTerms: true,
        termsVersion: '2026-12-v1',
      })
      .expect(201);
    const userToken = userRes.body.data.accessToken as string;
    await db.user.update({
      where: { id: userRes.body.data.user.id },
      data: { emailVerified: true },
    });
    await api.get('/api/v1/admin/free-limits').set('Authorization', `Bearer ${userToken}`).expect(403);

    const adminSignup = await api
      .post('/api/v1/auth/signup')
      .send({
        email: 'ops-admin@jobpilot.invalid',
        fullName: 'Admin User',
        password: 'test-only-password',
        acceptedTerms: true,
        termsVersion: '2026-12-v1',
      })
      .expect(201);
    await db.user.update({
      where: { id: adminSignup.body.data.user.id },
      data: { role: 'ADMIN', emailVerified: true },
    });
    const loginRes = await api
      .post('/api/v1/auth/login')
      .send({ email: 'ops-admin@jobpilot.invalid', password: 'test-only-password' })
      .expect(200);
    const adminToken = loginRes.body.data.accessToken as string;

    const okRes = await api
      .get('/api/v1/admin/free-limits')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const parsed = FreeLimitsResponseSchema.parse(okRes.body.data);
    expect(parsed.meters.some((m) => m.key === 'email')).toBe(true);
    expect(parsed.meters.some((m) => m.key === 'db_storage')).toBe(true);
    expect(parsed.meters.some((m) => m.key === 'ai_gemini')).toBe(true);
    expect(parsed.meters.some((m) => m.key === 'job_adzuna_in')).toBe(true);

    // Null DB safely returns 'unknown' rather than fake numbers
    const unknownMeters = await collectFreeLimitMeters(null);
    expect(unknownMeters.every((m) => m.status === 'unknown' && m.used === null)).toBe(true);
  });
});

describe('Phase 32B hardening', () => {
  const timeout = () => Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  const counts = async () =>
    (await db.emailSendDaily.findMany({ orderBy: { provider: 'asc' } })).map((r) => [
      r.provider,
      r.count,
    ]);
  const meter = (key: string) => ({
    key,
    name: key,
    unit: 'emails',
    used: 300,
    limit: 300,
    percent: 100,
    status: 'full' as const,
  });

  it('does not try another provider after a Brevo timeout, and reports it as sent', async () => {
    const warnSpy = vi.spyOn(logger, 'warn');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeout()));

    await expect(deliver('a@example.org', 'reset-password', 't')).resolves.toBeUndefined();
    // What a digest or dunning caller sees: delivered, so it keeps its claim.
    await expect(
      sendSystemEmail({ to: 'b@example.org', subject: 'Weekly digest', text: 'Body' }),
    ).resolves.toEqual({ delivered: true, recipients: 1, ambiguous: true });

    expect(smtpPrimarySend).not.toHaveBeenCalled();
    expect(smtpBackupSend).not.toHaveBeenCalled();
    expect(JSON.stringify(warnSpy.mock.calls)).toContain(
      'provider brevo: ambiguous (timeout), not retrying to avoid a duplicate',
    );
    await vi.waitFor(async () => expect(await counts()).toEqual([['brevo', 2]]));
  });

  it('falls back after a definite Brevo 500', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    smtpPrimarySend.mockResolvedValueOnce({ accepted: ['a@example.org'] });
    await deliver('a@example.org', 'reset-password', 't');
    expect(smtpPrimarySend).toHaveBeenCalledTimes(1);
  });

  it('does not use the backup after an SMTP timeout in the DATA phase', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    smtpPrimarySend.mockRejectedValueOnce(
      Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'DATA' }),
    );
    await expect(
      sendSystemEmail({ to: 'a@example.org', subject: 'S', text: 'B' }),
    ).resolves.toEqual({ delivered: true, recipients: 1, ambiguous: true });
    expect(smtpBackupSend).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect(await counts()).toEqual([['smtp_primary', 1]]));
  });

  it('returns without waiting for a slow counter', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));
    const spy = vi.spyOn(db, '$executeRaw').mockReturnValue(new Promise(() => {}) as never);
    await expect(deliver('a@example.org', 'reset-password', 't')).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('warns about a missing counter table only once', async () => {
    await db.$executeRaw`DROP TABLE "EmailSendDaily"`;
    const warnSpy = vi.spyOn(logger, 'warn');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));
    const skipped = () =>
      warnSpy.mock.calls.filter((c) => c.includes('Email send counter skipped' as never)).length;
    await deliver('a@example.org', 'reset-password', 't1');
    await vi.waitFor(() => expect(skipped()).toBe(1));
    await deliver('a@example.org', 'reset-password', 't2');
    await db.$queryRaw`SELECT 1`;
    expect(skipped()).toBe(1);
  });

  it('removes non-ASCII addresses from logged error reasons', async () => {
    const warnSpy = vi.spyOn(logger, 'warn');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('refused for josé@example.com')));
    smtpPrimarySend.mockResolvedValueOnce({ accepted: ['a@example.org'] });
    await deliver('a@example.org', 'reset-password', 't');
    const logs = JSON.stringify(warnSpy.mock.calls);
    expect(logs).toContain('refused for [REDACTED_EMAIL]');
    expect(logs).not.toContain('jos');
  });

  it('waits at most 8 seconds for each alert and stops near the deadline', async () => {
    const send = vi.spyOn(alerts, 'sendAdminAlert').mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const run = evaluateAndAlertMeters([meter('one'), meter('two')], Date.now() + 12_000);
      await vi.advanceTimersByTimeAsync(8000);
      await expect(run).resolves.toEqual({ checked: 1, warned: 0, full: 1, errors: 0 });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts unmeasurable meters as errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201 }));
    await db.$executeRaw`DROP TABLE "EmailSendDaily"`;
    const summary = await checkFreeLimitsAndAlert(db);
    expect(summary.errors).toBe(1);
  });

  it('omits free AI vendors without a key and marks a turned-off provider disabled', async () => {
    env.GEMINI_API_KEY = '';
    env.GROQ_API_KEY = 'test-only-groq-key';
    let meters = await collectFreeLimitMeters(db);
    expect(meters.some((m) => m.key === 'ai_gemini')).toBe(false);
    expect(meters.find((m) => m.key === 'ai_groq')?.status).toBe('ok');

    await db.aiProviderConfig.create({
      data: { vendor: 'groq', enabled: false, priority: 2, selectedModel: 'test-model' },
    });
    meters = await collectFreeLimitMeters(db);
    const groq = meters.find((m) => m.key === 'ai_groq');
    expect(groq).toMatchObject({ status: 'disabled', limit: null, percent: null });
    expect(
      FreeLimitsResponseSchema.safeParse({ checkedAt: new Date().toISOString(), meters }).success,
    ).toBe(true);
  });
});
