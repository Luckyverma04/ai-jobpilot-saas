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
import * as httpModule from '../src/modules/job-sources/http.js';
import { selected } from '../src/modules/ai/provider.js';
import { parseResume } from '../src/modules/ai/resumeParser.service.js';
import { sample } from './resumeFixtures.js';
import { JobPageSchema, CreateJobSourceSchema, ImportPreviewResultSchema } from '@jobpilot/shared';
import { allowPersonalAi, makeUser, removeProvider } from './aiPrivacyHarness.js';
it('normalizes new public listings, rejects unsafe links and reports missing India configuration', async () => {
  const listing = {
    title: 'Developer',
    description: '<p>Skills: Java</p>',
    company_name: 'Example',
    url: 'https://jobs.example.org/1',
  };
  const fixtures = {
    SMARTRECRUITERS: { content: [{ name: 'Developer', id: 23, location: { city: 'Chennai' } }] },
    WORKABLE: { jobs: [{ ...listing, shortcode: 'test' }] },
    REMOTIVE: { jobs: [{ ...listing, id: 1 }] },
    ARBEITNOW: { data: [{ ...listing, slug: 'test', remote: true }] },
    HIMALAYAS: {
      jobs: [
        {
          id: 'him-1',
          minSalary: 23050.5,
          maxSalary: 40000.25,
          title: 'Developer',
          companyName: 'Example',
          description: 'Remote TypeScript role',
          applicationLink: listing.url,
          locationRestrictions: ['India', 'Worldwide'],
        },
      ],
    },
    JOBICY: {
      jobs: [
        {
          id: 42,
          url: listing.url,
          jobTitle: 'Developer',
          companyName: 'Example',
          jobDescription: 'Remote Node.js role',
          jobGeo: 'Anywhere',
        },
      ],
    },
    REMOTEOK: [
      { legal: 'Attribution notice' },
      {
        id: 'rok-1',
        position: 'Developer',
        company: 'Example',
        description: 'Remote full stack',
        url: 'https://remoteok.com/remote-jobs/1',
      },
    ],
    WEWORKREMOTELY:
      '<rss><channel><item><title>Example: Developer</title><link>https://weworkremotely.com/remote-jobs/1</link><guid>wwr-1</guid><region>Anywhere</region><description><![CDATA[<p>Skills: React</p>]]></description></item></channel></rss>',
    HN_HIRING: {
      comments: [
        {
          id: 99,
          text: 'Example | Developer | Remote | https://jobs.example.org/1<p>Building with PostgreSQL</p>',
          time: 1700000000,
        },
        { id: 100, deleted: true, text: 'removed' },
      ],
    },
    ADZUNA_IN: {
      results: [
        {
          ...listing,
          id: 1,
          company: { display_name: 'Example' },
          location: { display_name: 'Goa' },
          redirect_url: listing.url,
        },
      ],
    },
  };
  for (const type of Object.keys(fixtures) as (keyof typeof fixtures)[]) {
    const r = registry[type],
      source = { type, name: 'Example', baseUrl: r.url('test') };
    expect(r.normalize(fixtures[type], source)[0]).toMatchObject({
      title: 'Developer',
      sourcePlatform: type,
    });
    if (type === 'HIMALAYAS')
      expect(r.normalize(fixtures[type], source)[0]).toMatchObject({
        salaryMin: 23050,
        salaryMax: 40001,
      });
    if (type === 'ADZUNA_IN') await expect(r.fetch(source)).rejects.toThrow('ADZUNA_APP_ID');
    if (type === 'WORKABLE')
      expect(() =>
        r.normalize({ jobs: [{ ...listing, shortcode: 'a', url: 'https://127.0.0.1/' }] }, source),
      ).toThrow();
  }
  expect(
    CreateJobSourceSchema.safeParse({ name: 'Example', type: 'REMOTIVE', baseUrl: listing.url })
      .success,
  ).toBe(false);
});
it('uses provider priority and rejects invented facts without forwarding to another vendor', async () => {
  const previous = { ...env };
  const text = 'Example Applicant London TypeScript';
  const mock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        candidates: [
          { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(sample) }] } },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(sample) } }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ ...sample, skills: [{ name: 'Invented' }] }) },
          },
        ],
      }),
    );
  vi.stubGlobal('fetch', mock);
  try {
    env.GEMINI_API_KEY = 'g';
    env.GROQ_API_KEY = 'q';
    env.OPENAI_API_KEY = 'o';
    expect(selected()?.vendor).toBe('gemini');
    env.OPENAI_API_KEY = '';
    // Personal data: a consented user plus approved stored credentials.
    const owner = (await makeUser(db, true)).id;
    await allowPersonalAi(db, [owner], 'gemini', { key: 'g', priority: 10 });
    await allowPersonalAi(db, [owner], 'groq', { key: 'q', priority: 20 });
    const parse = (value: string) => parseResume(value, true, { userId: owner });
    expect((await parse(text)).data).toEqual(sample);
    expect(mock.mock.calls[0]![0]).toContain('generativelanguage.googleapis.com');
    expect(
      JSON.parse(mock.mock.calls[0]![1].body).generationConfig.responseJsonSchema,
    ).toBeDefined();
    env.AI_PROVIDER = 'groq';
    expect((await parse(text)).data).toEqual(sample);
    expect(mock.mock.calls[1]![0]).toContain('api.groq.com');
    expect((await parse(text)).model).toBe('DETERMINISTIC_FALLBACK');
    env.AI_PROVIDER = 'deterministic';
    expect((await parse('Skills: SQL, TypeScript')).data.skills.map((v) => v.name)).toEqual([
      'SQL',
      'TypeScript',
    ]);
    expect(mock).toHaveBeenCalledTimes(3);
  } finally {
    Object.assign(env, previous);
    await removeProvider(db, 'gemini');
    await removeProvider(db, 'groq');
    vi.unstubAllGlobals();
  }
});
it('keeps imports, bookmarks and curated subscriptions isolated', async () => {
  const first = (await signup('owner@example.org')).body.data;
  const a = 'Bearer ' + first.accessToken,
    b = 'Bearer ' + (await signup('other@example.org')).body.data.accessToken;
  const path = '/api/v1/jobs';
  const input = {
    title: 'Developer',
    companyName: 'Example',
    description: 'Skills: SQL',
    applyUrl: 'https://www.linkedin.com/jobs/view/123',
  };
  const send = (body: unknown) =>
    api
      .post(path + '/import')
      .set('Authorization', a)
      .send(body as object);
  await send({ ...input, match: true }).expect(403);
  await db.user.update({where:{email:'owner@example.org'},data:{emailVerified:true}});
  await db.user.update({where:{email:'other@example.org'},data:{emailVerified:true}});
  await send({ ...input, userId: first.user.id }).expect(400);
  await send({ ...input, applyUrl: 'https://localhost/test' }).expect(400);
  await api
    .post(path + '/import-preview')
    .set('Authorization', a)
    .send({ url: 'https://www.linkedin.com/jobs/view/123' })
    .expect(400);
  for (const url of ['https://127.0.0.1/', 'https://www.naukri.com./job', 'https://[::1]/'])
    await api
      .post(path + '/import-preview')
      .set('Authorization', a)
      .send({ url })
      .expect(400);
  vi.spyOn(httpModule, 'readText').mockRejectedValueOnce(
    new httpModule.FeedError('Source returned HTTP 302'),
  );
  await api
    .post(path + '/import-preview')
    .set('Authorization', a)
    .send({ url: 'https://example.org/job' })
    .expect(400);
  const readMock = vi
    .spyOn(httpModule, 'readText')
    .mockResolvedValueOnce(
      '<html><head><script type="application/ld+json">{"@type":"JobPosting","title":"Full Stack Engineer","hiringOrganization":{"name":"Acme Tech"},"jobLocation":{"address":{"addressLocality":"Bengaluru","addressCountry":"India"}},"description":"<p>React and Node.js</p>"}</script></head></html>',
    );
  try {
    const preview = ImportPreviewResultSchema.parse(
      (
        await api
          .post(path + '/import-preview')
          .set('Authorization', a)
          .send({ url: 'https://careers.acme.example.org/jobs/1' })
          .expect(200)
      ).body.data,
    );
    expect(preview).toMatchObject({
      title: 'Full Stack Engineer',
      companyName: 'Acme Tech',
      location: 'Bengaluru, India',
    });
  } finally {
    readMock.mockRestore();
  }

  const item = (await send({ ...input, match: true }).expect(200)).body.data;
  expect(item.saved).toBe(true);
  expect((await send(input).expect(200)).body.data.jobId).toBe(item.jobId);
  const jobs = JobPageSchema.parse(
    (
      await api
        .get(path + '?savedOnly=true')
        .set('Authorization', a)
        .expect(200)
    ).body.data,
  );
  expect(jobs.items[0]).toMatchObject({ companyName: 'Example', sourcePlatform: 'MANUAL_IMPORT' });
  expect((await api.get(path).set('Authorization', b).expect(200)).body.data.total).toBe(0);
  await api
    .get(path + '/' + item.jobId)
    .set('Authorization', b)
    .expect(404);
  await api
    .post(path + '/' + item.jobId + '/save')
    .set('Authorization', b)
    .expect(404);
  let seededCount = 0;
  for (const token of [a, a, b]) {
    const res = await api
      .post(path + '/sources/seed-curated')
      .set('Authorization', token)
      .expect(200);
    seededCount = res.body.data.boards.length;
  }
  expect(seededCount).toBeGreaterThanOrEqual(25);
  expect(await db.curatedBoard.count()).toBe(seededCount * 2);
  expect(await db.jobSource.count()).toBe(seededCount + 1);
  const other = await db.user.update({
    where: { email: 'other@example.org' },
    data: { emailVerified: true },
  });
  await send({ ...input, title: 'Backend Engineer', location: 'India' }).expect(200);
  await send({ ...input, title: 'Backend Engineer', location: 'Indiana' }).expect(200);
  expect(
    (
      await api
        .get(path + '?location=India')
        .set('Authorization', a)
        .expect(200)
    ).body.data.total,
  ).toBe(1);
  await api
    .post(path + '/import')
    .set('Authorization', b)
    .send({ ...input, title: 'AI Engineer' })
    .expect(200);
  for (const role of ['Backend Engineer', 'AI Engineer']) {
    const result = (
      await api
        .post(path + '/quick-search')
        .set('Authorization', b)
        .send({ role, autoMatch: true })
        .expect(200)
    ).body.data;
    expect(result.topJobs.every((j: { title: string }) => j.title === 'AI Engineer')).toBe(true);
    await api
      .post('/api/v1/matches/score')
      .set('Authorization', b)
      .send({ roleQuery: role })
      .expect(200);
  }
  expect(
    await db.jobMatch.count({ where: { userId: other.id, job: { importedById: first.user.id } } }),
  ).toBe(0);
}, 30000);
it('requires verified admins and persists audited access, quota and session revocation', async () => {
  const first = (await signup('admin@example.org')).body.data;
  const target = (await signup('target@example.org')).body.data;
  const a = 'Bearer ' + first.accessToken,
    b = 'Bearer ' + target.accessToken,
    userId = target.user.id,
    path = '/api/v1/admin/';
  const patch = (body: object, id = userId, token = a) =>
    api
      .patch(path + 'users/' + id + '/access')
      .set('Authorization', token)
      .send(body);
  env.ADMIN_EMAILS = ['admin@example.org'];
  await api.get(path + 'overview').expect(401);
  await api
    .get(path + 'overview')
    .set('Authorization', a)
    .expect(403);
  await patch({ planCode: 'SCALE' }, userId, b).expect(403);
  await db.user.update({ where: { id: first.user.id }, data: { emailVerified: true } });
  expect(
    (
      await api
        .get(auth + 'me')
        .set('Authorization', a)
        .expect(200)
    ).body.data.isAdmin,
  ).toBe(true);
  await patch({ accountStatus: 'SUSPENDED' }, first.user.id.toUpperCase()).expect(400);
  await patch({ planCode: 'PRO', maxApplicationsPerDay: 46, aiCreditsRemaining: 5 }).expect(200);
  await patch({ addCredits: 100 }).expect(200);
  const result = await api
    .get(path + 'users?search=TARGET&planCode=PRO')
    .set('Authorization', a)
    .expect(200);
  expect(result.body.data.items[0]).toMatchObject({
    complimentary: true,
    maxApplicationsPerDay: 46,
    aiCreditsRemaining: 105,
  });
  expect(
    (
      await api
        .get(path + 'overview')
        .set('Authorization', a)
        .expect(200)
    ).body.data.complimentaryUsers,
  ).toBe(1);
  await patch({ accountStatus: 'SUSPENDED' }).expect(200);
  await api
    .get(auth + 'me')
    .set('Authorization', b)
    .expect(401);
  await patch({ accountStatus: 'ACTIVE', planCode: 'FREE' }).expect(200);
  await api
    .get(auth + 'me')
    .set('Authorization', b)
    .expect(401);
  expect(await db.billingEvent.count({ where: { userId, kind: 'ADMIN_ACCESS' } })).toBe(4);
  await expect(
    db.billingEvent.deleteMany({ where: { userId, kind: 'ADMIN_ACCESS' } }),
  ).rejects.toThrow();
  expect(await db.notification.count({ where: { userId, title: 'Account access updated' } })).toBe(
    4,
  );
}, 30000);
