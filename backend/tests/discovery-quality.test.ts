import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient, type Prisma } from '@prisma/client';
import request from 'supertest';
import { it, describe, expect, vi, beforeAll, afterAll } from 'vitest';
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
  sendSystemEmail.mockResolvedValue({ delivered: true, recipients: 1 });
}, 60000);
afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

import { env } from '../src/config/env.js';
import { ingest } from '../src/modules/job-sources/ingest.js';
import { cleanupStaleJobs } from '../src/modules/job-sources/sources.service.js';
import { backfillBatch } from '../src/modules/jobs/search.js';
import { SEARCH_VERSION } from '../src/modules/jobs/quality.js';
import { runDigests } from '../src/modules/notifications/digest.js';
import { remove as eraseAccount } from '../src/modules/profiles/profile.service.js';
import { JobListingSchema, AdminJobReportPageSchema } from '@jobpilot/shared';

const api = request(createApp());
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);
let seq = 0;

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
    data: { userId: created.id, familyId: family, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600_000) },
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
const sources = new Map<string, Awaited<ReturnType<typeof db.jobSource.create>>>();
async function source(type: 'GREENHOUSE' | 'LEVER' | 'ADZUNA_IN' | 'JOOBLE') {
  if (!sources.has(type))
    sources.set(
      type,
      await db.jobSource.create({ data: { type, name: type + ' src', baseUrl: 'https://example.org/' + type } }),
    );
  return db.jobSource.findUniqueOrThrow({ where: { id: sources.get(type)!.id } });
}
const listing = (o: Record<string, unknown> = {}) => ({
  externalId: 'q-' + ++seq,
  title: 'Backend Engineer',
  companyName: 'Quality Co',
  companySlug: null,
  location: 'Bengaluru, India',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  employmentType: null,
  experienceLevel: null,
  description: 'Build services.',
  skills: [] as string[],
  requirements: [] as string[],
  postedAt: new Date().toISOString(),
  jobUrl: 'https://example.org/j/' + seq,
  applyUrl: 'https://example.org/a/' + seq,
  sourcePlatform: 'GREENHOUSE' as const,
  atsIdentifier: null,
  ...o,
});
async function load(type: Parameters<typeof source>[0], items: ReturnType<typeof listing>[]) {
  const s = await source(type);
  // Aggregator listings are tagged with their own platform.
  return ingest(
    s,
    items.map((i) => ({ ...i, sourcePlatform: type as never })),
  );
}
const search = async (u: U, query: string) =>
  (await api.get('/api/v1/jobs?limit=50&' + query).set('Authorization', u.auth).expect(200)).body.data as {
    total: number;
    items: Record<string, any>[];
  };
const titles = async (u: U, query: string) => (await search(u, query)).items.map((i) => i.title as string);
const byTitle = (title: string) => db.job.findFirstOrThrow({ where: { title } });

