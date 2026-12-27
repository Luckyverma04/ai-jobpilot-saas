import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let pg: PGlite;
let server: PGLiteSocketServer;
let db: PrismaClient;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

const requests: { url: string; body?: string }[] = [];
const replies: ((url: string, body?: string) => unknown)[] = [];
vi.mock('../src/modules/job-sources/http.js', async (original) => ({
  ...(await original<typeof import('../src/modules/job-sources/http.js')>()),
  readJson: vi.fn(async (url: string, _signal: unknown, _budget: unknown, opts?: { body?: string }) => {
    requests.push({ url, body: opts?.body });
    return (replies.shift() ?? (() => ({ results: [], jobs: [], data: [] })))(url, opts?.body);
  }),
}));

import { JobSearchQuerySchema } from '@jobpilot/shared';
import { env } from '../src/config/env.js';
import { registry } from '../src/modules/job-sources/connectors.js';
import {
  DEFAULT_SEARCHES,
  buildSearchTargets,
  resetSearchTargetsCache,
  searchTargets,
} from '../src/modules/job-sources/searchTargets.js';
import { cleanupStaleJobs } from '../src/modules/job-sources/sources.service.js';
import { detail, search } from '../src/modules/jobs/jobs.service.js';
import { checkStorage, housekeep } from '../src/services/storage/housekeeping.js';

beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort())
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl: 'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
}, 60000);
afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

const DAY = 86_400_000;
const user = (email: string, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') =>
  db.user.create({
    data: { email, passwordHash: '!', fullName: 'Test User', emailVerified: true, accountStatus: status },
  });

describe('search targets', () => {
  it('turns every user’s own roles into separate searches, most requested first', () => {
    const targets = buildSearchTargets([
      { jobTitles: ['Data Analyst', 'nurse'], locations: ['Pune'], remotePreference: 'ANY' },
      { jobTitles: ['data analyst '], locations: ['Mumbai', 'Pune'], remotePreference: 'HYBRID' },
      { jobTitles: ['Product Designer'], locations: ['Delhi'], remotePreference: 'REMOTE' },
      { jobTitles: ['Data Analyst', 'Data Analyst'], locations: [], remotePreference: 'ANY' },
    ]);
    expect(targets).toEqual([
      { keywords: 'Data Analyst', location: 'Pune', users: 3 },
      { keywords: 'nurse', location: 'Pune', users: 1 },
      { keywords: 'Product Designer', location: 'Remote', users: 1 },
    ]);
  });

  it('caps the number of searches and falls back only when nobody set a role', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      jobTitles: ['Role ' + i],
      locations: [],
      remotePreference: 'ANY',
    }));
    expect(buildSearchTargets(many, 4)).toHaveLength(4);
    expect(buildSearchTargets(many, 4)[0]!.location).toBe('India');
    expect(buildSearchTargets([])).toBe(DEFAULT_SEARCHES);
    expect(buildSearchTargets([{ jobTitles: ['  ', '!'], locations: [], remotePreference: 'ANY' }])).toBe(
      DEFAULT_SEARCHES,
    );
  });

  it('reads roles from active accounts only', async () => {
    const a = await user('ana@example.org');
    const b = await user('ben@example.org');
    const gone = await user('gone@example.org', 'SUSPENDED');
    await db.jobPreference.createMany({
      data: [
        { userId: a.id, jobTitles: ['Accountant'], locations: ['Chennai'] },
        { userId: b.id, jobTitles: ['Accountant', 'Teacher'], locations: ['Chennai'] },
        { userId: gone.id, jobTitles: ['Pilot'], locations: ['Goa'] },
      ],
    });
    resetSearchTargetsCache();
    const targets = await searchTargets();
    expect(targets.map((t) => t.keywords)).toEqual(['Accountant', 'Teacher']);
    expect(targets[0]).toMatchObject({ location: 'Chennai', users: 2 });
  });
});

