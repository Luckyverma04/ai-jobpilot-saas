import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { MatchPageSchema } from '@jobpilot/shared';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import * as mailModule from '../src/modules/auth/mail.js';
import { score } from '../src/modules/matching/matching.service.js';
import { pickFreshestCanonical } from '../src/modules/jobs/dedupe.js';
import { dedupeKey } from '../src/modules/jobs/quality.js';
import { runDigests } from '../src/modules/notifications/digest.js';
import { runWeeklyProgressEmails } from '../src/modules/notifications/weekly.js';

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

async function makeUser() {
  const id = randomUUID();
  const email = `p35b-${++seq}@example.org`;
  await db.user.create({
    data: {
      id,
      email,
      passwordHash: '!',
      fullName: `Feed Guard User ${seq}`,
      role: 'USER',
      emailVerified: true,
      accountStatus: 'ACTIVE',
    },
  });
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

async function createJob(opts: {
  title: string;
  company?: string;
  location?: string;
  postedAt?: Date;
  dedupeKey?: string | null;
  duplicateOfId?: string | null;
}) {
  const n = ++seq;
  return db.job.create({
    data: {
      sourceId,
      externalId: `p35b-ext-${n}`,
      fingerprint: `p35b-fp-${n}`,
      title: opts.title,
      importedCompany: opts.company ?? 'Acme Corp',
      location: opts.location ?? 'Bengaluru, India',
      description: 'TypeScript Postgres backend systems role.',
      jobUrl: `https://example.org/p35b/jobs/${n}`,
      applyUrl: `https://example.org/p35b/apply/${n}`,
      sourcePlatform: 'GREENHOUSE',
      postedAt: opts.postedAt ?? new Date(),
      dedupeKey: opts.dedupeKey ?? null,
      duplicateOfId: opts.duplicateOfId ?? null,
      searchRank: 5,
      searchVersion: 3,
      skills: ['TypeScript', 'PostgreSQL'],
    },
  });
}

async function createMatch(userId: string, jobId: string, scoreVal: number) {
  return db.jobMatch.create({
    data: {
      userId,
      jobId,
      score: scoreVal,
      skillMatchPct: scoreVal,
      matchedSkills: ['TypeScript'],
      missingSkills: [],
      experienceMatch: true,
      locationMatch: true,
      salaryMatch: true,
      explanation: 'Aligned',
      recommendation: scoreVal >= 80 ? 'STRONG_MATCH' : 'GOOD_MATCH',
    },
  });
}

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
  const src = await db.jobSource.create({
    data: { type: 'OTHER', name: 'Phase35B', baseUrl: 'https://example.org' },
  });
  sourceId = src.id;
}, 60000);

afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(async () => {
  sendSystemEmailSpy.mockReset();
  sendSystemEmailSpy.mockResolvedValue({ delivered: true, recipients: 1 });
  await db.matchRunLease.deleteMany();
  await db.digestDelivery.deleteMany();
  await db.savedSearch.deleteMany();
  await db.jobMatch.deleteMany();
  await db.notificationPreference.deleteMany();
  await db.jobPreference.deleteMany();
  await db.notification.deleteMany();
  await db.emailSendDaily.deleteMany();
  await db.job.deleteMany();
  await db.user.deleteMany();
});

