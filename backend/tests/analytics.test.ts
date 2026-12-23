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

import {
  AdminFootprintReport,
  DashboardAnalyticsSchema,
  NotificationListResponseSchema,
} from '@jobpilot/shared';
import { env } from '../src/config/env.js';
// Browser automation is off by default. This suite exercises it, so switch it on here only.
beforeAll(() => {
  env.ENABLE_AUTO_APPLY = true;
});
afterAll(() => {
  env.ENABLE_AUTO_APPLY = false;
});
import { execute } from '../src/modules/automation/browser.js';
vi.mock('../src/modules/automation/browser.js', () => ({ execute: vi.fn() }));
const dashboard = '/api/v1/analytics/dashboard';
const inbox = '/api/v1/notifications';
it('scopes analytics and workflow notifications across accounts', async () => {
  const first = (await signup('first@example.org')).body.data;
  const userId = first.user.id;
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  const a = 'Bearer ' + first.accessToken,
    b = 'Bearer ' + (await signup('second@example.org')).body.data.accessToken;
  await db.user.update({where:{email:'second@example.org'},data:{emailVerified:true}});
  const get = (path: string, token = a) => api.get(path).set('Authorization', token);
  const post = (path: string, body = {}, token = a) =>
    api.post(path).set('Authorization', token).send(body);
  const stats = async (token = a, range = 30) =>
    DashboardAnalyticsSchema.parse(
      (await get(dashboard + '?rangeDays=' + range, token).expect(200)).body.data,
    );
  const notifications = async (token = a, query = '') =>
    NotificationListResponseSchema.parse((await get(inbox + query, token).expect(200)).body.data);
  await api.get(dashboard).expect(401);
  await get(dashboard + '?userId=' + userId, b).expect(400);
  await get(dashboard + '?rangeDays=15').expect(400);
  await get(inbox + '?userId=' + userId, b).expect(400);
  const empty = await stats();
  expect(empty.dailyActivity).toHaveLength(30);
  expect(empty.kpis).toMatchObject({
    matchedJobsCount: 0,
    interviewRatePct: 0,
    totalApplications: 0,
    averageMatchScore: 0,
  });
  expect(empty.topMissingSkills).toEqual([]);
  const url = 'https://jobs.lever.co/example/';
  const source = await db.jobSource.create({ data: { name: 'Test', type: 'LEVER', baseUrl: url } });
  await db.userSkill.create({ data: { userId, name: 'SQL' } });
  const ids: string[] = [];
  for (const [i, skills] of [['SQL'], ['SQL', 'Java'], ['java', 'Python']].entries()) {
    const job = await db.job.create({
      data: {
        sourceId: source.id,
        sourcePlatform: 'LEVER',
        externalId: String(i),
        title: 'Engineer ' + i,
        skills,
        description: '',
        applyUrl: url + i,
        jobUrl: url + i,
        fingerprint: 'analytics' + i,
      },
    });
    ids.push(job.id);
  }
  await post('/api/v1/matches/score', { jobIds: ids }).expect(200);
  await post('/api/v1/matches/score', { jobIds: ids }).expect(200);
  expect((await notifications()).unreadCount).toBe(1);
  await post('/api/v1/jobs/' + ids[0] + '/save').expect(200);
  await db.jobPreference.update({
    where: { userId },
    data: { automationState: 'ACTIVE', submissionMode: 'AUTO_SUBMIT' },
  });
  const app = '/api/v1/applications';
  const id = (await post(app + '/generate', { jobId: ids[0] }).expect(200)).body.data.id;
  vi.mocked(execute).mockResolvedValueOnce({ reason: 'Login required' });
  await post(app + '/' + id + '/automate').expect(200);
  expect((await stats()).kpis.needsManualActionCount).toBe(1);
  vi.mocked(execute).mockResolvedValueOnce({ submitted: true, reason: null });
  await post(app + '/' + id + '/automate').expect(200);
  await api
    .patch(app + '/' + id + '/status')
    .set('Authorization', a)
    .send({ status: 'INTERVIEW' })
    .expect(200);
  const data = await stats(a, 7);
  expect(data.kpis).toMatchObject({
    totalDiscoveredJobs: 3,
    matchedJobsCount: 3,
    strongMatchesCount: 1,
    averageMatchScore: 50,
    savedJobsCount: 1,
    totalApplications: 1,
    submittedApplications: 1,
    interviewCount: 1,
    interviewRatePct: 100,
    dailyApplicationsUsed: 1,
  });
  expect(data.statusBreakdown.find((r) => r.status === 'INTERVIEW')?.count).toBe(1);
  expect(data.dailyActivity).toHaveLength(7);
  expect(data.dailyActivity.at(-1)).toMatchObject({
    matchedCount: 3,
    applicationsCreated: 1,
    applicationsSubmitted: 1,
  });
  expect(data.topMissingSkills[0]?.demandCount).toBe(2);
  expect(data.recentApplications[0]?.id).toBe(id);
  expect(data.recentAutomationEvents.length).toBeGreaterThan(0);
  const other = await stats(b, 90);
  expect(other.dailyActivity).toHaveLength(90);
  expect(other.recentApplications).toEqual([]);
  expect(other.topMissingSkills).toEqual([]);
  expect(other.recentAutomationEvents).toEqual([]);
  expect(other.kpis).toMatchObject({
    savedJobsCount: 0,
    matchedJobsCount: 0,
    totalApplications: 0,
  });
  const list = await notifications();
  expect(list.items.map((n) => n.title)).toEqual([
    'Application submitted',
    'Application needs manual action',
    'Strong matches found',
  ]);
  expect((await notifications(b)).total).toBe(0);
  const path = inbox + '/' + list.items[0]!.id;
  await api
    .patch(path + '/read')
    .set('Authorization', b)
    .expect(404);
  await api.delete(path).set('Authorization', b).expect(404);
  await post(inbox + '/read-all', {}, b).expect(200);
  expect((await notifications()).unreadCount).toBe(3);
  await api
    .patch(path + '/read')
    .set('Authorization', a)
    .expect(200);
  const unread = await notifications(a, '?unreadOnly=true&limit=1&page=2');
  expect(unread.items).toHaveLength(1);
  expect(unread.total).toBe(2);
  await post(inbox + '/read-all').expect(200);
  expect((await notifications()).unreadCount).toBe(0);
  await api.delete(path).set('Authorization', a).expect(200);
  expect((await notifications()).total).toBe(2);
  const second = (await post(app + '/generate', { jobId: ids[1] }).expect(200)).body.data.id;
  const insert = vi
    .spyOn(db.notification, 'create')
    .mockRejectedValueOnce(new Error('Test notification failure'));
  try {
    const response = await api
      .patch(app + '/' + second + '/status')
      .set('Authorization', a)
      .send({ status: 'SUBMITTED' })
      .expect(200);
    expect(response.body.data.status).toBe('SUBMITTED');
    expect(insert).toHaveBeenCalledOnce();
    expect((await notifications()).total).toBe(2);
  } finally {
    insert.mockRestore();
  }
}, 45000);