describe('cross-source dedupe', () => {
  it('merges the same posting across sources, picks the ATS canonical and keeps different cities apart', async () => {
    const u = await user('dd');
    const when = new Date().toISOString();
    await load('ADZUNA_IN', [
      listing({ title: 'Quokka Platform Engineer', postedAt: when, jobUrl: 'https://agg.example/1', applyUrl: 'https://agg.example/apply/1' }),
      listing({ title: 'Quokka Platform Engineer', location: 'Pune, India', applyUrl: 'https://agg.example/apply/2', jobUrl: 'https://agg.example/2' }),
    ]);
    await load('GREENHOUSE', [
      listing({ title: 'Quokka Platform Engineer', location: 'Bangalore', postedAt: when, jobUrl: 'https://boards.example/9', applyUrl: 'https://boards.example/apply/9' }),
    ]);
    const rows = await db.job.findMany({ where: { title: 'Quokka Platform Engineer' }, orderBy: { createdAt: 'asc' } });
    expect(rows).toHaveLength(3);
    const canonical = rows.find((r) => r.sourcePlatform === 'GREENHOUSE')!;
    const dup = rows.find((r) => r.sourcePlatform === 'ADZUNA_IN' && r.location!.includes('Bengaluru'))!;
    const pune = rows.find((r) => r.location === 'Pune, India')!;
    expect(canonical.duplicateOfId).toBeNull();
    expect(dup.duplicateOfId).toBe(canonical.id);
    expect(pune.duplicateOfId).toBeNull();
    expect(dup.dedupeKey).toBe(canonical.dedupeKey);
    expect(pune.dedupeKey).not.toBe(canonical.dedupeKey);
    const listed = await search(u, 'q=Quokka');
    expect(listed.total).toBe(2);
    expect(listed.items.map((i) => i.id).sort()).toEqual([canonical.id, pune.id].sort());
    const detail = (await api.get('/api/v1/jobs/' + canonical.id).set('Authorization', u.auth).expect(200)).body.data;
    expect(JobListingSchema.parse(detail).alsoListedOn).toEqual([
      { sourcePlatform: 'ADZUNA_IN', jobUrl: 'https://agg.example/1' },
    ]);
    // The duplicate itself still opens and can be saved, and saves survive in the saved view.
    await api.get('/api/v1/jobs/' + dup.id).set('Authorization', u.auth).expect(200);
    await api.post('/api/v1/jobs/' + dup.id + '/save').set('Authorization', u.auth).expect(200);
    expect((await titles(u, 'savedOnly=true')).filter((t) => t === 'Quokka Platform Engineer')).toHaveLength(1);
    await db.application.create({ data: { userId: u.id, jobId: dup.id, applyUrl: dup.applyUrl } });
    expect(await db.application.count({ where: { userId: u.id, jobId: dup.id } })).toBe(1);
    expect(await db.savedJob.count({ where: { userId: u.id, jobId: dup.id } })).toBe(1);
  });

  it('does not merge postings more than 45 days apart', async () => {
    await load('GREENHOUSE', [
      listing({ title: 'Wombat Data Engineer', postedAt: ago(90 * DAY).toISOString() }),
    ]);
    await load('LEVER', [listing({ title: 'Wombat Data Engineer', postedAt: new Date().toISOString() })]);
    const rows = await db.job.findMany({ where: { title: 'Wombat Data Engineer' } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.duplicateOfId === null)).toBe(true);
  });

  it('promotes the next listing when the canonical expires', async () => {
    const u = await user('promo');
    const when = new Date().toISOString();
    await load('GREENHOUSE', [listing({ title: 'Numbat Cloud Engineer', postedAt: when })]);
    await load('JOOBLE', [listing({ title: 'Numbat Cloud Engineer', postedAt: when })]);
    const [first, second] = [
      await db.job.findFirstOrThrow({ where: { title: 'Numbat Cloud Engineer', sourcePlatform: 'GREENHOUSE' } }),
      await db.job.findFirstOrThrow({ where: { title: 'Numbat Cloud Engineer', sourcePlatform: 'JOOBLE' } }),
    ];
    expect((await db.job.findUniqueOrThrow({ where: { id: second.id } })).duplicateOfId).toBe(first.id);
    expect((await search(u, 'q=Numbat')).items.map((i) => i.id)).toEqual([first.id]);
    await db.job.update({ where: { id: first.id }, data: { isExpired: true, expiresAt: new Date() } });
    await cleanupStaleJobs();
    expect((await db.job.findUniqueOrThrow({ where: { id: second.id } })).duplicateOfId).toBeNull();
    expect((await search(u, 'q=Numbat')).items.map((i) => i.id)).toEqual([second.id]);
  });
});

