import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const { sendSystemEmailMock } = vi.hoisted(() => ({
  sendSystemEmailMock: vi.fn(
    async (_params: { to: string | string[]; subject: string; text: string }) => ({
      delivered: true,
      recipients: 1,
    }),
  ),
}));

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/mail.js')>();
  return {
    ...actual,
    deliver: vi.fn(async () => {}),
    sendSystemEmail: sendSystemEmailMock,
  };
});

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import {
  clearAiProviderCooldownsForTests,
  structuredWithMeta,
} from '../src/modules/ai/provider.js';
import { CURRENT_AI_CONSENT_VERSION } from '../src/modules/ai/privacy.js';
import { resetMemoryAiUsageForTests } from '../src/modules/ai/budget.js';
import {
  markGeminiPoolKeyOutcome,
  reserveGeminiPoolKeySlot,
  notifyUserGeminiQuotaReached,
  poolDay,
  resetGeminiNotificationStateForTests,
  sendDailyGeminiRotationReminder,
} from '../src/modules/ai/geminiPool.js';
import { redactMailSecrets } from '../src/modules/auth/mail.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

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
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(async () => {
  clearAiProviderCooldownsForTests();
  resetMemoryAiUsageForTests();
  resetGeminiNotificationStateForTests();
  sendSystemEmailMock.mockClear();
  if (db) {
    await db.geminiQuotaNoticeLog.deleteMany();
    await db.geminiApiKey.deleteMany();
    await db.aiRequestLog.deleteMany();
    await db.aiProviderUsage.deleteMany();
    await db.aiProviderConfig.deleteMany();
    await db.aiGlobalSettings.deleteMany();
  }
});

const api = request(createApp());
const password = 'test-only-password';
const signup = (email: string, fullName = 'Test User') =>
  api.post('/api/v1/auth/signup').send({ email, fullName, password, acceptedTerms: true, termsVersion: '2026-12-v1' }).expect(201);

it('redacts raw Gemini and Bearer secrets before any mail leaves the server', () => {
  const dirty =
    'Key AIzaSySecretValue1234567890 failed with Bearer eyJhbGciOiJIUzI1NiJ9.abcdef and sk-live-secret987654321';
  const cleaned = redactMailSecrets(dirty);
  expect(cleaned).not.toContain('AIzaSySecretValue1234567890');
  expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  expect(cleaned).not.toContain('sk-live-secret987654321');
  expect(cleaned).toContain('[REDACTED_GEMINI_KEY]');
});

