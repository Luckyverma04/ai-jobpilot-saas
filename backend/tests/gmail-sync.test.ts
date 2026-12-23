import { randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ingestionTimes } from '@jobpilot/shared';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
const { mail, page, review } = vi.hoisted(() => ({
  mail: vi.fn(),
  page: vi.fn(),
  review: vi.fn(),
}));
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: mail,
  redactMailSecrets: (value: string) => value,
}));
// Career pages are read through this client. Nothing in this file may reach a real site.
vi.mock('../src/modules/job-sources/http.js', async (original) => ({
  ...(await original<typeof import('../src/modules/job-sources/http.js')>()),
  readText: page,
}));

vi.mock('../src/modules/matching/review.js', async (original) => ({
  ...(await original<typeof import('../src/modules/matching/review.js')>()),
  providerAsync: async () => 'TEST:model',
  reviewBatchWithMeta: review,
}));

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { finishConnection, startConnection } from '../src/modules/ingestion/gmailOAuth.js';
import { robotsAllow } from '../src/modules/ingestion/jobLinks.js';
import { runDueIngestion } from '../src/modules/ingestion/scheduled.js';
import { lookbackDays, syncGmail } from '../src/modules/ingestion/sync.js';
import { score } from '../src/modules/matching/matching.service.js';

const api = request(createApp());
const base = '/api/v1/admin/ingestion';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const saved = { ...env };
type Account = { id: string; token: string };
let admin: Account;
let second: Account;
let user: Account;
/** Moves the clock on, so no two runs start in the same millisecond, and signs in again if needed. */
const call = async (
  method: 'get' | 'post' | 'patch',
  path: string,
  body?: object,
  who = admin,
  status = 200,
) => {
  vi.setSystemTime(Date.now() + 1000);
  const {
    iat: _iat,
    exp: _exp,
    ...claims
  } = jwt.decode(who.token.slice(7)) as Record<string, unknown>;
  who.token = 'Bearer ' + jwt.sign(claims, env.JWT_ACCESS_SECRET, { expiresIn: 60 });
  const req = api[method](base + path).set('Authorization', who.token);
  const res = await (body ? req.send(body) : req);
  expect([path, res.status, res.body.error?.code]).toEqual([path, status, res.body.error?.code]);
  return status === 200 ? res.body.data : res.body.error;
};

// --- A made-up Google ---------------------------------------------------------------------------
/** `listedAt` lets a test make the listing return an email older than its real date. */
type Mail = { from: string; subject: string; html?: string; at: string; listedAt?: string };
const google = {
  mailbox: new Map<string, Mail>(),
  scope: SCOPE,
  address: 'person@gmail.example',
  grant: 'ok' as 'ok' | 'invalid_grant' | 'down',
  fail: new Map<string, number>(),
  failList: 0,
  pageSize: 500,
  calls: [] as { path: string; q?: string; format?: string; token?: string }[],
  issued: 0,
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
async function fakeGoogle(input: string | URL | Request, init: RequestInit = {}) {
  const url = new URL(String(input));
  const form = init.body instanceof URLSearchParams ? init.body : undefined;
  const token = new Headers(init.headers).get('authorization') ?? undefined;
  const call = { path: url.pathname, token } as (typeof google.calls)[number];
  google.calls.push(call);
  if (url.href === 'https://oauth2.googleapis.com/token') {
    if (google.grant === 'down') return reply({}, 503);
    if (google.grant === 'invalid_grant') return reply({ error: 'invalid_grant' }, 400);
    expect(form!.get('client_secret')).toBe('client-secret');
    google.issued++;
    return reply({
      access_token: 'access-' + google.issued,
      ...(form!.get('grant_type') === 'authorization_code' ? { refresh_token: 'refresh-1' } : {}),
      expires_in: 3599,
      scope: google.scope,
    });
  }
  if (url.href === 'https://oauth2.googleapis.com/revoke') return reply({});
  if (url.pathname.endsWith('/profile')) return reply({ emailAddress: google.address });
  if (url.host !== 'gmail.googleapis.com') throw new Error('Unexpected request to ' + url.host);
  if (url.pathname.endsWith('/messages')) {
    call.q = url.searchParams.get('q')!;
    if (google.failList) return reply({}, google.failList);
    const after = Number(call.q.match(/after:(\d+)/)![1]) * 1000;
    const from = call.q.match(/ from:(\S+@\S+)$/)?.[1];
    const ids = [...google.mailbox]
      .filter(([, item]) => Date.parse(item.listedAt ?? item.at) >= after && (!from || item.from.includes(from)))
      .map(([id]) => id)
      .sort()
      .reverse();
    const start = Number(url.searchParams.get('pageToken') ?? 0);
    const next = start + google.pageSize;
    return reply({
      messages: ids.slice(start, next).map((id) => ({ id, threadId: id })),
      ...(next < ids.length ? { nextPageToken: String(next) } : {}),
    });
  }
  const id = url.pathname.split('/').at(-1)!;
  call.format = url.searchParams.get('format')!;
  if (google.fail.has(id)) return reply({}, google.fail.get(id));
  const item = google.mailbox.get(id);
  if (!item) return reply({}, 404);
  return reply({
    id,
    internalDate: String(Date.parse(item.at)),
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: item.from },
        { name: 'Subject', value: item.subject },
      ],
      ...(call.format === 'full'
        ? {
            parts: [
              {
                mimeType: 'text/plain',
                body: {
                  data: Buffer.from('Open in HTML').toString('base64url'),
                },
              },
              {
                mimeType: 'text/html',
                body: {
                  data: Buffer.from(item.html ?? '').toString('base64url'),
                },
              },
            ],
          }
        : {}),
    },
  });
}
const opened = () =>
  google.calls.filter((item) => item.format === 'full').map((item) => item.path.split('/').at(-1));