describe('risk, salary, freshness and eligibility in the API', () => {
  it('hides HIGH risk by default, shows it with includeRisky and warns on MEDIUM', async () => {
    const u = await user('risk');
    await load('GREENHOUSE', [
      listing({ title: 'Gecko Scam Engineer', companyName: 'Fast Jobs', description: 'Pay a registration fee. Then WhatsApp 9876543210 to confirm.' }),
      listing({ title: 'Gecko Careful Engineer', companyName: 'Safe Co', description: 'Training fee applies to all joiners.' }),
      listing({ title: 'Gecko Clean Engineer', companyName: 'Clean Co' }),
    ]);
    expect((await titles(u, 'q=Gecko')).sort()).toEqual(['Gecko Careful Engineer', 'Gecko Clean Engineer']);
    expect((await titles(u, 'q=Gecko&includeRisky=true')).sort()).toEqual([
      'Gecko Careful Engineer',
      'Gecko Clean Engineer',
      'Gecko Scam Engineer',
    ]);
    const items = (await search(u, 'q=Gecko&includeRisky=true')).items;
    const get = (t: string) => items.find((i) => i.title === t)!;
    expect(get('Gecko Scam Engineer')).toMatchObject({ riskLevel: 'HIGH' });
    expect(get('Gecko Careful Engineer')).toMatchObject({ riskLevel: 'MEDIUM' });
    expect(get('Gecko Careful Engineer').riskReasons.length).toBeGreaterThan(0);
    expect(get('Gecko Clean Engineer')).toMatchObject({ riskLevel: 'LOW', riskReasons: [] });
    items.forEach((i) => JobListingSchema.parse(i));
  });

  it('normalizes salaries, sorts and filters on them and keeps the raw fields', async () => {
    const u = await user('pay');
    await load('GREENHOUSE', [
      listing({ title: 'Ibis Pay Engineer', companyName: 'Lakh Co', description: 'CTC: 12-18 LPA', skills: ['go'] }),
      listing({ title: 'Ibis Pay Engineer Two', companyName: 'Usd Co', salaryMin: 60000, salaryMax: 80000, salaryCurrency: 'USD' }),
      listing({ title: 'Ibis Pay Engineer Three', companyName: 'Inr Co', salaryMin: 1000000, salaryMax: 1500000, salaryCurrency: 'INR' }),
      listing({ title: 'Ibis Pay Engineer Four', companyName: 'Nopay Co' }),
    ]);
    const page = await search(u, 'q=Ibis&sort=SALARY_HIGH');
    expect(page.items.map((i) => i.title)).toEqual([
      'Ibis Pay Engineer Two', // USD 80k ≈ ₹67 LPA
      'Ibis Pay Engineer', // ₹18 LPA
      'Ibis Pay Engineer Three', // ₹15 LPA
      'Ibis Pay Engineer Four', // no pay
    ]);
    const lakh = page.items.find((i) => i.title === 'Ibis Pay Engineer')!;
    expect(lakh.salaryNormalized).toEqual({
      minInrYearly: 1_200_000,
      maxInrYearly: 1_800_000,
      approx: true,
      label: '₹12–18 LPA',
    });
    const usd = page.items.find((i) => i.title === 'Ibis Pay Engineer Two')!;
    expect(usd).toMatchObject({ salaryMin: 60000, salaryMax: 80000, salaryCurrency: 'USD' });
    expect(usd.salaryNormalized.maxInrYearly).toBe(80000 * env.SALARY_FX_USD);
    expect(page.items.at(-1)!.salaryNormalized).toBeNull();
    // Preference salary bounds compare against the normalized INR column across currencies.
    const pref = await db.jobPreference.upsert({
      where: { userId: u.id },
      create: { userId: u.id, salaryMin: 5_000_000, salaryCurrency: 'INR' },
      update: { salaryMin: 5_000_000, salaryCurrency: 'INR' },
    });
    expect(pref.salaryMin).toBe(5_000_000);
    expect(await titles(u, 'q=Ibis&useMyPreferences=true')).toEqual(['Ibis Pay Engineer Two']);
  });

  it('reports freshness, lastSeenAt on every ingest and posted-within filtering', async () => {
    const u = await user('fresh');
    const s = await source('GREENHOUSE');
    const item = (title: string, days: number) => listing({ title, companyName: 'Fresh Co ' + title, postedAt: ago(days * DAY).toISOString() });
    const oldListing = item('Heron Old Engineer', 20);
    await ingest(s, [item('Heron New Engineer', 1), oldListing, item('Heron Stale Engineer', 45)]);
    const byName = Object.fromEntries((await search(u, 'q=Heron')).items.map((i) => [i.title, i]));
    expect(byName['Heron New Engineer'].freshness).toBe('NEW');
    expect(byName['Heron Old Engineer'].freshness).toBeNull();
    // Posted 45 days ago but listed by its source today: still open, so not flagged as stale.
    expect(byName['Heron Stale Engineer'].freshness).toBeNull();
    expect(await titles(u, 'q=Heron&postedWithinDays=7')).toEqual(['Heron New Engineer']);
    expect((await titles(u, 'q=Heron&postedWithinDays=30')).sort()).toEqual(['Heron New Engineer', 'Heron Old Engineer']);
    const row = await byTitle('Heron Old Engineer');
    await db.$executeRaw`UPDATE "Job" SET "lastSeenAt"=${ago(9 * DAY)} WHERE id=${row.id}::uuid`;
    expect((await search(u, 'q=Heron')).items.find((i) => i.id === row.id)!.freshness).toBe('STALE');
    const fresh = await db.jobSource.findUniqueOrThrow({ where: { id: s.id } });
    await ingest(fresh, [oldListing]);
    const seen = await db.job.findUniqueOrThrow({ where: { id: row.id } });
    expect(Date.now() - seen.lastSeenAt!.getTime()).toBeLessThan(60_000);
  });

  it('filters by eligibility tags and warns about US/EU-only remote roles for India profiles', async () => {
    const india = await user('elig-in');
    const other = await user('elig-other');
    await db.userProfile.update({ where: { userId: india.id }, data: { location: 'Pune, India' } });
    await load('GREENHOUSE', [
      listing({ title: 'Kiwi Fresher Engineer', companyName: 'Kiwi A', description: 'Open to the 2026 batch. Freshers welcome.' }),
      listing({ title: 'Kiwi Remote Engineer', companyName: 'Kiwi B', location: 'Remote (US)', description: 'US only. We offer visa sponsorship.' }),
      listing({ title: 'Kiwi Intern', companyName: 'Kiwi C', employmentType: 'INTERNSHIP' }),
    ]);
    expect((await titles(india, 'q=Kiwi&eligibility=fresher')).sort()).toEqual(['Kiwi Fresher Engineer', 'Kiwi Intern']);
    expect(await titles(india, 'q=Kiwi&eligibility=batch:2026')).toEqual(['Kiwi Fresher Engineer']);
    expect((await titles(india, 'q=Kiwi&eligibility=internship,batch:2026')).sort()).toEqual(['Kiwi Fresher Engineer', 'Kiwi Intern']);
    expect(await titles(india, 'q=Kiwi&eligibility=remote-us-only&eligibility=visa-sponsorship')).toEqual(['Kiwi Remote Engineer']);
    await api.get('/api/v1/jobs?eligibility=nonsense').set('Authorization', india.auth).expect(400);
    const mine = (await search(india, 'q=Kiwi')).items.find((i) => i.title === 'Kiwi Remote Engineer')!;
    expect(mine.eligibility).toEqual(expect.arrayContaining(['remote-us-only', 'visa-sponsorship']));
    expect(mine.eligibilityNote).toMatch(/US residents/);
    const theirs = (await search(other, 'q=Kiwi')).items.find((i) => i.title === 'Kiwi Remote Engineer')!;
    expect(theirs.eligibilityNote).toBeNull();
  });
});

