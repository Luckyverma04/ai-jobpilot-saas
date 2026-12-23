import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import {
  clearAiProviderCooldownsForTests,
  loadRuntimeAiConfig,
  selected,
  structuredWithMeta,
} from '../src/modules/ai/provider.js';
import {
  decryptSecret,
  encryptSecret,
  isEncryptionConfigured,
  maskSecret,
} from '../src/modules/ai/crypto.js';
import {
  recordProviderAttempt,
  releaseUnusedReservation,
  reserveExternalApiQuota,
  reserveProviderBudget,
  resetMemoryAiUsageForTests,
} from '../src/modules/ai/budget.js';
import { debit } from '../src/modules/billing/ledger.js';
import { serial } from '../src/modules/applications/applications.service.js';
import { registry } from '../src/modules/job-sources/connectors.js';
import { ingest } from '../src/modules/job-sources/ingest.js';
import { UsageMeterSchema, AiControlCenterOverviewSchema } from '@jobpilot/shared';

import { isApprovedFreeOpenRouterModel } from '../src/modules/ai/catalog.js';
import { CURRENT_AI_CONSENT_VERSION } from '../src/modules/ai/privacy.js';
let db: PrismaClient;
it('returns a reservation only when the deadline elapsed before dispatch', async () => {
  const args = {
    vendor: 'gemini',
    pool: 'FREE',
    dailyBudget: 1,
    poolBudget: 1,
    monthlySpendLimitUsd: 0,
  } as const;
  const slot = await reserveProviderBudget(args);
  expect(slot.allowed).toBe(true);
  expect((await reserveProviderBudget(args)).allowed).toBe(false);
  await releaseUnusedReservation('gemini', slot, 'FREE');
  expect((await reserveProviderBudget(args)).allowed).toBe(true);
});
it('rejects unlisted free suffixes and serializes the last monthly API slot', async () => {
  expect(isApprovedFreeOpenRouterModel('unknown/model:free')).toBe(false);
  const results = await Promise.all(
    [1, 2].map((day) =>
      reserveExternalApiQuota({
        sourceKey: 'jsearch',
        dailyLimit: 5,
        monthlyLimit: 1,
        units: 1,
        now: new Date(Date.UTC(2031, 1, day)),
      }),
    ),
  );
  expect(results.filter((r) => r.allowed)).toHaveLength(1);
});
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));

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
  if (db) {
    await db.aiRequestLog.deleteMany();
    await db.aiProviderUsage.deleteMany();
    await db.aiProviderConfig.deleteMany();
    await db.aiGlobalSettings.deleteMany();
  }
});

const grantAiConsent = (id: string) =>
  db.userAiConsent.create({
    data: { userId: id, consentedAt: new Date(), version: CURRENT_AI_CONSENT_VERSION },
  });

const api = request(createApp());
const password = 'test-only-password';
const signup = (email: string) =>
  api.post('/api/v1/auth/signup').send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' }).expect(201);

it('encrypts secrets with AES-256-GCM, masks credentials, and rejects unconfigured encryption writes', () => {
  const prevKey = env.AI_CONFIG_ENCRYPTION_KEY;
  try {
    env.AI_CONFIG_ENCRYPTION_KEY = undefined;
    expect(isEncryptionConfigured()).toBe(false);
    expect(() => encryptSecret('sk-test-secret-123456')).toThrow(
      /ENCRYPTION_UNCONFIGURED|AI_CONFIG_ENCRYPTION_KEY/,
    );

    env.AI_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    expect(isEncryptionConfigured()).toBe(true);
    const enc1 = encryptSecret('sk-live-secret-abcdef');
    const enc2 = encryptSecret('sk-live-secret-abcdef');
    expect(enc1).not.toBe(enc2); // unique nonces
    expect(decryptSecret(enc1)).toBe('sk-live-secret-abcdef');
    expect(maskSecret('xy')).not.toContain('xy');
    expect(maskSecret('sk-live-secret-abcdef')).toBe('sk-l••••cdef');
  } finally {
    env.AI_CONFIG_ENCRYPTION_KEY = prevKey;
  }
});