const a = (href: string, label: string) => `<div><a href="${href}">${label}</a></div>`;
const wipro = (id: number, title: string, place = 'Bengaluru, KA, IN, 560035') =>
  a(`https://careers.wipro.com/job/x-${id}/${id}/?utm_source=J2WEmail`, `${title} - ${place}`);
const shared = (company: string) =>
  `Careers <notification@noreply.jobs2web.com>|New jobs posted from careers.${company}.com`;
const mailOf = (head: string, at: string, html = ''): Mail => {
  const [from, subject] = head.split('|') as [string, string];
  return { from, subject, at, html };
};

const NOW = new Date('2026-12-21T02:40:00Z'); // Monday, 8:10 AM in India
/** Calls the service directly, so the many tests here do not reach the API's own rate limit. */
const connect = async (who = admin) => {
  const { url } = await startConnection(who.id);
  return finishConnection(who.id, new URL(url).searchParams.get('state')!, 'code');
};
/** Sends the same request until the scan is finished, as the page does. */
const syncAll = async (body: object = {}) => {
  let result = await call('post', '/sync', body);
  for (let i = 0; result.remaining && i < 20; i++) result = await call('post', '/sync', body);
  return result;
};
const titles = async () =>
  (
    await db.job.findMany({
      where: { importedById: admin.id },
      orderBy: { title: 'asc' },
    })
  ).map((job) => job.title);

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
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  Object.assign(env, {
    ADMIN_EMAILS: ['admin@example.org', 'second@example.org'],
    GMAIL_OAUTH_CLIENT_ID: 'client-id',
    GMAIL_OAUTH_CLIENT_SECRET: 'client-secret',
    AI_CONFIG_ENCRYPTION_KEY: '1'.repeat(64),
    CRON_SECRET: 'cron-secret-for-tests-minimum-32-characters',
    APP_BASE_URL: 'https://jobs.example.org',
  });
  const signup = async (email: string) => {
    const res = await api
      .post('/api/v1/auth/signup')
      .send({ email, fullName: 'Test User', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
      .expect(201);
    const { id } = await db.user.update({
      where: { email },
      data: { emailVerified: true },
    });
    return { id, token: 'Bearer ' + res.body.data.accessToken };
  };
  admin = await signup('admin@example.org');
  second = await signup('second@example.org');
  user = await signup('user@example.org');
}, 60000);
afterAll(async () => {
  Object.assign(env, saved);
  vi.useRealTimers();
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(async () => {
  vi.setSystemTime(NOW);
  // These scenarios cover several weeks of mail. The 7-day default is tested in 'lookback window'.
  env.EMAIL_SYNC_LOOKBACK_DAYS = 90;
  Object.assign(google, {
    mailbox: new Map(),
    scope: SCOPE,
    address: 'person@gmail.example',
    grant: 'ok',
    fail: new Map(),
    failList: 0,
    pageSize: 500,
    calls: [],
  });
  mail.mockReset().mockResolvedValue({ delivered: true, recipients: 1 });
  review.mockReset().mockResolvedValue({
    accepted: new Map(),
    vendor: null,
    model: null,
    aiFailure: null,
  });
  page.mockReset().mockRejectedValue(new Error('Source returned HTTP 500'));
  vi.stubGlobal('fetch', vi.fn(fakeGoogle));
  for (const { id: userId } of [admin, second]) {
    await db.job.deleteMany({ where: { importedById: userId } });
    for (const table of [
      'jobAlertDelivery',
      'gmailSyncRun',
      'emailMessage',
      'recruitmentSource',
      'ingestionSettings',
      'gmailConnection',
      'gmailAuthState',
    ] as const)
      await (db[table] as { deleteMany(args: object): Promise<unknown> }).deleteMany({
        where: { userId },
      });
  }
});
afterEach(() => vi.unstubAllGlobals());

describe('Gmail connection', () => {
  it('asks Google for read-only access and stores encrypted tokens', async () => {
    const { url } = await call('post', '/gmail/start', {});
    const params = new URL(url).searchParams;
    expect(url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    expect(Object.fromEntries(params)).toMatchObject({
      scope: SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      code_challenge_method: 'S256',
      redirect_uri: 'https://jobs.example.org/admin/ingestion',
    });
    const state = params.get('state')!;
    // Another administrator cannot use this sign-in, and neither can a changed state.
    await call('post', '/gmail/callback', { state, code: 'code' }, second, 400);
    await call(
      'post',
      '/gmail/callback',
      { state: (state.startsWith('x') ? 'y' : 'x') + state.slice(1), code: 'code' },
      admin,
      400,
    );
    expect(await call('post', '/gmail/callback', { state, code: 'code' })).toEqual({
      connected: true,
    });
    await call('post', '/gmail/callback', { state, code: 'code' }, admin, 400);
    const row = await db.gmailConnection.findUniqueOrThrow({
      where: { userId: admin.id },
    });
    expect(row.emailAddress).toBe('person@gmail.example');
    expect(row.access + row.refresh).not.toMatch(/access-|refresh-1/);
    const overview = await call('get', '');
    expect(overview.gmail).toMatchObject({
      status: 'CONNECTED',
      emailAddress: 'person@gmail.example',
    });
    expect(JSON.stringify(overview)).not.toMatch(/v1:|access-|refresh-1/);
  });

  it('is only for administrators, and says when it is not configured', async () => {
    for (const path of ['/gmail/start', '/gmail/callback', '/gmail/disconnect', '/sync', '/digest'])
      await call('post', path, {}, user, 403);
    env.GMAIL_OAUTH_CLIENT_SECRET = undefined;
    try {
      expect((await call('post', '/gmail/start', {}, admin, 503)).code).toBe(
        'GMAIL_NOT_CONFIGURED',
      );
      expect((await call('get', '')).oauthReady).toBe(false);
    } finally {
      env.GMAIL_OAUTH_CLIENT_SECRET = 'client-secret';
    }
  });

  it('refuses a sign-in without the Gmail permission', async () => {
    google.scope = 'openid';
    const { url } = await call('post', '/gmail/start', {});
    const state = new URL(url).searchParams.get('state')!;
    expect((await call('post', '/gmail/callback', { state, code: 'code' }, admin, 400)).code).toBe(
      'GMAIL_PERMISSION_MISSING',
    );
    expect(google.calls.at(-1)!.path).toBe('/revoke');
    expect(await db.gmailConnection.count()).toBe(0);
  });

  it('renews access automatically, and asks to reconnect only when Google ends the grant', async () => {
    await connect();
    const expire = () =>
      db.gmailConnection.update({
        where: { userId: admin.id },
        data: { expiresAt: new Date(+NOW - 1000) },
      });
    await expire();
    expect((await syncAll()).status).toBe('SUCCEEDED');
    expect(google.calls.at(-1)!.token).toBe('Bearer access-' + google.issued);
    await expire();
    google.grant = 'down';
    expect(await syncAll()).toMatchObject({
      status: 'FAILED',
      errorCode: 'GMAIL_UNAVAILABLE',
    });
    expect((await call('get', '')).gmail.status).toBe('CONNECTED');
    google.grant = 'invalid_grant';
    expect(await syncAll()).toMatchObject({
      status: 'FAILED',
      errorCode: 'GMAIL_REAUTHORIZE',
    });
    expect((await call('get', '')).gmail.status).toBe('NEEDS_RECONNECT');
    expect((await call('post', '/sync', {}, admin, 409)).code).toBe('GMAIL_REAUTHORIZE');
    await vi.waitFor(async () =>
      expect(
        await db.notification.count({
          where: { userId: admin.id, title: 'Reconnect Gmail' },
        }),
      ).toBe(1),
    );
    google.grant = 'ok';
    await connect();
    expect((await syncAll()).status).toBe('SUCCEEDED');
  });
});

const fill = () => {
  const add = (id: string, item: Mail) => google.mailbox.set(id, item);
  add(
    'm01',
    mailOf(
      shared('wipro'),
      '2026-12-01T02:00:00Z',
      wipro(1001, 'Java Developer') + wipro(1002, 'Java Developer'),
    ),
  );
  add(
    'm02',
    mailOf(
      shared('wipro'),
      '2026-12-08T02:00:00Z',
      wipro(1002, 'Java Developer') + wipro(1003, 'Backend Developer'),
    ),
  );
  add('m03', mailOf(shared('wipro'), '2026-12-15T02:00:00Z', wipro(1004, 'HR Manager')));
  add(
    'm04',
    mailOf(
      shared('yash'),
      '2026-12-10T02:00:00Z',
      a('https://careers.yash.com/job/y/2001/', 'React Developer - Indore, MP, IN, 452001'),
    ),
  );
  add(
    'm05',
    mailOf(
      'Naukri <jobalert@naukri.com>|3 new jobs for you',
      '2026-12-11T02:00:00Z',
      a(
        'https://www.naukri.com/job-listings-node-developer-hooli-pune-2-to-5-years-091226500001?src=x',
        'Node Developer',
      ) + '<div>Hooli</div><div>2-5 Yrs</div><div>Pune</div>',
    ),
  );
  add(
    'm06',
    mailOf(
      'Infosys Careers <careers@infosys.com>|Your application for Engineer',
      '2026-12-12T02:00:00Z',
      'private application text',
    ),
  );
  add(
    'm07',
    mailOf(
      'TCS Careers <careers@tcs.com>|Welcome to TCS Careers',
      '2026-12-13T02:00:00Z',
      'private welcome text',
    ),
  );
  add(
    'm08',
    mailOf(
      'Acme Careers <careers@acme.com>|Your OTP is 551234',
      '2026-12-14T02:00:00Z',
      'private code',
    ),
  );
  add('m09', mailOf(shared('wipro'), '2026-08-01T02:00:00Z', wipro(9999, 'Old Developer')));
};

describe('scan', () => {
  it('discovers the real senders, separates them, and extracts each job once', async () => {
    fill();
    google.pageSize = 3;
    await connect();
    expect(await syncAll()).toMatchObject({
      status: 'SUCCEEDED',
      emailsChecked: 8,
      jobsAdded: 6,
    });
    const overview = await call('get', '');
    const by = Object.fromEntries(
      overview.sources.map((row: { companyName: string }) => [row.companyName, row]),
    );
    expect(Object.keys(by).sort()).toEqual(['Infosys', 'Naukri', 'TCS', 'Wipro', 'YASH']);
    expect(by.Wipro).toMatchObject({
      category: 'CONFIRMED_ALERTS',
      alertEmails: 3,
      jobs: 4,
      averageGapDays: 7,
      directLinks: true,
      lastEmailAt: '2026-12-15T02:00:00.000Z',
    });
    expect(by.YASH).toMatchObject({
      category: 'CONFIRMED_ALERTS',
      jobs: 1,
      senderEmail: 'notification@noreply.jobs2web.com',
    });
    expect(by.Infosys).toMatchObject({
      category: 'APPLICATION_UPDATES',
      jobs: 0,
    });
    expect(by.TCS).toMatchObject({ category: 'REGISTRATION', jobs: 0 });
    expect(overview.totals).toMatchObject({
      alertCompanies: 3,
      jobs: 6,
      duplicatesPrevented: 1,
    });
    // Two different openings with the same title stay separate.
    expect(await titles()).toEqual([
      'Backend Developer',
      'HR Manager',
      'Java Developer',
      'Java Developer',
      'Node Developer',
      'React Developer',
    ]);
    // Only alert-like emails were opened, and nothing older than 90 days was listed.
    expect(opened().sort()).toEqual(['m01', 'm02', 'm03', 'm04', 'm05']);
    const all = (await call('get', '/jobs')).items as { title: string; missingSkills: string[] }[];
    expect(all[0]!.title).toBe('HR Manager'); // the newest alert first
    expect(all.find((job) => job.title === 'React Developer')!.missingSkills).toEqual(['React']);
    const jobs = (await call('get', '/jobs?q=node')).items;
    expect(jobs).toMatchObject([
      {
        companyName: 'Hooli',
        location: 'Pune',
        experience: '2-5 Yrs',
        externalJobId: '091226500001',
        closed: false,
      },
    ]);
    // No email text is kept anywhere.
    const rows = await db.emailMessage.findMany();
    expect(JSON.stringify(rows)).not.toMatch(/private|OTP|New jobs/);
    const job = await db.job.findFirstOrThrow({
      where: { title: 'Backend Developer' },
    });
    expect(job).toMatchObject({
      postedAt: null,
      importedById: admin.id,
      sourcePlatform: 'MANUAL_IMPORT',
    });
  });

  it('keeps found jobs private, and scores them without AI', async () => {
    fill();
    await connect();
    await syncAll();
    const job = await db.job.findFirstOrThrow({
      where: { title: 'Backend Developer' },
    });
    expect((await call('get', '/jobs', undefined, second)).total).toBe(0);
    await api
      .get('/api/v1/jobs/' + job.id)
      .set('Authorization', user.token)
      .expect(404);
    await api
      .get('/api/v1/jobs/' + job.id)
      .set('Authorization', admin.token)
      .expect(200);
    const matches = await db.jobMatch.findMany({ where: { userId: admin.id } });
    expect(matches).toHaveLength(6);
    expect(await db.notification.count({ where: { title: 'Strong matches found' } })).toBe(0);
    expect(review).not.toHaveBeenCalled();
    expect(google.calls.every((item) => /^\/(token|gmail)/.test(item.path))).toBe(true);
  });

  it('never sends mailbox jobs to an AI provider, while other jobs still use it', async () => {
    fill();
    await connect();
    await db.userSkill.create({ data: { userId: admin.id, name: 'React' } });
    await syncAll();
    const source = await db.jobSource.create({
      data: {
        type: 'REMOTIVE',
        name: 'Remotive',
        baseUrl: 'https://remotive.example/',
      },
    });
    const company = await db.company.create({
      data: { name: 'Public Co', normalizedName: 'public co' },
    });
    const open = await db.job.create({
      data: {
        companyId: company.id,
        title: 'React Developer',
        description: 'React and Node.js',
        skills: ['React', 'Node.js'],
        externalId: 'p1',
        fingerprint: 'p1',
        sourceId: source.id,
        sourcePlatform: 'REMOTIVE',
        jobUrl: 'https://remotive.example/1',
        applyUrl: 'https://remotive.example/1',
      },
    });
    const gmailJobs = await db.job.findMany({
      where: { importedById: admin.id },
      select: { id: true },
    });
    await db.jobMatch.deleteMany({ where: { userId: admin.id } });
    review.mockClear();
    await score(
      admin.id,
      { jobIds: gmailJobs.map((job) => job.id), forceRecalculate: true },
      { skipRunCount: true },
    );
    expect(await db.jobMatch.count({ where: { userId: admin.id } })).toBe(6);
    expect(review).not.toHaveBeenCalled();
    await score(
      admin.id,
      {
        jobIds: [open.id, ...gmailJobs.map((job) => job.id)],
        forceRecalculate: true,
      },
      { skipRunCount: true },
    );
    expect(review).toHaveBeenCalledTimes(1);
    expect(review.mock.calls[0]![0].map((item: { title: string }) => item.title)).toEqual([
      'React Developer',
    ]);
    expect(review.mock.calls[0]![0]).toHaveLength(1);
    await db.job.delete({ where: { id: open.id } });
  });

  it('is not finished until the jobs are scored, even when time runs out just before', async () => {
    google.mailbox.set(
      'm01',
      mailOf(
        shared('yash'),
        '2026-12-10T02:00:00Z',
        a('https://careers.yash.com/job/y/2001/', 'React Developer'),
      ),
    );
    await connect();
    page.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 60000);
      throw new Error('Source returned HTTP 500');
    });
    expect(await call('post', '/sync', {})).toMatchObject({ status: 'RUNNING', remaining: 1 });
    expect(await db.jobMatch.count({ where: { userId: admin.id } })).toBe(0);
    expect(await call('post', '/sync', {})).toMatchObject({ status: 'SUCCEEDED', remaining: 0 });
    expect(await db.jobMatch.count({ where: { userId: admin.id } })).toBe(1);
  });

  it('continues from its checkpoint, so later runs read only new email', async () => {
    fill();
    await connect();
    await syncAll();
    google.mailbox.set(
      'm10',
      mailOf(
        shared('wipro'),
        '2026-12-23T02:00:00Z',
        wipro(1003, 'Backend Developer') + wipro(1005, 'Python Developer'),
      ),
    );
    vi.setSystemTime(new Date('2026-12-24T03:00:00Z'));
    google.calls = [];
    expect(await syncAll()).toMatchObject({ emailsChecked: 1, jobsAdded: 1 });
    expect(google.calls.find((item) => item.q)!.q).toMatch(/after:17977344\d\d /);
    expect(opened()).toEqual(['m10']);
    // Reading the whole period again finds the same jobs, not copies of them.
    await syncAll({ history: true });
    expect(await db.job.count({ where: { importedById: admin.id } })).toBe(7);
  });

  it('does not move the checkpoint when listing fails, and recovers later', async () => {
    fill();
    await connect();
    google.failList = 500;
    expect(await syncAll()).toMatchObject({
      status: 'FAILED',
      errorCode: 'GMAIL_UNAVAILABLE',
    });
    expect((await db.gmailConnection.findFirstOrThrow()).syncedThrough).toBeNull();
    google.failList = 0;
    expect(await syncAll()).toMatchObject({
      status: 'SUCCEEDED',
      jobsAdded: 6,
    });
  });

  it('retries a failing email, reports it, and tries again on request', async () => {
    fill();
    google.fail.set('m04', 500);
    await connect();
    await syncAll();
    for (let day = 22; day < 27; day++) {
      vi.setSystemTime(new Date(`2026-12-${day}T03:00:00Z`));
      await syncAll();
    }
    // Everything else was saved long before the broken email gave up.
    expect(await db.job.count({ where: { importedById: admin.id } })).toBe(5);
    const row = await db.emailMessage.findFirstOrThrow({
      where: { gmailMessageId: 'm04' },
    });
    expect(row.status === 'FAILED' || row.attempts > 0).toBe(true);
    await db.emailMessage.update({
      where: { id: row.id },
      data: { status: 'FAILED' },
    });
    expect((await call('get', '')).totals.emailsFailed).toBe(1);
    google.fail.clear();
    expect(await syncAll()).toMatchObject({ jobsAdded: 1 });
  });

  it('slows down at the Gmail quota and carries on with the same run', async () => {
    fill();
    google.fail.set('m05', 429);
    await connect();
    const first = await call('post', '/sync', {});
    expect(first).toMatchObject({
      status: 'RUNNING',
      retryInSeconds: 60,
      errorCode: null,
    });
    expect(first.remaining).toBeGreaterThan(0);
    expect((await call('get', '')).run.status).toBe('RUNNING');
    google.fail.clear();
    expect(await syncAll()).toMatchObject({
      status: 'SUCCEEDED',
      emailsChecked: 8,
    });
    expect(await db.gmailSyncRun.count()).toBe(1);
  });

  it('runs once at a time, and stops saving after a disconnect', async () => {
    fill();
    await connect();
    const results = await Promise.allSettled(
      [1, 2].map(() => syncGmail(admin.id, { trigger: 'MANUAL' })),
    );
    expect(results.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected']);
    google.mailbox.set(
      'm11',
      mailOf(shared('wipro'), '2026-12-21T02:30:00Z', wipro(1100, 'Late Developer')),
    );
    const original = fakeGoogle;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const response = await original(input, init);
        if (String(input).includes('format=full'))
          await db.gmailConnection.deleteMany({ where: { userId: admin.id } });
        return response;
      }),
    );
    expect((await call('post', '/sync', {})).status).toBe('FAILED');
    expect(await titles()).not.toContain('Late Developer');
  });

  it('skips companies that are switched off and can read one company alone', async () => {
    fill();
    await connect();
    await syncAll();
    const source = await db.recruitmentSource.findFirstOrThrow({
      where: { companyName: 'Naukri' },
    });
    await call('patch', '/sources/' + source.id, { enabled: false });
    google.mailbox.set(
      'm12',
      mailOf(
        'Naukri <jobalert@naukri.com>|New jobs',
        '2026-12-21T02:30:00Z',
        a('https://www.naukri.com/job-listings-data-engineer-x-211226500009', 'Data Engineer'),
      ),
    );
    google.calls = [];
    await syncAll();
    expect(opened()).toEqual([]);
    await call('patch', '/sources/' + source.id, { enabled: true });
    expect(await syncAll({ sourceId: source.id })).toMatchObject({
      jobsAdded: 1,
    });
    expect(google.calls.at(-1)!.path).toContain('m12');
    await call('post', '/sync', { sourceId: source.id }, second, 409);
  });

  it('keeps a group chosen by the administrator', async () => {
    google.mailbox.set(
      'm01',
      mailOf(
        'Acme Careers <careers@acme.com>|New job openings',
        '2026-12-10T02:00:00Z',
        '<p>No links here</p>',
      ),
    );
    await connect();
    await syncAll();
    const source = await db.recruitmentSource.findFirstOrThrow();
    expect(source).toMatchObject({ companyName: 'Acme', category: 'POSSIBLE' });
    await call('patch', '/sources/' + source.id, { category: 'REGISTRATION' });
    google.mailbox.set(
      'm02',
      mailOf(
        'Acme Careers <careers@acme.com>|New job openings',
        '2026-12-21T02:00:00Z',
        a('https://acme.com/jobs/501', 'Web Developer'),
      ),
    );
    await syncAll();
    expect((await db.recruitmentSource.findFirstOrThrow()).category).toBe('REGISTRATION');
    expect(await titles()).toEqual(['Web Developer']);
  });
});

