import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient, type Prisma } from '@prisma/client';
import request from 'supertest';
import { it, describe, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { createApp } from '../src/app.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
const sendSystemEmail = vi.hoisted(() => vi.fn());
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail,
}));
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

import { env } from '../src/config/env.js';
import { candidateIds } from '../src/modules/jobs/search.js';
import { runDigests } from '../src/modules/notifications/digest.js';
import { ingest } from '../src/modules/job-sources/ingest.js';
import { cleanupStaleJobs, runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';
import { backfillDeadlineBatch } from '../src/modules/jobs/search.js';

const api = request(createApp());
let seq = 0;
let sourceId: string;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const ahead = (ms: number) => new Date(Date.now() + ms);

async function user(label: string, data: Prisma.UserUpdateInput = {}) {
  const email = label + '-' + ++seq + '@example.org';
  const created = await db.user.create({
    data: {
      email,
      passwordHash: '!',
      fullName: 'Test User',
      emailVerified: true,
      profile: { create: { fullName: 'Test User' } },
      ...data,
    },
  });
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: created.id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token = jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
    subject: created.id,
    issuer: 'jobpilot',
    audience: 'access',
    jwtid: randomUUID(),
    expiresIn: 3600,
  });
  return { id: created.id, email, auth: 'Bearer ' + token };
}
type U = Awaited<ReturnType<typeof user>>;
async function job(o: Partial<Prisma.JobUncheckedCreateInput> = {}) {
  const n = ++seq;
  return db.job.create({
    data: {
      sourceId,
      sourcePlatform: 'GREENHOUSE',
      externalId: 'ext-' + n,
      fingerprint: 'fp-' + n,
      title: 'Software Engineer ' + n,
      description: 'Build things',
      location: 'Remote',
      jobUrl: 'https://example.org/job/' + n,
      applyUrl: 'https://example.org/apply/' + n,
      ...o,
    },
  });
}
const titles = async (u: U, query = '') =>
  (await api.get('/api/v1/jobs?limit=50' + query).set('Authorization', u.auth).expect(200)).body.data.items.map(
    (i: { title: string }) => i.title,
  ) as string[];

beforeEach(async () => {
  sendSystemEmail.mockReset();
  sendSystemEmail.mockResolvedValue({ delivered: true, recipients: 1 });
  await db.digestDelivery.deleteMany();
  await db.notification.deleteMany();
  await db.application.deleteMany();
  await db.savedJob.deleteMany();
  await db.jobMatch.deleteMany();
  await db.jobFeedback.deleteMany();
  await db.hiddenCompany.deleteMany();
  await db.savedSearch.deleteMany();
  await db.job.deleteMany();
  sourceId ??= (
    await db.jobSource.create({
      data: { type: 'GREENHOUSE', name: 'Retention', baseUrl: 'https://example.org/board' },
    })
  ).id;
});

