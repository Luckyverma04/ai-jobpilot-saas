import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';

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
const auth = '/api/v1/auth/';

const password = 'test-only-password';
const signup = (email: string) =>
  api
    .post(auth + 'signup')
    .send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);

import { env } from '../src/config/env.js';
import { registry } from '../src/modules/job-sources/connectors.js';
import { destination, publicUrl } from '../src/modules/job-sources/http.js';
import { JobPageSchema, JobSourceSchema, JobSyncSummarySchema } from '@jobpilot/shared';
const lookup = vi.hoisted(() => vi.fn(async () => [{ address: '1.1.1.1', family: 4 }]));
vi.mock('node:dns/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:dns/promises')>()),
  lookup,
}));
const sourcePath = '/api/v1/job-sources';
const path = '/api/v1/jobs';
const url = 'https://careers.example.org/job/1';
const gh = {
  name: 'Test Board',
  type: 'GREENHOUSE' as const,
  baseUrl: registry.GREENHOUSE.url('example'),
};
const post = {
  id: 1,
  title: 'Senior Engineer',
  absolute_url: url,
  content: '&lt;p&gt;Skills: Go, SQL&lt;/p&gt;',
  location: { name: 'Remote' },
  departments: [{ name: 'Platform' }],
};
it('rejects private and mixed DNS results before HTTP', async () => {
  for (const input of [
    'http://example.org',
    'https://localhost',
    'https://127.1',
    'https://[::1]',
    'https://[::ffff:192.168.1.1]',
    'https://169.254.169.254',
    'https://10.1.1.1',
    'https://172.20.1.1',
    'https://192.168.0.1',
    'https://[fd00::1]',
    'https://user@example.org',
    'https://0x7f000001',
    'https://[fe80::1]',
  ])
    expect(() => publicUrl(input)).toThrow();
  lookup.mockResolvedValueOnce([
    { address: '1.1.1.1', family: 4 },
    { address: '10.1.2.3', family: 4 },
  ]);
  await expect(destination(url)).rejects.toThrow();
  lookup.mockResolvedValueOnce([
    { address: '1.1.1.1', family: 4 },
    { address: '64:ff9b::101:101', family: 6 },
  ]);
  expect((await destination(url)).pinned.address).toBe('1.1.1.1');
  lookup.mockResolvedValueOnce([
    { address: '1.1.1.1', family: 4 },
    { address: '64:ff9b::a00:1', family: 6 },
  ]);
  await expect(destination(url)).rejects.toThrow();
});
it('normalizes official ATS and JSON formats without unlisted Ashby jobs', () => {
  const g = registry.GREENHOUSE.normalize({ jobs: [post] }, gh)[0]!;
  expect(g).toMatchObject({
    externalId: '1',
    title: post.title,
    skills: ['Go', 'SQL'],
    applyUrl: url,
    experienceLevel: 'SENIOR',
  });
  expect(g.description).toContain('Department: Platform');
  const lever = registry.LEVER.normalize(
    [
      {
        id: 'a',
        text: 'Design',
        hostedUrl: url,
        applyUrl: url + '/apply',
        categories: { commitment: 'Full-time', location: 'Pune' },
        workplaceType: 'hybrid',
        salaryRange: { min: 40, max: 90, currency: 'USD' },
        lists: [{ text: 'Requirements', content: '<ul><li>UX</li></ul>' }],
      },
    ],
    { ...gh, type: 'LEVER', baseUrl: registry.LEVER.url('test') },
  );
  expect(lever[0]).toMatchObject({
    employmentType: 'FULL_TIME',
    salaryMax: 90,
    location: 'Pune · Hybrid',
    requirements: ['UX'],
    applyUrl: url + '/apply',
  });
  const ash = {
    id: 'a1',
    title: 'Design',
    jobUrl: url,
    applyUrl: url + '/apply',
    isRemote: true,
    employmentType: 'FullTime',
    compensation: {
      summaryComponents: [
        { compensationType: 'Salary', currencyCode: 'USD', minValue: 40, maxValue: 80 },
      ],
    },
  };
  const jobs = registry.ASHBY.normalize(
    { jobs: [ash, { ...ash, isListed: false }] },
    { ...gh, type: 'ASHBY', baseUrl: registry.ASHBY.url('test') },
  );
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ location: 'Remote', salaryMin: 40, salaryMax: 80 });
  expect(
    registry.PUBLIC_FEED.normalize(
      {
        jobs: [
          {
            externalId: 'one',
            companyName: 'Example',
            title: 'Title',
            jobUrl: url,
            applyUrl: url,
            description: '<p>Text</p>',
          },
        ],
      },
      { ...gh, type: 'PUBLIC_FEED' },
    )[0]?.description,
  ).toBe('Text');
  expect(() => registry.GREENHOUSE.normalize({ jobs: [], meta: { total: 1 } }, gh)).toThrow();
  expect(() => registry.GREENHOUSE.normalize({ jobs: [{}] }, gh)).toThrow(/No valid listings/);
});
it('isolates bad records, fixes Jobicy/SmartRecruiters mapping, and handles The Muse & optional API-key feeds', async () => {
  const longLoc = 'Bengaluru, Karnataka, India ' + 'x'.repeat(550);
  const isolated = registry.GREENHOUSE.normalize(
    {
      jobs: [
        {
          id: 101,
          title: '   ',
          absolute_url: url,
          content: '<p>Missing title</p>',
        },
        {
          id: 102,
          title: 'Insecure URL Engineer',
          absolute_url: 'http://insecure.example.org/job/102',
          content: '<p>Bad protocol</p>',
        },
        {
          id: 103,
          title: 'Valid Platform Engineer',
          absolute_url: url + '/103',
          content: '<p>TypeScript and Node.js</p>',
          location: { name: longLoc },
          skills: ['TypeScript', '   ', '', 'Node.js'],
          first_published: 'not-a-valid-date',
        },
      ],
    },
    gh,
  );
  expect(isolated).toHaveLength(1);
  expect(isolated[0]).toMatchObject({
    externalId: '103',
    title: 'Valid Platform Engineer',
    skills: ['TypeScript', 'Node.js'],
    postedAt: null,
  });
  expect(isolated[0]!.location!.length).toBeLessThanOrEqual(500);

  const jobicy = registry.JOBICY.normalize(
    {
      jobs: [
        {
          id: 'j1',
          url: url + '/j1',
          jobTitle: 'Backend Engineer',
          companyName: 'JobicyCo',
          jobDescription: 'Build APIs in Go',
          annualSalaryMin: '$80,000',
          annualSalaryMax: '120k',
          salaryCurrency: '$',
        },
      ],
    },
    { name: 'Jobicy', type: 'JOBICY', baseUrl: registry.JOBICY.url('') },
  );
  expect(jobicy[0]).toMatchObject({
    salaryMin: 80000,
    salaryMax: 120000,
    salaryCurrency: 'USD',
  });

  const smart = registry.SMARTRECRUITERS.normalize(
    {
      content: [
        {
          id: 'sr-1',
          name: 'Senior Full Stack Engineer',
          releasedDate: '2026-12-01T10:00:00Z',
          department: { label: 'Engineering' },
          location: { city: 'Chennai', country: 'India', remote: true },
          jobAd: {
            sections: {
              jobDescription: { text: '<p>Build React and TypeScript apps.</p>' },
              qualifications: { text: '<ul><li>React</li><li>Node.js</li></ul>' },
            },
          },
        },
      ],
    },
    {
      name: 'Freshworks',
      type: 'SMARTRECRUITERS',
      baseUrl: registry.SMARTRECRUITERS.url('Freshworks'),
    },
  );
  expect(smart[0]!.description).toContain('Build React and TypeScript apps.');
  expect(smart[0]!.requirements).toEqual(['React', 'Node.js']);

  const muse = registry.PUBLIC_FEED.normalize(
    {
      results: [
        {
          id: 555,
          name: 'Applied AI Engineer',
          contents: '<p>Python, PyTorch, and LLM systems.</p>',
          publication_date: '2026-12-10T00:00:00Z',
          company: { name: 'MuseTech' },
          locations: [{ name: 'Bengaluru, India' }],
          levels: [{ name: 'Senior Level' }],
          categories: [{ name: 'Software Engineering' }],
          refs: { landing_page: 'https://www.themuse.com/jobs/musetech/555' },
        },
      ],
    },
    {
      name: 'The Muse',
      type: 'PUBLIC_FEED',
      baseUrl: 'https://www.themuse.com/api/public/jobs?category=Software%20Engineering&page=0',
    },
  );
  expect(muse[0]).toMatchObject({
    externalId: '555',
    title: 'Applied AI Engineer',
    experienceLevel: 'SENIOR',
    location: 'Bengaluru, India',
  });

  // Optional API-key feeds gracefully no-op when keys are absent.
  const prevJooble = env.JOOBLE_API_KEY;
  const prevJoobleIn = env.JOOBLE_IN_API_KEY;
  const prevJsearch = env.JSEARCH_API_KEY;
  const prevOpenWebNinja = env.OPENWEBNINJA_API_KEY;
  env.JOOBLE_API_KEY = '';
  env.JOOBLE_IN_API_KEY = '';
  env.JSEARCH_API_KEY = '';
  env.OPENWEBNINJA_API_KEY = '';
  try {
    expect(
      await registry.PUBLIC_FEED.fetch({
        name: 'Jooble',
        type: 'PUBLIC_FEED',
        baseUrl: 'https://jooble.org/api',
      }),
    ).toEqual([]);
    expect(
      await registry.PUBLIC_FEED.fetch({
        name: 'JSearch',
        type: 'PUBLIC_FEED',
        baseUrl: 'https://jsearch.p.rapidapi.com/search?query=software',
      }),
    ).toEqual([]);
  } finally {
    env.JOOBLE_API_KEY = prevJooble;
    env.JOOBLE_IN_API_KEY = prevJoobleIn;
    env.JSEARCH_API_KEY = prevJsearch;
    env.OPENWEBNINJA_API_KEY = prevOpenWebNinja;
  }
});
it('syncs complete snapshots, preserves bookmarks, and applies only the current user preferences', async () => {
  const prevAdmins = [...env.ADMIN_EMAILS];
  env.ADMIN_EMAILS = ['jobs-a@example.org', 'batch@example.org'];
  try {
    const userA = (await signup('jobs-a@example.org')).body.data;
    const userB = (await signup('jobs-b@example.org')).body.data;
    await db.user.update({ where: { email: 'jobs-b@example.org' }, data: { emailVerified: true } });
    await db.user.update({ where: { id: userA.user.id }, data: { emailVerified: true } });
    const a = 'Bearer ' + userA.accessToken;
    const b = 'Bearer ' + userB.accessToken;
    await api.get(path).expect(401);
    await api.get(sourcePath).expect(401);
    const create = { name: gh.name, type: gh.type, boardIdentifier: 'example' };
    await api.post(sourcePath).set('Authorization', b).send(create).expect(403);
    await api
      .post(sourcePath + '/sync-all')
      .set('Authorization', b)
      .expect(403);
    await api
      .post(sourcePath)
      .set('Authorization', a)
      .send({ name: 'Invalid', type: 'PUBLIC_FEED', baseUrl: 'https://localhost/jobs' })
      .expect(400);
    const source = JobSourceSchema.parse(
      (await api.post(sourcePath).set('Authorization', a).send(create).expect(201)).body.data,
    );
    await api
      .patch(sourcePath + '/' + source.id)
      .set('Authorization', b)
      .send({ isActive: false })
      .expect(403);
    await api
      .post(sourcePath + '/' + source.id + '/sync')
      .set('Authorization', b)
      .expect(403);
    await api.post(sourcePath).set('Authorization', a).send(create).expect(409);
    const syncUrl = sourcePath + '/' + source.id + '/sync';
    const fetch = vi.spyOn(registry.GREENHOUSE, 'fetch');
    const run = async () => {
      await db.jobSource.update({ where: { id: source.id }, data: { lastSyncedAt: new Date(0) } });
      return JobSyncSummarySchema.parse(
        (await api.post(syncUrl).set('Authorization', a).expect(200)).body.data,
      );
    };
    const second = {
      ...post,
      id: 2,
      title: 'Designer',
      location: { name: 'Pune' },
      absolute_url: url + '2',
    };
    fetch.mockResolvedValue(registry.GREENHOUSE.normalize({ jobs: [post, post, second] }, gh));
    expect(await run()).toMatchObject({
      fetchedCount: 3,
      createdCount: 2,
      deduplicatedCount: 1,
      errors: [],
    });
    await api.post(syncUrl).set('Authorization', a).expect(429);
    const list = async (token: string, query = '') =>
      JobPageSchema.parse(
        (
          await api
            .get(path + query)
            .set('Authorization', token)
            .expect(200)
        ).body.data,
      );
    const first = await list(a, '?remoteOnly=true');
    expect(first.total).toBe(1);
    const id = first.items[0]!.id;
    for (const token of [a, a])
      await api
        .post(path + '/' + id + '/save')
        .set('Authorization', token)
        .expect(200);
    expect((await list(a, '?savedOnly=true')).total).toBe(1);
    expect((await list(b, '?savedOnly=true')).total).toBe(0);
    expect((await api.get(path + '/' + id).set('Authorization', b)).body.data.isSaved).toBe(false);
    await api
      .put('/api/v1/job-preferences')
      .set('Authorization', a)
      .send({ jobTitles: ['Engineer'], remotePreference: 'REMOTE', includedKeywords: ['SQL'] })
      .expect(200);
    expect((await list(a, '?useMyPreferences=true')).total).toBe(1);
    expect((await list(b, '?useMyPreferences=true')).total).toBe(2);
    expect((await list(b, '?limit=1&sort=TITLE_ASC&remoteOnly=false')).items[0]?.title).toBe(
      'Designer',
    );
    fetch.mockRejectedValueOnce(new Error('private error'));
    expect((await run()).errors).toHaveLength(1);
    expect((await list(a)).total).toBe(2);
    fetch.mockResolvedValue(
      registry.GREENHOUSE.normalize({ jobs: [{ ...post, title: 'Lead Engineer' }] }, gh),
    );
    expect(await run()).toMatchObject({ updatedCount: 1, createdCount: 0, expiredCount: 1 });
    expect((await list(a)).items[0]).toMatchObject({ id, title: 'Lead Engineer', isSaved: true });
    expect((await list(a, '?includeExpired=true')).total).toBe(2);
    fetch.mockResolvedValue([]);
    expect((await run()).expiredCount).toBe(1);
    fetch.mockResolvedValue(registry.GREENHOUSE.normalize({ jobs: [post] }, gh));
    expect((await run()).updatedCount).toBe(1);
    await api
      .delete(path + '/' + id + '/save')
      .set('Authorization', a)
      .expect(200);
    expect((await list(a, '?savedOnly=true')).total).toBe(0);
    await api
      .patch(sourcePath + '/' + source.id)
      .set('Authorization', a)
      .send({ isActive: false })
      .expect(200);
    await api.post(syncUrl).set('Authorization', a).expect(409);
    const locSource = await db.jobSource.create({
      data: { name: 'LocFixture', type: 'LEVER', baseUrl: 'https://jobs.lever.co/loc-fixture' },
    });
    await db.job.createMany({
      data: [
        {
          sourceId: locSource.id,
          sourcePlatform: 'LEVER',
          externalId: 'in-1',
          title: 'Backend Engineer',
          description: 'Node.js role, 1-3 years of experience',
          location: 'Bengaluru, India',
          fingerprint: 'loc-in-1',
          jobUrl: url + 'in1',
          applyUrl: url + 'in1',
        },
        {
          sourceId: locSource.id,
          sourcePlatform: 'LEVER',
          externalId: 'in-2',
          title: 'Backend Engineer',
          description: 'Node.js role',
          location: 'Indianapolis, Indiana, US',
          fingerprint: 'loc-in-2',
          jobUrl: url + 'in2',
          applyUrl: url + 'in2',
        },
        {
          sourceId: locSource.id,
          sourcePlatform: 'LEVER',
          externalId: 'ru-1',
          title: 'Backend Engineer',
          description: 'Node.js role',
          location: 'Moscow, Russia',
          fingerprint: 'loc-ru-1',
          jobUrl: url + 'ru1',
          applyUrl: url + 'ru1',
        },
      ],
    });
    const filtered = await list(a, '?indiaOnly=true&role=Backend%20Engineer&experienceBand=JUNIOR');
    expect(filtered.items.map((j) => j.experienceLabel)).toEqual(['Junior · 1–3 yrs']);
    const indiaRes = await list(a, '?location=India');
    expect(indiaRes.items.map((j) => j.location)).toEqual(['Bengaluru, India']);
    const usRes = await list(a, '?location=US');
    expect(usRes.items.map((j) => j.location)).toEqual(['Indianapolis, Indiana, US']);
    const safeSpecial = await list(a, '?location=' + encodeURIComponent('c{'));
    expect(safeSpecial.total).toBe(0);
    await db.job.deleteMany({ where: { sourceId: locSource.id } });
    await db.jobSource.delete({ where: { id: locSource.id } });
    fetch.mockRestore();
  } finally {
    env.ADMIN_EMAILS = prevAdmins;
  }
}, 60000);
it('continues a sequential batch after failure and preserves source-specific health', async () => {
  const prevAdmins = [...env.ADMIN_EMAILS];
  env.ADMIN_EMAILS = ['batch@example.org'];
  const batchUser = (await signup('batch@example.org')).body.data;
  await db.user.update({ where: { id: batchUser.user.id }, data: { emailVerified: true } });
  const token = 'Bearer ' + batchUser.accessToken;
  const add = async (name: string, baseUrl: string) =>
    (
      await api
        .post(sourcePath)
        .set('Authorization', token)
        .send({ name, baseUrl, type: 'PUBLIC_FEED' })
        .expect(201)
    ).body.data;
  const one = await add('One', 'https://public.example.org/one');
  const two = await add('Two', 'https://public.example.org/two');
  const feed = registry.PUBLIC_FEED;
  const mock = vi.spyOn(feed, 'fetch').mockImplementation(async (s) => {
    if (s.name === 'One') throw Error('sensitive upstream diagnostics');
    return feed.normalize(
      {
        jobs: [
          {
            title: 'Test job',
            externalId: 'example',
            description: 'Public text',
            companyName: 'Test Co',
            jobUrl: url + '3',
            applyUrl: url + '3',
          },
        ],
      },
      s,
    );
  });
  try {
    const result = await api
      .post(sourcePath + '/sync-all')
      .set('Authorization', token)
      .expect(200);
    expect(result.text).not.toContain('sensitive upstream diagnostics');
    expect(
      result.body.data.find((s: { sourceId: string }) => s.sourceId === one.id).errors,
    ).toHaveLength(1);
    expect(
      result.body.data.find((s: { sourceId: string }) => s.sourceId === two.id).createdCount,
    ).toBe(1);
    const sources = JobSourceSchema.array().parse(
      (await api.get(sourcePath).set('Authorization', token).expect(200)).body.data,
    );
    expect(sources.find((s) => s.id === one.id)?.healthStatus).toBe('FAILING');
    expect(sources.find((s) => s.id === two.id)?.activeJobCount).toBe(1);
  } finally {
    mock.mockRestore();
    env.ADMIN_EMAILS = prevAdmins;
  }
}, 30000);