describe('lookback window', () => {
  beforeEach(() => {
    env.EMAIL_SYNC_LOOKBACK_DAYS = 7;
  });

  it('lists and opens only email from the last 7 days by default', async () => {
    fill();
    await connect();
    const result = await syncAll();
    expect(result.status).toBe('SUCCEEDED');
    const since = +NOW - 7 * 86_400_000;
    const queries = google.calls.filter((item) => item.q).map((item) => item.q!);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries)
      expect(Number(q.match(/after:(\d+)/)![1]) * 1000).toBeGreaterThanOrEqual(since - 1000);
    const recent = [...google.mailbox].filter(([, m]) => Date.parse(m.at) >= since).map(([id]) => id);
    expect(recent.length).toBeLessThan(google.mailbox.size);
    expect(opened().length).toBeGreaterThan(0);
    for (const id of opened()) expect(recent).toContain(id);
    expect(result.emailsChecked).toBe(recent.length);
  });

  it('skips an older email the listing still returns, before downloading it', async () => {
    google.mailbox.set('old', {
      ...mailOf(shared('wipro'), '2026-11-20T02:00:00Z', wipro(9001, 'Go Developer')),
      listedAt: '2026-12-20T02:00:00Z',
    });
    await connect();
    expect(await syncAll()).toMatchObject({ status: 'SUCCEEDED', emailsChecked: 0, jobsAdded: 0 });
    expect(opened()).not.toContain('old');
    expect(await db.emailMessage.findFirst({ where: { gmailMessageId: 'old' } })).toMatchObject({
      status: 'IGNORED',
      errorCode: 'OUTSIDE_WINDOW',
    });
    expect(await titles()).toEqual([]);
  });

  it('caps the admin history setting at the server lookback', () => {
    expect(lookbackDays(90)).toBe(7);
    expect(lookbackDays(30)).toBe(7);
    env.EMAIL_SYNC_LOOKBACK_DAYS = 30;
    expect(lookbackDays(7)).toBe(7);
    expect(lookbackDays(90)).toBe(30);
  });
});