describe('keyword job APIs', () => {
  const queries = [
    { keywords: 'Accountant', location: 'Chennai', users: 2 },
    { keywords: 'Teacher', location: 'Remote', users: 1 },
  ];
  const adzunaJob = (id: string) => ({
    id,
    title: 'Job ' + id,
    description: 'A long enough description for job ' + id,
    company: { display_name: 'Acme' },
    location: { display_name: 'Chennai' },
    redirect_url: 'https://www.adzuna.in/land/ad/' + id,
    created: new Date().toISOString(),
  });

  it('Adzuna searches each role once and keeps a job found twice only once', async () => {
    const saved = [env.ADZUNA_APP_ID, env.ADZUNA_APP_KEY];
    env.ADZUNA_APP_ID = 'id';
    env.ADZUNA_APP_KEY = 'key';
    requests.length = 0;
    replies.push(
      () => ({ results: [adzunaJob('1'), adzunaJob('2')] }),
      () => ({ results: [adzunaJob('2'), adzunaJob('3')] }),
    );
    try {
      const jobs = await registry.ADZUNA_IN.fetch({
        name: 'Adzuna',
        type: 'ADZUNA_IN',
        baseUrl: 'https://api.adzuna.com/v1/api/jobs/in/search/1',
        queries,
      });
      expect(jobs.map((j) => j.externalId).sort()).toEqual(['1', '2', '3']);
      const sent = requests.map((r) => new URL(r.url).searchParams);
      expect(sent.map((p) => p.get('what'))).toEqual(['Accountant', 'Teacher remote']);
      expect(sent.map((p) => p.get('where'))).toEqual(['Chennai', null]);
    } finally {
      [env.ADZUNA_APP_ID, env.ADZUNA_APP_KEY] = saved;
    }
  });

  it('Jooble sends one search per role', async () => {
    const saved = [env.JOOBLE_API_KEY, env.JOOBLE_IN_API_KEY];
    env.JOOBLE_API_KEY = 'key';
    env.JOOBLE_IN_API_KEY = '';
    requests.length = 0;
    try {
      await registry.PUBLIC_FEED.fetch({ name: 'Jooble', type: 'PUBLIC_FEED', baseUrl: 'https://jooble.org/api', queries });
      expect(requests.map((r) => JSON.parse(r.body!) as { keywords: string; location: string })).toMatchObject([
        { keywords: 'Accountant', location: 'Chennai' },
        { keywords: 'Teacher', location: 'Remote' },
      ]);
    } finally {
      [env.JOOBLE_API_KEY, env.JOOBLE_IN_API_KEY] = saved;
    }
  });

  it('Jooble sends each key to its own portal when both keys are set', async () => {
    const saved = [env.JOOBLE_API_KEY, env.JOOBLE_IN_API_KEY];
    env.JOOBLE_API_KEY = 'global-key';
    env.JOOBLE_IN_API_KEY = 'india-key';
    try {
      for (const baseUrl of ['https://jooble.org/api', 'https://in.jooble.org/api']) {
        requests.length = 0;
        await registry.PUBLIC_FEED.fetch({ name: 'Jooble', type: 'PUBLIC_FEED', baseUrl, queries });
        expect(new Set(requests.map((r) => r.url))).toEqual(
          new Set([baseUrl.includes('in.') ? 'https://in.jooble.org/api/india-key' : 'https://jooble.org/api/global-key']),
        );
      }
    } finally {
      [env.JOOBLE_API_KEY, env.JOOBLE_IN_API_KEY] = saved;
    }
  });

  it('JSearch reports what the provider said when no job list comes back', async () => {
    const saved = [env.JSEARCH_API_KEY, env.OPENWEBNINJA_API_KEY];
    env.JSEARCH_API_KEY = 'rapid-key';
    env.OPENWEBNINJA_API_KEY = '';
    const source = {
      name: 'JSearch',
      type: 'JSEARCH' as const,
      baseUrl: 'https://jsearch.p.rapidapi.com/search?num_pages=1&query=x',
      queries,
    };
    try {
      replies.push(() => ({ message: 'You are not subscribed to this API.' }));
      await expect(registry.JSEARCH.fetch(source)).rejects.toThrow(
        'JSearch did not return jobs: You are not subscribed to this API.',
      );
      replies.push(() => ({ status: 'OK', data: { results: [] } }));
      await expect(registry.JSEARCH.fetch(source)).rejects.toThrow(
        'JSearch replied in an unexpected format (status, data; data is object with results).',
      );
      replies.push(() => ({ status: 'OK', data: [] }));
      await expect(registry.JSEARCH.fetch(source)).resolves.toEqual([]);
    } finally {
      replies.length = 0;
      [env.JSEARCH_API_KEY, env.OPENWEBNINJA_API_KEY] = saved;
    }
  });

  it('JSearch reads jobs from both reply formats', async () => {
    const saved = [env.JSEARCH_API_KEY, env.OPENWEBNINJA_API_KEY];
    env.JSEARCH_API_KEY = '';
    env.OPENWEBNINJA_API_KEY = 'direct-key';
    const source = {
      name: 'JSearch',
      type: 'JSEARCH' as const,
      baseUrl: 'https://jsearch.p.rapidapi.com/search?num_pages=1&query=x',
      queries: [{ keywords: 'Backend Engineer', location: 'Pune' }],
    };
    const job = (id: string) => ({
      job_id: id,
      job_title: 'Backend Engineer',
      employer_name: 'Acme',
      job_description: 'Build Node.js services',
      job_apply_link: 'https://example.org/jobs/' + id,
      job_city: 'Pune',
      job_country: 'IN',
    });
    try {
      requests.length = 0;
      replies.push(() => ({ status: 'OK', request_id: 'r1', parameters: {}, data: { jobs: [job('v2-1')], cursor: 'next' } }));
      const v2 = await registry.JSEARCH.fetch(source);
      expect(v2.map((j) => j.externalId)).toEqual(['v2-1']);
      expect(new URL(requests[0]!.url).hostname).toBe('api.openwebninja.com');
      replies.push(() => ({ status: 'OK', data: [job('v1-1')] }));
      expect((await registry.JSEARCH.fetch(source)).map((j) => j.externalId)).toEqual(['v1-1']);
    } finally {
      replies.length = 0;
      [env.JSEARCH_API_KEY, env.OPENWEBNINJA_API_KEY] = saved;
    }
  });
});