describe('Phase 35B: Cleaner feeds & database match guard', () => {
  it('collapses 3 duplicate job copies to 1 freshest canonical listing across /jobs, /matches, digest, and weekly email', async () => {
    const u = await makeUser();
    const sharedKey = dedupeKey({
      companyName: 'Acme Corp',
      title: 'Backend Engineer',
      location: 'Bengaluru, India',
    });

    const olderCopy = await createJob({
      title: 'Backend Engineer',
      postedAt: new Date(Date.now() - 5 * DAY),
      dedupeKey: sharedKey,
    });
    const freshestCopy = await createJob({
      title: 'Backend Engineer',
      postedAt: new Date(Date.now() - 1 * DAY),
      dedupeKey: sharedKey,
    });
    const linkedDup = await createJob({
      title: 'Backend Engineer',
      postedAt: new Date(Date.now() - 2 * DAY),
      dedupeKey: sharedKey,
      duplicateOfId: freshestCopy.id,
    });
    const uniqueJob = await createJob({
      title: 'Frontend Engineer',
      company: 'Beta Co',
      postedAt: new Date(Date.now() - 2 * DAY),
      dedupeKey: dedupeKey({ companyName: 'Beta Co', title: 'Frontend Engineer', location: 'Bengaluru, India' }),
    });

    const jobsRes = await api
      .get('/api/v1/jobs?limit=20&sort=NEWEST')
      .set('Authorization', u.token)
      .expect(200);
    const jobIds = (jobsRes.body.data.items as { id: string }[]).map((j) => j.id);
    expect(jobIds).toHaveLength(2);
    expect(jobIds).toContain(freshestCopy.id);
    expect(jobIds).toContain(uniqueJob.id);
    expect(jobIds).not.toContain(olderCopy.id);
    expect(jobIds).not.toContain(linkedDup.id);

    await createMatch(u.userId, olderCopy.id, 95);
    await createMatch(u.userId, freshestCopy.id, 90);
    await createMatch(u.userId, linkedDup.id, 99);
    await createMatch(u.userId, uniqueJob.id, 85);

    const matchesRes = await api
      .get('/api/v1/matches?limit=20&sort=SCORE_DESC')
      .set('Authorization', u.token)
      .expect(200);
    const matchParsed = MatchPageSchema.parse(matchesRes.body.data);
    expect(matchParsed.items).toHaveLength(2);
    expect(matchParsed.items.map((m) => m.jobId)).toEqual([freshestCopy.id, uniqueJob.id]);

    // Saved searches + daily shortlist also keep only 1 copy of Backend Engineer
    await db.savedSearch.create({
      data: {
        userId: u.userId,
        name: 'Backend jobs',
        query: { q: 'Engineer' },
        frequency: 'DAILY',
        createdAt: new Date(Date.now() - 2 * DAY),
      },
    });
    const digestRes = await runDigests({ now: new Date(Date.now() + 5_000) });
    expect(digestRes.emails).toBe(1);
    const digestBody = sendSystemEmailSpy.mock.calls[0]![0].text;
    expect(digestBody.match(/Backend Engineer/g)?.length ?? 0).toBe(1);

    // Weekly email top matches also collapse duplicate copies to 1
    sendSystemEmailSpy.mockClear();
    const monday = new Date(Date.now() + 5_000);
    const weeklyRes = await runWeeklyProgressEmails({ now: monday, force: true });
    expect(weeklyRes.emails).toBe(1);
    const weeklyBody = sendSystemEmailSpy.mock.calls[0]![0].text;
    expect(weeklyBody.match(/Backend Engineer/g)?.length ?? 0).toBe(1);
  });

  it('pickFreshestCanonical keeps feed order and shows the freshest canonical copy', () => {
    const copy = (
      id: string,
      daysOld: number,
      extra: { title?: string; duplicateOfId?: string; dedupeKey?: string; importedCompany?: string } = {},
    ) => ({
      id,
      title: 'Backend Engineer',
      location: 'Bengaluru, India',
      company: { name: 'Acme Corp' },
      postedAt: new Date(Date.now() - daysOld * DAY),
      ...extra,
    });
    const sharedKey = dedupeKey({
      companyName: 'Acme Corp',
      title: 'Backend Engineer',
      location: 'Bengaluru, India',
    })!;
    const ids = (items: ReturnType<typeof copy>[]) =>
      pickFreshestCanonical(items, (j) => j).map((j) => j.id);

    // Stored key, computed key and blank imported company all land in one cluster, in first position.
    expect(
      ids([
        copy('old', 5, { dedupeKey: sharedKey }),
        copy('other', 1, { title: 'Frontend Engineer' }),
        copy('fresh', 1, { importedCompany: ' ' }),
      ]),
    ).toEqual(['fresh', 'other']);
    // A linked duplicate never replaces its canonical, whichever comes first.
    expect(ids([copy('dup', 0, { duplicateOfId: 'canon' }), copy('canon', 3)])).toEqual(['canon']);
    expect(ids([copy('canon', 3), copy('dup', 0, { duplicateOfId: 'canon' })])).toEqual(['canon']);
    // Without any company there is nothing to group on.
    expect(ids([{ ...copy('a', 1), company: { name: '' } }, { ...copy('b', 1), company: { name: '' } }])).toEqual([
      'a',
      'b',
    ]);
  });

  it('returns a full page of 20 unique jobs, also when copies sit among them', async () => {
    const u = await makeUser();
    for (let i = 0; i < 25; i++)
      await createJob({ title: `Unique Engineer ${i}`, postedAt: new Date(Date.now() - (i + 1) * 3_600_000) });
    const page = async () => {
      const res = await api
        .get('/api/v1/jobs?limit=20&sort=NEWEST')
        .set('Authorization', u.token)
        .expect(200);
      return res.body.data.items as { title: string }[];
    };
    const expected = Array.from({ length: 20 }, (_, i) => `Unique Engineer ${i}`);
    expect((await page()).map((j) => j.title)).toEqual(expected);

    for (let i = 0; i < 3; i++) await createJob({ title: 'Unique Engineer 0', postedAt: new Date(Date.now() - DAY) });
    expect((await page()).map((j) => j.title)).toEqual(expected);
  });

  it('keeps every saved copy in the saved list, so each can be unsaved', async () => {
    const u = await makeUser();
    const key = dedupeKey({ companyName: 'Acme Corp', title: 'Saved Copy Engineer', location: 'Bengaluru, India' });
    const first = await createJob({ title: 'Saved Copy Engineer', postedAt: new Date(Date.now() - DAY), dedupeKey: key });
    const second = await createJob({ title: 'Saved Copy Engineer', postedAt: new Date(Date.now() - 2 * DAY), dedupeKey: key });
    for (const job of [first, second])
      await api.post('/api/v1/jobs/' + job.id + '/save').set('Authorization', u.token).expect(200);
    const saved = await api.get('/api/v1/jobs?limit=20&savedOnly=true').set('Authorization', u.token).expect(200);
    expect((saved.body.data.items as { id: string }[]).map((j) => j.id).sort()).toEqual([first.id, second.id].sort());
    const feed = await api.get('/api/v1/jobs?limit=20&sort=NEWEST').set('Authorization', u.token).expect(200);
    expect((feed.body.data.items as { title: string }[]).filter((j) => j.title === 'Saved Copy Engineer')).toHaveLength(1);
  });

  it('filters /api/v1/matches by postedWithinDays (1/3/7/14/30)', async () => {
    const u = await makeUser();
    const todayJob = await createJob({
      title: 'Fresh Engineer',
      postedAt: new Date(Date.now() - 12 * 3_600_000),
    });
    const weekJob = await createJob({
      title: 'Week Old Engineer',
      postedAt: new Date(Date.now() - 5 * DAY),
    });
    const oldJob = await createJob({
      title: 'Old Engineer',
      postedAt: new Date(Date.now() - 20 * DAY),
    });
    await createMatch(u.userId, todayJob.id, 90);
    await createMatch(u.userId, weekJob.id, 88);
    await createMatch(u.userId, oldJob.id, 86);

    const within3 = await api
      .get('/api/v1/matches?postedWithinDays=3')
      .set('Authorization', u.token)
      .expect(200);
    expect(within3.body.data.items.map((m: { jobId: string }) => m.jobId)).toEqual([todayJob.id]);

    const within7 = await api
      .get('/api/v1/matches?postedWithinDays=7')
      .set('Authorization', u.token)
      .expect(200);
    expect(within7.body.data.items.map((m: { jobId: string }) => m.jobId)).toEqual([
      todayJob.id,
      weekJob.id,
    ]);
  });

  it('hides old jobs no source lists any more from matches and jobs, but keeps saved ones', async () => {
    const u = await makeUser();
    const fresh = await createJob({ title: 'Current Engineer', postedAt: new Date(Date.now() - 2 * DAY) });
    const gone = await createJob({ title: 'Ancient Engineer', postedAt: new Date(Date.now() - 400 * DAY) });
    const stillListed = await createJob({ title: 'Evergreen Engineer', postedAt: new Date(Date.now() - 400 * DAY) });
    await db.job.update({ where: { id: stillListed.id }, data: { lastSeenAt: new Date(Date.now() - DAY) } });
    await db.job.update({ where: { id: gone.id }, data: { lastSeenAt: new Date(Date.now() - 30 * DAY) } });
    for (const [job, score] of [[fresh, 90], [gone, 89], [stillListed, 88]] as const)
      await createMatch(u.userId, job.id, score);

    const matches = await api.get('/api/v1/matches').set('Authorization', u.token).expect(200);
    expect(matches.body.data.items.map((m: { jobId: string }) => m.jobId)).toEqual([fresh.id, stillListed.id]);

    const jobs = await api.get('/api/v1/jobs?limit=50&sort=NEWEST').set('Authorization', u.token).expect(200);
    const titles = (jobs.body.data.items as { title: string }[]).map((j) => j.title);
    expect(titles).toContain('Current Engineer');
    expect(titles).toContain('Evergreen Engineer');
    expect(titles).not.toContain('Ancient Engineer');

    await api.post('/api/v1/jobs/' + gone.id + '/save').set('Authorization', u.token).expect(200);
    const saved = await api.get('/api/v1/jobs?savedOnly=true').set('Authorization', u.token).expect(200);
    expect((saved.body.data.items as { id: string }[]).map((j) => j.id)).toEqual([gone.id]);

    const all = await api
      .get('/api/v1/jobs?limit=50&sort=NEWEST&includeExpired=true')
      .set('Authorization', u.token)
      .expect(200);
    expect((all.body.data.items as { title: string }[]).map((j) => j.title)).toContain('Ancient Engineer');
  });

  it('ranks recent matches above older still-listed ones within the same score band', async () => {
    const u = await makeUser();
    const evergreen = await createJob({ title: 'Evergreen Fit', postedAt: new Date(Date.now() - 400 * DAY) });
    await db.job.update({ where: { id: evergreen.id }, data: { lastSeenAt: new Date() } });
    const recent = await createJob({ title: 'Recent Fit', postedAt: new Date(Date.now() - 2 * DAY) });
    const topOld = await createJob({ title: 'Top Old Fit', postedAt: new Date(Date.now() - 400 * DAY) });
    await db.job.update({ where: { id: topOld.id }, data: { lastSeenAt: new Date() } });
    await createMatch(u.userId, evergreen.id, 88);
    await createMatch(u.userId, recent.id, 82);
    await createMatch(u.userId, topOld.id, 95);
    for (const sort of ['RELEVANCE', 'SCORE_DESC']) {
      const res = await api.get('/api/v1/matches?sort=' + sort).set('Authorization', u.token).expect(200);
      // 95 is a band above, so it still leads; 88 and 82 share a band, so the recent one goes first.
      expect(res.body.data.items.map((m: { jobId: string }) => m.jobId)).toEqual([topOld.id, recent.id, evergreen.id]);
    }
    const newest = await api.get('/api/v1/matches?sort=NEWEST').set('Authorization', u.token).expect(200);
    expect(newest.body.data.items[0].jobId).toBe(recent.id);
  });

  it('enforces DB MatchRunLease across instances, takes expired leases, and releases on error', async () => {
    const u = await makeUser();
    await createJob({ title: 'Distributed Systems Engineer' });

    // 1. Active lease held by another instance returns 409 MATCH_BUSY
    await db.matchRunLease.create({
      data: {
        userId: u.userId,
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 10 * 60_000),
        instanceId: 'other-server-instance',
      },
    });
    const busyRes = await api
      .post('/api/v1/matches/score')
      .set('Authorization', u.token)
      .send({})
      .expect(409);
    expect(busyRes.body.error?.code ?? busyRes.body.code).toBe('MATCH_BUSY');

    // 2. Parallel runs against the DB lease: first succeeds while second gets 409 MATCH_BUSY
    await db.matchRunLease.deleteMany({ where: { userId: u.userId } });
    // Simulate first call holding DB lease while running score(), racing a second parallel score() call
    const realFindUnique = db.jobPreference.findUnique.bind(db.jobPreference);
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let hitFirst = false;
    const spy = vi.spyOn(db.jobPreference, 'findUnique').mockImplementation(async (args) => {
      if (!hitFirst) {
        hitFirst = true;
        await slowGate;
      }
      return realFindUnique(args);
    });
    const p1 = score(u.userId, {});
    await new Promise((r) => setTimeout(r, 80));
    await expect(score(u.userId, {})).rejects.toMatchObject({ statusCode: 409, code: 'MATCH_BUSY' });
    releaseSlow();
    await p1;
    spy.mockRestore();
    expect(await db.matchRunLease.count({ where: { userId: u.userId } })).toBe(0);

    // 3. Expired lease is atomically taken over by the new run and released when done
    await db.matchRunLease.create({
      data: {
        userId: u.userId,
        startedAt: new Date(Date.now() - 20 * 60_000),
        expiresAt: new Date(Date.now() - 5 * 60_000),
        instanceId: 'crashed-instance',
      },
    });
    await api.post('/api/v1/matches/score').set('Authorization', u.token).send({}).expect(200);
    expect(await db.matchRunLease.count({ where: { userId: u.userId } })).toBe(0);

    // 4. Error inside run() releases the lease in finally so the next attempt can run
    const u2 = await makeUser();
    const errSpy = vi.spyOn(db.jobMatch, 'findMany').mockRejectedValueOnce(new Error('db_boom'));
    await expect(score(u2.userId, {})).rejects.toThrow('db_boom');
    errSpy.mockRestore();
    expect(await db.matchRunLease.count({ where: { userId: u2.userId } })).toBe(0);
    await api.post('/api/v1/matches/score').set('Authorization', u2.token).send({}).expect(200);
  });
});