describe('career pages', () => {
  const posting = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: 'Backend Developer',
    datePosted: '2026-12-05',
    validThrough: '2027-01-20',
    hiringOrganization: { name: 'Wipro' },
    description: '<p>Build Node.js and PostgreSQL services. 3-5 years experience required.</p>',
  };
  it('adds details where the site allows it, and never requests blocked sites', async () => {
    fill();
    page.mockImplementation(async (url: string, _signal, _max, _follow, onRedirect) => {
      if (url === 'https://careers.yash.com/robots.txt') return 'User-agent: *\nDisallow: /job/';
      if (url.endsWith('/robots.txt')) throw new Error('Source returned HTTP 404');
      if (url.endsWith('/1003/'))
        return `<script type="application/ld+json">${JSON.stringify(posting)}</script>`;
      if (url.endsWith('/1002/')) throw new Error('Source returned HTTP 404');
      if (url.endsWith('/1001/')) onRedirect(new URL('https://careers.wipro.com/login?next=1'));
      return '<html><title>Careers</title></html>';
    });
    await connect();
    await syncAll();
    const requested = page.mock.calls.map(([url]) => String(url));
    expect(requested.some((url) => /naukri|linkedin/.test(url))).toBe(false);
    expect(requested).not.toContain('https://careers.yash.com/job/y/2001/');
    const job = await db.job.findFirstOrThrow({
      where: { jobUrl: { endsWith: '/1003/' } },
    });
    expect(job.description).toContain('PostgreSQL');
    expect(job.postedAt?.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(job.applicationDeadline?.toISOString()).toBe('2027-01-20T00:00:00.000Z');
    const items = (await call('get', '/jobs')).items as {
      applyUrl: string;
      loginRequired: boolean;
      closed: boolean;
    }[];
    const at = (end: string) => items.find((item) => item.applyUrl.endsWith(end))!;
    expect(at('/1001/').loginRequired).toBe(true);
    expect(at('/1002/').closed).toBe(true);
    // Pages are read once.
    page.mockClear();
    await syncAll();
    expect(page).not.toHaveBeenCalled();
  });

  it('finds the page behind a tracking link by its redirect alone', async () => {
    google.mailbox.set(
      'm01',
      mailOf(
        'Acme Careers <careers@acme.com>|Job alert',
        '2026-12-20T02:00:00Z',
        a('https://click.acme.com/ls/abc123', 'Data Engineer') +
          a('https://evil.example/abc', 'Cloud Engineer'),
      ),
    );
    page.mockImplementation(async (url: string, _signal, _max, _follow, onRedirect) => {
      if (url === 'https://click.acme.com/ls/abc123')
        onRedirect(new URL('https://jobs.acme.com/jobs/7788?utm_source=mail&uid=me'));
      throw new Error('Source returned HTTP 403');
    });
    await connect();
    await syncAll();
    const jobs = await db.job.findMany({
      where: { importedById: admin.id },
      orderBy: { title: 'asc' },
    });
    expect(jobs.map((job) => [job.title, job.applyUrl])).toEqual([
      ['Cloud Engineer', 'https://evil.example/abc'],
      ['Data Engineer', 'https://jobs.acme.com/jobs/7788'],
    ]);
    expect(page.mock.calls.map(([url]) => String(url))).not.toContain('https://evil.example/abc');
  });

  it('follows robots.txt rules', () => {
    const robots =
      'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /job/\nAllow: /job/public\nDisallow: /*?print=';
    expect(robotsAllow(robots, '/job/1')).toBe(false);
    expect(robotsAllow(robots, '/job/public/1')).toBe(true);
    expect(robotsAllow(robots, '/careers/1')).toBe(true);
    expect(robotsAllow(robots, '/careers/1?print=1')).toBe(false);
    expect(robotsAllow('', '/anything')).toBe(true);
    const end = 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /exact$';
    expect(robotsAllow(end, '/a/b.pdf')).toBe(false);
    expect(robotsAllow(end, '/a/b.pdf?x=1')).toBe(true);
    expect(robotsAllow(end, '/exact')).toBe(false);
    expect(robotsAllow(end, '/exactly')).toBe(true);
    expect(robotsAllow('User-agent: *\nDisallow:', '/anything')).toBe(true);
  });
});