describe('job list', () => {
  it('indexes a new listing first and returns each card with only this user’s data', async () => {
    const me = await user('lee@example.org');
    const other = await user('max@example.org');
    const company = await db.company.create({
      data: { name: 'Listco', normalizedName: 'listco', website: 'https://listco.example' },
    });
    const source = await db.jobSource.create({
      data: { type: 'GREENHOUSE', name: 'List source', baseUrl: 'https://list.example' },
    });
    const job = (externalId: string) =>
      db.job.create({
        data: {
          externalId,
          fingerprint: 'list-' + externalId,
          sourceId: source.id,
          sourcePlatform: 'GREENHOUSE',
          companyId: company.id,
          title: 'Zookeeper ' + externalId,
          description: 'Look after the animals.',
          jobUrl: 'https://list.example/' + externalId,
          applyUrl: 'https://list.example/' + externalId,
          postedAt: new Date(),
        },
      });
    const mine = await job('one');
    const theirs = await job('two');
    await db.savedJob.createMany({
      data: [
        { userId: me.id, jobId: mine.id },
        { userId: other.id, jobId: theirs.id },
      ],
    });
    await db.jobFeedback.createMany({
      data: [
        { userId: me.id, jobId: mine.id, kind: 'INTERESTED' },
        { userId: other.id, jobId: theirs.id, kind: 'INTERESTED' },
      ],
    });
    const list = await search(me.id, JobSearchQuerySchema.parse({ q: 'Zookeeper' }));
    expect(list.total).toBe(2);
    const cards = new Map(list.items.map((item) => [item.id, item]));
    expect(cards.get(mine.id)).toMatchObject({
      companyName: 'Listco',
      companyWebsite: 'https://listco.example',
      isSaved: true,
      feedback: 'INTERESTED',
    });
    expect(cards.get(theirs.id)?.isSaved).toBe(false);
    expect(cards.get(theirs.id)).not.toHaveProperty('feedback');
    for (const card of list.items) {
      const { alsoListedOn, ...full } = await detail(me.id, card.id);
      expect(card).toEqual(full);
    }
  });
});

