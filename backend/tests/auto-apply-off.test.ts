/** The server-side auto-apply kill switch, left at its default (off). */
import request from 'supertest';
import { chromium } from 'playwright';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  DashboardAnalyticsSchema,
  InterviewFeaturesSchema,
  JobPreferenceSchema,
  QueueName,
} from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import * as transport from '../src/queues/redis.js';
import { dispatch, processTask } from '../src/queues/processor.js';
import { run, verify } from '../src/modules/automation/automation.service.js';
import {
  confirmPendingAction,
  storePendingActions,
} from '../src/modules/agent/actions.js';
import { startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));

const api = request(createApp());
const off = { code: 'AUTO_APPLY_DISABLED', statusCode: 403 };
let userId: string, token: string, jobId: string, applicationId: string;
const launch = vi.spyOn(chromium, 'launch');

const send = (method: 'get' | 'post' | 'put' | 'patch', url: string, body?: object) => {
  const req = api[method]('/api/v1' + url).set('Authorization', token);
  return body ? req.send(body) : req;
};
const stored = () => db.jobPreference.findUniqueOrThrow({ where: { userId } });
const store = (data: object) => db.jobPreference.update({ where: { userId }, data });
const task = (taskType: string, input: object) =>
  db.automationTask.create({
    data: { userId, taskType, status: 'QUEUED', payload: { input, key: taskType + Math.random() } },
  });
const execute = (queue: QueueName, taskId: string) =>
  processTask(queue, { userId, taskId }, taskId);