it('enforces safe provider priority, paid gating, automatic failover, and atomic concurrent budgets', async () => {
  const prev = { ...env };
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  try {
    env.AI_PROVIDER = 'auto';
    env.ENABLE_AI_FAILOVER = true;
    env.ENABLE_PAID_AI_PROVIDERS = false;
    env.GEMINI_API_KEY = 'gem-key';
    env.GROQ_API_KEY = 'groq-key';
    env.OPENROUTER_API_KEY = 'or-key';
    env.MISTRAL_API_KEY = 'mis-key';
    env.OPENAI_API_KEY = 'oai-key';
    env.DEEPSEEK_API_KEY = 'ds-key';
    env.TOGETHER_API_KEY = 'tog-key';
    env.OPENAI_DAILY_BUDGET = 50;
    env.GEMINI_DAILY_BUDGET = 20;

    await db.aiGlobalSettings.upsert({
      where: { id: 'default' },
      create: { id: 'default', paidProvidersEnabled: true },
      update: { paidProvidersEnabled: true },
    });
    expect((await loadRuntimeAiConfig(true)).paidProvidersEnabled).toBe(false);
    // Gemini is #1 by default even when paid OpenAI key exists
    expect(selected()?.vendor).toBe('gemini');

    // Simulate Gemini 401 invalid credentials -> automatic failover to Groq 429 rate-limit -> OpenRouter valid JSON
    fetchMock
      .mockResolvedValueOnce(new Response('invalid api key', { status: 401 }))
      .mockResolvedValueOnce(
        new Response('rate limit', { status: 429, headers: { 'retry-after': '10' } }),
      )
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ok: true }) } }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
      );

    const res = await structuredWithMeta(
      'test_op',
      { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      [
        { role: 'system', content: 'Return JSON' },
        { role: 'user', content: 'ping' },
      ],
      { operation: 'TEST_FAILOVER', pool: 'FREE', dataClass: 'PUBLIC' },
    );

    expect(res).not.toBeNull();
    expect(res?.vendor).toBe('openrouter');
    expect(res?.fallbackUsed).toBe(true);
    expect(res?.inputTokens).toBe(12);

    // Concurrent atomic budget reservations across replicas (budget = 3, 8 concurrent attempts -> exactly 3 allowed)
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        reserveProviderBudget({
          vendor: 'mistral',
          pool: 'FREE',
          dailyBudget: 3,
          poolBudget: null,
          monthlySpendLimitUsd: 0,
        }),
      ),
    );
    expect(attempts.filter((a) => a.allowed)).toHaveLength(3);
    expect(attempts.filter((a) => !a.allowed)).toHaveLength(5);
  } finally {
    Object.assign(env, prev);
    vi.unstubAllGlobals();
  }
});

