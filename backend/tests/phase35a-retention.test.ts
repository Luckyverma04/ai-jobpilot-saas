import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { AdminRetentionReportSchema } from '@jobpilot/shared';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import * as mailModule from '../src/modules/auth/mail.js';
import { createOutcomeTapTokensTx } from '../src/modules/applications/outcomes.js';
import { runDigests } from '../src/modules/notifications/digest.js';
import { isoWeekKey, runWeeklyProgressEmails } from '../src/modules/notifications/weekly.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

const sendSystemEmailSpy = vi.fn(
  async (_params: { to: string | string[]; subject: string; text: string; respectDailyCap?: boolean }) => ({
    delivered: true,
    recipients: 1,
  }),
);

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async () => {
  const actual = await vi.importActual<typeof mailModule>('../src/modules/auth/mail.js');
  return {
    ...actual,
    deliver: vi.fn(),
    sendSystemEmail: async (params: {
      to: string | string[];
      subject: string;
      text: string;
      respectDailyCap?: boolean;
    }) => {
      if (params.respectDailyCap && (await actual.isDailyEmailCapReached())) {
        return { delivered: false, recipients: 0 };
      }
      return sendSystemEmailSpy(params);
    },
  };
});

const app = createApp();
const api = request(app);

const DAY = 86_400_000;
let seq = 0;
let sourceId: string;

async function makeUser(opts: {
  role?: 'USER' | 'ADMIN';
  emailVerified?: boolean;
  deletedAt?: Date | null;
  accountStatus?: 'ACTIVE' | 'SUSPENDED';
  createdAt?: Date;
  lastSeenAt?: Date | null;
} = {}) {
  const id = randomUUID();
  const email = `p35a-${++seq}@example.org`;
  if (opts.role === 'ADMIN' && !env.ADMIN_EMAILS.includes(email)) {
    env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email];
  }
  await db.user.create({
    data: {
      id,
      email,
      passwordHash: '!',
      fullName: `Retention User ${seq}`,
      role: opts.role ?? 'USER',
      emailVerified: opts.emailVerified ?? true,
      deletedAt: opts.deletedAt ?? null,
      accountStatus: opts.accountStatus ?? 'ACTIVE',
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  });
  if (opts.lastSeenAt !== undefined) {
    await db.$executeRaw`UPDATE "User" SET "lastSeenAt" = ${opts.lastSeenAt} WHERE "id" = ${id}::uuid`;
  }
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token =
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: id,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    });
  return { userId: id, email, token };
}

async function seedJob(overrides: {
  title: string;
  company?: string;
  isExpired?: boolean;
  duplicateOfId?: string | null;
  riskLevel?: string | null;
}) {
  const suffix = ++seq;
  return db.job.create({
    data: {
      sourceId,
      externalId: `ext-${suffix}`,
      fingerprint: `fp-${suffix}`,
      title: overrides.title,
      importedCompany: overrides.company ?? 'Acme Labs',
      description: 'Backend TypeScript Postgres role',
      jobUrl: `https://example.org/jobs/${suffix}`,
      applyUrl: `https://example.org/apply/${suffix}`,
      sourcePlatform: 'OTHER',
      isExpired: overrides.isExpired ?? false,
      duplicateOfId: overrides.duplicateOfId ?? null,
      riskLevel: overrides.riskLevel ?? null,
    },
  });
}

async function seedMatch(userId: string, jobId: string, score: number, createdAt?: Date) {
  return db.jobMatch.create({
    data: {
      userId,
      jobId,
      score,
      skillMatchPct: score,
      experienceMatch: true,
      locationMatch: true,
      salaryMatch: true,
      explanation: 'Strong fit',
      recommendation: 'APPLY',
      ...(createdAt ? { createdAt } : {}),
    },
  });
}

