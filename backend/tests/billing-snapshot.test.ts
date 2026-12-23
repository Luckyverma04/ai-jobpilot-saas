import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll, describe } from 'vitest';
import { BillingOverviewSchema, UsageMeterSchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { refreshDue } from '../src/modules/billing/ledger.js';
import { freshSnapshot } from '../src/modules/billing/snapshot.js';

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

describe('refreshDue', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const later = new Date('2026-07-01T00:00:00Z');
  const earlier = new Date('2026-06-01T00:00:00Z');
  const plan = {
    planCode: 'PRO',
    status: 'ACTIVE',
    currentPeriodEnd: later,
    pendingPlanCode: null,
    pendingPlanEffectiveAt: null,
    gracePeriodEndsAt: null,
  } as const;
  const credit = { dailyResetAt: new Date('2026-06-16T00:00:00Z') };

  it('is false when nothing has expired', () => {
    expect(refreshDue(plan, credit, now)).toBe(false);
  });
  it('is true for each change refresh() applies', () => {
    expect(refreshDue({ ...plan, currentPeriodEnd: null }, credit, now)).toBe(true);
    expect(refreshDue({ ...plan, currentPeriodEnd: earlier }, credit, now)).toBe(true);
    expect(refreshDue(plan, { dailyResetAt: earlier }, now)).toBe(true);
    expect(refreshDue({ ...plan, pendingPlanCode: 'FREE', pendingPlanEffectiveAt: earlier }, credit, now)).toBe(true);
    expect(
      refreshDue({ ...plan, status: 'PAST_DUE', gracePeriodEndsAt: earlier }, credit, now),
    ).toBe(true);
  });
  it('waits for scheduled changes and grace periods that are still ahead', () => {
    expect(refreshDue({ ...plan, pendingPlanCode: 'FREE', pendingPlanEffectiveAt: later }, credit, now)).toBe(false);
    expect(refreshDue({ ...plan, status: 'PAST_DUE', gracePeriodEndsAt: later }, credit, now)).toBe(false);
    expect(
      refreshDue({ ...plan, planCode: 'FREE', status: 'PAST_DUE', gracePeriodEndsAt: earlier }, credit, now),
    ).toBe(false);
  });
});

it('reads billing without the lock, and still applies a due daily reset', async () => {
  const session = (
    await api
      .post('/api/v1/auth/signup')
      .send({ email: 'snapshot@example.org', fullName: 'Test User', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
      .expect(201)
  ).body.data;
  const userId = session.user.id as string;
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  const bearer = 'Bearer ' + session.accessToken;
  const meter = async () =>
    UsageMeterSchema.parse(
      (await api.get('/api/v1/billing/usage-meter').set('Authorization', bearer).expect(200)).body.data,
    );

  // The first visit creates the rows through the locked path.
  const first = await meter();
  expect(await freshSnapshot(userId)).not.toBeNull();

  // Fast reads match what the locked path returned.
  expect(await meter()).toEqual(first);
  const overview = BillingOverviewSchema.parse(
    (await api.get('/api/v1/billing/overview').set('Authorization', bearer).expect(200)).body.data,
  );
  expect(overview.usage.aiCreditsRemaining).toBe(first.aiCreditsRemaining);
  const prefs = (
    await api.get('/api/v1/job-preferences').set('Authorization', bearer).expect(200)
  ).body.data;
  expect(prefs.maxApplicationsPerDay).toBe(first.maxApplicationsPerDay);

  // Once the day has rolled over, the snapshot declines and the locked path resets the counters.
  await db.usageCredit.update({
    where: { userId },
    data: { dailySearchesUsed: 3, dailyResetAt: new Date(Date.now() - 1000) },
  });
  expect(await freshSnapshot(userId)).toBeNull();
  const reset = await meter();
  expect(reset.dailySearchesUsed).toBe(0);
  expect(new Date(reset.dailyResetAt).getTime()).toBeGreaterThan(Date.now());
  expect(await freshSnapshot(userId)).not.toBeNull();

  // A daily cap above the plan also goes through the locked path, which lowers it.
  await db.jobPreference.update({ where: { userId }, data: { maxApplicationsPerDay: 100000 } });
  expect(await freshSnapshot(userId)).toBeNull();
  const capped = (
    await api.get('/api/v1/job-preferences').set('Authorization', bearer).expect(200)
  ).body.data;
  expect(capped.maxApplicationsPerDay).toBe(first.maxApplicationsPerDay);
}, 60000);