describe('weekly digest', () => {
  it('sends relevant jobs once, to the chosen address', async () => {
    fill();
    await connect();
    await syncAll();
    await call('patch', '/settings', { digestRecipient: 'me@example.org' });
    mail.mockResolvedValueOnce({ delivered: false, recipients: 0 });
    expect(await call('post', '/digest', {})).toEqual({
      status: 'FAILED',
      jobs: 5,
    });
    expect(await db.jobAlertDelivery.count()).toBe(0);
    expect(await call('post', '/digest', {})).toEqual({
      status: 'SENT',
      jobs: 5,
    });
    const { to, subject, text } = mail.mock.calls.at(-1)![0];
    expect([to, subject]).toEqual([
      'me@example.org',
      'Weekly job digest: 5 new jobs from 3 companies',
    ]);
    for (const part of [
      'WIPRO',
      'Backend Developer',
      'https://careers.wipro.com/job/x-1003/1003/',
      'Experience: 2-5 Yrs',
      'Apply by: not stated',
      'NEW COMPANIES SENDING JOB ALERTS',
      '- YASH',
      '1 other job outside your preferred roles',
    ])
      expect(text).toContain(part);
    expect(text).not.toContain('HR Manager');
    vi.setSystemTime(new Date('2026-12-24T02:40:00Z'));
    google.mailbox.set(
      'm10',
      mailOf(
        shared('wipro'),
        '2026-12-23T02:00:00Z',
        wipro(1003, 'Backend Developer') + wipro(1200, 'Python Developer'),
      ),
    );
    await syncAll();
    expect(await call('post', '/digest', {})).toEqual({
      status: 'SENT',
      jobs: 1,
    });
    expect(await call('post', '/digest', {})).toEqual({
      status: 'NOTHING_NEW',
      jobs: 0,
    });
    expect(mail).toHaveBeenCalledTimes(3);
  });

  it('is sent once when two runs overlap', async () => {
    fill();
    await connect();
    await syncAll();
    const results = await Promise.all([call('post', '/digest', {}), call('post', '/digest', {})]);
    expect(results.filter((item) => item.status === 'SENT')).toHaveLength(1);
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe('schedule', () => {
  const run = '/api/v1/internal/ingestion/run';
  const tick = async (at: string) => {
    vi.setSystemTime(new Date(at));
    google.calls = [];
    return runDueIngestion(50000);
  };
  it('has a cron entry for every time that can be chosen, and leaves maintenance alone', () => {
    const { crons } = JSON.parse(readFileSync('../vercel.json', 'utf8')) as {
      crons: { path: string; schedule: string }[];
    };
    expect(crons.filter((item) => item.path === '/api/v1/internal/maintenance/run')).toEqual([
      { path: '/api/v1/internal/maintenance/run', schedule: '30 2 * * *' },
    ]);
    const times = crons
      .filter((item) => item.path === run)
      .map(({ schedule }) => {
        const [minute, hour] = schedule.split(' ').map(Number);
        const at = hour! * 60 + minute! + 330;
        return `${String(Math.floor(at / 60) % 24).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
      });
    expect(times).toEqual([...ingestionTimes]);
  });

  it('needs the cron secret and never starts the job provider sync', async () => {
    await api.get(run).expect(401);
    await api.get(run).set('Authorization', 'Bearer wrong').expect(401);
    await api
      .delete(run)
      .set('Authorization', 'Bearer ' + env.CRON_SECRET)
      .expect(405);
    await api
      .get(run)
      .set('Authorization', 'Bearer ' + env.CRON_SECRET)
      .expect(200);
    // The same secret must not start maintenance, which synchronizes the job providers.
    await api.get('/api/v1/internal/maintenance/run').expect(401);
    const res = await api
      .get('/api/v1/internal/maintenance/run')
      .set('Authorization', 'Bearer ' + env.CRON_SECRET)
      .expect(200);
    expect(res.body.data).toEqual({ status: 'DISABLED' });
    expect(await db.maintenanceRun.count()).toBe(0);
  });

  it('synchronizes on Monday and Thursday, then sends one digest on Monday', async () => {
    fill();
    vi.setSystemTime(new Date('2026-12-19T06:00:00Z')); // Saturday
    await connect();
    await syncAll();
    expect(await tick('2026-12-20T02:35:00Z')).toEqual({
      synchronized: 0,
      digests: 0,
      failed: 0,
    });
    expect(google.calls).toEqual([]);
    // Vercel may start the 8:00 entry a little early.
    expect(await tick('2026-12-21T02:05:00Z')).toEqual({
      synchronized: 1,
      digests: 1,
      failed: 0,
    });
    expect(await tick('2026-12-21T03:31:00Z')).toEqual({
      synchronized: 0,
      digests: 0,
      failed: 0,
    });
    expect(await tick('2026-12-22T02:31:00Z')).toEqual({
      synchronized: 0,
      digests: 0,
      failed: 0,
    });
    expect(await tick('2026-12-24T02:31:00Z')).toEqual({
      synchronized: 1,
      digests: 0,
      failed: 0,
    });
    // A missed Monday is made up at the next check.
    expect(await tick('2026-12-29T02:31:00Z')).toMatchObject({
      synchronized: 1,
    });
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it('respects pause, tries failures again, and lets the digest wait for the sync', async () => {
    fill();
    vi.setSystemTime(new Date('2026-12-19T06:00:00Z'));
    await connect();
    await call('patch', '/settings', {
      syncPaused: true,
      digestEnabled: false,
    });
    expect(await tick('2026-12-21T02:35:00Z')).toEqual({
      synchronized: 0,
      digests: 0,
      failed: 0,
    });
    await call('patch', '/settings', {
      syncPaused: false,
      digestEnabled: true,
    });
    google.failList = 500;
    expect(await tick('2026-12-21T02:36:00Z')).toEqual({
      synchronized: 0,
      digests: 0,
      failed: 1,
    });
    google.failList = 0;
    expect(await tick('2026-12-21T03:31:00Z')).toEqual({
      synchronized: 1,
      digests: 1,
      failed: 0,
    });
    expect(mail.mock.calls[0]![0].to).toBe('admin@example.org');
  });

  it('tries a failed email again at the next daily check', async () => {
    fill();
    google.fail.set('m04', 500);
    vi.setSystemTime(new Date('2026-12-21T02:30:00Z'));
    await connect();
    await syncAll();
    google.fail.clear();
    expect(await tick('2026-12-22T03:31:00Z')).toMatchObject({ synchronized: 1 });
    expect(await titles()).toContain('React Developer');
    expect(await tick('2026-12-22T06:31:00Z')).toMatchObject({ synchronized: 0 });
  });

  it('stops for someone who is no longer an administrator', async () => {
    fill();
    vi.setSystemTime(new Date('2026-12-19T06:00:00Z'));
    await connect();
    env.ADMIN_EMAILS = ['second@example.org'];
    try {
      expect(await tick('2026-12-21T02:35:00Z')).toEqual({
        synchronized: 0,
        digests: 0,
        failed: 0,
      });
    } finally {
      env.ADMIN_EMAILS = ['admin@example.org', 'second@example.org'];
    }
  });
});

describe('retention and deletion', () => {
  it('drops email references after 90 days, but keeps jobs and companies', async () => {
    fill();
    await connect();
    await syncAll();
    vi.setSystemTime(new Date('2027-03-20T02:35:00Z'));
    google.mailbox.clear();
    await runDueIngestion(50000);
    expect(await db.emailMessage.count()).toBe(0);
    expect(await db.recruitmentSource.count()).toBe(5);
    const jobs = await db.job.findMany({ where: { importedById: admin.id } });
    expect(jobs).toHaveLength(6);
    expect(jobs.every((job) => job.isExpired)).toBe(true);
  });

  it('disconnects with or without deleting the data, and keeps saved jobs', async () => {
    fill();
    await connect();
    await syncAll();
    await call('post', '/gmail/disconnect', { deleteData: false });
    expect(google.calls.at(-1)!.path).toBe('/revoke');
    expect(await db.gmailConnection.count()).toBe(0);
    expect((await call('get', '')).sources).toHaveLength(5);
    const kept = await db.job.findFirstOrThrow({
      where: { title: 'Backend Developer' },
    });
    await db.savedJob.create({ data: { userId: admin.id, jobId: kept.id } });
    await call('post', '/gmail/disconnect', { deleteData: true });
    expect(await titles()).toEqual(['Backend Developer']);
    for (const table of [
      'recruitmentSource',
      'emailMessage',
      'jobEmailReference',
      'gmailSyncRun',
    ] as const)
      expect(await (db[table] as { count(): Promise<number> }).count()).toBe(0);
    const audit = JSON.stringify(await db.adminAuditEvent.findMany());
    expect(audit).not.toMatch(/wipro|yash|naukri|person@gmail/i);
  });
});