it('charges credits provider-independently for Gemini/Groq on success only, prevents duplicate debits, and enforces FREE/PRO entitlements', async () => {
  const prev = { ...env };
  const adminRes = await signup('ai-admin@example.org');
  const userRes = await signup('ai-user@example.org');
  const otherRes = await signup('ai-other@example.org');
  const adminId = adminRes.body.data.user.id;
  const userId = userRes.body.data.user.id;
  const adminToken = 'Bearer ' + adminRes.body.data.accessToken;
  const userToken = 'Bearer ' + userRes.body.data.accessToken;
  const otherToken = 'Bearer ' + otherRes.body.data.accessToken;

  await db.user.updateMany({
    where: { id: { in: [adminId, userId, otherRes.body.data.user.id] } },
    data: { emailVerified: true },
  });
  env.ADMIN_EMAILS = ['ai-admin@example.org'];
  env.AI_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');

  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  try {
    // Non-admin blocked from AI Control Center
    await api.get('/api/v1/admin/ai/overview').set('Authorization', userToken).expect(403);
    await api.get('/api/v1/billing/overview').set('Authorization', userToken).expect(200);

    // Idempotent debit check: same idempotencyKey debits only once
    const firstDebit = await serial(userId, (tx) =>
      debit(tx, userId, 1, 'Idempotent test', {
        idempotencyKey: 'idem-key-1',
        operation: 'CAREER_COACH',
        vendor: 'gemini',
        model: 'gemini-3.6-flash',
      }),
    );
    const secondDebit = await serial(userId, (tx) =>
      debit(tx, userId, 1, 'Idempotent test', {
        idempotencyKey: 'idem-key-1',
        operation: 'CAREER_COACH',
        vendor: 'gemini',
        model: 'gemini-3.6-flash',
      }),
    );
    expect(firstDebit).toBe(true);
    expect(secondDebit).toBe(true);
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId } })).aiCreditsRemaining).toBe(
      2,
    );

    // Provider-independent AI credit deduction: Gemini succeeds for Application Package (cost 2)
    env.GEMINI_API_KEY = 'gem-test-key';
    env.GEMINI_DAILY_BUDGET = 20;
    const src = await db.jobSource.create({
      data: {
        name: 'Co',
        type: 'GREENHOUSE',
        baseUrl: 'https://boards-api.greenhouse.io/v1/boards/co/jobs?content=true',
      },
    });
    const job = await db.job.create({
      data: {
        sourceId: src.id,
        sourcePlatform: 'GREENHOUSE',
        externalId: 'j1',
        title: 'Backend Engineer',
        description: 'TypeScript Node.js',
        skills: ['TypeScript'],
        jobUrl: 'https://example.org/j1',
        applyUrl: 'https://example.org/j1',
        fingerprint: 'fp-ai-cred-1',
      },
    });
    await db.userSkill.create({ data: { userId, name: 'TypeScript' } });
    // Personal data needs the user's consent and an admin-approved stored credential.
    await grantAiConsent(userId);
    await db.aiProviderConfig.create({
      data: {
        vendor: 'gemini',
        selectedModel: 'gemini-3.6-flash',
        dailyRequestBudget: 20,
        encryptedApiKey: encryptSecret('gem-test-key'),
      },
    });
    await db.aiPersonalDataApproval.create({
      data: {
        targetType: 'PROVIDER',
        targetId: 'gemini',
        termsRef: 'https://terms.example/paid-project',
        approvedAt: new Date(),
      },
    });

    // Failed Gemini call -> fallback deterministic draft -> 0 credits deducted!
    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    const fallbackApp = await api
      .post('/api/v1/applications/generate')
      .set('Authorization', userToken)
      .send({ jobId: job.id })
      .expect(200);
    expect(fallbackApp.body.data.engineMode).toBe('DETERMINISTIC_FALLBACK');
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId } })).aiCreditsRemaining).toBe(
      2,
    );

    // Successful Gemini call -> AI_STRUCTURED -> 2 credits deducted (2 -> 0)
    clearAiProviderCooldownsForTests();
    fetchMock.mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ text: JSON.stringify({ highlights: [0], opening: 'role' }) }] },
          },
        ],
      }),
    );
    const aiApp = await api
      .post('/api/v1/applications/generate')
      .set('Authorization', userToken)
      .send({ jobId: job.id, regenerate: true })
      .expect(200);
    expect(aiApp.body.data.engineMode).toBe('AI_STRUCTURED');
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId } })).aiCreditsRemaining).toBe(
      0,
    );

    // FREE tier advanced analytics blocked (403); match runs capped at 3/day & quick searches capped at 3/day
    await api.get('/api/v1/analytics/advanced').set('Authorization', userToken).expect(403);
    for (let i = 0; i < 3; i++) {
      await api
        .post('/api/v1/matches/score')
        .set('Authorization', userToken)
        .send({ jobIds: [job.id] })
        .expect(200);
    }
    await api
      .post('/api/v1/matches/score')
      .set('Authorization', userToken)
      .send({ jobIds: [job.id] })
      .expect(429);

    // Admin promotes user to PRO for 30 days -> advanced analytics unlocked & match run cap raised to 15
    await api
      .patch(`/api/v1/admin/users/${userId}/access`)
      .set('Authorization', adminToken)
      .send({ planCode: 'PRO', complimentary: true, durationDays: 30, adminNote: 'VIP tester' })
      .expect(200);

    await api.get('/api/v1/analytics/advanced').set('Authorization', userToken).expect(200);
    const meter = UsageMeterSchema.parse(
      (await api.get('/api/v1/billing/usage-meter').set('Authorization', userToken).expect(200))
        .body.data,
    );
    expect(meter.planCode).toBe('PRO');
    expect(meter.maxMatchRunsPerDay).toBe(15);
    expect(meter.advancedAnalytics).toBe(true);

    // Cross-user isolation on usage-meter
    const otherMeter = UsageMeterSchema.parse(
      (await api.get('/api/v1/billing/usage-meter').set('Authorization', otherToken).expect(200))
        .body.data,
    );
    expect(otherMeter.planCode).toBe('FREE');

    // Admin AI Control Center: validate key before saving (401 fails and preserves previous config)
    fetchMock.mockResolvedValueOnce(new Response('bad key', { status: 401 }));
    await api
      .post('/api/v1/admin/ai/providers/groq/key')
      .set('Authorization', adminToken)
      .send({ apiKey: 'gsk_invalid_secret_key_1234' })
      .expect(400);

    // Valid key probe -> saves encrypted key -> overview masks secret and never exposes plaintext
    fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: 'llama-3.3-70b-versatile' }] }));
    const savedOverview = AiControlCenterOverviewSchema.parse(
      (
        await api
          .post('/api/v1/admin/ai/providers/groq/key')
          .set('Authorization', adminToken)
          .send({ apiKey: 'gsk_valid_secret_key_9876' })
          .expect(200)
      ).body.data,
    );
    const groqCard = savedOverview.providers.find((p) => p.vendor === 'groq')!;
    expect(groqCard.hasApiKey).toBe(true);
    expect(groqCard.keySource).toBe('DATABASE');
    expect(groqCard.keyMask).toBe('gsk_••••9876');
    expect(JSON.stringify(savedOverview)).not.toContain('gsk_valid_secret_key_9876');

    // Emergency kill switch disables external AI cleanly
    await api
      .patch('/api/v1/admin/ai/settings')
      .set('Authorization', adminToken)
      .send({ emergencyDisableExternalAi: true })
      .expect(200);
    expect(
      await structuredWithMeta(
        'kill_test',
        { type: 'object' },
        [
          { role: 'system', content: 'hi' },
          { role: 'user', content: 'hi' },
        ],
        { dataClass: 'PUBLIC' },
      ),
    ).toBeNull();
  } finally {
    Object.assign(env, prev);
    vi.unstubAllGlobals();
  }
}, 45000);