describe('re-indexing by searchVersion', () => {
  it('re-indexes rows indexed by an older version and rows that were never indexed', async () => {
    const u = await user('reindex');
    const s = await source('GREENHOUSE');
    const make = (n: number, extra: Partial<Prisma.JobUncheckedCreateInput>) =>
      db.job.create({
        data: {
          sourceId: s.id,
          sourcePlatform: 'GREENHOUSE',
          externalId: 'legacy-' + n + seq,
          fingerprint: 'legacy-' + n + seq + randomUUID(),
          title: 'Capybara Legacy Engineer ' + n,
          importedCompany: null,
          description: 'Pay a registration fee. Contact on WhatsApp 9876543210 only.',
          jobUrl: 'https://example.org/l/' + n,
          applyUrl: 'https://example.org/la/' + n,
          location: 'Remote',
          ...extra,
        },
      });
    // Indexed by the previous release: rank present, searchVersion missing.
    const old = await make(1, { searchRank: 4, searchIndia: false, searchBand: null, searchTags: [] });
    const never = await make(2, {});
    expect(old.searchVersion).toBeNull();
    expect(await backfillBatch()).toBeGreaterThanOrEqual(2);
    for (const id of [old.id, never.id]) {
      const row = await db.job.findUniqueOrThrow({ where: { id } });
      expect(row.searchVersion).toBe(SEARCH_VERSION);
      expect(row.riskLevel).toBe('HIGH');
    }
    await db.$executeRaw`UPDATE "Job" SET "searchVersion"=${SEARCH_VERSION - 1} WHERE id=${old.id}::uuid`;
    expect(await backfillBatch()).toBe(1);
    expect((await db.job.findUniqueOrThrow({ where: { id: old.id } })).searchVersion).toBe(SEARCH_VERSION);
    expect(await backfillBatch()).toBe(0);
    // Search also repairs never-indexed rows lazily and hides the risky rows by default.
    await db.$executeRaw`UPDATE "Job" SET "searchRank"=NULL,"searchVersion"=NULL WHERE id=${never.id}::uuid`;
    expect(await titles(u, 'q=Capybara')).toEqual([]);
    expect((await db.job.findUniqueOrThrow({ where: { id: never.id } })).searchVersion).toBe(SEARCH_VERSION);
    expect(await titles(u, 'q=Capybara&includeRisky=true')).toHaveLength(2);
  });

  it('keeps search available while a large catalog is still on the previous search version', async () => {
    const u = await user('reindex-bulk');
    const s = await source('GREENHOUSE');
    const tag = 'Okapi' + seq;
    await db.job.createMany({
      data: Array.from({ length: 205 }, (_, n) => ({
        sourceId: s.id,
        sourcePlatform: 'GREENHOUSE' as const,
        externalId: 'bulk-' + n + tag,
        fingerprint: 'bulk-' + n + tag + randomUUID(),
        title: tag + ' Backend Engineer ' + n,
        description: 'Build APIs.',
        jobUrl: 'https://example.org/b/' + n,
        applyUrl: 'https://example.org/ba/' + n,
        location: 'Remote',
        searchRank: 4,
        searchIndia: false,
        searchTags: [],
        searchVersion: SEARCH_VERSION - 1,
      })),
    });
    // Previously indexed rows stay searchable; no INDEX_PENDING during the version roll-out.
    expect((await titles(u, 'q=' + tag)).length).toBeGreaterThan(0);
    const stale = await db.job.count({ where: { title: { startsWith: tag }, searchVersion: SEARCH_VERSION - 1 } });
    expect(stale).toBe(205);
    // The deploy-time backfill (`jobs:index`) refreshes them.
    while ((await backfillBatch()) > 0);
    expect(await db.job.count({ where: { title: { startsWith: tag }, searchVersion: SEARCH_VERSION - 1 } })).toBe(0);
  });
});

