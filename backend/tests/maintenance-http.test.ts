import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll, beforeEach, afterEach, describe } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import * as sources from '../src/modules/job-sources/sources.service.js';
import * as alerts from '../src/modules/monitoring/alerts.js';
import * as ledger from '../src/modules/billing/ledger.js';
import * as billingService from '../src/modules/billing/billing.service.js';
import * as referrals from '../src/modules/billing/referrals.js';
import * as reconcile from '../src/modules/billing/reconcile.js';
import * as limits from '../src/modules/monitoring/limits.js';
import * as storageCleanup from '../src/services/storage/cleanup.js';
import * as digests from '../src/modules/notifications/digest.js';
import * as weekly from '../src/modules/notifications/weekly.js';
import * as locks from '../src/queues/locks.js';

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
const path = '/api/v1/internal/maintenance/run';
const secret = 's'.repeat(40);
const bearer = { Authorization: 'Bearer ' + secret };
const mutableEnv = env as { CRON_SECRET?: string; ENABLE_MAINTENANCE_CRON: boolean };
const enabledByDefault = env.ENABLE_MAINTENANCE_CRON;

beforeEach(async () => {
  mutableEnv.CRON_SECRET = secret;
  mutableEnv.ENABLE_MAINTENANCE_CRON = true;
  await db.maintenanceRun.deleteMany();
});

describe('HTTP maintenance trigger', () => {
  it('is hidden without CRON_SECRET and rejects bad credentials', async () => {
    mutableEnv.CRON_SECRET = undefined;
    await api.get(path).set(bearer).expect(404);
    mutableEnv.CRON_SECRET = secret;
    await api.get(path).expect(401);
    await api.get(path).set('Authorization', 'Bearer ' + 'x'.repeat(40)).expect(401);
    await api.get(path).set('Authorization', 'Bearer short').expect(401);
    await api.get(path).set('Authorization', 'Basic ' + secret).expect(401);
    await api.put(path).set(bearer).expect(405);
    expect(await db.maintenanceRun.count()).toBe(0);
  });

  it('does nothing unless maintenance is switched on', async () => {
    expect(enabledByDefault).toBe(false);
    mutableEnv.ENABLE_MAINTENANCE_CRON = false;
    const cycle = vi.spyOn(sources, 'runMaintenanceCycle');
    await api.get(path).expect(401);
    for (const method of ['get', 'post'] as const) {
      const res = await api[method](path).set(bearer).expect(200);
      expect(res.body.data).toEqual({ status: 'DISABLED' });
    }
    expect(cycle).not.toHaveBeenCalled();
    cycle.mockRestore();
    expect(await db.maintenanceRun.count()).toBe(0);
  });

  it.each(['get', 'post'] as const)('runs on %s and records an http run', async (method) => {
    const res = await api[method](path).set(bearer).expect(200);
    expect(['SUCCESS', 'PARTIAL']).toContain(res.body.data.status);
    expect(res.body.data.runId).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/stack|Error/i);
    const row = await db.maintenanceRun.findUniqueOrThrow({ where: { id: res.body.data.runId } });
    expect(row.trigger).toBe('http');
    expect(row.leaseUntil).toBeTruthy();
    expect(row.summary).toMatchObject({ storage: { removed: 0, failed: 0 }, stoppedEarly: false });
  });

  it('runs exactly once for concurrent calls', async () => {
    const [a, b] = await Promise.all([api.post(path).set(bearer), api.post(path).set(bearer)]);
    expect([a.body.data.status, b.body.data.status]).toContain('SKIPPED');
    expect(await db.maintenanceRun.count()).toBe(1);
  });

  it('database claim admits a single claimant even without the process lock', async () => {
    const claims = await Promise.all(
      [1, 2, 3, 4].map(() => sources.claimMaintenanceRun('test', 60_000)),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await db.maintenanceRun.count({ where: { status: 'RUNNING' } })).toBe(1);
  });

  it('marks an expired lease INTERRUPTED and proceeds', async () => {
    const old = await db.maintenanceRun.create({
      data: { status: 'RUNNING', leaseUntil: new Date(Date.now() - 1000), trigger: 'http' },
    });
    const res = await api.post(path).set(bearer).expect(200);
    expect(res.body.data.status).not.toBe('SKIPPED');
    expect((await db.maintenanceRun.findUniqueOrThrow({ where: { id: old.id } })).status).toBe(
      'INTERRUPTED',
    );
  });

  it('skips while a live lease exists', async () => {
    await db.maintenanceRun.create({
      data: { status: 'RUNNING', leaseUntil: new Date(Date.now() + 60_000) },
    });
    const res = await api.post(path).set(bearer).expect(200);
    expect(res.body.data).toEqual({ status: 'SKIPPED' });
  });

  it('does not start a source that could not finish before the deadline', async () => {
    const results = await sources.syncAll(true, Date.now() + sources.SOURCE_SYNC_RESERVE_MS - 1000);
    expect(results).toEqual([]);
  });

  it('stops early when the deadline has passed', async () => {
    const out = await sources.runMaintenanceCycle({ deadlineMs: -1, trigger: 'test' });
    expect(out.acquired).toBe(true);
    expect(out.result).toMatchObject({ syncCount: 0, stoppedEarly: true });
  });

  it('still works for the CLI path with no arguments', async () => {
    const out = await sources.runMaintenanceCycle();
    expect(out.acquired).toBe(true);
    expect(out.result?.stoppedEarly).toBe(false);
    const row = await db.maintenanceRun.findFirstOrThrow();
    expect(row.trigger).toBe('cli');
  });

  it('triggers the 31D admin alert via POST /alert behind CRON_SECRET', async () => {
    const alertPath = '/api/v1/internal/maintenance/alert';
    mutableEnv.CRON_SECRET = undefined;
    await api.post(alertPath).set(bearer).expect(404);
    mutableEnv.CRON_SECRET = secret;
    await api.post(alertPath).expect(401);
    await api.get(alertPath).set(bearer).expect(405);
    await api.post(alertPath).set(bearer).send({ event: 'unexpected' }).expect(400);

    const spy = vi.spyOn(alerts, 'sendAdminAlert').mockResolvedValueOnce(true);
    const res = await api.post(alertPath).set(bearer).send({ event: 'backup-failed' }).expect(200);
    expect(res.body.data).toEqual({ notified: true });
    expect(spy).toHaveBeenCalledWith(
      'nightly-backup',
      expect.stringContaining('backup failed'),
      expect.any(String),
    );
    spy.mockRestore();
  });
});

