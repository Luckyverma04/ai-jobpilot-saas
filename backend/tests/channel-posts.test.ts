import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { CHANNEL_POSTS_URL } from '@jobpilot/shared';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));
const { pages, requested, lookup } = vi.hoisted(() => ({
  pages: new Map<string, { status?: number; location?: string; body?: string }>(),
  requested: [] as string[],
  lookup: vi.fn(async (host: string) => [
    { address: host.startsWith('private.') ? '10.0.0.5' : '1.1.1.1', family: 4 },
  ]),
}));
vi.mock('node:dns/promises', async (original) => ({
  ...(await original<typeof import('node:dns/promises')>()),
  lookup,
}));
// A fake network: only the pages registered by a test exist.
vi.mock('node:https', async (original) => ({
  ...(await original<typeof import('node:https')>()),
  request: (url: URL, _options: unknown, respond: (response: unknown) => void) => {
    requested.push(url.href);
    const page = pages.get(url.href) ?? { status: 404 };
    const response = Object.assign(new PassThrough(), {
      statusCode: page.status ?? 200,
      complete: true,
      headers: { 'content-type': 'text/html', location: page.location },
    });
    return Object.assign(new EventEmitter(), {
      write: () => true,
      end: () => {
        respond(response);
        if (!response.destroyed) response.end(page.body ?? '');
      },
    });
  },
}));

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { extractLinks } from '../src/modules/job-sources/channelPosts.js';
import { cleanupStaleJobs } from '../src/modules/job-sources/sources.service.js';