describe('job feedback', () => {
  it('hides NOT_INTERESTED jobs from search and matching for that user only, and DELETE restores', async () => {
    const a = await user('fb-a');
    const b = await user('fb-b');
    const keep = await job({ title: 'Platform Engineer Keep' });
    const hide = await job({ title: 'Platform Engineer Hide' });
    await api
      .put('/api/v1/jobs/' + hide.id + '/feedback')
      .set('Authorization', a.auth)
      .send({ kind: 'NOT_INTERESTED', reason: 'Too junior' })
      .expect(200);
    expect(await titles(a)).toEqual(['Platform Engineer Keep']);
    expect(await titles(b)).toHaveLength(2);
    expect(await candidateIds(a.id, [])).toEqual([keep.id]);
    expect(await candidateIds(b.id, [])).toHaveLength(2);
    // Direct lookups still work and expose the user's own verdict only.
    const own = await api.get('/api/v1/jobs/' + hide.id).set('Authorization', a.auth).expect(200);
    expect(own.body.data.feedback).toBe('NOT_INTERESTED');
    const other = await api.get('/api/v1/jobs/' + hide.id).set('Authorization', b.auth).expect(200);
    expect(other.body.data.feedback).toBeUndefined();
    await api.delete('/api/v1/jobs/' + hide.id + '/feedback').set('Authorization', a.auth).expect(200);
    expect(await titles(a)).toHaveLength(2);
    expect(await candidateIds(a.id, [])).toHaveLength(2);
  });

  it('boosts INTERESTED jobs only for the user who gave the feedback', async () => {
    const a = await user('boost-a');
    const b = await user('boost-b');
    const older = await job({ title: 'Backend Engineer Older', postedAt: ago(10 * DAY) });
    await job({ title: 'Backend Engineer Newer', postedAt: ago(1 * DAY) });
    expect(await titles(a)).toEqual(['Backend Engineer Newer', 'Backend Engineer Older']);
    await api
      .put('/api/v1/jobs/' + older.id + '/feedback')
      .set('Authorization', a.auth)
      .send({ kind: 'INTERESTED' })
      .expect(200);
    expect(await titles(a)).toEqual(['Backend Engineer Older', 'Backend Engineer Newer']);
    expect(await titles(b)).toEqual(['Backend Engineer Newer', 'Backend Engineer Older']);
    // Switching the verdict replaces it rather than adding a second row.
    await api
      .put('/api/v1/jobs/' + older.id + '/feedback')
      .set('Authorization', a.auth)
      .send({ kind: 'NOT_INTERESTED' })
      .expect(200);
    expect(await db.jobFeedback.count({ where: { userId: a.id } })).toBe(1);
  });

  it('excludes every job of a hidden company, however the name is written', async () => {
    const a = await user('hide-a');
    const b = await user('hide-b');
    const company = await db.company.create({ data: { name: 'Acme Corp', normalizedName: 'acme corp' } });
    await job({ title: 'Data Engineer Cataloged', companyId: company.id });
    await job({ title: 'Data Engineer Imported', importedCompany: '  ACME   corp ' });
    await job({ title: 'Data Engineer Other', importedCompany: 'Globex' });
    const hidden = await api
      .post('/api/v1/jobs/hidden-companies')
      .set('Authorization', a.auth)
      .send({ company: '  acme   CORP ' })
      .expect(200);
    expect(hidden.body.data.company).toBe('acme   CORP');
    await api.post('/api/v1/jobs/hidden-companies').set('Authorization', a.auth).send({ company: 'Acme Corp' }).expect(200);
    expect(await db.hiddenCompany.count({ where: { userId: a.id } })).toBe(1);
    expect(await titles(a)).toEqual(['Data Engineer Other']);
    expect(await candidateIds(a.id, [])).toHaveLength(1);
    expect(await titles(b)).toHaveLength(3);
    const list = await api.get('/api/v1/jobs/hidden-companies').set('Authorization', a.auth).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(
      (await api.get('/api/v1/jobs/hidden-companies').set('Authorization', b.auth)).body.data,
    ).toEqual([]);
    await api.delete('/api/v1/jobs/hidden-companies').set('Authorization', a.auth).send({ company: 'acme corp' }).expect(200);
    expect(await titles(a)).toHaveLength(3);
  });

  it('refuses feedback for jobs outside the catalog and invalid bodies', async () => {
    const a = await user('scope-a');
    const b = await user('scope-b');
    const mine = await job({
      title: 'Imported Engineer',
      importedById: b.id,
      sourcePlatform: 'MANUAL_IMPORT',
    });
    await api
      .put('/api/v1/jobs/' + mine.id + '/feedback')
      .set('Authorization', a.auth)
      .send({ kind: 'INTERESTED' })
      .expect(404);
    await api
      .put('/api/v1/jobs/' + mine.id + '/feedback')
      .set('Authorization', b.auth)
      .send({ kind: 'INTERESTED' })
      .expect(200);
    const open = await job();
    await api.put('/api/v1/jobs/' + open.id + '/feedback').set('Authorization', a.auth).send({ kind: 'MAYBE' }).expect(400);
    await api.put('/api/v1/jobs/' + open.id + '/feedback').send({ kind: 'INTERESTED' }).expect(401);
  });
});