describe('personalization', () => {
  const shaped = (title: string, skill: string, company: string, location = 'Bengaluru, India', postedDays = 1) =>
    listing({ title, companyName: company, skills: [skill], location, postedAt: ago(postedDays * DAY).toISOString() });
  it('learns from feedback, saves and applications, boosts similar jobs, and resets', async () => {
    const a = await user('prof-a');
    const b = await user('prof-b');
    await load('GREENHOUSE', [
      shaped('Backend Engineer Axolotl', 'rust', 'Axo One', 'Bengaluru, India', 3),
      shaped('Backend Engineer Axolotl', 'java', 'Axo Two', 'Bengaluru, India', 1),
      shaped('Backend Engineer Axolotl', 'rust', 'Axo Three', 'Pune, India', 2),
    ]);
    const rowFor = (company: string) =>
      db.job.findFirstOrThrow({ where: { title: 'Backend Engineer Axolotl', importedCompany: null, company: { name: company } } });
    const [rustOld, java, liked] = [await rowFor('Axo One'), await rowFor('Axo Two'), await rowFor('Axo Three')];
    const order = async (u: U) => (await search(u, 'q=Axolotl')).items.map((i) => i.id);
    expect(await order(a)).toEqual([java.id, liked.id, rustOld.id]);
    await api.put('/api/v1/jobs/' + liked.id + '/feedback').set('Authorization', a.auth).send({ kind: 'INTERESTED' }).expect(200);
    const profile = (await api.get('/api/v1/jobs/discovery-profile').set('Authorization', a.auth).expect(200)).body.data;
    expect(profile.liked.map((t: { tag: string }) => t.tag)).toEqual(expect.arrayContaining(['skill:rust', 'company:axo three']));
    // Similar job (rust) now outranks the newer java one; the cap keeps it below role-fit weight.
    expect((await order(a))[0]).toBe(liked.id);
    expect((await order(a)).indexOf(rustOld.id)).toBeLessThan((await order(a)).indexOf(java.id));
    expect(await order(b)).toEqual([java.id, liked.id, rustOld.id]);
    const why = (await search(a, 'q=Axolotl')).items.find((i) => i.id === rustOld.id)!.whyRecommended as string[];
    expect(why.length).toBeGreaterThan(0);
    expect(why.length).toBeLessThanOrEqual(3);
    expect(why).toContain('rust');
    expect((await search(b, 'q=Axolotl')).items.every((i) => i.whyRecommended === undefined)).toBe(true);
    // Saves and applications also teach; undoing a save reverses its weight.
    const before = (await db.discoveryProfile.findUniqueOrThrow({ where: { userId: a.id } })).likedTags as Record<string, number>;
    await api.post('/api/v1/jobs/' + java.id + '/save').set('Authorization', a.auth).expect(200);
    const saved = (await db.discoveryProfile.findUniqueOrThrow({ where: { userId: a.id } })).likedTags as Record<string, number>;
    expect(saved['skill:java']).toBe(1);
    await api.delete('/api/v1/jobs/' + java.id + '/save').set('Authorization', a.auth).expect(200);
    expect(((await db.discoveryProfile.findUniqueOrThrow({ where: { userId: a.id } })).likedTags as Record<string, number>)['skill:java']).toBeUndefined();
    expect(before['skill:rust']).toBe(2);
    // NOT_INTERESTED teaches dislikes and switching the verdict moves the weight.
    await api.put('/api/v1/jobs/' + java.id + '/feedback').set('Authorization', a.auth).send({ kind: 'NOT_INTERESTED' }).expect(200);
    let row = await db.discoveryProfile.findUniqueOrThrow({ where: { userId: a.id } });
    expect((row.dislikedTags as Record<string, number>)['skill:java']).toBe(2);
    await api.put('/api/v1/jobs/' + java.id + '/feedback').set('Authorization', a.auth).send({ kind: 'INTERESTED' }).expect(200);
    row = await db.discoveryProfile.findUniqueOrThrow({ where: { userId: a.id } });
    expect((row.dislikedTags as Record<string, number>)['skill:java']).toBeUndefined();
    expect((row.likedTags as Record<string, number>)['skill:java']).toBe(2);
    await api.delete('/api/v1/jobs/' + java.id + '/feedback').set('Authorization', a.auth).expect(200);
    expect(((await db.discoveryProfile.findUniqueOrThrow({ where: { userId: a.id } })).likedTags as Record<string, number>)['skill:java']).toBeUndefined();
    // Reset clears everything for this user only.
    await api.put('/api/v1/jobs/' + liked.id + '/feedback').set('Authorization', b.auth).send({ kind: 'INTERESTED' }).expect(200);
    expect((await api.delete('/api/v1/jobs/discovery-profile').set('Authorization', a.auth).expect(200)).body.data).toEqual({ reset: true });
    expect(await db.discoveryProfile.count({ where: { userId: a.id } })).toBe(0);
    expect(await db.discoveryProfile.count({ where: { userId: b.id } })).toBe(1);
    expect((await api.get('/api/v1/jobs/discovery-profile').set('Authorization', a.auth).expect(200)).body.data).toEqual({
      liked: [],
      disliked: [],
      updatedAt: null,
    });
    // Only the explicit INTERESTED verdict on `liked` remains (existing +2 boost); learned tags are gone.
    expect(await order(a)).toEqual([liked.id, java.id, rustOld.id]);
  });
});