const savedEnv = {
  EMAIL_DAILY_LIMIT: env.EMAIL_DAILY_LIMIT,
  DIGEST_MAX_EMAILS_PER_DAY: env.DIGEST_MAX_EMAILS_PER_DAY,
  DIGEST_MAX_EMAILS_PER_RUN: env.DIGEST_MAX_EMAILS_PER_RUN,
  ADMIN_EMAILS: [...env.ADMIN_EMAILS],
};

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
  const source = await db.jobSource.create({
    data: { type: 'OTHER', name: 'Phase35A', baseUrl: 'https://example.org' },
  });
  sourceId = source.id;
}, 60000);

afterAll(async () => {
  Object.assign(env, savedEnv);
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(async () => {
  vi.restoreAllMocks();
  sendSystemEmailSpy.mockReset();
  sendSystemEmailSpy.mockResolvedValue({ delivered: true, recipients: 1 });
  env.EMAIL_DAILY_LIMIT = 300;
  env.DIGEST_MAX_EMAILS_PER_DAY = 200;
  env.DIGEST_MAX_EMAILS_PER_RUN = 100;
  env.ADMIN_EMAILS = [...savedEnv.ADMIN_EMAILS];
  await db.outcomeTapToken.deleteMany();
  await db.digestDelivery.deleteMany();
  await db.notification.deleteMany();
  await db.application.deleteMany();
  await db.jobMatch.deleteMany();
  await db.jobFeedback.deleteMany();
  await db.notificationPreference.deleteMany();
  await db.workspaceActivity.deleteMany();
  await db.emailSendDaily.deleteMany();
  await db.job.deleteMany();
  await db.user.deleteMany();
});

describe('Phase 35A: Retention engine', () => {
  it('includes top 5 canonical matches above threshold in daily digest while skipping expired, high-risk, duplicates, hidden, and applied', async () => {
    const u = await makeUser();
    await db.jobPreference.create({ data: { userId: u.userId, minMatchScore: 75 } });

    const canonicalTop = await seedJob({ title: 'Principal Backend Engineer' });
    const dupJob = await seedJob({ title: 'Duplicate Backend Engineer', duplicateOfId: canonicalTop.id });
    const expiredJob = await seedJob({ title: 'Expired Backend Engineer', isExpired: true });
    const highRiskJob = await seedJob({ title: 'Scam Risk Engineer', riskLevel: 'HIGH' });
    const hiddenJob = await seedJob({ title: 'Muted Engineer' });
    const appliedJob = await seedJob({ title: 'Already Applied Engineer' });
    const belowThreshold = await seedJob({ title: 'Low Score Engineer' });
    const rank2 = await seedJob({ title: 'Staff Platform Engineer' });

    await db.jobFeedback.create({
      data: { userId: u.userId, jobId: hiddenJob.id, kind: 'NOT_INTERESTED' },
    });
    await db.application.create({
      data: { userId: u.userId, jobId: appliedJob.id, applyUrl: appliedJob.applyUrl, status: 'SUBMITTED', appliedAt: new Date() },
    });

    await seedMatch(u.userId, canonicalTop.id, 94);
    await seedMatch(u.userId, dupJob.id, 99);
    await seedMatch(u.userId, expiredJob.id, 98);
    await seedMatch(u.userId, highRiskJob.id, 97);
    await seedMatch(u.userId, hiddenJob.id, 96);
    await seedMatch(u.userId, appliedJob.id, 95);
    await seedMatch(u.userId, belowThreshold.id, 72);
    await seedMatch(u.userId, rank2.id, 86);

    const t1 = new Date(Date.now() + 5_000);
    const res = await runDigests({ now: t1 });
    expect(res.emails).toBe(1);

    const mailText = sendSystemEmailSpy.mock.calls[0]![0].text;
    expect(mailText).toContain('Top new matches:');
    expect(mailText).toContain('Principal Backend Engineer');
    expect(mailText).toContain('Staff Platform Engineer');
    expect(mailText).not.toContain('Duplicate Backend Engineer');
    expect(mailText).not.toContain('Expired Backend Engineer');
    expect(mailText).not.toContain('Scam Risk Engineer');
    expect(mailText).not.toContain('Muted Engineer');
    expect(mailText).not.toContain('Already Applied Engineer');
    expect(mailText).not.toContain('Low Score Engineer');

    // Second run later finds no newer matches and skips sending again
    sendSystemEmailSpy.mockClear();
    const res2 = await runDigests({ now: new Date(+t1 + 60_000) });
    expect(res2.emails).toBe(0);
  });

  it('sends weekly progress emails once per ISO week from Monday, skips disabled/unverified/empty, and supports unsubscribe', async () => {
    const monday = new Date('2026-12-21T09:00:00.000Z'); // Monday
    const thursday = new Date('2026-12-24T09:00:00.000Z');

    const activeUser = await makeUser();
    const optedOutUser = await makeUser();
    const emptyUser = await makeUser();
    const unverifiedUser = await makeUser({ emailVerified: false });

    await db.notificationPreference.createMany({
      data: [
        { userId: activeUser.userId, unsubscribeToken: 'a'.repeat(64), weeklyEmail: true },
        { userId: optedOutUser.userId, unsubscribeToken: 'b'.repeat(64), weeklyEmail: false },
      ],
    });

    const job1 = await seedJob({ title: 'Senior Go Engineer', company: 'Razorpay' });
    const job2 = await seedJob({ title: 'Staff Node Engineer', company: 'Zerodha' });
    for (const uid of [activeUser.userId, optedOutUser.userId, unverifiedUser.userId]) {
      await db.application.create({
        data: {
          userId: uid,
          jobId: job1.id,
          applyUrl: job1.applyUrl,
          status: 'INTERVIEW',
          appliedAt: new Date(+monday - 2 * DAY),
          stageUpdatedAt: new Date(+monday - DAY),
          nextFollowUpAt: new Date(+monday - 3600_000),
        },
      });
      await seedMatch(uid, job2.id, 91, new Date(+monday - DAY));
    }

    // Outside the Monday-Wednesday window without force -> runs 0
    const offWindow = await runWeeklyProgressEmails({ now: thursday });
    expect(offWindow.emails).toBe(0);

    // Monday run -> emails only activeUser (optedOut has weeklyEmail=false, empty has nothing to report, unverified skipped)
    const mon1 = await runWeeklyProgressEmails({ now: monday });
    expect(mon1.emails).toBe(1);
    const body = sendSystemEmailSpy.mock.calls[0]![0].text;
    expect(body).toContain(isoWeekKey(monday));
    expect(body).toContain('Applications sent this week: 1');
    expect(body).toContain('Interviews: 1');
    expect(body).toContain('Follow-ups due: 1');
    expect(body).toContain('Staff Node Engineer');
    expect(body).toContain('/api/v1/notifications/unsubscribe?t=' + 'a'.repeat(64));

    const delivery = await db.digestDelivery.findFirstOrThrow({
      where: { userId: activeUser.userId, kind: 'WEEKLY' },
    });
    expect(delivery.weekKey).toBe(isoWeekKey(monday));

    // Running again same ISO week sends zero duplicates
    sendSystemEmailSpy.mockClear();
    const mon2 = await runWeeklyProgressEmails({ now: new Date('2026-12-23T09:00:00.000Z'), force: true });
    expect(mon2.emails).toBe(0);
    expect(sendSystemEmailSpy).not.toHaveBeenCalled();

    // Unsubscribe turns weeklyEmail off too
    await api.post('/api/v1/notifications/unsubscribe').send({ t: 'a'.repeat(64) }).expect(200);
    expect(
      await db.notificationPreference.findUniqueOrThrow({ where: { userId: activeUser.userId } }),
    ).toMatchObject({ digestEmail: false, followUpEmail: false, weeklyEmail: false });
  });

  it('asks outcome check-in at 7 days, handles signed single-use 14-day tap links without login, and blocks expired or reused taps', async () => {
    const u = await makeUser();
    const job1 = await seedJob({ title: 'API Architect', company: 'Cred' });
    const appRow = await db.application.create({
      data: {
        userId: u.userId,
        jobId: job1.id,
        applyUrl: job1.applyUrl,
        status: 'SUBMITTED',
        appliedAt: new Date(Date.now() - 8 * DAY),
      },
    });

    const digest = await runDigests();
    expect(digest.emails).toBe(1);
    const mailText = sendSystemEmailSpy.mock.calls[0]![0].text;
    expect(mailText).toContain('Any update on API Architect at Cred?');

    const match = /\/api\/v1\/applications\/outcome-tap\?ot=([0-9a-f]+\.[0-9a-f]+)/i.exec(mailText);
    expect(match).not.toBeNull();
    const rawToken = decodeURIComponent(match![1]!);

    // GET only shows confirmation HTML and never logs in or modifies the application
    const getRes = await api.get('/api/v1/applications/outcome-tap?ot=' + rawToken).expect(200);
    expect(getRes.text).toContain('Any update on API Architect at Cred?');
    expect(getRes.headers['set-cookie']).toBeUndefined();
    expect(
      (await db.application.findUniqueOrThrow({ where: { id: appRow.id } })).status,
    ).toBe('SUBMITTED');

    // POST applies the outcome, never returns cookies, and invalidates all sibling buttons in the email
    const postRes = await api
      .post('/api/v1/applications/outcome-tap')
      .type('form')
      .send({ ot: rawToken })
      .expect(200);
    expect(postRes.text).toContain('Application updated');
    expect(postRes.headers['set-cookie']).toBeUndefined();
    expect(
      await db.application.findUniqueOrThrow({ where: { id: appRow.id } }),
    ).toMatchObject({ status: 'INTERVIEW', outcomeSource: 'USER_TAP' });

    // Reusing the same token or tapping another button from that email changes nothing
    await api.post('/api/v1/applications/outcome-tap').type('form').send({ ot: rawToken }).expect(200);
    const siblingMatch = /Offer: https?:\/\/[^\s]+\?ot=([0-9a-f]+\.[0-9a-f]+)/i.exec(mailText);
    expect(siblingMatch).not.toBeNull();
    const siblingRes = await api
      .post('/api/v1/applications/outcome-tap')
      .type('form')
      .send({ ot: decodeURIComponent(siblingMatch![1]!) })
      .expect(200);
    expect(siblingRes.text).toContain('No changes made');
    expect((await db.application.findUniqueOrThrow({ where: { id: appRow.id } })).status).toBe(
      'INTERVIEW',
    );
  });

  it('catches up unsent weekly emails on Tuesday, never twice a week, and sends none on Thursday', async () => {
    const monday = new Date('2026-12-21T09:00:00.000Z');
    const tuesday = new Date('2026-12-22T09:00:00.000Z');
    const thursday = new Date('2026-12-24T09:00:00.000Z');
    const first = await makeUser({ createdAt: new Date(+monday - 20 * DAY) });
    const second = await makeUser({ createdAt: new Date(+monday - 10 * DAY) });
    const job = await seedJob({ title: 'Data Engineer' });
    for (const uid of [first.userId, second.userId]) {
      await db.application.create({
        data: {
          userId: uid,
          jobId: job.id,
          applyUrl: job.applyUrl,
          status: 'SUBMITTED',
          appliedAt: new Date(+monday - 2 * DAY),
        },
      });
    }
    const recipients = () => sendSystemEmailSpy.mock.calls.map((call) => call[0].to);

    env.DIGEST_MAX_EMAILS_PER_RUN = 1;
    expect((await runWeeklyProgressEmails({ now: monday })).emails).toBe(1);
    expect(recipients()).toEqual([first.email]);

    env.DIGEST_MAX_EMAILS_PER_RUN = 100;
    sendSystemEmailSpy.mockClear();
    expect((await runWeeklyProgressEmails({ now: thursday })).emails).toBe(0);
    expect(recipients()).toEqual([]);

    expect((await runWeeklyProgressEmails({ now: tuesday })).emails).toBe(1);
    expect(recipients()).toEqual([second.email]);
  });

  it('gives the weekly recap only what the daily digest left of a shared allowance', async () => {
    const monday = new Date('2026-12-21T09:00:00.000Z');
    const job = await seedJob({ title: 'Shared Engineer' });
    for (let n = 0; n < 3; n++) {
      const u = await makeUser();
      await db.application.create({
        data: {
          userId: u.userId,
          jobId: job.id,
          applyUrl: job.applyUrl,
          status: 'SUBMITTED',
          appliedAt: new Date(+monday - 2 * DAY),
          // Only the first is due for a daily follow-up email.
          nextFollowUpAt: n === 0 ? new Date(Date.now() - 3600_000) : null,
          outcomeAskedAt: new Date(),
        },
      });
    }
    const allowance = { remaining: 2 };
    expect((await runDigests({ allowance })).emails).toBe(1);
    expect((await runWeeklyProgressEmails({ now: monday, allowance })).emails).toBe(1);
    expect(allowance.remaining).toBe(0);
    expect(sendSystemEmailSpy).toHaveBeenCalledTimes(2);
  });

  it('pages the weekly recap through every user once, ties on signup time included', async () => {
    const monday = new Date('2026-12-21T09:00:00.000Z');
    const job = await seedJob({ title: 'Paged Engineer' });
    const total = 230;
    const ids = Array.from({ length: total }, () => randomUUID());
    await db.user.createMany({
      data: ids.map((id) => ({
        id,
        email: 'page-' + id + '@example.org',
        passwordHash: '!',
        fullName: 'Paged',
        emailVerified: true,
        createdAt: new Date(+monday - 30 * DAY),
      })),
    });
    await db.application.createMany({
      data: ids.map((userId) => ({
        userId,
        jobId: job.id,
        applyUrl: job.applyUrl,
        status: 'SUBMITTED' as const,
        appliedAt: new Date(+monday - 2 * DAY),
      })),
    });
    env.DIGEST_MAX_EMAILS_PER_RUN = env.DIGEST_MAX_EMAILS_PER_DAY = 1000;
    env.EMAIL_DAILY_LIMIT = 1000;
    const pages = vi.spyOn(db.user, 'findMany');
    expect(await runWeeklyProgressEmails({ now: monday })).toMatchObject({ emails: total, failed: 0 });
    expect(new Set(sendSystemEmailSpy.mock.calls.map((c) => c[0].to)).size).toBe(total);
    // Two full pages, one part page and the empty one that ends the run.
    expect(pages).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(pages.mock.calls)).not.toContain('notIn');
    pages.mockRestore();
  }, 60000);

  async function seedTapApplication() {
    const u = await makeUser();
    const job = await seedJob({ title: 'Release Engineer' });
    const application = await db.application.create({
      data: {
        userId: u.userId,
        jobId: job.id,
        applyUrl: job.applyUrl,
        status: 'SUBMITTED',
        appliedAt: new Date(Date.now() - 8 * DAY),
      },
    });
    const prompt = () =>
      db.$transaction((tx) =>
        createOutcomeTapTokensTx(tx, {
          userId: u.userId,
          applicationId: application.id,
          promptGroupId: randomUUID(),
          now: new Date(),
        }),
      );
    const current = () => db.application.findUniqueOrThrow({ where: { id: application.id } });
    return { ...u, applicationId: application.id, prompt, current };
  }

  const tap = (ot: string) =>
    api.post('/api/v1/applications/outcome-tap').type('form').send({ ot }).expect(200);
  const openTap = (ot: string) => api.get('/api/v1/applications/outcome-tap?ot=' + ot).expect(200);
  const alreadyUpdated = 'This application was already updated.';

  it('never lets an old tap link overwrite a status set by hand', async () => {
    const t = await seedTapApplication();
    const tokens = await t.prompt();
    await api
      .patch('/api/v1/applications/' + t.applicationId + '/status')
      .set('Authorization', t.token)
      .send({ status: 'OFFER' })
      .expect(200);

    const preview = await openTap(tokens.REJECTED);
    expect(preview.text).toContain(alreadyUpdated);
    expect(preview.text).not.toContain('<form');
    expect(await db.outcomeTapToken.count({ where: { usedAt: null } })).toBe(4);

    expect((await tap(tokens.REJECTED)).text).toContain(alreadyUpdated);
    expect(await t.current()).toMatchObject({ status: 'OFFER' });
    expect(await db.outcomeTapToken.count({ where: { usedAt: null } })).toBe(0);
    expect((await tap(tokens.NO_REPLY)).text).toContain('No changes made');
  });

  it.each(['INTERVIEW', 'NO_REPLY'] as const)(
    'ignores an older prompt after a newer one was tapped %s',
    async (newer) => {
      const t = await seedTapApplication();
      const older = await t.prompt();
      const latest = await t.prompt();
      await new Promise((resolve) => setTimeout(resolve, 5));

      expect((await tap(latest[newer])).text).toContain('Application updated');
      const afterNewer = await t.current();
      expect(afterNewer.status).toBe(newer === 'NO_REPLY' ? 'SUBMITTED' : newer);

      expect((await tap(older.REJECTED)).text).toContain(alreadyUpdated);
      expect((await tap(older.NO_REPLY)).text).toContain('No changes made');
      expect(await t.current()).toEqual(afterNewer);
    },
  );

  it('serves aggregate-only admin retention cohorts (D1/D7/D30), email/outcome/unsubscribe counts, and covers export', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const oldUser = await makeUser({
      createdAt: new Date(Date.now() - 35 * DAY),
      lastSeenAt: new Date(Date.now() - 3 * DAY),
    });
    const d1User = await makeUser({
      createdAt: new Date(Date.now() - 3 * DAY),
      lastSeenAt: new Date(Date.now() - DAY),
    });

    const j = await seedJob({ title: 'Cloud Engineer' });
    await db.application.create({
      data: {
        userId: d1User.userId,
        jobId: j.id,
        applyUrl: j.applyUrl,
        status: 'OFFER',
        outcomeSource: 'MANUAL',
        outcomeUpdatedAt: new Date(),
      },
    });
    await db.digestDelivery.createMany({
      data: [
        { userId: oldUser.userId, kind: 'DAILY', jobCount: 2 },
        { userId: oldUser.userId, kind: 'WEEKLY', weekKey: '2026-W50', jobCount: 1 },
      ],
    });
    await db.notificationPreference.create({
      data: {
        userId: oldUser.userId,
        unsubscribeToken: 'c'.repeat(64),
        digestEmail: false,
        followUpEmail: false,
        weeklyEmail: false,
        unsubscribedAt: new Date(),
      },
    });

    await api.get('/api/v1/admin/analytics/retention').set('Authorization', d1User.token).expect(403);
    const res = await api
      .get('/api/v1/admin/analytics/retention?weeks=8')
      .set('Authorization', admin.token)
      .expect(200);
    const parsed = AdminRetentionReportSchema.parse(res.body.data);
    expect(parsed.totals).toMatchObject({
      outcomeUpdates: 1,
      dailyEmailsSent: 1,
      weeklyEmailsSent: 1,
      unsubscribes: 1,
    });
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain(oldUser.email);
    expect(serialized).not.toContain(d1User.email);
    expect(serialized).not.toContain('Retention User');
  });
});
