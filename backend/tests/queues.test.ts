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

import { QueueName as Q, QueueStatusSchema } from '@jobpilot/shared';
import { env } from '../src/config/env.js';
// Browser automation is off by default. This suite exercises it, so switch it on here only.
beforeAll(() => {
  env.ENABLE_AUTO_APPLY = true;
});
afterAll(() => {
  env.ENABLE_AUTO_APPLY = false;
});
import * as transport from '../src/queues/redis.js';
import { processTask } from '../src/queues/processor.js';
import { startWorkers } from '../src/queues/workers.js';
import * as sources from '../src/modules/job-sources/sources.service.js';
import { ResilientRateLimitStore } from '../src/utils/endpoint.js';
import { withDistributedLock } from '../src/queues/locks.js';
const base = '/api/v1/automation/';
let userId: string, other: string, a: string, b: string, jobId: string;
beforeAll(async () => {
  Object.assign(env, {
    REDIS_URL: '',
    REDIS_PORT: 1,
    REDIS_HOST: '127.0.0.1',
    REDIS_PASSWORD: '',
    REDIS_TLS: false,
  });
  const first = (await signup('queue-a@example.org')).body.data,
    second = (await signup('queue-b@example.org')).body.data;
  userId = first.user.id;
  other = second.user.id;
  a = 'Bearer ' + first.accessToken;
  b = 'Bearer ' + second.accessToken;
  const url = 'https://jobs.lever.co/example/test';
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
        fingerprint: 'queue',
        externalId: '1',
      },
    })
  ).id;
  await db.userSkill.create({ data: { userId, name: 'SQL' } });
  await db.jobPreference.createMany({
    data: [userId, other].map((userId) => ({
      userId,
      automationState: 'ACTIVE' as const,
      submissionMode: 'FILL_ONLY' as const,
    })),
  });
}, 30000);
const post = (name: string, body = {}, token = a) =>
  api
    .post(base + 'enqueue/' + name)
    .set('Authorization', token)
    .send(body);
const status = async (token = a) =>
  QueueStatusSchema.parse(
    (
      await api
        .get(base + 'queue-status')
        .set('Authorization', token)
        .expect(200)
    ).body.data,
  );
const state = (automationState: 'STOPPED' | 'PAUSED' | 'ACTIVE') =>
  db.jobPreference.update({ where: { userId }, data: { automationState } });