describe('saved searches', () => {
  it('supports CRUD, validates the query, strips pagination and isolates users', async () => {
    const a = await user('ss-a');
    const b = await user('ss-b');
    const created = await api
      .post('/api/v1/saved-searches')
      .set('Authorization', a.auth)
      .send({ name: ' Remote SQL ', query: { q: 'SQL', remoteOnly: true }, frequency: 'DAILY' })
      .expect(201);
    expect(created.body.data).toMatchObject({
      name: 'Remote SQL',
      frequency: 'DAILY',
      lastRunAt: null,
      query: { q: 'SQL', remoteOnly: true },
    });
    const id = created.body.data.id;
    for (const bad of [
      { name: '', query: {} },
      { name: 'x'.repeat(61), query: {} },
      { name: 'ok', query: { page: 2 } },
      { name: 'ok', query: { limit: 5 } },
      { name: 'ok', query: { unknown: 1 } },
      { name: 'ok', query: { sort: 'BOGUS' } },
      { name: 'ok', query: {}, frequency: 'HOURLY' },
    ])
      await api.post('/api/v1/saved-searches').set('Authorization', a.auth).send(bad).expect(400);
    const patched = await api
      .patch('/api/v1/saved-searches/' + id)
      .set('Authorization', a.auth)
      .send({ name: 'Renamed', frequency: 'WEEKLY' })
      .expect(200);
    expect(patched.body.data).toMatchObject({ name: 'Renamed', frequency: 'WEEKLY' });
    await api.patch('/api/v1/saved-searches/' + id).set('Authorization', a.auth).send({}).expect(400);
    await api.patch('/api/v1/saved-searches/' + id).set('Authorization', b.auth).send({ name: 'Hijack' }).expect(404);
    await api.delete('/api/v1/saved-searches/' + id).set('Authorization', b.auth).expect(404);
    expect((await api.get('/api/v1/saved-searches').set('Authorization', b.auth)).body.data).toEqual([]);
    expect((await api.get('/api/v1/saved-searches').set('Authorization', a.auth)).body.data).toHaveLength(1);
    await api.delete('/api/v1/saved-searches/' + id).set('Authorization', a.auth).expect(200);
    expect(await db.savedSearch.count({ where: { userId: a.id } })).toBe(0);
  });

  it('never lets concurrent creates exceed ten', async () => {
    const a = await user('ss-limit');
    const responses = await Promise.all(
      Array.from({ length: 13 }, (_, i) =>
        api
          .post('/api/v1/saved-searches')
          .set('Authorization', a.auth)
          .send({ name: 'Search ' + i, query: {} }),
      ),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(10);
    const rejected = responses.filter((r) => r.status === 409);
    expect(rejected).toHaveLength(3);
    expect(rejected[0]!.body.error.code).toBe('SAVED_SEARCH_LIMIT');
    expect(await db.savedSearch.count({ where: { userId: a.id } })).toBe(10);
  });
});

describe('notification preferences and unsubscribe', () => {
  it('reads and updates preferences with a lazily created private token', async () => {
    const a = await user('pref-a');
    const first = await api.get('/api/v1/notifications/preferences').set('Authorization', a.auth).expect(200);
    expect(first.body.data).toEqual({ digestEmail: true, followUpEmail: true, weeklyEmail: true });
    expect(first.body.data.unsubscribeToken).toBeUndefined();
    const row = await db.notificationPreference.findUniqueOrThrow({ where: { userId: a.id } });
    expect(row.unsubscribeToken).toMatch(/^[0-9a-f]{64}$/);
    await api.patch('/api/v1/notifications/preferences').set('Authorization', a.auth).send({ digestEmail: false }).expect(200);
    expect(
      (await api.get('/api/v1/notifications/preferences').set('Authorization', a.auth)).body.data,
    ).toEqual({ digestEmail: false, followUpEmail: true, weeklyEmail: true });
    await api.patch('/api/v1/notifications/preferences').set('Authorization', a.auth).send({}).expect(400);
    await api.patch('/api/v1/notifications/preferences').set('Authorization', a.auth).send({ other: true }).expect(400);
    await api.get('/api/v1/notifications/preferences').expect(401);
  });

  it('unsubscribes by token without a session and answers unknown tokens identically', async () => {
    const a = await user('unsub-a');
    await api.get('/api/v1/notifications/preferences').set('Authorization', a.auth);
    const { unsubscribeToken } = await db.notificationPreference.findUniqueOrThrow({ where: { userId: a.id } });
    const prefs = () => db.notificationPreference.findUniqueOrThrow({ where: { userId: a.id } });
    // GET (what mail scanners and link previews fetch) only shows a confirmation form.
    const view = await api.get('/api/v1/notifications/unsubscribe?t=' + unsubscribeToken).expect(200);
    expect(view.headers['content-type']).toMatch(/text\/html/);
    expect(view.text).toContain('method="post"');
    expect(view.text).toContain('value="' + unsubscribeToken + '"');
    await api.get('/api/v1/notifications/unsubscribe?token=' + unsubscribeToken).expect(200);
    const odd = await api.get('/api/v1/notifications/unsubscribe?t=%22%3E%3Cscript%3E').expect(200);
    expect(odd.text).not.toContain('<script>');
    expect(await prefs()).toMatchObject({ digestEmail: true, followUpEmail: true });
    // POST performs the change; unknown, malformed and missing tokens get the same answer.
    const bad = await api.post('/api/v1/notifications/unsubscribe').type('form').send({ t: 'f'.repeat(64) }).expect(200);
    const malformed = await api.post('/api/v1/notifications/unsubscribe').type('form').send({ t: 'nope' }).expect(200);
    const missing = await api.post('/api/v1/notifications/unsubscribe').expect(200);
    expect(await prefs()).toMatchObject({ digestEmail: true, followUpEmail: true });
    const good = await api.post('/api/v1/notifications/unsubscribe').type('form').send({ t: unsubscribeToken }).expect(200);
    expect(good.text).toBe(bad.text);
    expect(malformed.text).toBe(bad.text);
    expect(missing.text).toBe(bad.text);
    expect(await prefs()).toMatchObject({ digestEmail: false, followUpEmail: false });
    // The long `token` query form from the spec works for POST too.
    await db.notificationPreference.update({ where: { userId: a.id }, data: { digestEmail: true } });
    await api.post('/api/v1/notifications/unsubscribe?token=' + unsubscribeToken).expect(200);
    expect((await prefs()).digestEmail).toBe(false);
  });
});

describe('application deadlines', () => {
  const input = (o: Record<string, unknown>) => ({
    externalId: 'dl-' + ++seq,
    title: 'Deadline Engineer',
    companyName: 'Deadline Co',
    companySlug: null,
    location: 'Remote',
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    employmentType: null,
    experienceLevel: null,
    description: 'We are hiring.',
    skills: [],
    requirements: [],
    postedAt: null,
    jobUrl: 'https://example.org/dl/' + seq,
    applyUrl: 'https://example.org/dl/' + seq,
    sourcePlatform: 'GREENHOUSE' as const,
    atsIdentifier: null,
    ...o,
  });
  const ddmmyyyy = (d: Date) =>
    [d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCFullYear()]
      .map((n, i) => (i < 2 ? String(n).padStart(2, '0') : String(n)))
      .join('/');
  it('stores source and parsed deadlines at ingest and exposes them', async () => {
    const a = await user('dl-a');
    const src = await db.jobSource.create({
      data: { type: 'GREENHOUSE', name: 'Deadlines', baseUrl: 'https://example.org/dl-board' },
    });
    const explicit = ahead(20 * DAY).toISOString();
    const parsedDay = ahead(10 * DAY);
    await ingest(src, [
      input({ title: 'Parsed Engineer', description: 'Last date to apply: ' + ddmmyyyy(parsedDay) }),
      input({ title: 'Source Engineer', applicationDeadline: explicit }),
      input({ title: 'Plain Engineer' }),
    ]);
    const rows = await db.job.findMany({ where: { sourceId: src.id } });
    const by = (t: string) => rows.find((r) => r.title === t)!;
    expect(by('Parsed Engineer')).toMatchObject({ deadlineSource: 'PARSED' });
    expect(by('Parsed Engineer').applicationDeadline!.toISOString().slice(0, 10)).toBe(
      parsedDay.toISOString().slice(0, 10),
    );
    expect(by('Source Engineer')).toMatchObject({ deadlineSource: 'SOURCE' });
    expect(by('Source Engineer').applicationDeadline!.toISOString()).toBe(explicit);
    expect(by('Plain Engineer')).toMatchObject({ applicationDeadline: null, deadlineSource: null });
    // A later sync that no longer mentions the date keeps the stored deadline.
    const fresh = await db.jobSource.findUniqueOrThrow({ where: { id: src.id } });
    await ingest(fresh, [
      input({ externalId: by('Parsed Engineer').externalId, title: 'Parsed Engineer', description: 'Updated text', jobUrl: by('Parsed Engineer').jobUrl, applyUrl: by('Parsed Engineer').applyUrl }),
    ], { allowExpiration: false });
    expect((await db.job.findUniqueOrThrow({ where: { id: by('Parsed Engineer').id } })).applicationDeadline).toEqual(
      by('Parsed Engineer').applicationDeadline,
    );
    const items = (await api.get('/api/v1/jobs?limit=50').set('Authorization', a.auth)).body.data.items;
    expect(items.find((i: { title: string }) => i.title === 'Parsed Engineer')).toMatchObject({
      deadlineSource: 'PARSED',
      applicationDeadline: by('Parsed Engineer').applicationDeadline!.toISOString(),
    });
  });

  it('backfills old rows and cleanup expires jobs whose deadline passed', async () => {
    const old = await job({ title: 'Old Row', description: 'Apply by ' + ddmmyyyy(ahead(15 * DAY)) });
    const none = await job({ title: 'No Cue', description: 'Posted ' + ddmmyyyy(ahead(15 * DAY)) });
    const first = await backfillDeadlineBatch(null);
    expect(first.count).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ deadlineSource: 'PARSED' });
    expect((await db.job.findUniqueOrThrow({ where: { id: none.id } })).applicationDeadline).toBeNull();
    const closed = await job({ title: 'Closed', applicationDeadline: ago(DAY), deadlineSource: 'SOURCE' });
    const open = await job({ title: 'Open', applicationDeadline: ahead(DAY), deadlineSource: 'SOURCE' });
    const result = await cleanupStaleJobs();
    expect(result.expiredCount).toBeGreaterThanOrEqual(1);
    expect((await db.job.findUniqueOrThrow({ where: { id: closed.id } })).isExpired).toBe(true);
    expect((await db.job.findUniqueOrThrow({ where: { id: open.id } })).isExpired).toBe(false);
  });
});