describe('followed companies', () => {
  const key = (name: string) => encodeURIComponent(name.toLowerCase());
  it('follows, lists, unfollows, enforces plan limits and isolates users', async () => {
    const a = await user('watch-a');
    const b = await user('watch-b');
    const free = env.WATCHLIST_FREE;
    const paid = env.WATCHLIST_PAID;
    env.WATCHLIST_FREE = 2;
    env.WATCHLIST_PAID = 3;
    try {
      await api.post('/api/v1/jobs/companies/' + key('Alpha Labs') + '/watch').set('Authorization', a.auth).send({ displayName: 'Alpha Labs' }).expect(200);
      await api.post('/api/v1/jobs/companies/' + key('Alpha Labs') + '/watch').set('Authorization', a.auth).send({}).expect(200);
      await api.post('/api/v1/jobs/companies/' + key('Beta Works') + '/watch').set('Authorization', a.auth).expect(200);
      const full = await api.post('/api/v1/jobs/companies/' + key('Gamma Inc') + '/watch').set('Authorization', a.auth).expect(409);
      expect(full.body.error.code).toBe('WATCHLIST_LIMIT');
      const list = (await api.get('/api/v1/jobs/companies/watched').set('Authorization', a.auth).expect(200)).body.data;
      expect(list).toMatchObject({ used: 2, limit: 2 });
      expect(list.items.map((i: { companyKey: string }) => i.companyKey).sort()).toEqual(['alpha labs', 'beta works']);
      expect((await api.get('/api/v1/jobs/companies/watched').set('Authorization', b.auth).expect(200)).body.data.used).toBe(0);
      await api.delete('/api/v1/jobs/companies/' + key('Someone Else') + '/watch').set('Authorization', b.auth).expect(200);
      expect(await db.companyWatch.count({ where: { userId: a.id } })).toBe(2);
      // Paid plans get the larger limit.
      await db.subscription.create({ data: { userId: a.id, planCode: 'PRO', status: 'ACTIVE' } });
      await api.post('/api/v1/jobs/companies/' + key('Gamma Inc') + '/watch').set('Authorization', a.auth).expect(200);
      await api.post('/api/v1/jobs/companies/' + key('Delta Ltd') + '/watch').set('Authorization', a.auth).expect(409);
      expect((await api.get('/api/v1/jobs/companies/watched').set('Authorization', a.auth).expect(200)).body.data.limit).toBe(3);
      expect((await api.delete('/api/v1/jobs/companies/' + key('Gamma Inc') + '/watch').set('Authorization', a.auth).expect(200)).body.data).toEqual({ removed: true });
    } finally {
      env.WATCHLIST_FREE = free;
      env.WATCHLIST_PAID = paid;
    }
  });

  it('filters by followed companies and includes them in the digest in one pass', async () => {
    const a = await user('watch-d');
    const b = await user('watch-e');
    const company = await db.company.create({ data: { name: 'Follow Me Co', normalizedName: 'follow me co' } });
    await db.companyWatch.create({ data: { userId: a.id, companyKey: 'follow me co', displayName: 'Follow Me Co', createdAt: ago(2 * DAY) } });
    const s = await source('GREENHOUSE');
    const base = (n: number, o: Partial<Prisma.JobUncheckedCreateInput> = {}) => ({
      sourceId: s.id,
      sourcePlatform: 'GREENHOUSE' as const,
      externalId: 'watch-' + n + randomUUID(),
      fingerprint: 'watch-' + randomUUID(),
      description: 'Build things',
      jobUrl: 'https://example.org/w/' + n,
      applyUrl: 'https://example.org/wa/' + n,
      location: 'Pune, India',
      ...o,
    });
    await db.job.create({ data: base(1, { title: 'Tapir Followed Engineer', companyId: company.id, createdAt: ago(1 * DAY) }) });
    await db.job.create({ data: base(2, { title: 'Tapir Followed Old Engineer', companyId: company.id, createdAt: ago(5 * DAY) }) });
    await db.job.create({ data: base(3, { title: 'Tapir Other Engineer', importedCompany: 'Elsewhere' }) });
    expect((await titles(a, 'q=Tapir&watchedOnly=true')).sort()).toEqual(['Tapir Followed Engineer', 'Tapir Followed Old Engineer']);
    expect(await titles(b, 'q=Tapir&watchedOnly=true')).toEqual([]);
    expect(await titles(b, 'q=Tapir')).toHaveLength(3);
    sendSystemEmail.mockClear();
    const run = await runDigests();
    expect(run.emails).toBeGreaterThanOrEqual(1);
    const mail = sendSystemEmail.mock.calls.map((c) => c[0] as { to: string; text: string }).find((m) => m.to === a.email)!;
    expect(mail.text).toContain('New at companies you follow:');
    expect(mail.text).toContain('Tapir Followed Engineer');
    expect(mail.text).not.toContain('Old Engineer');
    expect(mail.text).not.toContain('Other Engineer');
    expect(sendSystemEmail.mock.calls.some((c) => (c[0] as { to: string }).to === b.email)).toBe(false);
    // Nothing new afterwards: no repeat email.
    sendSystemEmail.mockClear();
    await runDigests();
    expect(sendSystemEmail.mock.calls.some((c) => (c[0] as { to: string }).to === a.email)).toBe(false);
    expect((await db.companyWatch.findFirstOrThrow({ where: { userId: a.id } })).lastNotifiedAt).not.toBeNull();
  });
});

