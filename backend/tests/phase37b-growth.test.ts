import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import {
  cleanupOldAnalyticsEvents,
  sanitizeAnalyticsPath,
} from '../src/modules/analytics/analytics.events.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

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
});

async function makeUser(email: string, isAdmin = false) {
  const user = await db.user.create({
    data: {
      email,
      passwordHash: 'hash',
      fullName: 'Growth Student',
      emailVerified: true,
      accountStatus: 'ACTIVE',
      role: isAdmin ? 'ADMIN' : 'USER',
    },
  });
  if (isAdmin && !env.ADMIN_EMAILS.includes(email.toLowerCase())) {
    env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email.toLowerCase()];
  }
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: user.id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token = jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
    subject: user.id,
    issuer: 'jobpilot',
    audience: 'access',
    jwtid: randomUUID(),
    expiresIn: 3600,
  });
  return { id: user.id, auth: `Bearer ${token}` };
}

describe('Phase 37B — Campus cohorts, consent analytics & referral growth', () => {
  it('enforces consent, 5-member privacy threshold, totals-only aggregates, and leave deletion on cohorts', async () => {
    const app = createApp();
    const admin = await makeUser(`admin-cohort-${randomUUID().slice(0, 6)}@example.org`, true);
    const students = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        makeUser(`student-${i}-${randomUUID().slice(0, 6)}@example.org`),
      ),
    );

    // Non-admin cannot create cohort
    await request(app)
      .post('/api/v1/cohorts/admin')
      .set('Authorization', students[0]!.auth)
      .send({ code: 'NIT-2027', name: 'Batch 2027', institution: 'NIT' })
      .expect(403);

    // Admin creates cohort
    const created = await request(app)
      .post('/api/v1/cohorts/admin')
      .set('Authorization', admin.auth)
      .send({ code: 'iitb-2027', name: 'CSE Class 2027', institution: 'IIT Bombay' })
      .expect(201);
    expect(created.body.data.code).toBe('IITB-2027');

    // Reject join without explicit consentAccepted: true
    await request(app)
      .post('/api/v1/cohorts/join')
      .set('Authorization', students[0]!.auth)
      .send({ code: 'IITB-2027', consentAccepted: false })
      .expect(400);

    // A single resume must not be visible in the rounded totals once threshold hits 5
    await db.resume.create({
      data: { userId: students[0]!.id, title: 'Campus CV' },
    });

    // First 4 students join -> totals MUST stay null (< 5)
    for (let i = 0; i < 4; i++) {
      const joined = await request(app)
        .post('/api/v1/cohorts/join')
        .set('Authorization', students[i]!.auth)
        .send({ code: 'IITB-2027', consentAccepted: true })
        .expect(200);
      expect(joined.body.data.memberCount).toBe(i + 1);
      expect(joined.body.data.meetsThreshold).toBe(false);
      expect(joined.body.data.totals).toBeNull();
    }

    // 5th student joins -> group totals unlock (totals only, zero student names/IDs)
    const fifth = await request(app)
      .post('/api/v1/cohorts/join')
      .set('Authorization', students[4]!.auth)
      .send({ code: 'IITB-2027', consentAccepted: true })
      .expect(200);
    expect(fifth.body.data.memberCount).toBe(5);
    expect(fifth.body.data.meetsThreshold).toBe(true);
    expect(fifth.body.data.totals).toEqual({
      totalResumesUploaded: 0,
      totalApplicationsSubmitted: 0,
      totalInterviewSessions: 0,
    });

    // Leaving erases membership row & drops group below threshold again
    await request(app)
      .delete('/api/v1/cohorts/me')
      .set('Authorization', students[4]!.auth)
      .expect(200);
    expect(await db.cohortMember.findUnique({ where: { userId: students[4]!.id } })).toBeNull();

    const afterLeave = await request(app)
      .get('/api/v1/cohorts/me')
      .set('Authorization', students[0]!.auth)
      .expect(200);
    expect(afterLeave.body.data.memberCount).toBe(4);
    expect(afterLeave.body.data.totals).toBeNull();
  });

  it('rounds cohort totals and member counts so one join cannot be differenced out', async () => {
    const app = createApp();
    const admin = await makeUser(`admin-round-${randomUUID().slice(0, 6)}@example.org`, true);
    const students = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        makeUser(`round-${i}-${randomUUID().slice(0, 6)}@example.org`),
      ),
    );
    await request(app)
      .post('/api/v1/cohorts/admin')
      .set('Authorization', admin.auth)
      .send({ code: 'ROUND-2027', name: 'Rounding 2027', institution: 'NIT' })
      .expect(201);

    const source = await db.jobSource.create({
      data: { type: 'GREENHOUSE', name: 'Cohort src', baseUrl: 'https://example.org/cohort' },
    });
    async function addApplications(userId: string, count: number) {
      for (let i = 0; i < count; i++) {
        const key = randomUUID();
        const job = await db.job.create({
          data: {
            sourceId: source.id,
            sourcePlatform: 'GREENHOUSE',
            externalId: key,
            fingerprint: key,
            title: 'Engineer',
            description: 'Build APIs.',
            jobUrl: 'https://example.org/j/' + key,
            applyUrl: 'https://example.org/a/' + key,
          },
        });
        await db.application.create({ data: { userId, jobId: job.id, applyUrl: job.applyUrl } });
      }
    }
    const join = (auth: string) =>
      request(app)
        .post('/api/v1/cohorts/join')
        .set('Authorization', auth)
        .send({ code: 'ROUND-2027', consentAccepted: true })
        .expect(200);
    const mine = () =>
      request(app).get('/api/v1/cohorts/me').set('Authorization', students[0]!.auth).expect(200);

    // Five members with 21 applications between them show 20
    await addApplications(students[0]!.id, 21);
    await addApplications(students[5]!.id, 3);
    for (const s of students.slice(0, 5)) await join(s.auth);
    const before = (await mine()).body.data;
    expect(before.totals.totalApplicationsSubmitted).toBe(20);
    expect(before.totalsRounded).toBe(true);
    expect(before.memberCount).toBe(5);

    // A sixth member adds 3 (exact total 24): nothing visible to members changes
    await join(students[5]!.auth);
    const after = (await mine()).body.data;
    expect(after.totals).toEqual(before.totals);
    expect(after.memberCount).toBe(5);

    // Exact count 23 shows 20; admins keep the exact head count but rounded totals
    await db.application.deleteMany({ where: { userId: students[5]!.id } });
    await addApplications(students[5]!.id, 2);
    await join(students[6]!.auth);
    expect(await db.application.count({ where: { userId: { in: students.map((s) => s.id) } } })).toBe(
      23,
    );
    expect((await mine()).body.data.totals.totalApplicationsSubmitted).toBe(20);
    const list = await request(app)
      .get('/api/v1/cohorts/admin')
      .set('Authorization', admin.auth)
      .expect(200);
    const row = list.body.data.find((c: { code: string }) => c.code === 'ROUND-2027');
    expect(row.memberCount).toBe(7);
    expect(row.totals.totalApplicationsSubmitted).toBe(20);
    expect(row.totalsRounded).toBe(true);
  });

  it('requires 6+ character codes for new cohorts while joining stays lenient', async () => {
    const app = createApp();
    const admin = await makeUser(`admin-code-${randomUUID().slice(0, 6)}@example.org`, true);
    await request(app)
      .post('/api/v1/cohorts/admin')
      .set('Authorization', admin.auth)
      .send({ code: 'IIT27', name: 'Short code', institution: 'IIT' })
      .expect(400);
    // A short code is still a well-formed join request (404, not a validation error)
    await request(app)
      .post('/api/v1/cohorts/join')
      .set('Authorization', admin.auth)
      .send({ code: 'IIT', consentAccepted: true })
      .expect(404);
  });

  it('redacts analytics paths that hold emails or long tokens', async () => {
    const app = createApp();
    const send = (path: string) =>
      request(app)
        .post('/api/v1/analytics/events')
        .send({ eventType: 'PAGE_VIEW', path })
        .expect(202);
    const token = 'a'.repeat(65);

    await send('/u/someone@example.org');
    await send('/u/someone%40example.org');
    await send('/reset/' + token);
    const redacted = await db.analyticsEvent.findMany({ where: { path: '/:redacted' } });
    expect(redacted).toHaveLength(3);
    expect(
      await db.analyticsEvent.count({
        where: { OR: [{ path: { contains: 'someone' } }, { path: { contains: token } }] },
      }),
    ).toBe(0);
    expect(sanitizeAnalyticsPath('/reset/' + 'a'.repeat(64))).toBe('/reset/' + 'a'.repeat(64));
  });

  it('ingests zero-PII beacon analytics, strips query/UUIDs, prunes >90d events, and serves Admin funnel', async () => {
    const app = createApp();
    const admin = await makeUser(`admin-ana-${randomUUID().slice(0, 6)}@example.org`, true);
    const regular = await makeUser(`user-ana-${randomUUID().slice(0, 6)}@example.org`, false);

    // JSON beacon & plain-text sendBeacon payloads both accepted without auth
    await request(app)
      .post('/api/v1/analytics/events')
      .send({
        eventType: 'PAGE_VIEW',
        path: '/jobs/550e8400-e29b-41d4-a716-446655440000?secretToken=123#top',
      })
      .expect(202);

    await request(app)
      .post('/api/v1/analytics/events')
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify({ eventType: 'SIGNUP_START', path: '/signup?ref=camp' }))
      .expect(202);

    await request(app)
      .post('/api/v1/analytics/events')
      .send({ eventType: 'SIGNUP_COMPLETE', path: '/verify-email' })
      .expect(202);

    const rows = await db.analyticsEvent.findMany();
    expect(rows.some((r) => r.path === '/jobs/:id')).toBe(true);
    expect(rows.some((r) => r.path.includes('secretToken') || r.path.includes('ref='))).toBe(false);

    // Insert >90 day old event and verify maintenance cleanup removes only old rows
    await db.analyticsEvent.create({
      data: {
        eventType: 'PAGE_VIEW',
        path: '/old-page',
        createdAt: new Date(Date.now() - 95 * 86_400_000),
      },
    });
    const pruned = await cleanupOldAnalyticsEvents(new Date());
    expect(pruned).toBe(1);
    expect(await db.analyticsEvent.count({ where: { path: '/old-page' } })).toBe(0);

    // Funnel requires Admin
    await request(app)
      .get('/api/v1/admin/analytics/funnel?days=30')
      .set('Authorization', regular.auth)
      .expect(403);

    const funnel = await request(app)
      .get('/api/v1/admin/analytics/funnel?days=30')
      .set('Authorization', admin.auth)
      .expect(200);
    expect(funnel.body.data.funnel.signupStart).toBeGreaterThanOrEqual(1);
    expect(funnel.body.data.funnel.signupComplete).toBeGreaterThanOrEqual(1);
    expect(funnel.body.data.topPaths.some((p: { path: string }) => p.path === '/jobs/:id')).toBe(
      true,
    );
  });
});
