import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';

let db: PrismaClient;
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
const api = request(createApp());
const auth = '/api/v1/auth/';

const password = 'test-only-password';
const signup = (email: string) =>
  api
    .post(auth + 'signup')
    .send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);

import { ApplicationSchema, AutomationFeedSchema, ApplicationPageSchema } from '@jobpilot/shared';
import { splitName } from '../src/modules/automation/automation.service.js';
import { env } from '../src/config/env.js';
// Browser automation is off by default. This suite exercises it, so switch it on here only.
beforeAll(() => {
  env.ENABLE_AUTO_APPLY = true;
});
afterAll(() => {
  env.ENABLE_AUTO_APPLY = false;
});
import { chromium, type BrowserContext } from 'playwright';
import { existsSync } from 'node:fs';
import { allowPersonalAi, removeProvider } from './aiPrivacyHarness.js';

const completion = vi.hoisted(() => vi.fn());
vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: completion } };
  },
}));
vi.mock('../src/modules/job-sources/http.js', async (original) => ({
  ...(await original<typeof import('../src/modules/job-sources/http.js')>()),
  destination: async (raw: string) => ({ url: new URL(raw) }),
}));
let form =
  '<form><label>Full name<input name="name" required></label><button type="submit">Submit application</button></form>';

vi.mock('../src/modules/automation/network.js', () => ({
  allowed: () => true,
  guard: async (ctx: BrowserContext) => {
    await ctx.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body:
          form +
          '<script>document.querySelector("form:not([role=search])").onsubmit=e=>{e.preventDefault();document.body.innerHTML="Application submitted. Confirmation code: TEST123"}</script>',
      }),
    );
  },
}));
const path = '/api/v1/applications';
const logs = '/api/v1/automation/logs';
let a: string, b: string, userId: string, item: string, jobId: string;
const post = (url: string, body = {}, token = a) =>
  api.post(url).set('Authorization', token).send(body);