describe('storage housekeeping', () => {
  it('deletes expired tokens and old logs, and keeps recent ones', async () => {
    const u = await user('logs@example.org');
    const now = new Date();
    const old = new Date(+now - 400 * DAY);
    await db.refreshToken.createMany({
      data: [
        { userId: u.id, tokenHash: 'a'.repeat(64), familyId: randomUUID(), expiresAt: new Date(+now - DAY) },
        { userId: u.id, tokenHash: 'b'.repeat(64), familyId: randomUUID(), expiresAt: new Date(+now + DAY) },
      ],
    });
    await db.notification.createMany({
      data: [
        { userId: u.id, title: 'old read', body: 'x', isRead: true, createdAt: old },
        { userId: u.id, title: 'new', body: 'x' },
      ],
    });
    const result = await housekeep(db, undefined, now);
    expect(result.deleted).toMatchObject({ RefreshToken: 1, Notification: 1 });
    expect(await db.refreshToken.count({ where: { userId: u.id } })).toBe(1);
    expect((await db.notification.findMany({ where: { userId: u.id } })).map((n) => n.title)).toEqual(['new']);
    // A second run has nothing left to do.
    expect((await housekeep(db, undefined, now)).removed).toBe(0);
  });

  it('removes long-closed jobs nobody kept, but never a saved job', async () => {
    const u = await user('jobs@example.org');
    const source = await db.jobSource.create({
      data: { name: 'Test feed', type: 'GREENHOUSE', baseUrl: 'https://feed.example.org/' + randomUUID() },
    });
    const closedAt = new Date(Date.now() - (env.JOB_RETENTION_DAYS + 5) * DAY);
    const job = (externalId: string) =>
      db.job.create({
        data: {
          sourceId: source.id,
          externalId,
          fingerprint: 'fp-' + externalId,
          title: 'Closed ' + externalId,
          description: 'Closed listing',
          location: 'Remote',
          jobUrl: 'https://feed.example.org/' + externalId,
          applyUrl: 'https://feed.example.org/apply/' + externalId,
          sourcePlatform: 'GREENHOUSE',
          isExpired: true,
          expiresAt: closedAt,
        },
      });
    const plain = await job('plain');
    const matched = await job('matched');
    const kept = await job('kept');
    await db.jobMatch.create({
      data: {
        userId: u.id,
        jobId: matched.id,
        score: 70,
        recommendation: 'PARTIAL_MATCH',
        skillMatchPct: 50,
        experienceMatch: true,
        locationMatch: true,
        salaryMatch: true,
        explanation: 'test',
        inputHash: 'hash-closed',
      },
    });
    await db.savedJob.create({ data: { userId: u.id, jobId: kept.id } });
    const result = await cleanupStaleJobs();
    expect(result.prunedCount).toBe(2);
    expect(await db.job.findMany({ where: { id: { in: [plain.id, matched.id, kept.id] } }, select: { id: true } })).toEqual([
      { id: kept.id },
    ]);
  });

  it('reports database size against the configured limit', async () => {
    const saved = env.DB_STORAGE_LIMIT_MB;
    env.DB_STORAGE_LIMIT_MB = 0;
    expect(await checkStorage(db)).toMatchObject({ limitMb: null, percent: null, tightened: false });
    env.DB_STORAGE_LIMIT_MB = 1;
    expect(await checkStorage(db)).toMatchObject({ limitMb: 1, tightened: true });
    env.DB_STORAGE_LIMIT_MB = saved;
    await checkStorage(db);
  });
});