it('normalizes Recruitee/Careerjet/Jooble India/JSearch, guards partial snapshots, and handles payment failures & refunds', async () => {
  const prev = { ...env };
  try {
    // Recruitee connector
    const recruiteeJobs = registry.RECRUITEE.normalize(
      {
        company: { name: 'Acme EU' },
        offers: [
          {
            id: 77,
            title: 'Full Stack Engineer',
            description: '<p>TypeScript and Postgres</p>',
            requirements: '<ul><li>3+ years experience</li></ul>',
            city: 'Bengaluru',
            country: 'India',
            remote: true,
            url: 'https://acme.recruitee.com/o/full-stack-engineer',
            apply_url: 'https://acme.recruitee.com/o/full-stack-engineer/c/new',
            tags: ['TypeScript', 'PostgreSQL'],
          },
        ],
      },
      { name: 'Acme', type: 'RECRUITEE', baseUrl: 'https://acme.recruitee.com/api/offers/' },
    );
    expect(recruiteeJobs[0]).toMatchObject({
      title: 'Full Stack Engineer',
      sourcePlatform: 'RECRUITEE',
      location: 'Bengaluru, India · Remote',
      skills: ['TypeScript', 'PostgreSQL'],
    });

    // Careerjet India connector
    const cjJobs = registry.CAREERJET_IN.normalize(
      {
        jobs: [
          {
            title: 'Software Engineer',
            company: 'IndiaCo',
            locations: 'Pune, Maharashtra',
            description: 'Node.js & React',
            salary: '₹1200000 - ₹1800000',
            url: 'https://www.careerjet.co.in/job/123',
          },
        ],
      },
      { name: 'Careerjet India', type: 'CAREERJET_IN', baseUrl: registry.CAREERJET_IN.url('') },
    );
    expect(cjJobs[0]).toMatchObject({
      sourcePlatform: 'CAREERJET_IN',
      salaryCurrency: 'INR',
      salaryMin: 1200000,
    });

    // Partial snapshot with allowExpiration: false preserves existing jobs
    const partialSrc = await db.jobSource.create({
      data: {
        name: 'PartialSrc',
        type: 'ARBEITNOW',
        baseUrl: 'https://www.arbeitnow.com/api/job-board-api',
      },
    });
    const normA = registry.ARBEITNOW.normalize(
      {
        data: [
          {
            slug: 'a1',
            title: 'Job A',
            company_name: 'Co',
            description: 'Desc A',
            url: 'https://example.org/a1',
            remote: true,
          },
          {
            slug: 'a2',
            title: 'Job B',
            company_name: 'Co',
            description: 'Desc B',
            url: 'https://example.org/a2',
            remote: true,
          },
        ],
      },
      { name: 'PartialSrc', type: 'ARBEITNOW', baseUrl: partialSrc.baseUrl },
    );
    await ingest(partialSrc, normA, { allowExpiration: true });
    const freshSrc = await db.jobSource.findUniqueOrThrow({ where: { id: partialSrc.id } });
    const partialRes = await ingest(freshSrc, [normA[0]!], {
      allowExpiration: false,
      invalidCount: 1,
    });
    expect(partialRes.expiredCount).toBe(0);
    expect(await db.job.count({ where: { sourceId: partialSrc.id, isExpired: false } })).toBe(2);

    // ENABLE_LIVE_PAYMENTS=false blocks live payment keys
    const payer = await signup('live-guard@example.org');
    await db.user.update({ where: { id: payer.body.data.user.id }, data: { emailVerified: true } });
    env.ENABLE_LIVE_PAYMENTS = false;
    env.STRIPE_SECRET_KEY = 'sk_live_forbidden_key';
    env.STRIPE_WEBHOOK_SECRET = 'whsec_test_123456';
    await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', 'Bearer ' + payer.body.data.accessToken)
      .send({ provider: 'STRIPE', planCode: 'PRO' })
      .expect(503);

    // Stripe charge.refunded webhook idempotency
    const userId = payer.body.data.user.id;
    await db.subscription.upsert({
      where: { userId },
      create: {
        userId,
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'STRIPE',
        providerPaymentId: 'pi_refund_1',
      },
      update: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'STRIPE',
        providerPaymentId: 'pi_refund_1',
      },
    });
    const refundBody = JSON.stringify({
      id: 'evt_refund_1',
      type: 'charge.refunded',
      data: {
        object: {
          id: 'ch_1',
          amount: 1000,
          amount_refunded: 1000,
          payment_intent: 'pi_refund_1',
          metadata: { userId },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
      .update(`${ts}.${refundBody}`)
      .digest('hex');
    for (const [index, amount] of [undefined, 200].entries()) {
      const partial = JSON.stringify({
        id: 'evt_partial_' + index,
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_1',
            payment_intent: 'pi_refund_1',
            amount: 1000,
            amount_refunded: amount,
            metadata: { userId },
          },
        },
      });
      const sign = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
        .update(ts + '.' + partial)
        .digest('hex');
      await api
        .post('/api/v1/billing/webhooks/stripe')
        .set('Stripe-Signature', 't=' + ts + ',v1=' + sign)
        .set('Content-Type', 'application/json')
        .send(partial)
        .expect(200);
      expect((await db.subscription.findUniqueOrThrow({ where: { userId } })).planCode).toBe('PRO');
    }
    const firstRefund = await api
      .post('/api/v1/billing/webhooks/stripe')
      .set('Stripe-Signature', `t=${ts},v1=${sig}`)
      .set('Content-Type', 'application/json')
      .send(refundBody)
      .expect(200);
    expect(firstRefund.body.data).toMatchObject({
      received: true,
      applied: true,
      duplicate: false,
    });
    expect((await db.subscription.findUniqueOrThrow({ where: { userId } })).planCode).toBe('FREE');

    const dupRefund = await api
      .post('/api/v1/billing/webhooks/stripe')
      .set('Stripe-Signature', `t=${ts},v1=${sig}`)
      .set('Content-Type', 'application/json')
      .send(refundBody)
      .expect(200);
    expect(dupRefund.body.data.duplicate).toBe(true);

    await db.subscription.update({
      where: { userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerPaymentId: 'pay_refund',
      },
    });
    env.RAZORPAY_WEBHOOK_SECRET = 'fixture_webhook_secret';
    const body = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: { id: 'rfnd_1', currency: 'INR', amount: 149900, payment_id: 'pay_refund' },
        },
      },
    });
    const signature = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
    for (const duplicate of [false, true]) {
      const result = await api
        .post('/api/v1/billing/webhooks/razorpay')
        .set('x-razorpay-signature', signature)
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(200);
      expect(result.body.data.duplicate).toBe(duplicate);
    }
    expect((await db.subscription.findUniqueOrThrow({ where: { userId } })).planCode).toBe('FREE');

    // Job API daily + monthly budget guards (OpenWebNinja 200/month & Adzuna 25 test calls protection)
    const jsearch1 = await reserveExternalApiQuota({
      sourceKey: 'jsearch-test',
      units: 1,
      dailyLimit: 5,
      monthlyLimit: 2,
    });
    const jsearch2 = await reserveExternalApiQuota({
      sourceKey: 'jsearch-test',
      units: 1,
      dailyLimit: 5,
      monthlyLimit: 2,
    });
    const jsearch3 = await reserveExternalApiQuota({
      sourceKey: 'jsearch-test',
      units: 1,
      dailyLimit: 5,
      monthlyLimit: 2,
    });
    expect([jsearch1.allowed, jsearch2.allowed, jsearch3.allowed]).toEqual([true, true, false]);
    expect(jsearch3.reason).toBe('MONTHLY_LIMIT');

    const adz1 = await reserveExternalApiQuota({
      sourceKey: 'adzuna-test',
      units: 1,
      dailyLimit: 1,
      monthlyLimit: null,
    });
    const adz2 = await reserveExternalApiQuota({
      sourceKey: 'adzuna-test',
      units: 1,
      dailyLimit: 1,
      monthlyLimit: null,
    });
    expect(adz1.allowed).toBe(true);
    expect(adz2.allowed).toBe(false);
    expect(adz2.reason).toBe('DAILY_LIMIT');
  } finally {
    Object.assign(env, prev);
  }
}, 30000);