it('keeps endpoints responsive without Redis and rejects forged payloads', async () => {
  const close = startWorkers(true);
  try {
    const store = new ResilientRateLimitStore('offline', () => null);
    expect((await store.increment('fixture')).totalHits).toBe(1);
    expect((await store.increment('fixture')).totalHits).toBe(2);
    await api
      .get(base + 'queue-status')
      .set('Authorization', a)
      .expect(403);
    await post('matching').expect(403);
    await db.user.updateMany({
      where: { id: { in: [userId, other] } },
      data: { emailVerified: true },
    });
    expect((await status()).redisConnected).toBe(false);
    expect((await post('matching').expect(503)).body.error.code).toBe('QUEUE_OFFLINE');
    await post('job-sync').expect(403);
    env.ADMIN_EMAILS = ['queue-a@example.org'];
    await post('job-sync', { userId: other }).expect(400);
    await api.get(base + 'queue-status').expect(401);
  } finally {
    await close();
  }
}, 15000);
it('deduplicates tasks and checks ownership and controls again on delivery', async () => {
  const health = vi
    .spyOn(transport, 'health')
    .mockResolvedValue({ redisConnected: true, workersEnabled: true });
  const publish = vi.spyOn(transport, 'publish').mockResolvedValue(undefined);
  try {
    const resumeId = (await db.resume.create({ data: { userId, title: 'Private' } })).id;
    await post('matching', { resumeId }, b).expect(404);
    await post('application-prep', { resumeId, jobId }, b).expect(404);
    const enqueue = async (path: string, body = {}) =>
      (await post(path, body).expect(202)).body.data.taskId as string;
    const execute = (queue: Q, taskId: string, attempt = 1) =>
      processTask(queue, { userId, taskId }, taskId, attempt);
    const id = await enqueue('matching', { jobIds: [jobId] });
    expect(await enqueue('matching', { jobIds: [jobId] })).toBe(id);
    expect(publish).toHaveBeenCalledTimes(1);
    await db.automationTask.update({
      where: { id },
      data: { updatedAt: new Date(Date.now() - 70000) },
    });
    expect(await enqueue('matching', { jobIds: [jobId] })).toBe(id);
    expect(publish).toHaveBeenCalledTimes(2);
    expect((await status(b)).tasks).toHaveLength(0);
    await expect(processTask(Q.JOB_MATCHING, { taskId: id, userId: other }, id)).rejects.toThrow();
    await execute(Q.JOB_MATCHING, id);
    await execute(Q.JOB_MATCHING, id);
    const abandoned = await db.automationTask.create({
      data: { userId, taskType: Q.JOB_MATCHING, status: 'DELAYED', updatedAt: new Date(0) },
    });
    const orphan = vi.spyOn(transport, 'isOrphan').mockResolvedValue(true);
    try {
      expect((await status()).tasks.find((t) => t.id === abandoned.id)?.status).toBe(
        'NEEDS_MANUAL_ACTION',
      );
    } finally {
      orphan.mockRestore();
    }
    expect(await db.jobMatch.count({ where: { userId } })).toBe(1);
    const prep = await enqueue('application-prep', { jobId });
    await execute(Q.APPLICATION_PREP, prep);
    const applicationId = (await db.application.findFirstOrThrow({ where: { userId } })).id;
    await post('browser-run', { applicationId }, b).expect(404);
    await post('browser-run', { applicationId, modeOverride: 'AUTO_SUBMIT' }).expect(409);
    for (const mode of ['PAUSED', 'STOPPED'] as const) {
      const taskId = await enqueue('browser-run', { applicationId });
      await state(mode);
      await execute(Q.BROWSER_AUTOMATION, taskId);
      expect((await status()).tasks.find((t) => t.id === taskId)?.errorMessage).toContain(mode);
      await state('ACTIVE');
    }
    const sync = vi
      .spyOn(sources, 'syncAll')
      .mockResolvedValue([{ errors: ['unavailable'] }] as Awaited<
        ReturnType<typeof sources.syncAll>
      >);
    const task = await enqueue('job-sync');
    for (const attempt of [1, 2, 3])
      await expect(execute(Q.JOB_SYNC, task, attempt)).rejects.toThrow();
    expect((await status()).tasks.find((t) => t.id === task)?.errorMessage).toContain(
      'Retry limit',
    );
    sync.mockRestore();
    await vi.waitFor(async () =>
      expect(
        await db.notification.count({ where: { userId, title: 'Background task failed' } }),
      ).toBe(1),
    );
    expect(await db.notification.count({ where: { userId: other } })).toBe(0);
    expect(await db.automationLog.count({ where: { userId: other } })).toBe(0);
  } finally {
    health.mockRestore();
    publish.mockRestore();
  }
}, 45000);
it('cleans up stale jobs, runs scheduled matching, and enforces fallback locks', async () => {
  const lockOutcome = await withDistributedLock('test-lock', 5000, async () => {
    const nested = await withDistributedLock('test-lock', 5000, async () => 'inner');
    expect(nested).toEqual({ acquired: false, mode: 'local' });
    return 'outer';
  });
  expect(lockOutcome).toEqual({ acquired: true, mode: 'local', result: 'outer' });

  const oldSource = await db.jobSource.create({
    data: { name: 'CleanupFixture', type: 'REMOTEOK', baseUrl: 'https://remoteok.com/api' },
  });
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000);
  await db.job.createMany({
    data: [
      {
        sourceId: oldSource.id,
        sourcePlatform: 'REMOTEOK',
        externalId: 'stale-1',
        title: 'Stale Engineer',
        description: 'Old role',
        fingerprint: 'cleanup-stale-1',
        jobUrl: 'https://remoteok.com/1',
        applyUrl: 'https://remoteok.com/1',
        updatedAt: daysAgo(20),
      },
      {
        sourceId: oldSource.id,
        sourcePlatform: 'REMOTEOK',
        externalId: 'prune-1',
        title: 'Very Old Expired Engineer',
        description: 'Pruned role',
        fingerprint: 'cleanup-prune-1',
        jobUrl: 'https://remoteok.com/2',
        applyUrl: 'https://remoteok.com/2',
        isExpired: true,
        expiresAt: daysAgo(70),
      },
    ],
  });
  await db.$executeRaw`UPDATE "Job" SET "updatedAt" = ${daysAgo(20)} WHERE "externalId" = 'stale-1'`;

  const cleaned = await sources.cleanupStaleJobs(now);
  expect(cleaned).toEqual({ expiredCount: 1, prunedCount: 1 });

  await db.jobPreference.update({
    where: { userId: other },
    data: { automationState: 'ACTIVE', searchSchedule: 'DAILY' },
  });
  // FREE users cannot run scheduled matching
  expect((await sources.runScheduledUserMatching(now)).processed).toBe(0);
  await db.subscription.upsert({
    where: { userId: other },
    create: { userId: other, planCode: 'PRO', status: 'ACTIVE' },
    update: { planCode: 'PRO', status: 'ACTIVE' },
  });
  const matched = await sources.runScheduledUserMatching(now);
  expect(matched.processed).toBeGreaterThanOrEqual(1);
  expect((await sources.runScheduledUserMatching(now)).processed).toBe(0);
  expect(
    (await db.matchSchedule.findUniqueOrThrow({ where: { userId: other } })).lastSuccessAt,
  ).toEqual(now);
  expect(await db.jobMatch.count({ where: { userId: other } })).toBeGreaterThanOrEqual(1);
}, 30000);
it('records a bounded maintenance summary without queue workers', async () => {
  await db.jobSource.updateMany({ data: { lastSyncedAt: new Date() } });
  const run = await sources.runMaintenanceCycle();
  expect(run.acquired).toBe(true);
  const entry = await db.maintenanceRun.findFirstOrThrow({ orderBy: { startedAt: 'desc' } });
  expect(entry.finishedAt).toBeInstanceOf(Date);
  expect(entry.summary).toMatchObject({ syncCount: 0, syncErrors: 0 });
  expect(entry.status).toBe('SUCCESS');
}, 30000);
if (process.env.QUEUE_TEST_PORT)
  it('delivers through an isolated Redis queue and drains workers', async () => {
    env.REDIS_PORT = Number(process.env.QUEUE_TEST_PORT);
    await transport.withConnection(async (redis) => {
      const stores = [
        new ResilientRateLimitStore('live', () => redis),
        new ResilientRateLimitStore('live', () => redis),
      ];
      const counts = await Promise.all(stores.map((x) => x.increment('isolated')));
      expect(counts.map((c) => c.totalHits).sort()).toEqual([1, 2]);
      await stores[0]!.resetKey('isolated');
      expect(
        (
          await withDistributedLock('integration', 5000, async () => {
            expect(await redis.get('jobpilot:lock:integration')).toBeTruthy();
            return true;
          })
        ).mode,
      ).toBe('redis');
      expect(await redis.get('jobpilot:lock:integration')).toBeNull();
    });
    let close: undefined | (() => Promise<void>);
    try {
      const app = await db.application.findFirstOrThrow({ where: { userId } });
      const taskId = (await post('matching', { jobIds: [jobId] }).expect(202)).body.data.taskId;
      const prepId = (await post('application-prep', { jobId }).expect(202)).body.data.taskId;
      await db.jobSource.updateMany({ data: { isActive: false } });
      const syncId = (await post('job-sync').expect(202)).body.data.taskId;
      const browserId = (await post('browser-run', { applicationId: app.id }).expect(202)).body.data
        .taskId;
      await db.jobPreference.update({ where: { userId }, data: { submissionMode: 'SEARCH_ONLY' } });
      close = startWorkers(true);
      await vi.waitFor(
        async () => {
          const result = await status();
          expect(result.workersEnabled).toBe(true);
          for (const id of [taskId, prepId, syncId])
            expect(result.tasks.find((t) => t.id === id)?.status).toBe('COMPLETED');
          expect(result.tasks.find((t) => t.id === browserId)?.errorMessage).toContain(
            'SEARCH_ONLY',
          );
        },
        { timeout: 16000, interval: 400 },
      );
    } finally {
      await close?.();
    }
    expect((await status()).workersEnabled).toBe(false);
  }, 35000);