const get = (url: string, token = a) => api.get(url).set('Authorization', token);
it('creates grounded drafts and protects answers, logs and screenshots', async () => {
  const first = (await signup('first@example.org')).body.data;
  const second = (await signup('second@example.org')).body.data;
  userId = first.user.id;
  a = 'Bearer ' + first.accessToken;
  b = 'Bearer ' + second.accessToken;
  const url = 'https://jobs.lever.co/test/apply';
  const source = await db.jobSource.create({
    data: { name: 'Board', baseUrl: url, type: 'LEVER' },
  });
  const job = await db.job.create({
    data: {
      sourceId: source.id,
      title: 'Developer',
      description: 'SQL required',
      skills: ['SQL'],
      applyUrl: url,
      jobUrl: url,
      externalId: '1',
      fingerprint: 'unique',
      sourcePlatform: 'LEVER',
    },
  });
  jobId = job.id;
  await post(path + '/generate', { jobId }).expect(403);
  await db.user.updateMany({
    where: { id: { in: [userId, second.user.id] } },
    data: { emailVerified: true },
  });
  await db.userSkill.create({ data: { userId, name: 'SQL' } });
  const draft = ApplicationSchema.parse(
    (await post(path + '/generate', { jobId, customQuestions: ['Do you know Rust?'] }).expect(200))
      .body.data,
  );
  item = path + '/' + draft.id;
  expect(draft.coverLetter).toContain('SQL');
  expect(splitName('Ada')).toEqual({ name: 'Ada', first: 'Ada', last: '' });
  expect(splitName('Ada Lovelace')).toEqual({
    name: 'Ada Lovelace',
    first: 'Ada',
    last: 'Lovelace',
  });
  expect(splitName('Ada Augusta King Lovelace')).toEqual({
    name: 'Ada Augusta King Lovelace',
    first: 'Ada',
    last: 'Augusta King Lovelace',
  });
  expect(draft.engineMode).toBe('DETERMINISTIC_FALLBACK');
  expect(draft.answers.find((x) => x.question === 'Do you know Rust?')?.answer).toBe('');
  expect(draft.answers.find((x) => x.question === 'Notice period')?.answer).toBe('');
  await get(item, b).expect(404);
  await get(item + '/screenshot', b).expect(404);
  const other = (await post(path + '/generate', { jobId }, b).expect(200)).body.data;
  await api
    .put(path + '/' + other.id)
    .set('Authorization', b)
    .send({ answers: [{ id: draft.answers[0]!.id, question: 'Test', answer: 'No' }] })
    .expect(404);
  expect(ApplicationPageSchema.parse((await get(path).expect(200)).body.data).total).toBe(1);
  const key = env.OPENAI_API_KEY;
  const prevPaid = env.ENABLE_PAID_AI_PROVIDERS;
  const prevBudget = env.OPENAI_DAILY_BUDGET;
  try {
    env.OPENAI_API_KEY = 'mock';
    // Personal data: consent plus an approved stored credential.
    await allowPersonalAi(db, [userId], 'openai', { key: 'mock' });
    env.ENABLE_PAID_AI_PROVIDERS = true;
    env.OPENAI_DAILY_BUDGET = 20;
    for (const i of [88, 0]) {
      completion.mockResolvedValueOnce({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ highlights: [i], opening: 'role' }) },
          },
        ],
      });
      const result = await post(path + '/generate', { jobId, regenerate: true }).expect(200);
      expect(result.body.data.engineMode).toBe(i ? 'DETERMINISTIC_FALLBACK' : 'AI_STRUCTURED');
    }
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId } })).aiCreditsRemaining).toBe(
      1,
    );
  } finally {
    env.OPENAI_API_KEY = key;
    await removeProvider(db, 'openai');
    env.ENABLE_PAID_AI_PROVIDERS = prevPaid;
    env.OPENAI_DAILY_BUDGET = prevBudget;
  }
  await post(item + '/automate').expect(409);
  await db.jobPreference.update({
    where: { userId },
    data: { automationState: 'ACTIVE', submissionMode: 'FILL_ONLY', maxApplicationsPerDay: 1 },
  });
  await post(item + '/automate', { modeOverride: 'AUTO_SUBMIT' }).expect(409);
}, 30000);
it('enforces modes, manual intervention and quota on an isolated form', async () => {
  expect(
    existsSync(chromium.executablePath()),
    'Install Playwright Chromium to run browser integration tests',
  ).toBe(true);
  const automate = async () =>
    ApplicationSchema.parse((await post(item + '/automate').expect(200)).body.data);
  const applicationId = item.split('/').at(-1)!;
  const stale = await db.automationTask.create({
    data: {
      userId,
      taskType: 'AUTO_SUBMIT',
      status: 'RUNNING',
      payload: { applicationId },
      startedAt: new Date(0),
      updatedAt: new Date(0),
    },
  });
  await db.application.update({ where: { id: applicationId }, data: { status: 'IN_PROGRESS' } });
  const failedLog = vi
    .spyOn(db.automationLog, 'createMany')
    .mockRejectedValueOnce(new Error('log write unavailable'));
  try {
    await get(logs).expect(200);
    expect(failedLog).toHaveBeenCalledOnce();
  } finally {
    failedLog.mockRestore();
  }
  expect((await db.automationTask.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe(
    'NEEDS_MANUAL_ACTION',
  );
  expect(
    (await db.application.findUniqueOrThrow({ where: { id: applicationId } })).submissionResult,
  ).toEqual({ uncertain: true });
  await api.put(item).set('Authorization', a).send({ coverLetter: 'Edit' }).expect(409);
  await post(item + '/automate').expect(409);
  // Fixture explicitly resolves the ambiguous run as not submitted.
  await db.application.update({
    where: { id: applicationId },
    data: { status: 'SAVED', submissionResult: {} },
  });
  form += '<form role="search"><input type="search"></form>';
  const filled = await automate();
  expect(filled.errorMessage).toMatch(/Fill only|Review/);
  expect(filled.status).toBe('NEEDS_MANUAL_ACTION');
  await get('/api/v1' + filled.screenshotUrl).expect(200);
  await get('/api/v1' + filled.screenshotUrl, b).expect(404);
  await get(item + '/screenshot?expires=1').expect(404);
  await get(item + '/screenshot', b).expect(404);
  await post(item + '/approve-submit').expect(409);
  await db.jobPreference.update({
    where: { userId },
    data: { submissionMode: 'REVIEW_BEFORE_SUBMIT' },
  });
  expect((await automate()).awaitingApproval).toBe(true);
  await api.put(item).set('Authorization', a).send({ coverLetter: 'Changed' }).expect(200);
  await post(item + '/approve-submit').expect(409);
  const original = form;
  form += '<div class="recaptcha"></div>';
  expect((await automate()).errorMessage).toContain('CAPTCHA');
  form = original;
  {
    form = form.replace('</form>', '<input name="mystery" required></form>');
    expect((await automate()).errorMessage).toMatch(/required field/);
    form = original;
  }
  const previous = item;
  const originalJob = await db.job.findUniqueOrThrow({ where: { id: jobId } });
  const { id, createdAt, updatedAt, ...data } = originalJob;
  const job = await db.job.create({
    data: { ...data, externalId: '2', fingerprint: 'second', jobUrl: data.jobUrl + '?second' },
  });
  const another = await post(path + '/generate', { jobId: job.id }).expect(200);
  item = path + '/' + another.body.data.id;
  expect((await automate()).awaitingApproval).toBe(true);
  const approved = await post(item + '/approve-submit').expect(200);
  expect(approved.body.data.status).toBe('SUBMITTED');
  item = previous;
  await post(item + '/automate').expect(409);
  await db.usageCredit.update({ where: { userId }, data: { dailyResetAt: new Date(0) } });
  await db.jobPreference.update({ where: { userId }, data: { submissionMode: 'AUTO_SUBMIT' } });
  const result = await automate();
  expect(result.confirmationCode).toBe('TEST123');
  expect(result.status).toBe('SUBMITTED');
  const activity = AutomationFeedSchema.parse((await get(logs).expect(200)).body.data);
  expect(activity.dailyApplicationsUsed).toBe(1);
  expect(activity.items[0]?.logs.length).toBeGreaterThan(0);
  expect((await get(logs, b)).body.data.total).toBe(0);
  expect((await get(item)).body.data.automationLogs.length).toBeGreaterThan(0);
  const { discard } = await import('../src/modules/automation/screenshots.js');
  for (const row of await db.application.findMany({ where: { userId } }))
    await discard(userId, row.screenshotKey);
  await post(item + '/automate').expect(409);
  await api.delete(item).set('Authorization', a).expect(409);
}, 90000);