it('prefers encrypted DB Gemini key over env, resets open circuit breaker on save, and validates pool keys via models list fallback', async () => {
  const prev = { ...env };
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  try {
    env.AI_PROVIDER = 'gemini';
    env.AI_PROVIDER_PRIORITY = ['gemini'];
    env.GEMINI_API_KEY = 'AIzaSyOldEnvFallbackKey0000';
    env.GEMINI_MODEL = 'gemini-3.6-flash';
    env.GEMINI_DAILY_BUDGET = 20;
    env.ADMIN_EMAILS = ['gemini-key-admin@example.org'];
    env.AI_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');

    const adminSignup = await signup('gemini-key-admin@example.org', 'Gemini Admin');
    const adminId = adminSignup.body.data.user.id;
    const adminToken = 'Bearer ' + adminSignup.body.data.accessToken;
    await db.user.update({ where: { id: adminId }, data: { emailVerified: true } });

    // 1. Env key fails with 401 -> opens circuit breaker for Gemini
    fetchMock.mockResolvedValueOnce(new Response('invalid api key', { status: 401 }));
    const failedCall = await structuredWithMeta(
      'circuit_break_test',
      { type: 'object', properties: { ok: { type: 'boolean' } } },
      [
        { role: 'system', content: 'Return JSON' },
        { role: 'user', content: 'hello' },
      ],
      { dataClass: 'PUBLIC' },
    );
    expect(failedCall).toBeNull();

    // Circuit breaker is OPEN: next call skips Gemini immediately without hitting fetch
    fetchMock.mockClear();
    const skippedWhileOpen = await structuredWithMeta(
      'circuit_still_open',
      { type: 'object', properties: { ok: { type: 'boolean' } } },
      [
        { role: 'system', content: 'Return JSON' },
        { role: 'user', content: 'hello' },
      ],
      { dataClass: 'PUBLIC' },
    );
    expect(skippedWhileOpen).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Saving a fresh Gemini key falls back to /v1beta/models?pageSize=20 when default model returns 404,
    // persists encrypted DB key, clears cache, and closes circuit breaker immediately.
    fetchMock
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        Response.json({
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
      );
    const saveRes = await api
      .post('/api/v1/admin/ai/providers/gemini/key')
      .set('Authorization', adminToken)
      .send({ apiKey: 'AIzaSyFreshDbKey99999999' })
      .expect(200);
    const card = (
      saveRes.body.data.providers as Array<{
        vendor: string;
        keySource: string;
        selectedModel: string;
      }>
    ).find((p) => p.vendor === 'gemini');
    expect(card?.keySource).toBe('DATABASE');
    expect(card?.selectedModel).toBe('gemini-2.5-flash');

    // 3. Immediate AI call uses the fresh DB key (never env key) because circuit breaker is CLOSED
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['x-goog-api-key']).toBe('AIzaSyFreshDbKey99999999');
      return Response.json({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
      });
    });
    const resumedCall = await structuredWithMeta(
      'resumed_after_key_save',
      { type: 'object', properties: { ok: { type: 'boolean' } } },
      [
        { role: 'system', content: 'Return JSON' },
        { role: 'user', content: 'hello' },
      ],
      { dataClass: 'PUBLIC' },
    );
    expect(resumedCall?.vendor).toBe('gemini');
    expect(resumedCall?.model).toBe('gemini-2.5-flash');

    // 4. POST /admin/ai/gemini-keys rejects invalid payload cleanly with field path hint
    const badPoolReq = await api
      .post('/api/v1/admin/ai/gemini-keys')
      .set('Authorization', adminToken)
      .send({ label: '', apiKey: 'short' })
      .expect(400);
    expect(badPoolReq.body.error.message).toContain('label');
    expect(badPoolReq.body.error.message).toContain('apiKey');
  } finally {
    Object.assign(env, prev);
    vi.unstubAllGlobals();
  }
}, 30000);