beforeAll(async () => {
  ({ db, stop } = await startDb());
  const account = (
    await api
      .post('/api/v1/auth/signup')
      .send({ email: 'off@example.org', fullName: 'Test User', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
      .expect(201)
  ).body.data;
  userId = account.user.id;
  token = 'Bearer ' + account.accessToken;
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  await db.userSkill.create({ data: { userId, name: 'SQL' } });
  const url = 'https://jobs.lever.co/example/off';
  const source = await db.jobSource.create({
    data: { name: 'Fixture', type: 'LEVER', baseUrl: url },
  });
  jobId = (
    await db.job.create({
      data: {
        sourceId: source.id,
        title: 'Developer',
        description: 'SQL',
        skills: ['SQL'],
        jobUrl: url,
        applyUrl: url,
        sourcePlatform: 'LEVER',
        fingerprint: 'off',
        externalId: '1',
      },
    })
  ).id;
  await send('get', '/job-preferences').expect(200);
}, 60000);
afterAll(async () => {
  launch.mockRestore();
  await stop?.();
}, 20000);

it('is off unless explicitly enabled and says so to the client', async () => {
  expect(env.ENABLE_AUTO_APPLY).toBe(false);
  const features = InterviewFeaturesSchema.parse(
    (await send('get', '/interview/features').expect(200)).body.data,
  );
  expect(features.autoApplyEnabled).toBe(false);
});

it('rejects submitting modes and keeps the other preference writes', async () => {
  for (const [method, url] of [
    ['patch', '/job-preferences/automation-state'],
    ['put', '/job-preferences'],
  ] as const) {
    for (const submissionMode of ['REVIEW_BEFORE_SUBMIT', 'AUTO_SUBMIT']) {
      const res = await send(method, url, { submissionMode }).expect(403);
      expect(res.body.error.code).toBe('AUTO_APPLY_DISABLED');
    }
    for (const submissionMode of ['SEARCH_ONLY', 'FILL_ONLY']) {
      const res = await send(method, url, { submissionMode }).expect(200);
      expect(res.body.data.submissionMode).toBe('SEARCH_ONLY');
      expect((await stored()).submissionMode).toBe(submissionMode);
    }
  }
  // The state also gates matching and drafting, so it stays under the user's control.
  await send('patch', '/job-preferences/automation-state', { automationState: 'ACTIVE' }).expect(
    200,
  );
});

it('reports a stored submitting mode as search only without rewriting it', async () => {
  await store({ submissionMode: 'AUTO_SUBMIT' });
  const read = JobPreferenceSchema.parse(
    (await send('get', '/job-preferences').expect(200)).body.data,
  );
  expect(read.submissionMode).toBe('SEARCH_ONLY');
  await send('put', '/job-preferences', { jobTitles: ['Engineer'] }).expect(200);
  expect((await send('get', '/automation/logs').expect(200)).body.data.submissionMode).toBe(
    'SEARCH_ONLY',
  );
  const stats = DashboardAnalyticsSchema.parse(
    (await send('get', '/analytics/dashboard').expect(200)).body.data,
  );
  expect(stats.kpis.submissionMode).toBe('SEARCH_ONLY');
  expect((await stored()).submissionMode).toBe('AUTO_SUBMIT');
});

it('records an agent-created application as search only', async () => {
  const conversation = await db.agentConversation.create({ data: { userId, title: 'Fixture' } });
  const [action] = await storePendingActions(userId, conversation.id, [
    { type: 'CREATE_APPLICATION', title: 'Track', description: 'Track job', payload: { jobId } },
  ]);
  await confirmPendingAction(userId, action!.id);
  const row = await db.application.findFirstOrThrow({ where: { userId } });
  applicationId = row.id;
  expect(row.submissionMode).toBe('SEARCH_ONLY');
  expect((await stored()).submissionMode).toBe('AUTO_SUBMIT');
});

it('refuses every browser path without launching a browser', async () => {
  for (const submissionMode of ['FILL_ONLY', 'REVIEW_BEFORE_SUBMIT', 'AUTO_SUBMIT']) {
    await store({ automationState: 'ACTIVE', submissionMode });
    for (const modeOverride of [undefined, 'FILL_ONLY', 'REVIEW_BEFORE_SUBMIT', 'AUTO_SUBMIT']) {
      const res = await send(
        'post',
        '/applications/' + applicationId + '/automate',
        modeOverride ? { modeOverride } : {},
      ).expect(403);
      expect(res.body.error.code).toBe('AUTO_APPLY_DISABLED');
    }
  }
  const approve = await send('post', '/applications/' + applicationId + '/approve-submit', {});
  expect(approve.body.error.code).toBe('AUTO_APPLY_DISABLED');
  await expect(db.$transaction((tx) => verify(tx, userId, 'FILL_ONLY'))).rejects.toMatchObject(off);
  await expect(run(userId, { applicationId }, false)).rejects.toMatchObject(off);
  await expect(
    dispatch(userId, QueueName.BROWSER_AUTOMATION, {
      applicationId,
      modeOverride: 'FILL_ONLY',
    }),
  ).rejects.toMatchObject(off);
  // Refused before the queue is even consulted.
  const health = vi.spyOn(transport, 'health');
  const publish = vi.spyOn(transport, 'publish');
  const enqueued = await send('post', '/automation/enqueue/browser-run', {
    applicationId,
    modeOverride: 'FILL_ONLY',
  }).expect(403);
  expect(enqueued.body.error.code).toBe('AUTO_APPLY_DISABLED');
  expect(health).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  health.mockRestore();
  publish.mockRestore();
  expect(await db.automationTask.count({ where: { userId } })).toBe(0);
  expect(launch).not.toHaveBeenCalled();
});

it('fails a browser job that was already queued', async () => {
  await store({ automationState: 'ACTIVE', submissionMode: 'AUTO_SUBMIT' });
  const queued = await task(QueueName.BROWSER_AUTOMATION, {
    applicationId,
    modeOverride: 'AUTO_SUBMIT',
  });
  await execute(QueueName.BROWSER_AUTOMATION, queued.id);
  const after = await db.automationTask.findUniqueOrThrow({ where: { id: queued.id } });
  expect(after.status).toBe('FAILED');
  expect(after.errorMessage).toContain('AUTO_APPLY_DISABLED');
  expect((await db.application.findUniqueOrThrow({ where: { id: applicationId } })).status).toBe(
    'SAVED',
  );
  expect(launch).not.toHaveBeenCalled();
});

it('keeps running the other queues', async () => {
  const health = vi
    .spyOn(transport, 'health')
    .mockResolvedValue({ redisConnected: true, workersEnabled: true });
  const publish = vi.spyOn(transport, 'publish').mockResolvedValue(undefined);
  try {
    for (const [path, queue, body] of [
      ['matching', QueueName.JOB_MATCHING, { jobIds: [jobId] }],
      ['application-prep', QueueName.APPLICATION_PREP, { jobId }],
    ] as const) {
      const taskId = (await send('post', '/automation/enqueue/' + path, body).expect(202)).body.data
        .taskId;
      await execute(queue, taskId);
      expect((await db.automationTask.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(
        'COMPLETED',
      );
    }
    expect(await db.jobMatch.count({ where: { userId } })).toBe(1);
  } finally {
    health.mockRestore();
    publish.mockRestore();
  }
}, 30000);