import { JobSearchQuerySchema } from '@jobpilot/shared';
import { rankedPage, candidateIds } from '../src/modules/jobs/search.js';
if (process.env.CATALOG_BENCH === '1')
  it('benchmark bounded catalog pages', async () => {
    const source = await db.jobSource.create({
      data: { name: 'Benchmark', type: 'LEVER', baseUrl: 'https://jobs.lever.co/benchmark' },
    });
    const user = '11111111-1111-4111-8111-111111111111';
    let start = 1;
    for (const size of [10000, 50000, 100000]) {
      await db.$executeRaw`INSERT INTO "Job"(id,"sourceId","updatedAt","externalId",title,description,"jobUrl","applyUrl","sourcePlatform",fingerprint,"searchRank","searchIndia","searchBand","searchTags")
SELECT md5('bench'||n)::uuid,${source.id}::uuid,now(),n::text,'Backend Engineer','Engineering','https://example.org','https://example.org','LEVER','bench'||n,4,true,'JUNIOR',ARRAY['backend'] FROM generate_series(${start}::int,${size}::int)n`;
      start = size + 1;
      const page = (page: number) =>
        rankedPage(user, ['Backend Engineer'], {
          kind: 'jobs',
          query: JobSearchQuerySchema.parse({ page, limit: 20 }),
        });
      const before = Date.now(),
        first = await page(1),
        mid = Date.now(),
        second = await page(1),
        end = Date.now();
      expect(second.ids).toEqual(first.ids);
      expect(first.total).toBe(size);
      expect(new Set([...first.ids, ...(await page(2)).ids]).size).toBe(40);
      const time = Date.now();
      expect(await candidateIds(user, ['Backend Engineer'])).toHaveLength(500);
      process.stdout.write(
        JSON.stringify({
          size,
          firstMs: mid - before,
          repeatMs: end - mid,
          poolMs: Date.now() - time,
        }) + '\n',
      );
    }
  }, 180000);
