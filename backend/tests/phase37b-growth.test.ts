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
import { cleanupOldAnalyticsEvents } from '../src/modules/analytics/analytics.events.js';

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

    // Give student[0] 1 resume so totals become non-zero once threshold hits 5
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
      totalResumesUploaded: 1,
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