it('includes in-flight spend and releases only undispatched holds once', async () => {
  const args = {
    vendor: 'openai',
    pool: 'FREE',
    dailyBudget: 100,
    poolBudget: null,
    monthlySpendLimitUsd: 1,
    estimatedMaxUsd: 0.6,
  } as const;
  const slots = await Promise.all([reserveProviderBudget(args), reserveProviderBudget(args)]);
  expect(slots.filter((s) => s.allowed)).toHaveLength(1);
  const slot = slots.find((s) => s.allowed)!;
  await releaseUnusedReservation('openai', slot, 'FREE');
  await releaseUnusedReservation('openai', slot, 'FREE');
  const next = await reserveProviderBudget(args);
  expect(next.allowed).toBe(true);
  await releaseUnusedReservation('openai', next, 'FREE');
});

import { reserve as reserveInterview } from '../src/modules/interview/controls.js';
it('releases both interview quotas exactly once on local fallback', async () => {
  const release = await reserveInterview('fixture', 'eval', 1);
  expect(release).toBeTruthy();
  expect(await reserveInterview('fixture', 'eval', 1)).toBeNull();
  await Promise.all([release!(), release!()]);
  const rows = await db.aiProviderUsage.findMany({ where: { pool: 'JOB_API' } });
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => r.reservedCount === 0)).toBe(true);
});
it('keeps ambiguous spend held and settles reported usage once', async () => {
  const args = {
    vendor: 'openai',
    pool: 'FREE',
    dailyBudget: 100,
    poolBudget: null,
    monthlySpendLimitUsd: 1,
    estimatedMaxUsd: 0.6,
  } as const;
  const first = await reserveProviderBudget(args);
  const attempt = {
    ...args,
    ...first,
    operation: 'test',
    model: 'test',
    success: true,
    inputTokens: 100,
    outputTokens: 50,
    latencyMs: 10,
  };
  await recordProviderAttempt(attempt);
  await recordProviderAttempt(attempt);
  expect((await db.aiProviderUsage.findFirstOrThrow({ where: { pool: 'ALL' } })).requestCount).toBe(
    1,
  );
  const next = await reserveProviderBudget(args);
  expect(next.allowed).toBe(true);
  await recordProviderAttempt({
    ...attempt,
    ...next,
    inputTokens: undefined,
    outputTokens: undefined,
    success: false,
  });
  expect((await reserveProviderBudget(args)).allowed).toBe(false);
  expect(await db.aiCostHold.count({ where: { state: 'UNCERTAIN' } })).toBe(1);
});
