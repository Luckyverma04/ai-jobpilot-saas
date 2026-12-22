import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';
import { checkDatabasePoolingConfig } from '../src/config/prisma.js';
import {
  resetMetricsForTest,
  summarizeQueryShape,
} from '../src/modules/monitoring/metrics.js';
import {
  assertSafeTarget,
  looksLikeProductionHost,
  redactUrl,
} from '../scripts/_db-guard.mjs';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/prisma.js')>();
  return {
    ...actual,
    getPrismaClient: () => db,
  };
});
vi.mock('../src/modules/auth/mail.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/mail.js')>();
  return {
    ...actual,
    deliver: vi.fn(async () => {}),
    sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
  };
});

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

const origAdminEmails = [...env.ADMIN_EMAILS];
const origSlowRequestMs = env.SLOW_REQUEST_MS;

afterEach(() => {
  vi.restoreAllMocks();
  env.ADMIN_EMAILS = [...origAdminEmails];
  env.SLOW_REQUEST_MS = origSlowRequestMs;
  resetMetricsForTest();
});

const api = request(createApp());
let seq = 0;

async function createAccount(isAdminUser = false) {
  const email = `infra-${++seq}@example.test`;
  if (isAdminUser) env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email];
  const user = await db.user.create({
    data: {
      email,
      passwordHash: '!',
      fullName: 'Infra Test User',
      role: isAdminUser ? 'ADMIN' : 'USER',
      emailVerified: true,
    },
  });
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: user.id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token =
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: user.id,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    });
  return { userId: user.id, email, token };
}

it('enforces admin-only access on /api/v1/admin/metrics and omits PII and query strings', async () => {
  const member = await createAccount(false);
  const admin = await createAccount(true);

  await api.get('/api/v1/admin/metrics').expect(401);
  await api.get('/api/v1/admin/metrics').set('Authorization', member.token).expect(403);

  // Trigger a route with sensitive query parameters to verify metrics strip query strings & PII
  await api
    .get('/api/v1/jobs?q=private-secret@email.test&location=Delhi')
    .set('Authorization', member.token)
    .expect(200);

  const res = await api
    .get('/api/v1/admin/metrics')
    .set('Authorization', admin.token)
    .expect(200);

  const serialized = JSON.stringify(res.body.data);
  expect(serialized).not.toContain(member.email);
  expect(serialized).not.toContain(member.userId);
  expect(serialized).not.toContain('private-secret');
  expect(serialized).not.toContain('?q=');
  expect(res.body.data.requests.total).toBeGreaterThanOrEqual(2);
  expect(res.body.data.routes.some((r: { route: string }) => r.route.includes('/jobs'))).toBe(true);
  expect(res.body.data.process.memoryRssBytes).toBeGreaterThan(0);
});

it('logs slow request warnings without query params and sanitizes SQL query shapes', async () => {
  const member = await createAccount(false);
  const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
  env.SLOW_REQUEST_MS = 0;

  await api
    .get('/api/v1/jobs?q=should-not-appear-in-logs@example.com')
    .set('Authorization', member.token)
    .expect(200);

  const slowCall = warnSpy.mock.calls.find((call) => call[1] === 'Slow HTTP request detected');
  expect(slowCall).toBeDefined();
  const payload = JSON.stringify(slowCall?.[0]);
  expect(payload).toContain('/jobs');
  expect(payload).not.toContain('should-not-appear-in-logs');
  expect(payload).not.toContain(member.email);

  expect(
    summarizeQueryShape(`SELECT * FROM "Job" WHERE "title" = 'secret@example.com' LIMIT 20`),
  ).toBe('SELECT "Job"');
  expect(
    summarizeQueryShape(`UPDATE "Application" SET "status" = 'SUBMITTED' WHERE "id" = '123'`),
  ).toBe('UPDATE "Application"');
});

it('warns in production when DATABASE_URL lacks pooling parameters and accepts pooled URLs', () => {
  const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);

  const unpooled = checkDatabasePoolingConfig(
    'postgresql://user:secret@ep-cool-host.us-east-2.aws.neon.tech/neondb?sslmode=require',
    'production',
  );
  expect(unpooled.warned).toBe(true);
  expect(warnSpy).toHaveBeenCalledTimes(1);

  warnSpy.mockClear();
  const pooled = checkDatabasePoolingConfig(
    'postgresql://user:secret@ep-cool-pooler.us-east-2.aws.neon.tech/neondb?pgbouncer=true&connection_limit=1&pool_timeout=20',
    'production',
  );
  expect(pooled.warned).toBe(false);
  expect(warnSpy).not.toHaveBeenCalled();
});

it('refuses backup/restore/load scripts against remote or production URLs unless acknowledged', () => {
  const prodUrl = 'postgresql://admin:topsecret@ep-prod.us-east-2.aws.neon.tech/neondb';
  const localUrl = 'postgresql://jobpilot:devpass@127.0.0.1:5432/jobpilot';

  expect(looksLikeProductionHost(prodUrl)).toBe(true);
  expect(looksLikeProductionHost(localUrl)).toBe(false);
  expect(redactUrl(prodUrl)).not.toContain('topsecret');

  expect(() => assertSafeTarget('target', prodUrl, [])).toThrow(/Refusing/);
  try {
    assertSafeTarget('target', prodUrl, []);
  } catch (err) {
    expect((err as Error).message).not.toContain('topsecret');
  }
  expect(() => assertSafeTarget('target', prodUrl, ['--i-understand'])).not.toThrow();
  expect(() => assertSafeTarget('target', localUrl, [])).not.toThrow();
});

it('request timeout default outlasts every AI deadline, so no request is cut off mid-charge', () => {
  const root = new URL('../src/', import.meta.url);
  let longest = 0;
  for (const file of readdirSync(root, { recursive: true }) as string[]) {
    if (!file.endsWith('.ts')) continue;
    const text = readFileSync(new URL(file, root), 'utf8');
    for (const m of text.matchAll(/maxDeadlineMs:\s*([\d_]+)/g))
      longest = Math.max(longest, Number(m[1]!.replaceAll('_', '')));
  }
  expect(longest).toBeGreaterThanOrEqual(60_000);
  expect(env.REQUEST_TIMEOUT_MS).toBeGreaterThan(longest + 10_000);
});