describe('digest', () => {
  async function searcher(label: string, query: object = { q: 'Platform' }, frequency = 'DAILY') {
    const u = await user(label);
    const res = await api
      .post('/api/v1/saved-searches')
      .set('Authorization', u.auth)
      .send({ name: 'Platform roles', query, frequency })
      .expect(201);
    await db.savedSearch.update({ where: { id: res.body.data.id }, data: { createdAt: ago(3 * DAY) } });
    return { ...u, searchId: res.body.data.id as string };
  }
  const bodies = () => sendSystemEmail.mock.calls.map((c) => c[0] as { to: string; subject: string; text: string });

  it('emails only jobs first seen since the last notification and never resends', async () => {
    const u = await searcher('dg-new');
    await job({ title: 'Platform Engineer Old', createdAt: ago(5 * DAY) });
    // Use a single clock for the fixture and the inclusive digest cutoff.
    const cutoff = new Date();
    await job({ title: 'Platform Engineer Fresh', createdAt: new Date(+cutoff - 1000) });
    const run = await runDigests({ now: cutoff });
    expect(run).toEqual({ users: 1, emails: 1, notifications: 1, skipped: 0, failed: 0 });
    const [mail] = bodies();
    expect(mail!.to).toBe(u.email);
    expect(mail!.text).toContain('Platform Engineer Fresh');
    expect(mail!.text).not.toContain('Platform Engineer Old');
    expect(mail!.text).toMatch(/notifications\/unsubscribe\?t=[0-9a-f]{64}/);
    const row = await db.savedSearch.findUniqueOrThrow({ where: { id: u.searchId } });
    expect(row.lastRunAt).not.toBeNull();
    expect(row.lastNotifiedAt).not.toBeNull();
    expect(await db.notification.count({ where: { userId: u.id } })).toBe(1);
    expect(await db.digestDelivery.count({ where: { userId: u.id } })).toBe(1);
    // Not due again yet, and a forced re-check has nothing new: no second email either way.
    expect((await runDigests()).emails).toBe(0);
    await db.savedSearch.update({ where: { id: u.searchId }, data: { lastRunAt: ago(2 * DAY) } });
    expect(await runDigests()).toMatchObject({ emails: 0, skipped: 1 });
    expect(sendSystemEmail).toHaveBeenCalledTimes(1);
    // A job that arrives later is announced alone.
    await job({ title: 'Platform Engineer Later', createdAt: new Date(+cutoff + 1000) });
    await db.savedSearch.update({ where: { id: u.searchId }, data: { lastRunAt: ago(2 * DAY) } });
    expect(await runDigests({ now: new Date(+cutoff + 2000) })).toMatchObject({ emails: 1 });
    expect(bodies()[1]!.text).toContain('Later');
    expect(bodies()[1]!.text).not.toContain('Fresh');
  });

  it('combines several searches, deadline reminders and follow-ups into one email per user', async () => {
    const u = await searcher('dg-combo');
    const second = await api
      .post('/api/v1/saved-searches')
      .set('Authorization', u.auth)
      .send({ name: 'Data roles', query: { q: 'Data' }, frequency: 'DAILY' })
      .expect(201);
    await db.savedSearch.update({ where: { id: second.body.data.id }, data: { createdAt: ago(3 * DAY) } });
    await job({ title: 'Platform Engineer Combo' });
    await job({ title: 'Data Engineer Combo' });
    const closing = await job({ title: 'Closing Soon Engineer', createdAt: ago(9 * DAY), applicationDeadline: ahead(20 * 3_600_000), deadlineSource: 'SOURCE' });
    await db.savedJob.create({ data: { userId: u.id, jobId: closing.id } });
    const applied = await job({ title: 'Followed Up Engineer', createdAt: ago(9 * DAY) });
    const app = await db.application.create({
      data: { userId: u.id, jobId: applied.id, applyUrl: applied.applyUrl, nextFollowUpAt: ago(3_600_000) },
    });
    const run = await runDigests();
    expect(run).toMatchObject({ users: 1, emails: 1, failed: 0 });
    expect(sendSystemEmail).toHaveBeenCalledTimes(1);
    const text = bodies()[0]!.text;
    for (const t of ['Platform Engineer Combo', 'Data Engineer Combo', 'Closing Soon Engineer', 'Followed Up Engineer'])
      expect(text).toContain(t);
    // One digest summary plus one notification per follow-up.
    expect((await db.notification.findMany({ where: { userId: u.id } })).map((n) => n.title).sort()).toEqual([
      'Follow-up due',
      'Your job digest',
    ]);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).followUpNotifiedAt).not.toBeNull();
    expect((await db.savedJob.findFirstOrThrow({ where: { userId: u.id } })).deadlineRemindedAt).not.toBeNull();
    // Each reminder fires exactly once.
    await db.savedSearch.updateMany({ where: { userId: u.id }, data: { lastRunAt: ago(2 * DAY) } });
    expect(await runDigests()).toMatchObject({ emails: 0, notifications: 0 });
    expect(await db.notification.count({ where: { userId: u.id } })).toBe(2);
  });

  it('respects opt-out for email but still creates the in-app summary', async () => {
    const u = await searcher('dg-optout');
    await db.notificationPreference.create({ data: { userId: u.id, digestEmail: false, unsubscribeToken: 'a'.repeat(64) } });
    await job({ title: 'Platform Engineer Optout', createdAt: ago(60_000) });
    expect(await runDigests()).toEqual({ users: 1, emails: 0, notifications: 1, skipped: 0, failed: 0 });
    expect(sendSystemEmail).not.toHaveBeenCalled();
    expect((await db.savedSearch.findUniqueOrThrow({ where: { id: u.searchId } })).lastNotifiedAt).not.toBeNull();
    expect(await db.digestDelivery.count()).toBe(0);
  });

  it('sends a follow-up reminder email on its own and honors followUpEmail=false', async () => {
    const on = await user('fu-on');
    const off = await user('fu-off');
    await db.notificationPreference.create({ data: { userId: off.id, followUpEmail: false, unsubscribeToken: 'b'.repeat(64) } });
    for (const u of [on, off]) {
      const j = await job({ title: 'Reminder Engineer ' + u.id.slice(0, 4) });
      await db.application.create({ data: { userId: u.id, jobId: j.id, applyUrl: j.applyUrl, nextFollowUpAt: ago(60_000) } });
    }
    const run = await runDigests();
    expect(run).toMatchObject({ users: 2, emails: 1, notifications: 2 });
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0]!.to).toBe(on.email);
    expect(await db.digestDelivery.count()).toBe(1);
    expect((await runDigests()).users).toBe(0);
  });

  it('skips unverified, deleted and suspended users without touching their state', async () => {
    const make = async (label: string, data: Prisma.UserUpdateInput) => {
      const u = await searcher(label);
      await db.user.update({ where: { id: u.id }, data });
      return u;
    };
    const skipped = [
      await make('dg-unverified', { emailVerified: false }),
      await make('dg-deleted', { deletedAt: new Date() }),
      await make('dg-suspended', { accountStatus: 'SUSPENDED' }),
    ];
    await job({ title: 'Platform Engineer Skipped' });
    expect(await runDigests()).toEqual({ users: 0, emails: 0, notifications: 0, skipped: 0, failed: 0 });
    for (const u of skipped) {
      expect((await db.savedSearch.findUniqueOrThrow({ where: { id: u.searchId } })).lastRunAt).toBeNull();
      expect(await db.notification.count({ where: { userId: u.id } })).toBe(0);
    }
    expect(sendSystemEmail).not.toHaveBeenCalled();
  });

  it('respects the per-run and per-day email caps and resumes next run', async () => {
    const users = [await searcher('cap-1'), await searcher('cap-2'), await searcher('cap-3')];
    await job({ title: 'Platform Engineer Cap', createdAt: ago(60_000) });
    const perRun = env.DIGEST_MAX_EMAILS_PER_RUN;
    const perDay = env.DIGEST_MAX_EMAILS_PER_DAY;
    try {
      env.DIGEST_MAX_EMAILS_PER_RUN = 2;
      expect(await runDigests()).toMatchObject({ emails: 2, users: 2 });
      const waiting = await db.savedSearch.findMany({ where: { lastRunAt: null } });
      expect(waiting).toHaveLength(1);
      env.DIGEST_MAX_EMAILS_PER_DAY = 3;
      env.DIGEST_MAX_EMAILS_PER_RUN = 50;
      // The day budget has one slot left (two already sent today).
      expect(await runDigests()).toMatchObject({ emails: 1 });
      expect(await db.savedSearch.count({ where: { lastRunAt: null } })).toBe(0);
      expect(await db.digestDelivery.count()).toBe(3);
      // Budget exhausted: new work waits.
      await job({ title: 'Platform Engineer Cap Two' });
      await db.savedSearch.updateMany({ data: { lastRunAt: ago(2 * DAY) } });
      expect(await runDigests()).toMatchObject({ emails: 0, users: 0 });
      expect(sendSystemEmail).toHaveBeenCalledTimes(3);
      expect(new Set(bodies().map((m) => m.to))).toEqual(new Set(users.map((u) => u.email)));
    } finally {
      env.DIGEST_MAX_EMAILS_PER_RUN = perRun;
      env.DIGEST_MAX_EMAILS_PER_DAY = perDay;
    }
  });

  it('takes from a shared allowance and stops when it is used up', async () => {
    for (const label of ['share-1', 'share-2', 'share-3']) await searcher(label);
    await job({ title: 'Platform Engineer Share', createdAt: ago(60_000) });
    const allowance = { remaining: 2 };
    expect(await runDigests({ allowance })).toMatchObject({ emails: 2 });
    expect(allowance.remaining).toBe(0);
    expect(await runDigests({ allowance })).toMatchObject({ emails: 0, users: 0 });
    // A call without one still gets the full per-run cap.
    expect(await runDigests()).toMatchObject({ emails: 1 });
  });

  it('reaches every pending user exactly once without sending a growing exclusion list', async () => {
    const total = 130;
    const ids = Array.from({ length: total }, () => randomUUID());
    await db.user.createMany({
      data: ids.map((id, n) => ({
        id,
        email: 'many-' + n + '-' + id + '@example.org',
        passwordHash: '!',
        fullName: 'Many',
        emailVerified: true,
      })),
    });
    const followed = await job({ title: 'Shared Follow Engineer' });
    await db.application.createMany({
      data: ids.map((userId) => ({
        userId,
        jobId: followed.id,
        applyUrl: followed.applyUrl,
        nextFollowUpAt: ago(60_000),
      })),
    });
    const perRun = env.DIGEST_MAX_EMAILS_PER_RUN;
    const perDay = env.DIGEST_MAX_EMAILS_PER_DAY;
    const lists = vi.spyOn(db.application, 'findMany');
    try {
      env.DIGEST_MAX_EMAILS_PER_RUN = env.DIGEST_MAX_EMAILS_PER_DAY = 1000;
      expect(await runDigests()).toMatchObject({ users: total, emails: total, failed: 0 });
      expect(new Set(bodies().map((m) => m.to)).size).toBe(total);
      expect(JSON.stringify(lists.mock.calls)).not.toContain('notIn');
    } finally {
      lists.mockRestore();
      env.DIGEST_MAX_EMAILS_PER_RUN = perRun;
      env.DIGEST_MAX_EMAILS_PER_DAY = perDay;
      await db.user.deleteMany({ where: { id: { in: ids } } });
    }
  }, 60000);

  it('does not advance on email failure and retries on the next run', async () => {
    const u = await searcher('dg-fail');
    const followed = await job({ title: 'Fail Follow Engineer', createdAt: ago(5 * DAY) });
    const app = await db.application.create({
      data: { userId: u.id, jobId: followed.id, applyUrl: followed.applyUrl, nextFollowUpAt: ago(60_000) },
    });
    await job({ title: 'Platform Engineer Retry' });
    sendSystemEmail.mockResolvedValueOnce({ delivered: false, recipients: 0 });
    expect(await runDigests()).toMatchObject({ users: 0, failed: 1, emails: 0 });
    expect(await db.savedSearch.findUniqueOrThrow({ where: { id: u.searchId } })).toMatchObject({
      lastRunAt: null,
      lastNotifiedAt: null,
    });
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).followUpNotifiedAt).toBeNull();
    expect(await db.notification.count({ where: { userId: u.id } })).toBe(0);
    sendSystemEmail.mockRejectedValueOnce(new Error('smtp down'));
    expect(await runDigests()).toMatchObject({ failed: 1 });
    expect(await db.notification.count({ where: { userId: u.id } })).toBe(0);
    expect(await runDigests()).toMatchObject({ users: 1, emails: 1, failed: 0 });
    expect(bodies().at(-1)!.text).toContain('Platform Engineer Retry');
    expect(await db.notification.count({ where: { userId: u.id } })).toBe(2);
  });

  it('stops cleanly when the maintenance deadline has passed and reports digests in the cycle summary', async () => {
    const u = await searcher('dg-deadline');
    await job({ title: 'Platform Engineer Deadline' });
    expect(await runDigests({ deadline: Date.now() - 1 })).toEqual({ users: 0, emails: 0, notifications: 0, skipped: 0, failed: 0 });
    expect((await db.savedSearch.findUniqueOrThrow({ where: { id: u.searchId } })).lastRunAt).toBeNull();
    const cycle = await runMaintenanceCycle({ trigger: 'test', deadlineMs: 60_000 });
    expect(cycle.result?.digests).toMatchObject({ users: 1, emails: 1, failed: 0 });
    expect((await db.maintenanceRun.findFirstOrThrow({ orderBy: { startedAt: 'desc' } })).summary).toMatchObject({
      digests: { users: 1 },
    });
  });

  it('excludes feedback-hidden jobs and hidden companies from digests', async () => {
    const u = await searcher('dg-hidden');
    const hide = await job({ title: 'Platform Engineer Hidden' });
    await job({ title: 'Platform Engineer Muted', importedCompany: 'Muted Co' });
    await job({ title: 'Platform Engineer Shown' });
    await db.jobFeedback.create({ data: { userId: u.id, jobId: hide.id, kind: 'NOT_INTERESTED' } });
    await db.hiddenCompany.create({ data: { userId: u.id, companyKey: 'muted co', label: 'Muted Co' } });
    await runDigests();
    const text = bodies()[0]!.text;
    expect(text).toContain('Platform Engineer Shown');
    expect(text).not.toContain('Hidden');
    expect(text).not.toContain('Muted');
  });
});