const api = request(createApp());
const base = '/api/v1/job-sources';
const prevAdmins = [...env.ADMIN_EMAILS];
let admin = '';
let user = '';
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
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
  env.ADMIN_EMAILS = ['admin@example.org'];
  const signup = async (email: string) => {
    const res = await api
      .post('/api/v1/auth/signup')
      .send({ email, fullName: 'Test User', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
      .expect(201);
    await db.user.update({ where: { email }, data: { emailVerified: true } });
    return 'Bearer ' + res.body.data.accessToken;
  };
  admin = await signup('admin@example.org');
  user = await signup('user@example.org');
}, 60000);
afterAll(async () => {
  env.ADMIN_EMAILS = prevAdmins;
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);
beforeEach(() => {
  pages.clear();
  requested.length = 0;
});

const posting = (extra: object = {}) =>
  '<html><script type="application/ld+json">' +
  JSON.stringify({
    '@type': ['JobPosting'],
    title: 'Backend Engineer',
    description: '<p>Build reliable Node.js services for our payments team.</p>',
    hiringOrganization: { name: 'Acme Pay' },
    jobLocation: [{ address: { addressLocality: 'Pune', addressCountry: { name: 'India' } } }],
    datePosted: '2026-01-05',
    ...extra,
  }) +
  '</script></html>';
const call = async (path: string, body: object, token = admin, status = 200) =>
  (await api.post(base + path).set('Authorization', token).send(body).expect(status)).body;
const preview = async (text: string) => (await call('/channel-posts/preview', { text })).data;
const approve = (item: Record<string, unknown>, patch: object = {}) => {
  const { title, companyName, location, description, applyUrl, postedAt, applicationDeadline } = item;
  return { title, companyName, location, description, applyUrl, postedAt, applicationDeadline, ...patch };
};

it('finds job links in real-world message formats and ignores channel links', () => {
  const { links, ignored, omitted } = extractLinks(
    [
      '*Acme is hiring!*',
      'Apply: *https://jobs.example.org/1?utm_source=whatsapp&id=7.*',
      'Again http://jobs.example.org/1?id=7#top',
      'Short bit.ly/acme-job and mail hr@example.org/jobs',
      'Join https://whatsapp.com/channel/abc or https://chat.whatsapp.com/xyz',
      'Bad https://localhost/admin',
    ].join('\n'),
  );
  expect(links.map((l) => l.url.href)).toEqual([
    'https://jobs.example.org/1?id=7',
    'https://bit.ly/acme-job',
  ]);
  expect(links[0]!.postText).toContain('Acme is hiring');
  expect(ignored).toBe(3);
  expect(omitted).toBe(0);
  const many = Array.from({ length: 23 }, (_, i) => 'https://jobs.example.org/' + i).join(' ');
  expect(extractLinks(many)).toMatchObject({ omitted: 3 });
});

it('allows only administrators to preview or publish', async () => {
  await api.post(base + '/channel-posts/preview').send({ text: 'x' }).expect(401);
  await call('/channel-posts/preview', { text: 'https://jobs.example.org/1' }, user, 403);
  await call('/channel-posts/publish', { jobs: [] }, user, 403);
  expect(requested).toEqual([]);
  await call('/channel-posts/preview', { text: 'no links here' }, admin, 400);
});

it('never requests blocked or private hosts, even through a short link', async () => {
  pages.set('https://bit.ly/li', { status: 301, location: 'https://www.linkedin.com/jobs/view/9' });
  pages.set('https://bit.ly/int', { status: 302, location: 'https://private.example.org/secret' });
  pages.set('https://bit.ly/ip', { status: 302, location: 'https://169.254.169.254/latest' });
  const { items } = await preview(
    'Role: Data Analyst\nCompany: *Beta Labs*\nLocation: Pune\nhttps://www.naukri.com/job-1\n' +
      'https://lnkd.in/abc https://bit.ly/li https://bit.ly/int https://bit.ly/ip',
  );
  expect(requested.sort()).toEqual(['https://bit.ly/int', 'https://bit.ly/ip', 'https://bit.ly/li']);
  expect(items.every((i: { status: string }) => i.status === 'NEEDS_DETAILS')).toBe(true);
  expect(items[0]).toMatchObject({
    title: 'Data Analyst',
    companyName: 'Beta Labs',
    location: 'Pune',
    description: '',
  });
  expect(items[2].applyUrl).toBe('https://www.linkedin.com/jobs/view/9');
});

it('reports closed, unreadable, unstructured and token links without failing the batch', async () => {
  pages.set('https://jobs.example.org/closed', { body: posting({ validThrough: '2026-01-31' }) });
  pages.set('https://jobs.example.org/plain', {
    body: '<title>Careers</title><p>We are hiring a tester in Pune.</p>',
  });
  const { items } = await preview(
    'https://jobs.example.org/closed https://jobs.example.org/plain https://jobs.example.org/gone ' +
      'Role: Tester\nCompany: Gamma\nhttps://jobs.example.org/x?token=abc',
  );
  expect(items.map((i: { status: string }) => i.status)).toEqual([
    'CLOSED',
    'NEEDS_DETAILS',
    'NEEDS_DETAILS',
    'NEEDS_DETAILS',
  ]);
  expect(items[1].postedAt).toBeNull();
  expect(requested.some((url) => url.includes('token='))).toBe(false);
  await call(
    '/channel-posts/publish',
    { jobs: [approve(items[3], { description: 'A long enough description for this role.' })] },
    admin,
    400,
  );
});

it('publishes approved jobs to everyone, once, and keeps saved jobs on repost', async () => {
  pages.set('https://bit.ly/acme', { status: 301, location: 'https://jobs.acme.example.org/42' });
  pages.set('https://jobs.acme.example.org/42', { body: posting() });
  const { items } = await preview('Acme hiring https://bit.ly/acme');
  expect(items[0]).toMatchObject({
    status: 'READY',
    title: 'Backend Engineer',
    companyName: 'Acme Pay',
    location: 'Pune, India',
    applyUrl: 'https://jobs.acme.example.org/42',
    postedAt: '2026-01-05T00:00:00.000Z',
  });
  expect(await db.job.count()).toBe(0);
  const jobs = [approve(items[0])];
  expect((await call('/channel-posts/publish', { jobs })).data).toEqual({
    added: 1,
    refreshed: 0,
    skipped: 0,
  });
  const listed = await api.get('/api/v1/jobs').set('Authorization', user).expect(200);
  expect(listed.body.data.items[0]).toMatchObject({
    title: 'Backend Engineer',
    companyName: 'Acme Pay',
    postedAt: '2026-01-05T00:00:00.000Z',
  });
  const jobId = listed.body.data.items[0].id;
  await api.post('/api/v1/jobs/' + jobId + '/save').set('Authorization', user).expect(200);
  expect((await preview('https://bit.ly/acme')).items[0].status).toBe('DUPLICATE');
  expect((await call('/channel-posts/publish', { jobs })).data).toMatchObject({ added: 0, refreshed: 1 });
  expect(await db.job.count()).toBe(1);
  expect(await db.savedJob.count({ where: { jobId } })).toBe(1);
  // A different role on the same page is a separate job.
  await call('/channel-posts/publish', { jobs: [approve(items[0], { title: 'QA Engineer' })] });
  expect(await db.job.count({ where: { isExpired: false } })).toBe(2);
  expect(await db.adminAuditEvent.count({ where: { action: 'CHANNEL_JOBS_PUBLISHED' } })).toBe(3);
});

it('never reopens a job that its own source closed, and leaves live ones alone', async () => {
  const source = await db.jobSource.create({
    data: { name: 'Board', type: 'GREENHOUSE', baseUrl: 'https://boards.example.org/' },
  });
  pages.set('https://jobs.delta.example.org/1', {
    body: posting({ hiringOrganization: { name: 'Delta' } }),
  });
  const first = (await preview('https://jobs.delta.example.org/1')).items[0];
  await call('/channel-posts/publish', { jobs: [approve(first)] });
  const where = { applyUrl: first.applyUrl };
  await db.job.updateMany({ where, data: { sourceId: source.id, sourcePlatform: 'GREENHOUSE' } });
  expect((await call('/channel-posts/publish', { jobs: [approve(first)] })).data.skipped).toBe(1);
  await db.job.updateMany({ where, data: { isExpired: true, expiresAt: new Date() } });
  expect((await preview('https://jobs.delta.example.org/1')).items[0].status).toBe('CLOSED');
  expect((await call('/channel-posts/publish', { jobs: [approve(first)] })).data.skipped).toBe(1);
  expect(await db.job.findFirst({ where })).toMatchObject({ isExpired: true, sourceId: source.id });
});

it('is never synced or enabled, and expires after 30 days without a repost', async () => {
  const source = await db.jobSource.findFirstOrThrow({ where: { baseUrl: CHANNEL_POSTS_URL } });
  expect(source.isActive).toBe(false);
  await api
    .patch(base + '/' + source.id)
    .set('Authorization', admin)
    .send({ isActive: true })
    .expect(409);
  await call('/' + source.id + '/sync', {}, admin, 409);
  const where = { sourceId: source.id, isExpired: false };
  const live = await db.job.count({ where });
  expect(live).toBeGreaterThan(0);
  await cleanupStaleJobs(new Date(Date.now() + 29 * 86400000));
  expect(await db.job.count({ where })).toBe(live);
  await cleanupStaleJobs(new Date(Date.now() + 31 * 86400000));
  expect(await db.job.count({ where })).toBe(0);
});