it('sends daily Gemini rotation summary (deduplicated), instant 429 admin alerts, and user capacity notice with strict redaction', async () => {
  const prev = { ...env };
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);

  const RAW_KEY_1 = 'AIzaSyTestPoolKeyAlpha1111';
  const RAW_KEY_2 = 'AIzaSyTestPoolKeyBeta22222';

  try {
    env.AI_PROVIDER = 'auto';
    env.ENABLE_AI_FAILOVER = true;
    env.ENABLE_PAID_AI_PROVIDERS = false;
    env.AI_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    env.GEMINI_API_KEY = undefined;
    env.GROQ_API_KEY = undefined;
    env.OPENROUTER_API_KEY = undefined;
    env.MISTRAL_API_KEY = undefined;
    env.ADMIN_EMAILS = ['pool-admin@example.org'];

    const adminSignup = await signup('pool-admin@example.org', 'Pool Admin');
    const userSignup = await signup('pool-user@example.org', 'Candidate One');
    const adminId = adminSignup.body.data.user.id;
    const userId = userSignup.body.data.user.id;
    const adminToken = 'Bearer ' + adminSignup.body.data.accessToken;
    const userToken = 'Bearer ' + userSignup.body.data.accessToken;

    await db.user.updateMany({
      where: { id: { in: [adminId, userId] } },
      data: { emailVerified: true },
    });

    // Non-admin blocked from Gemini key pool endpoints
    await api
      .post('/api/v1/admin/ai/gemini-keys')
      .set('Authorization', userToken)
      .send({ label: 'Blocked', apiKey: RAW_KEY_1 })
      .expect(403);

    // Admin adds 2 pool keys (each probed via metadata GET without spending quota)
    fetchMock.mockResolvedValueOnce(Response.json({ name: 'models/gemini-3.6-flash' }));
    await api
      .post('/api/v1/admin/ai/gemini-keys')
      .set('Authorization', adminToken)
      .send({ label: 'Pool Key Alpha', apiKey: RAW_KEY_1, dailyLimit: 5, priority: 1 })
      .expect(200);

    fetchMock.mockResolvedValueOnce(Response.json({ name: 'models/gemini-3.6-flash' }));
    const overviewRes = await api
      .post('/api/v1/admin/ai/gemini-keys')
      .set('Authorization', adminToken)
      .send({ label: 'Pool Key Beta', apiKey: RAW_KEY_2, dailyLimit: 5, priority: 2 })
      .expect(200);

    const overviewJson = JSON.stringify(overviewRes.body.data);
    expect(overviewJson).not.toContain(RAW_KEY_1);
    expect(overviewJson).not.toContain(RAW_KEY_2);
    expect(overviewRes.body.data.geminiKeyPool).toHaveLength(2);

    const id = overviewRes.body.data.geminiKeyPool[0].id;
    const url = '/api/v1/admin/ai/gemini-keys/' + id;
    await api.patch(url).set('Authorization', userToken).send({ priority: 3 }).expect(403);
    await api.delete(url).set('Authorization', userToken).send({}).expect(403);
    await api
      .post(url + '/reset')
      .set('Authorization', userToken)
      .send({})
      .expect(403);
    await api
      .post('/api/v1/admin/ai/gemini-keys/test-alert')
      .set('Authorization', userToken)
      .send({})
      .expect(403);
    await api.patch(url).set('Authorization', adminToken).send({ label: RAW_KEY_1 }).expect(400);
    fetchMock.mockResolvedValueOnce(Response.json({ name: 'models/gemini-3.6-flash' }));
    await api
      .post(url + '/ping')
      .set('Authorization', adminToken)
      .send({})
      .expect(200);
    await reserveGeminiPoolKeySlot(id);
    await api
      .post(url + '/reset')
      .set('Authorization', adminToken)
      .send({})
      .expect(200);
    expect((await db.geminiApiKey.findUniqueOrThrow({ where: { id } })).requestsToday).toBe(0);
    // Admin updates notification settings + sends manual test alert
    await api
      .patch('/api/v1/admin/ai/settings')
      .set('Authorization', adminToken)
      .send({
        geminiDailyReminderEnabled: true,
        geminiDailyReminderHourUtc: 0,
        geminiAdminAlertEmail: 'alerts-ops@example.org',
      })
      .expect(200);

    const testAlertRes = await api
      .post('/api/v1/admin/ai/gemini-keys/test-alert')
      .set('Authorization', adminToken)
      .send({ kind: 'DAILY_REMINDER' })
      .expect(200);
    expect(testAlertRes.body.data.recipients).toBe(1);
    expect(sendSystemEmailMock).toHaveBeenCalledTimes(1);

    // Daily reminder trigger respects deduplication once per UTC day
    sendSystemEmailMock.mockClear();
    const firstDaily = await sendDailyGeminiRotationReminder({ force: false });
    const secondDaily = await sendDailyGeminiRotationReminder({ force: false });
    expect(firstDaily.sent).toBe(true);
    expect(secondDaily.sent).toBe(false);
    expect(sendSystemEmailMock).toHaveBeenCalledTimes(1);
    const dailyCall = sendSystemEmailMock.mock.calls[0]![0];
    expect(dailyCall.to).toEqual(['alerts-ops@example.org']);
    expect(dailyCall.text).toContain('Pool Key Alpha (AIza••••1111)');
    expect(dailyCall.text).toContain('Pool Key Beta (AIza••••2222)');
    expect(dailyCall.text).toContain('/admin');
    expect(dailyCall.text).not.toContain(RAW_KEY_1);
    expect(dailyCall.text).not.toContain(RAW_KEY_2);

    // Instant Admin 429 alert + failover to Key Beta + dedup on repeat 429
    sendSystemEmailMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(new Response('rate limit exceeded', { status: 429 }))
      .mockResolvedValueOnce(
        Response.json({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: JSON.stringify({ highlights: [0], opening: 'role' }) }] },
            },
          ],
        }),
      );

    const okViaBeta = await structuredWithMeta(
      'test_failover',
      { type: 'object', properties: { highlights: { type: 'array' } } },
      [
        { role: 'system', content: 'Return JSON' },
        { role: 'user', content: 'test' },
      ],
      { operation: 'TEST_POOL', userId, dataClass: 'PUBLIC' },
    );
    expect(okViaBeta?.vendor).toBe('gemini');
    expect(okViaBeta?.fallbackUsed).toBe(true);
    expect(sendSystemEmailMock).toHaveBeenCalledTimes(1);
    const alertCall = sendSystemEmailMock.mock.calls[0]![0];
    expect(alertCall.to).toEqual(['alerts-ops@example.org']);
    expect(alertCall.subject).toContain('AIza••••1111');
    expect(alertCall.text).toContain('Failover succeeded using Gemini key "Pool Key Beta"');
    expect(alertCall.text).not.toContain(RAW_KEY_1);
    expect(alertCall.text).not.toContain(RAW_KEY_2);

    // Now simulate Key Beta ALSO returning 429 across an HTTP AI-consuming route (Application Package) -> 503 + polite user notice (deduplicated)
    const src = await db.jobSource.create({
      data: {
        name: 'Board',
        type: 'GREENHOUSE',
        baseUrl: 'https://boards-api.greenhouse.io/v1/boards/co/jobs?content=true',
      },
    });
    const job = await db.job.create({
      data: {
        sourceId: src.id,
        sourcePlatform: 'GREENHOUSE',
        externalId: 'gem-1',
        title: 'Backend Engineer',
        description: 'TypeScript Node.js',
        skills: ['TypeScript'],
        jobUrl: 'https://example.org/gem-1',
        applyUrl: 'https://example.org/gem-1',
        fingerprint: 'fp-gem-exhaust-1',
      },
    });
    await db.userSkill.create({ data: { userId, name: 'TypeScript' } });

    // The application package is personal data: consent plus approved pool keys.
    await db.userAiConsent.create({
      data: { userId, consentedAt: new Date(), version: CURRENT_AI_CONSENT_VERSION },
    });
    await db.aiPersonalDataApproval.createMany({
      data: (await db.geminiApiKey.findMany()).map((k) => ({
        targetType: 'GEMINI_KEY',
        targetId: k.id,
        termsRef: 'https://terms.example/paid',
        approvedAt: new Date(),
      })),
    });

    sendSystemEmailMock.mockClear();
    clearAiProviderCooldownsForTests();
    fetchMock.mockResolvedValueOnce(new Response('quota exceeded', { status: 429 }));

    const firstFail = await api
      .post('/api/v1/applications/generate')
      .set('Authorization', userToken)
      .send({ jobId: job.id })
      .expect(503);
    expect(firstFail.body.error.code).toBe('AI_CAPACITY_EXHAUSTED');
    expect(JSON.stringify(firstFail.body)).not.toContain('Pool Key');
    expect(JSON.stringify(firstFail.body)).not.toContain('AIza');
    expect(JSON.stringify(firstFail.body)).not.toContain('alerts-ops@example.org');

    // Should have sent 1 admin alert (for Key Beta; Key Alpha already in cooldown) + 1 user notice
    expect(sendSystemEmailMock).toHaveBeenCalledTimes(2);
    const userMail = sendSystemEmailMock.mock.calls.find(
      ([args]) => args.to === 'pool-user@example.org',
    )?.[0];
    expect(userMail).toBeDefined();
    expect(userMail!.text).toContain('temporarily');
    expect(userMail!.text).not.toContain('Pool Key');
    expect(userMail!.text).not.toContain('AIza');
    expect(userMail!.text).not.toContain('alerts-ops@example.org');
    expect(userMail!.text).not.toContain('dailyLimit');

    // Second request immediately after -> still returns 503 cleanly, but sends 0 duplicate admin OR user emails!
    sendSystemEmailMock.mockClear();
    await api
      .post('/api/v1/applications/generate')
      .set('Authorization', userToken)
      .send({ jobId: job.id })
      .expect(503);
    expect(sendSystemEmailMock).toHaveBeenCalledTimes(0);
  } finally {
    Object.assign(env, prev);
    vi.unstubAllGlobals();
  }
}, 45000);