it('serves aggregated workspace footprint to admins only and supports device, window, and email filters', async () => {
  const adminAccount = (await signup('footprint-admin@example.org')).body.data;
  const memberAccount = (await signup('footprint-member@example.org')).body.data;
  await db.user.update({ where: { id: adminAccount.user.id }, data: { emailVerified: true } });

  await db.workspaceActivity.createMany({
    data: [
      {
        userId: adminAccount.user.id,
        route: '/dashboard',
        action: 'visit',
        device: 'desktop',
      },
      {
        userId: memberAccount.user.id,
        route: '/jobs',
        action: 'search',
        device: 'mobile',
      },
      {
        userId: memberAccount.user.id,
        route: '/jobs',
        action: 'visit',
        device: 'desktop',
      },
    ],
  });

  await api.get('/api/v1/admin/footprint').expect(401);
  await api
    .get('/api/v1/admin/footprint')
    .set('Authorization', 'Bearer ' + memberAccount.accessToken)
    .expect(403);

  const prevAdmins = env.ADMIN_EMAILS;
  env.ADMIN_EMAILS = ['footprint-admin@example.org'];
  try {
    const allRes = await api
      .get('/api/v1/admin/footprint?days=7')
      .set('Authorization', 'Bearer ' + adminAccount.accessToken)
      .expect(200);
    const parsed = AdminFootprintReport.parse(allRes.body.data);
    expect(parsed.available).toBe(true);
    expect(parsed.days).toBe(7);
    expect(parsed.daily).toHaveLength(7);
    expect(parsed.totalEvents).toBeGreaterThanOrEqual(3);
    expect(parsed.activeUsers).toBeGreaterThanOrEqual(2);
    expect(parsed.routes[0]?.label).toBe('/jobs');

    const mobileRes = await api
      .get('/api/v1/admin/footprint?days=7&device=mobile&email=footprint-member')
      .set('Authorization', 'Bearer ' + adminAccount.accessToken)
      .expect(200);
    const mobileParsed = AdminFootprintReport.parse(mobileRes.body.data);
    expect(mobileParsed.totalEvents).toBe(1);
    expect(mobileParsed.activeUsers).toBe(1);
    expect(mobileParsed.devices).toEqual([{ label: 'mobile', count: 1 }]);
  } finally {
    env.ADMIN_EMAILS = prevAdmins;
  }
});