describe('application tracker', () => {
  async function application(u: U, o: Partial<Prisma.ApplicationUncheckedCreateInput> = {}) {
    const j = await job({ title: 'Tracked Engineer ' + seq, importedCompany: 'Track, Inc' });
    return db.application.create({
      data: { userId: u.id, jobId: j.id, applyUrl: j.applyUrl, status: 'SAVED', ...o },
    });
  }
  it('updates tracking fields owner-only with validation and re-arms reminders', async () => {
    const a = await user('tr-a');
    const b = await user('tr-b');
    const app = await application(a);
    const url = '/api/v1/applications/' + app.id + '/tracking';
    await api.patch(url).set('Authorization', b.auth).send({ notes: 'x' }).expect(404);
    for (const bad of [{}, { notes: 'x'.repeat(5001) }, { interviewAt: 'tomorrow' }, { status: 'OFFER' }, { nextFollowUpAt: 5 }])
      await api.patch(url).set('Authorization', a.auth).send(bad).expect(400);
    const follow = ahead(DAY).toISOString();
    const ok = await api
      .patch(url)
      .set('Authorization', a.auth)
      .send({ notes: ' Spoke with recruiter ', nextFollowUpAt: follow, interviewAt: ahead(2 * DAY).toISOString() })
      .expect(200);
    expect(ok.body.data).toMatchObject({ notes: 'Spoke with recruiter', nextFollowUpAt: follow });
    await db.application.update({ where: { id: app.id }, data: { followUpNotifiedAt: new Date() } });
    // Same date keeps the reminder state; a new date re-arms it.
    await api.patch(url).set('Authorization', a.auth).send({ nextFollowUpAt: follow }).expect(200);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).followUpNotifiedAt).not.toBeNull();
    await api.patch(url).set('Authorization', a.auth).send({ nextFollowUpAt: ahead(3 * DAY).toISOString() }).expect(200);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).followUpNotifiedAt).toBeNull();
    const cleared = await api.patch(url).set('Authorization', a.auth).send({ notes: null, interviewAt: null }).expect(200);
    expect(cleared.body.data).toMatchObject({ notes: null, interviewAt: null });
    const detail = await api.get('/api/v1/applications/' + app.id).set('Authorization', a.auth).expect(200);
    expect(detail.body.data).toHaveProperty('stageUpdatedAt', null);
  });

  it('stamps stageUpdatedAt only when the status really changes', async () => {
    const a = await user('tr-stage');
    const app = await application(a);
    const status = (s: string) =>
      api.patch('/api/v1/applications/' + app.id + '/status').set('Authorization', a.auth).send({ status: s });
    const first = await status('SUBMITTED').expect(200);
    expect(first.body.data.stageUpdatedAt).toEqual(expect.any(String));
    const stamp = (await db.application.findUniqueOrThrow({ where: { id: app.id } })).stageUpdatedAt!;
    await new Promise((r) => setTimeout(r, 15));
    await status('SUBMITTED').expect(200);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).stageUpdatedAt).toEqual(stamp);
    await status('INTERVIEW').expect(200);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).stageUpdatedAt!.getTime()).toBeGreaterThan(+stamp);
  });

  it('serves owner-only RFC 5545 calendars', async () => {
    const a = await user('ics-a');
    const b = await user('ics-b');
    const start = ahead(5 * DAY);
    start.setUTCMilliseconds(0);
    const near = await application(a, { interviewAt: start });
    await application(a, { interviewAt: ahead(200 * DAY) });
    await application(a, { interviewAt: ago(2 * DAY) });
    await application(a);
    await application(b, { interviewAt: ahead(DAY) });
    const one = await api.get('/api/v1/applications/' + near.id + '/calendar.ics').set('Authorization', a.auth).expect(200);
    expect(one.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(one.headers['content-disposition']).toMatch(/^attachment; filename=/);
    expect(one.headers['cache-control']).toBe('no-store');
    const text = one.text;
    expect(text.split('\r\n').at(-1)).toBe('');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(text).toContain('UID:' + near.id + '@ai-jobpilot\r\n');
    expect(text).toContain('DTSTART:' + start.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '') + '\r\n');
    expect(text).toMatch(/SUMMARY:Interview: Tracked Engineer \d+ at Track\\, Inc\r\n/);
    for (const line of text.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    await api.get('/api/v1/applications/' + near.id + '/calendar.ics').set('Authorization', b.auth).expect(404);
    const all = await api.get('/api/v1/applications/calendar.ics').set('Authorization', a.auth).expect(200);
    expect(all.text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    const mine = await api.get('/api/v1/applications/calendar.ics').set('Authorization', b.auth).expect(200);
    expect(mine.text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(mine.text).not.toContain(near.id);
    const none = (await db.application.findFirstOrThrow({ where: { userId: a.id, interviewAt: null } })).id;
    await api.get('/api/v1/applications/' + none + '/calendar.ics').set('Authorization', a.auth).expect(404);
    await api.get('/api/v1/applications/calendar.ics').expect(401);
  });
});

describe('onboarding', () => {
  it('derives progress from existing data', async () => {
    const a = await user('ob-a');
    const b = await user('ob-b');
    const get = async (u: U) => (await api.get('/api/v1/onboarding').set('Authorization', u.auth).expect(200)).body.data;
    const done = (d: { steps: { key: string; done: boolean }[] }) => d.steps.filter((s) => s.done).map((s) => s.key);
    const start = await get(a);
    expect(start).toMatchObject({ completed: 0, total: 5 });
    expect(start.steps.map((s: { key: string }) => s.key)).toEqual(['profile', 'resume', 'preferences', 'firstMatch', 'savedSearch']);
    await db.userProfile.update({ where: { userId: a.id }, data: { location: 'Pune' } });
    expect(done(await get(a))).toEqual(['profile']);
    await db.resume.create({ data: { userId: a.id, title: 'CV' } });
    await db.jobPreference.create({ data: { userId: a.id, jobTitles: [] } });
    expect(done(await get(a))).toEqual(['profile', 'resume']);
    await db.jobPreference.update({ where: { userId: a.id }, data: { jobTitles: ['Engineer'] } });
    const j = await job();
    await db.jobMatch.create({
      data: { userId: a.id, jobId: j.id, score: 80, skillMatchPct: 50, experienceMatch: true, locationMatch: true, salaryMatch: true, explanation: 'x', recommendation: 'GOOD' },
    });
    await api.post('/api/v1/saved-searches').set('Authorization', a.auth).send({ name: 'S', query: {} }).expect(201);
    expect(await get(a)).toMatchObject({ completed: 5, total: 5 });
    // Another account's data never counts.
    expect(await get(b)).toMatchObject({ completed: 0 });
    await api.get('/api/v1/onboarding').expect(401);
  });
});
