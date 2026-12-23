/** A privacy-blocked operation must leave both the balance and the ledger untouched. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { PRIVACY_FALLBACK_MESSAGE } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { improveLine, listDerived, tailor } from '../src/modules/resumes/studio.service.js';
import { mockVendors, startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

const api = request(createApp());
const previous = { ...env };
let vendors: ReturnType<typeof mockVendors>;
let userId: string;
let auth: { Authorization: string };
let resumeId: string;
let versionId: string;
let jobId: string;

beforeAll(async () => {
  ({ db, stop } = await startDb());
  // Providers are configured and working, but the user has not consented.
  Object.assign(env, {
    GEMINI_API_KEY: 'env-gemini',
    OPENAI_API_KEY: 'env-openai',
    ENABLE_PAID_AI_PROVIDERS: true,
    OPENAI_DAILY_BUDGET: 50,
    GEMINI_DAILY_BUDGET: 50,
    ENABLE_MATCH_AI: true,
    ENABLE_INTERVIEW_AI: true,
    ENABLE_INTERVIEW_PREP: true,
  });
  vendors = mockVendors();
  const res = await api
    .post('/api/v1/auth/signup')
    .send({ email: 'credits@example.org', fullName: 'Test Person', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  userId = res.body.data.user.id;
  auth = { Authorization: 'Bearer ' + res.body.data.accessToken };
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  await api.get('/api/v1/billing/usage-meter').set(auth).expect(200);
  await db.subscription.update({ where: { userId }, data: { planCode: 'PRO' } });
  await db.usageCredit.update({ where: { userId }, data: { aiCreditsRemaining: 25 } });
  await db.jobPreference.upsert({
    where: { userId },
    create: { userId, jobTitles: ['Software Engineer'] },
    update: { jobTitles: ['Software Engineer'] },
  });
  await db.userSkill.create({ data: { userId, name: 'TypeScript' } });
  const source = await db.jobSource.create({
    data: { name: 'Privacy Co', type: 'LEVER', baseUrl: 'https://jobs.lever.co/privacy/' },
  });
  jobId = (
    await db.job.create({
      data: {
        sourceId: source.id,
        sourcePlatform: 'LEVER',
        externalId: 'privacy-1',
        title: 'Software Engineer',
        description: 'Build backend services with TypeScript and PostgreSQL.',
        skills: ['TypeScript', 'PostgreSQL'],
        applyUrl: 'https://jobs.lever.co/privacy/1',
        jobUrl: 'https://jobs.lever.co/privacy/1',
        fingerprint: 'privacy-fp-1',
      },
    })
  ).id;
  resumeId = (await db.resume.create({ data: { userId, title: 'CV', isDefault: true } })).id;
  versionId = (
    await db.resumeVersion.create({
      data: {
        resumeId,
        userId,
        versionNumber: 1,
        originalFileName: 'cv.pdf',
        fileType: 'PDF',
        mimeType: 'application/pdf',
        fileSizeBytes: 100,
        storageKey: 'privacy-cv',
        extractedText:
          'Skills: TypeScript, PostgreSQL\n- Responsible for building TypeScript services',
        parseStatus: 'COMPLETED',
      },
    })
  ).id;
  await db.resume.update({ where: { id: resumeId }, data: { activeVersionId: versionId } });
}, 60000);

afterAll(async () => {
  Object.assign(env, previous);
  vi.unstubAllGlobals();
  await stop?.();
});

const money = async () => ({
  credit: await db.usageCredit.findUniqueOrThrow({
    where: { userId },
    select: { aiCreditsRemaining: true, monthlyUsed: true, bonusRemaining: true },
  }),
  ledger: await db.aiOperationLedger.count(),
});

async function free<T>(operation: () => Promise<T>): Promise<T> {
  const before = await money();
  const result = await operation();
  expect(await money()).toEqual(before);
  expect(vendors.fetchMock).not.toHaveBeenCalled();
  return result;
}

it('resume parsing', async () => {
  const res = await free(() =>
    api.post(`/api/v1/resumes/${resumeId}/versions/${versionId}/reparse`).set(auth).expect(200),
  );
  expect(res.body.data.privacyReason).toBe('CONSENT_REQUIRED');
  expect(res.body.data.versions[0].aiModel).toBe('DETERMINISTIC_FALLBACK');
});

it('match review and career coach', async () => {
  const run = await free(() =>
    api.post('/api/v1/matches/score').set(auth).send({ jobIds: [jobId] }).expect(200),
  );
  expect(run.body.data).toMatchObject({
    creditsUsed: 0,
    aiEvaluated: 0,
    privacyReason: 'CONSENT_REQUIRED',
  });
  const coach = await free(() =>
    api.post('/api/v1/coach').set(auth).send({ topic: 'skills' }).expect(200),
  );
  expect(coach.body.data).toMatchObject({ mode: 'local', privacyReason: 'CONSENT_REQUIRED' });
});

it('resume tailoring and bullet rewrite', async () => {
  const key = { userId, resumeId, id: versionId };
  const draft = await free(() => tailor(key, jobId, true));
  expect(draft.aiUsed).toBe(false);
  const line = await free(() =>
    improveLine(userId, versionId, '- Responsible for building TypeScript services', true),
  );
  expect(line.aiUsed).toBe(false);
  expect(await listDerived(userId, resumeId)).toMatchObject({
    aiAvailable: false,
    privacyReason: 'CONSENT_REQUIRED',
  });
});

it('application package', async () => {
  const res = await free(() =>
    api
      .post('/api/v1/applications/generate')
      .set(auth)
      .send({ jobId, tone: 'PROFESSIONAL' })
      .expect(200),
  );
  expect(res.body.data).toMatchObject({
    engineMode: 'DETERMINISTIC_FALLBACK',
    privacyReason: 'CONSENT_REQUIRED',
  });
});

it('agent reply', async () => {
  const conversation = await api.post('/api/v1/agent/conversations').set(auth).send({});
  const id = conversation.body.data.id as string;
  const res = await free(() =>
    api
      .post(`/api/v1/agent/conversations/${id}/messages`)
      .set(auth)
      .send({ text: 'What should I work on next?', useAi: true })
      .expect(200),
  );
  expect(res.body.data).toMatchObject({
    engine: 'DETERMINISTIC',
    privacyReason: 'CONSENT_REQUIRED',
    aiFallbackReason: PRIVACY_FALLBACK_MESSAGE,
  });
});

it('interview answer evaluation', async () => {
  const set = await api
    .post('/api/v1/interview/questions/generate')
    .set(auth)
    .send({ category: 'TECHNICAL', count: 1, difficulty: 'INTERMEDIATE', useAi: false })
    .expect(201);
  const questionId = set.body.data.questions[0].id as string;
  const res = await free(() =>
    api
      .post(`/api/v1/interview/questions/${questionId}/evaluate`)
      .set(auth)
      .send({
        answer: 'I would cache reads in Redis with a TTL and fall back to PostgreSQL on a miss.',
        useAi: true,
        idempotencyKey: 'privacy-eval-1',
      }),
  );
  expect([200, 201]).toContain(res.status);
  expect(res.body.data).toMatchObject({
    aiAssisted: false,
    creditCharged: 0,
    privacyReason: 'CONSENT_REQUIRED',
    fallbackReason: PRIVACY_FALLBACK_MESSAGE,
  });
});