describe('maintenance outcome and order', () => {
  const streak = async () =>
    (await db.systemAlert.findUnique({ where: { key: 'maintenance-fail-streak' } }))?.count ?? 0;
  const run = async (deadlineMs?: number) =>
    (await sources.runMaintenanceCycle({ trigger: 'test', deadlineMs })).result!;
  beforeEach(async () => {
    await db.systemAlert.deleteMany();
  });
  afterEach(() => vi.restoreAllMocks());

  const noDigest = { users: 0, emails: 0, notifications: 0, skipped: 0, failed: 1 };
  it.each([
    ['DIGEST_FAILED', () => vi.spyOn(digests, 'runDigests').mockResolvedValue(noDigest)],
    [
      'WEEKLY_FAILED',
      () =>
        vi
          .spyOn(weekly, 'runWeeklyProgressEmails')
          .mockResolvedValue({ users: 0, emails: 0, skipped: 0, failed: 1 }),
    ],
    [
      'STORAGE_FAILED',
      () => vi.spyOn(storageCleanup, 'drainStorage').mockResolvedValue({ removed: 0, failed: 1 }),
    ],
    [
      'RAZORPAY_RECONCILE_FAILED',
      () =>
        vi
          .spyOn(reconcile, 'runDailyRazorpayReconcile')
          .mockResolvedValue({ generatedAt: new Date().toISOString(), failed: true }),
    ],
    [
      'FREE_LIMIT_CHECK_FAILED',
      () =>
        vi
          .spyOn(limits, 'checkFreeLimitsAndAlert')
          .mockResolvedValue({ checked: 0, warned: 0, full: 0, errors: 1 }),
    ],
    [
      'BILLING_FAILED',
      () => vi.spyOn(ledger, 'releaseStaleReservations').mockRejectedValue(new Error('down')),
    ],
  ])('reports PARTIAL with %s and counts it as a failure', async (problem, fail) => {
    const expiry = vi.spyOn(ledger, 'expireDueTrialCredits');
    fail();
    const out = await run();
    expect(out).toMatchObject({ status: 'PARTIAL', problems: [problem], stoppedEarly: false });
    // A failed money step does not stop the ones after it.
    expect(expiry).toHaveBeenCalledTimes(1);
    const row = await db.maintenanceRun.findUniqueOrThrow({ where: { id: out.runId } });
    expect(row).toMatchObject({ status: 'PARTIAL', summary: { problems: [problem] } });
    expect(await streak()).toBe(1);
  });

  it('lists failed job source syncs', async () => {
    const source = await db.jobSource.create({
      data: {
        type: 'GREENHOUSE',
        name: 'Broken',
        baseUrl: 'https://boards-api.greenhouse.io/v1/boards/broken/jobs',
      },
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    try {
      expect(await run()).toMatchObject({ status: 'PARTIAL', problems: ['SYNC_ERRORS'] });
    } finally {
      await db.jobSource.delete({ where: { id: source.id } });
    }
  });

  it('passes over a source whose key is not set instead of counting it as a failed sync', async () => {
    const saved = [env.JOOBLE_API_KEY, env.JOOBLE_IN_API_KEY];
    env.JOOBLE_API_KEY = '';
    env.JOOBLE_IN_API_KEY = '';
    const source = await db.jobSource.create({
      data: { type: 'JOOBLE', name: 'Jooble without a key', baseUrl: 'https://in.jooble.org/api' },
    });
    const fetched = vi.spyOn(globalThis, 'fetch');
    try {
      expect(await run()).toMatchObject({ status: 'SUCCESS', problems: [] });
      expect(fetched).not.toHaveBeenCalled();
      // A manual sync still says why nothing was fetched.
      expect((await sources.syncOne(source.id)).errors).toEqual([
        'Jooble requires JOOBLE_IN_API_KEY (India) or JOOBLE_API_KEY.',
      ]);
    } finally {
      [env.JOOBLE_API_KEY, env.JOOBLE_IN_API_KEY] = saved;
      await db.jobSource.delete({ where: { id: source.id } });
    }
  });

  it('does not move the failure streak for a run that only ran out of time', async () => {
    await alerts.recordMaintenanceOutcome(false);
    const out = await run(-1);
    expect(out).toMatchObject({ status: 'PARTIAL', problems: ['STOPPED_EARLY'] });
    expect(await streak()).toBe(1);
  });

  it('does the money work and the reconcile before a sync that uses the whole budget', async () => {
    const money = [
      vi.spyOn(ledger, 'releaseStaleReservations'),
      vi.spyOn(billingService, 'processScheduledBillingTransitions'),
      vi.spyOn(referrals, 'settleMaturedReferrals'),
      vi.spyOn(ledger, 'expireDueTrialCredits'),
    ];
    const razorpay = vi.spyOn(reconcile, 'runDailyRazorpayReconcile').mockResolvedValue(undefined);
    const sync = vi.spyOn(db.jobSource, 'findMany').mockImplementation((() =>
      new Promise((done) => setTimeout(() => done([]), 3100))) as never);
    const started = Date.now();
    const out = await run(3000);
    expect(out).toMatchObject({ stoppedEarly: true, problems: ['STOPPED_EARLY'] });
    for (const spy of [...money, razorpay]) {
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.invocationCallOrder[0]!).toBeLessThan(sync.mock.invocationCallOrder[0]!);
    }
    expect(razorpay.mock.calls[0]![0]).toBeLessThanOrEqual(started + 3000 + 100);
  }, 20000);

  it('gives the reconcile only its own slice of a long budget', async () => {
    const razorpay = vi.spyOn(reconcile, 'runDailyRazorpayReconcile').mockResolvedValue(undefined);
    await run(40_000);
    const slice = razorpay.mock.calls[0]![0]! - Date.now();
    expect(slice).toBeLessThanOrEqual(sources.RECONCILE_BUDGET_MS);
    expect(slice).toBeGreaterThan(0);
  });

  it('hands the daily and weekly emails one shared allowance', async () => {
    const daily = vi.spyOn(digests, 'runDigests');
    const recap = vi.spyOn(weekly, 'runWeeklyProgressEmails');
    await run();
    const allowance = daily.mock.calls[0]![0]!.allowance;
    expect(allowance).toEqual({ remaining: env.DIGEST_MAX_EMAILS_PER_RUN });
    expect(recap.mock.calls[0]![0]!.allowance).toBe(allowance);
  });

  it('holds the distributed lock no longer than the run lease', async () => {
    const lock = vi.spyOn(locks, 'withDistributedLock');
    await sources.runMaintenanceCycle({ trigger: 'test', leaseMs: 90_000 });
    expect(lock.mock.calls[0]![1]).toBe(90_000);
  });

  it('returns the problems to the HTTP caller', async () => {
    vi.spyOn(storageCleanup, 'drainStorage').mockResolvedValue({ removed: 0, failed: 1 });
    const res = await api.post(path).set(bearer).expect(200);
    expect(res.body.data).toMatchObject({ status: 'PARTIAL', problems: ['STORAGE_FAILED'] });
  });
});
