import { randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { maskPath, scrubEvent, scrubText } from '@jobpilot/shared/monitoring';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { captureError, closeMonitoring, initMonitoring } from '../src/config/monitoring.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { requestIdMiddleware } from '../src/middleware/requestId.js';
import { minimizeText } from '../src/modules/ai/minimize.js';
import { sendSystemEmail } from '../src/modules/auth/mail.js';
import { runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';
import {
  ALERT_COOLDOWN_MS,
  recordMaintenanceOutcome,
  resetAlertThrottleForTests,
  sendAdminAlert,
  signalRateLimitFallback,
} from '../src/modules/monitoring/alerts.js';
import { AppError } from '../src/utils/AppError.js';
import { limit, ResilientRateLimitStore } from '../src/utils/endpoint.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
// The mailer is always a mock here: no email can leave the test.
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
  redactMailSecrets: (s: string) => s,
}));
const mail = vi.mocked(sendSystemEmail);
const admins = env.ADMIN_EMAILS;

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
  env.ADMIN_EMAILS = admins;
  await closeMonitoring();
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);
beforeEach(async () => {
  env.ADMIN_EMAILS = ['admin@example.org'];
  mail.mockReset();
  mail.mockResolvedValue({ delivered: true, recipients: 1 });
  resetAlertThrottleForTests();
  await db.systemAlert.deleteMany();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SECRETS = [
  'asha.rao@example.org',
  '98765 43210',
  '+919876543210',
  'Built payment systems at Initech',
  'sid=cookie-secret-value',
  'Bearer header-secret-value',
  'query-secret-value',
  '550e8400-e29b-41d4-a716-446655440000',
  'Asha Rao',
];
const sensitive = {
  event_id: 'a'.repeat(32),
  timestamp: 1_700_000_000,
  level: 'error',
  platform: 'node',
  environment: 'production',
  release: 'abc123',
  server_name: 'host-Asha Rao',
  message: 'Upload by asha.rao@example.org (+919876543210) failed\nBuilt payment systems at Initech',
  user: { id: SECRETS[7], email: SECRETS[0], username: 'Asha Rao', ip_address: '203.0.113.9' },
  request: {
    method: 'POST',
    url: 'https://app.example/api/v1/applications/550e8400-e29b-41d4-a716-446655440000?token=query-secret-value',
    query_string: 'token=query-secret-value',
    data: { resumeText: 'Built payment systems at Initech', phone: '98765 43210' },
    cookies: { sid: 'cookie-secret-value' },
    headers: { cookie: 'sid=cookie-secret-value', authorization: 'Bearer header-secret-value' },
  },
  contexts: { profile: { fullName: 'Asha Rao' } },
  extra: { resume: 'Built payment systems at Initech' },
  breadcrumbs: [{ type: 'http', message: 'asha.rao@example.org', data: { body: 'Asha Rao' } }],
  tags: { requestId: '550e8400-e29b-41d4-a716-446655440001', route: '/x/:id', owner: 'Asha Rao' },
  exception: {
    values: [
      {
        type: 'Error',
        value:
          'Bad value "Built payment systems at Initech" for asha.rao@example.org, call 98765 43210 ' +
          'authorization: Bearer header-secret-value',
        stacktrace: {
          frames: [
            {
              filename: '/var/task/backend/dist/app.js',
              function: 'createApp',
              lineno: 10,
              colno: 4,
              in_app: true,
              vars: { email: 'asha.rao@example.org' },
              context_line: 'const name = "Asha Rao"',
              pre_context: ['sid=cookie-secret-value'],
            },
            // What a multi-line message looks like to a stack parser.
            { filename: 'Built payment systems at Initech', function: 'Asha Rao, engineer' },
          ],
        },
      },
    ],
  },
};

describe('scrubbing', () => {
  it('builds a new event from allowlisted fields only', () => {
    const event = scrubEvent(sensitive, minimizeText);
    const body = JSON.stringify(event);
    for (const secret of SECRETS) expect(body).not.toContain(secret);
    expect(body).not.toMatch(/token=|203\.0\.113|initech/i);
    expect(Object.keys(event).sort()).toEqual(
      'environment event_id exception level message platform release request sdk tags timestamp type'.split(
        ' ',
      ),
    );
    expect(event.request).toEqual({ method: 'POST', url: '/api/v1/applications/:id' });
    expect(event.tags).toEqual({
      requestId: '550e8400-e29b-41d4-a716-446655440001',
      route: '/x/:id',
    });
    expect(event.exception!.values[0]!.stacktrace.frames).toEqual([
      {
        filename: '/var/task/backend/dist/app.js',
        function: 'createApp',
        lineno: 10,
        colno: 4,
        in_app: true,
      },
    ]);
  });
  it('keeps what is useful and cuts the rest', () => {
    expect(scrubText("Cannot read properties of undefined (reading 'title')")).toBe(
      "Cannot read properties of undefined (reading 'title')",
    );
    expect(scrubText('\nInvalid `prisma.user.create()` invocation:\n{ fullName: "Asha" }')).toBe(
      'Invalid `prisma.user.create()` invocation:',
    );
    expect(scrubText(`Unexpected token 'J', "Jane Doe CV" is not valid JSON`)).not.toContain('Jane');
    expect(scrubText('jwt eyJhbGciOi.eyJzdWIi.sig key sk_test_' + 'FAKE0000fake1111FAKE')).not.toMatch(
      /eyJ|0000fake/,
    );
    expect(scrubText('x '.repeat(3000))).toHaveLength(1000);
    expect(maskPath('/reset/abc?x=1#token=zzz')).toBe('/reset/abc');
    expect(maskPath('/users/asha%40example.org/42')).toBe('/users/:id/:id');
  });
});

describe('error reporting', () => {
  const app = express();
  app.use(requestIdMiddleware);
  const router = express.Router();
  router.post('/:id/notes', () => {
    throw new Error('Failed for asha.rao@example.org');
  });
  router.get('/missing', () => {
    throw new AppError(404, 'NOT_FOUND', 'Not found');
  });
  app.use('/api/v1/things', router);
  app.use(errorHandler);
  const boom = () =>
    request(app)
      .post('/api/v1/things/550e8400-e29b-41d4-a716-446655440000/notes?token=query-secret-value')
      .set('Authorization', 'Bearer header-secret-value')
      .set('Cookie', 'sid=cookie-secret-value')
      .send('x');
  const dsn = 'https://public@monitoring.invalid/1';

  it('does nothing without a DSN, or in tests without a mocked transport', async () => {
    expect(env.SENTRY_DSN).toBeUndefined();
    await expect(initMonitoring()).resolves.toBeNull();
    await expect(initMonitoring({ dsn })).resolves.toBeNull();
    expect(() => captureError(new Error('ignored'))).not.toThrow();
    await boom().expect(500);
  });

  it('reports only unexpected errors, scrubbed, through a mocked transport', async () => {
    const send = vi.fn(async (_envelope: unknown) => ({}));
    await initMonitoring({ dsn, transport: () => ({ send, flush: async () => true }) });
    await request(app).get('/api/v1/things/missing').expect(404);
    const res = await boom().expect(500);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const body = JSON.stringify(send.mock.calls[0]![0]);
    for (const secret of SECRETS) expect(body).not.toContain(secret);
    expect(body).not.toMatch(/token=|"(user|breadcrumbs|contexts|extra|headers|server_name)"/);
    expect(body).toContain(res.body.requestId ?? res.headers['x-request-id']);
    expect(body).toContain('"route":"/api/v1/things/:id/notes"');
    expect(body).toContain('Failed for [email]');
    await closeMonitoring();
  });

  it('survives a transport that fails, without reporting the failure', async () => {
    for (const send of [
      vi.fn(async () => Promise.reject(new Error('offline'))),
      vi.fn((): Promise<object> => {
        throw new Error('broken');
      }),
    ]) {
      await initMonitoring({ dsn, transport: () => ({ send, flush: async () => true }) });
      const res = await boom().expect(500);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      await new Promise((done) => setTimeout(done, 30));
      expect(send).toHaveBeenCalledTimes(1);
      await closeMonitoring();
    }
  });
});

describe('admin alerts', () => {
  it('sends once per key per six hours, even when instances race', async () => {
    const sent = await Promise.all([
      sendAdminAlert('one', 'Subject', 'Text'),
      // A second instance has no in-process guard, so only the database can stop it.
      db.systemAlert.createMany({
        data: [{ key: 'other', lastSentAt: new Date() }],
        skipDuplicates: true,
      }),
    ]);
    expect(sent[0]).toBe(true);
    expect(await sendAdminAlert('one', 'Subject', 'Text')).toBe(false);
    expect(await sendAdminAlert('two', 'Subject', 'Text')).toBe(true);
    expect(await sendAdminAlert('other', 'Subject', 'Text')).toBe(false);
    expect(mail).toHaveBeenCalledTimes(2);
    expect(mail).toHaveBeenCalledWith({
      to: ['admin@example.org'],
      subject: 'Subject',
      text: 'Text',
    });
    await db.systemAlert.update({
      where: { key: 'one' },
      data: { lastSentAt: new Date(Date.now() - ALERT_COOLDOWN_MS - 1000) },
    });
    expect(await sendAdminAlert('one', 'Subject', 'Text')).toBe(true);
    expect((await db.systemAlert.findUnique({ where: { key: 'one' } }))!.count).toBe(2);
  });

  it('lets only one of two separate instances send', async () => {
    vi.resetModules();
    const other = await import('../src/modules/monitoring/alerts.js');
    const results = await Promise.all([
      sendAdminAlert('race', 's', 't'),
      other.sendAdminAlert('race', 's', 't'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('does nothing without administrators, and never throws', async () => {
    env.ADMIN_EMAILS = [];
    expect(await sendAdminAlert('none', 's', 't')).toBe(false);
    expect(await db.systemAlert.count()).toBe(0);
    env.ADMIN_EMAILS = ['admin@example.org'];
    mail.mockRejectedValue(new Error('smtp down'));
    await expect(sendAdminAlert('down', 's', 't')).resolves.toBe(false);
    // The slot stays taken: a broken mail provider is not retried in a loop.
    await expect(sendAdminAlert('down', 's', 't')).resolves.toBe(false);
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it('alerts after two failed maintenance runs in a row, and a success resets', async () => {
    await recordMaintenanceOutcome(false);
    await recordMaintenanceOutcome(true);
    await recordMaintenanceOutcome(false);
    expect(mail).not.toHaveBeenCalled();
    await recordMaintenanceOutcome(false);
    expect(mail).toHaveBeenCalledTimes(1);
    await recordMaintenanceOutcome(false);
    expect(mail).toHaveBeenCalledTimes(1);
    const { subject, text } = mail.mock.calls[0]![0];
    expect(subject + text).not.toMatch(/@|[0-9a-f]{8}-|https?:/);
  });

  it('counts real maintenance cycles that throw', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    await pg.exec(`CREATE FUNCTION fail_run() RETURNS trigger AS $$ BEGIN
        IF NEW.status <> 'FAILED' THEN RAISE EXCEPTION 'forced'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_run BEFORE UPDATE ON "MaintenanceRun" FOR EACH ROW EXECUTE FUNCTION fail_run();`);
    try {
      await expect(runMaintenanceCycle()).rejects.toThrow();
      expect(mail).not.toHaveBeenCalled();
      await expect(runMaintenanceCycle()).rejects.toThrow();
      expect(mail).toHaveBeenCalledTimes(1);
    } finally {
      await pg.exec('DROP TRIGGER fail_run ON "MaintenanceRun"; DROP FUNCTION fail_run();');
    }
    await db.maintenanceRun.deleteMany();
    await runMaintenanceCycle();
    expect(
      (await db.systemAlert.findUnique({ where: { key: 'maintenance-fail-streak' } }))!.count,
    ).toBe(0);
  }, 30000);

  it('signals a rate-limit fallback without holding up the request', async () => {
    // A mailer that has not answered yet: the request must not wait for it.
    let answer = () => {};
    mail.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ delivered: true, recipients: 1 });
      }),
    );
    const client = { eval: async () => Promise.reject(new Error('redis down')) };
    const store = new ResilientRateLimitStore('t', () => client as never);
    expect((await store.increment('k')).totalHits).toBe(1);
    expect((await store.increment('k')).totalHits).toBe(2);
    await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
    expect(mail.mock.calls[0]![0].subject).toContain('rate limiting');
    answer();
  });

  it('keeps serving requests when the fallback alert itself fails', async () => {
    mail.mockImplementation(() => {
      throw new Error('mailer broke');
    });
    signalRateLimitFallback();
    const app = express();
    app.get('/', limit(5, true), (_req, res) => void res.send('ok'));
    await request(app).get('/').expect(200);
    await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
    expect(signalRateLimitFallback()).toBeUndefined();
    await new Promise((done) => setTimeout(done, 20));
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the table has not been migrated yet', async () => {
    await pg.exec('ALTER TABLE "SystemAlert" RENAME TO "SystemAlert_pending";');
    try {
      await expect(sendAdminAlert('lag', 's', 't')).resolves.toBe(false);
      await expect(recordMaintenanceOutcome(false)).resolves.toBeUndefined();
      await expect(recordMaintenanceOutcome(true)).resolves.toBeUndefined();
      expect(mail).not.toHaveBeenCalled();
    } finally {
      await pg.exec('ALTER TABLE "SystemAlert_pending" RENAME TO "SystemAlert";');
    }
  });
});