it('guards UTC rollover, concurrent final slot, paused and replaced credentials', async () => {
  expect(poolDay(new Date('2026-12-20T00:00:00Z'))).toBe('2026-12-20');
  const { id } = await db.geminiApiKey.create({
    data: {
      label: 'test',
      keyMask: 'masked',
      encryptedApiKey: 'cipher',
      keyFingerprint: 'first',
      dailyLimit: 1,
      dateKey: '2000-01-01',
      requestsToday: 99,
    },
  });
  const blocked = await reserveGeminiPoolKeySlot(id, 'first', {
    vendor: 'gemini',
    pool: 'FREE',
    dailyBudget: 0,
    poolBudget: null,
    monthlySpendLimitUsd: 0,
  });
  expect(blocked.allowed).toBe(false);
  expect((await db.geminiApiKey.findUniqueOrThrow({ where: { id } })).requestsToday).toBe(99);
  const results = await Promise.all(
    Array.from({ length: 6 }, () => reserveGeminiPoolKeySlot(id, 'first')),
  );
  expect(results.filter((i) => i.allowed)).toHaveLength(1);
  await db.geminiApiKey.update({ where: { id }, data: { dailyLimit: 3 } });
  await markGeminiPoolKeyOutcome({ keyId: id, success: false, errorKind: 'RATE_LIMIT' });
  await markGeminiPoolKeyOutcome({ keyId: id, success: true });
  expect((await reserveGeminiPoolKeySlot(id)).allowed).toBe(false);
  await db.geminiApiKey.update({
    where: { id },
    data: { cooldownUntil: new Date(0), keyFingerprint: 'second' },
  });
  await markGeminiPoolKeyOutcome({
    keyId: id,
    fingerprint: 'first',
    success: false,
    errorKind: 'AUTH',
  });
  expect((await reserveGeminiPoolKeySlot(id, 'first')).allowed).toBe(false);
  expect((await reserveGeminiPoolKeySlot(id, 'second')).allowed).toBe(true);
});
it('deduplicates simultaneous notices, suppresses untrusted names and retries failed delivery', async () => {
  const user = await db.user.create({
    data: {
      email: 'mail-race@example.org',
      fullName: 'admin@example.org AIza••••1234',
      passwordHash: '!',
      emailVerified: true,
    },
  });
  sendSystemEmailMock.mockResolvedValueOnce({ delivered: false, recipients: 1 });
  expect(await notifyUserGeminiQuotaReached(user.id)).toBe(false);
  sendSystemEmailMock.mockClear();
  await Promise.all(Array.from({ length: 6 }, () => notifyUserGeminiQuotaReached(user.id)));
  expect(sendSystemEmailMock).toHaveBeenCalledTimes(1);
  expect(sendSystemEmailMock.mock.calls[0]![0].text).not.toMatch(/admin@|AIza|••••/);
  await db.aiGlobalSettings.create({
    data: {
      id: 'default',
      geminiDailyReminderHourUtc: 0,
      geminiAdminAlertEmail: 'test@example.org',
    },
  });
  sendSystemEmailMock.mockClear();
  sendSystemEmailMock.mockResolvedValueOnce({ delivered: false, recipients: 1 });
  expect((await sendDailyGeminiRotationReminder()).sent).toBe(false);
  await Promise.all([sendDailyGeminiRotationReminder(), sendDailyGeminiRotationReminder()]);
  expect(sendSystemEmailMock).toHaveBeenCalledTimes(2);
});
it('scrubs header, URL, JSON and standalone token formats', () => {
  expect(
    redactMailSecrets(
      'Bearer secret+/= x-goog-api-key: secret123 ?key=secret &token=secret {"apiKey":"secret"} github_pat_secret sk_live_secret',
    ),
  ).not.toContain('secret');
});