describe('job reports', () => {
  async function reported(title: string) {
    await load('GREENHOUSE', [listing({ title, companyName: title + ' Co' })]);
    return byTitle(title);
  }
  it('hides a job for its reporter immediately and only for them', async () => {
    const a = await user('rep-a');
    const b = await user('rep-b');
    const job = await reported('Lemur Report Engineer');
    expect(await titles(a, 'q=Lemur')).toHaveLength(1);
    const res = await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', a.auth).send({ reason: 'EXPIRED', note: 'Gone' }).expect(200);
    expect(res.body.data).toMatchObject({ reported: true, reason: 'EXPIRED' });
    expect(await titles(a, 'q=Lemur')).toEqual([]);
    expect(await titles(b, 'q=Lemur')).toHaveLength(1);
    // Reporting again updates the one row instead of adding another.
    await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', a.auth).send({ reason: 'DUPLICATE' }).expect(200);
    expect(await db.jobReport.count({ where: { userId: a.id, jobId: job.id } })).toBe(1);
    await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', a.auth).send({ reason: 'BOGUS' }).expect(400);
    await api.post('/api/v1/jobs/' + randomUUID() + '/report').set('Authorization', a.auth).send({ reason: 'SCAM' }).expect(404);
  });

  it('raises risk to HIGH after three distinct SCAM reporters', async () => {
    const users = [await user('scam-1'), await user('scam-2'), await user('scam-3'), await user('scam-4')];
    const job = await reported('Meerkat Scam Engineer');
    for (const [i, u] of users.slice(0, 2).entries()) {
      await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', u.auth).send({ reason: 'SCAM' }).expect(200);
      expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).riskLevel, 'after ' + (i + 1)).toBe('LOW');
    }
    // The same user reporting twice is still one reporter.
    await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', users[1]!.auth).send({ reason: 'SCAM' }).expect(200);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).riskLevel).toBe('LOW');
    await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', users[2]!.auth).send({ reason: 'SCAM' }).expect(200);
    const after = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ riskLevel: 'HIGH', riskEscalated: true });
    expect(after.riskReasons.join(' ')).toMatch(/Reported as a scam/);
    expect(await titles(users[3]!, 'q=Meerkat')).toEqual([]);
    expect(await titles(users[3]!, 'q=Meerkat&includeRisky=true')).toHaveLength(1);
    // Re-indexing keeps the escalation.
    await db.$executeRaw`UPDATE "Job" SET "searchVersion"=NULL WHERE id=${job.id}::uuid`;
    await backfillBatch();
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ riskLevel: 'HIGH' });
  });

  it('exposes the moderation queue to admins only', async () => {
    const admin = await user('rep-admin');
    const normal = await user('rep-normal');
    const reporter = await user('rep-reporter');
    const prev = [...env.ADMIN_EMAILS];
    env.ADMIN_EMAILS = [admin.email.toLowerCase()];
    try {
      const scam = await reported('Numbfish Scam Engineer');
      const gone = await reported('Numbfish Gone Engineer');
      const odd = await reported('Numbfish Odd Engineer');
      for (const [job, reason] of [[scam, 'SCAM'], [gone, 'EXPIRED'], [odd, 'WRONG_DETAILS']] as const)
        await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', reporter.auth).send({ reason }).expect(200);
      await api.get('/api/v1/admin/job-reports').set('Authorization', normal.auth).expect(403);
      await api.patch('/api/v1/admin/job-reports/' + randomUUID()).set('Authorization', normal.auth).send({ action: 'CONFIRM' }).expect(403);
      const page = AdminJobReportPageSchema.parse(
        (await api.get('/api/v1/admin/job-reports?status=OPEN&limit=50').set('Authorization', admin.auth).expect(200)).body.data,
      );
      const find = (title: string) => page.items.find((i) => i.jobTitle === title)!;
      expect(find('Numbfish Scam Engineer')).toMatchObject({ reason: 'SCAM', status: 'OPEN', reporterCount: 1 });
      await api.patch('/api/v1/admin/job-reports/' + find('Numbfish Scam Engineer').id).set('Authorization', admin.auth).send({ action: 'CONFIRM' }).expect(200);
      expect(await db.job.findUniqueOrThrow({ where: { id: scam.id } })).toMatchObject({ riskLevel: 'HIGH', riskEscalated: true });
      await api.patch('/api/v1/admin/job-reports/' + find('Numbfish Gone Engineer').id).set('Authorization', admin.auth).send({ action: 'CONFIRM' }).expect(200);
      expect((await db.job.findUniqueOrThrow({ where: { id: gone.id } })).isExpired).toBe(true);
      await api.patch('/api/v1/admin/job-reports/' + find('Numbfish Odd Engineer').id).set('Authorization', admin.auth).send({ action: 'DISMISS' }).expect(200);
      expect(await db.job.findUniqueOrThrow({ where: { id: odd.id } })).toMatchObject({ riskLevel: 'LOW', isExpired: false });
      expect((await db.jobReport.findFirstOrThrow({ where: { jobId: odd.id } })).status).toBe('DISMISSED');
      await api.patch('/api/v1/admin/job-reports/' + randomUUID()).set('Authorization', admin.auth).send({ action: 'DISMISS' }).expect(404);
      expect(await db.adminAuditEvent.count({ where: { targetType: 'JOB_REPORT', adminUserId: admin.id } })).toBe(3);
    } finally {
      env.ADMIN_EMAILS = prev;
    }
  });

  it("cannot report, follow-hide or read another user's private import", async () => {
    const a = await user('iso-a');
    const b = await user('iso-b');
    const s = await source('GREENHOUSE');
    const priv = await db.job.create({
      data: {
        sourceId: s.id,
        sourcePlatform: 'MANUAL_IMPORT',
        importedById: a.id,
        importedCompany: 'Private Co',
        externalId: 'priv-' + randomUUID(),
        fingerprint: 'priv-' + randomUUID(),
        title: 'Private Okapi Role',
        description: 'x',
        jobUrl: 'https://example.org/p',
        applyUrl: 'https://example.org/p',
      },
    });
    await api.post('/api/v1/jobs/' + priv.id + '/report').set('Authorization', b.auth).send({ reason: 'SCAM' }).expect(404);
    expect(await db.jobReport.count({ where: { jobId: priv.id } })).toBe(0);
    await api.get('/api/v1/jobs/' + priv.id).set('Authorization', b.auth).expect(404);
    // The owner can hide their own import, and it never reaches the admin queue.
    await api.post('/api/v1/jobs/' + priv.id + '/report').set('Authorization', a.auth).send({ reason: 'SCAM' }).expect(200);
    expect((await db.jobReport.findFirstOrThrow({ where: { jobId: priv.id } })).status).toBe('DISMISSED');
    expect(await db.job.findUniqueOrThrow({ where: { id: priv.id } })).toMatchObject({ riskEscalated: false });
  });
});

describe('account erasure', () => {
  it('removes reports, follows and the discovery profile of the erased user only', async () => {
    const gone = await user('erase-q');
    const keep = await user('erase-k');
    await load('GREENHOUSE', [listing({ title: 'Pangolin Erase Engineer', companyName: 'Erase Co' })]);
    const job = await byTitle('Pangolin Erase Engineer');
    for (const u of [gone, keep]) {
      await api.post('/api/v1/jobs/' + job.id + '/report').set('Authorization', u.auth).send({ reason: 'WRONG_DETAILS' }).expect(200);
      await api.post('/api/v1/jobs/companies/erase%20co/watch').set('Authorization', u.auth).expect(200);
      await api.put('/api/v1/jobs/' + job.id + '/feedback').set('Authorization', u.auth).send({ kind: 'INTERESTED' }).expect(200);
    }
    await eraseAccount(gone.id);
    for (const [u, expected] of [[gone, 0], [keep, 1]] as const) {
      expect(await db.jobReport.count({ where: { userId: u.id } })).toBe(expected);
      expect(await db.companyWatch.count({ where: { userId: u.id } })).toBe(expected);
      expect(await db.discoveryProfile.count({ where: { userId: u.id } })).toBe(expected);
    }
  });
});
