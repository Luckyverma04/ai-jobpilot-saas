import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultIngestionSettings } from '@jobpilot/shared';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(),
}));

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { nextSlot, previousSlot } from '../src/modules/ingestion/schedule.js';

const api = request(createApp());
const base = '/api/v1/admin/ingestion';
const MIGRATIONS = ['20261230090000_gmail_ingestion', '20261230100000_gmail_sync_progress'];
const migrate = (name: string) =>
  pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
const prevAdmins = [...env.ADMIN_EMAILS];
type Account = { id: string; token: string };
let admin: Account;
let second: Account;
let user: Account;
const get = async (path = '', who = admin, status = 200) =>
  (
    await api
      .get(base + path)
      .set('Authorization', who.token)
      .expect(status)
  ).body;
const patch = async (path: string, body: object, who = admin, status = 200) =>
  (
    await api
      .patch(base + path)
      .set('Authorization', who.token)
      .send(body)
      .expect(status)
  ).body;

beforeAll(async () => {
  pg = await PGlite.create();
  // The ingestion tables are added later, to cover a deployment that runs ahead of its migration.
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n) && !MIGRATIONS.includes(n))
    .sort())
    await migrate(name);
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
  env.ADMIN_EMAILS = ['admin@example.org', 'second@example.org'];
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
  env.ADMIN_EMAILS = prevAdmins;
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

describe('schedule slots', () => {
  const next = (now: string, days = [1, 4], time = '08:00') =>
    nextSlot(days, time, new Date(now))?.toISOString();
  it('uses IST weekdays and always moves forward', () => {
    // Monday 21 December 2026, 07:59 and 08:00 IST.
    expect(next('2026-12-21T02:29:00Z')).toBe('2026-12-21T02:30:00.000Z');
    expect(next('2026-12-21T02:30:00Z')).toBe('2026-12-24T02:30:00.000Z');
    expect(next('2026-12-24T02:30:01Z')).toBe('2026-12-28T02:30:00.000Z');
    // Sunday in UTC, but already Monday in India.
    expect(next('2026-12-20T19:00:00Z', [1], '00:45')).toBe('2026-12-20T19:15:00.000Z');
    // One day a week, just missed: the same day next week.
    expect(next('2026-12-27T12:00:00Z', [7], '08:00')).toBe('2027-01-03T02:30:00.000Z');
    expect(next('2026-12-21T02:30:00Z', [])).toBeUndefined();
    const previous = (now: string) => previousSlot([1, 4], '08:00', new Date(now))?.toISOString();
    expect(previous('2026-12-21T02:29:00Z')).toBe('2026-12-17T02:30:00.000Z');
    expect(previous('2026-12-21T02:30:00Z')).toBe('2026-12-21T02:30:00.000Z');
    expect(previous('2026-12-23T23:00:00Z')).toBe('2026-12-21T02:30:00.000Z');
  });
});

describe('job ingestion admin API', () => {
  it('explains a missing migration instead of failing', async () => {
    expect((await get()).data).toMatchObject({
      databaseReady: false,
      sources: [],
    });
    const res = await patch('/settings', { syncPaused: true }, admin, 503);
    expect(res.error.code).toBe('DATABASE_UPDATE_REQUIRED');
    await get('/jobs', admin, 503);
    // The first update alone is not enough either.
    await migrate(MIGRATIONS[0]!);
    expect((await get()).data.databaseReady).toBe(false);
    await migrate(MIGRATIONS[1]!);
    expect((await get()).data.databaseReady).toBe(true);
  });

  it('is limited to administrators', async () => {
    await api.get(base).expect(401);
    for (const path of ['', '/jobs', '/activity']) await get(path, user, 403);
    await patch('/settings', { syncPaused: true }, user, 403);
    await patch('/sources/' + randomUUID(), { enabled: false }, user, 403);
  });

  it('starts with the approved defaults and nothing scheduled', async () => {
    const { data } = await get();
    expect(data).toMatchObject({
      settings: defaultIngestionSettings,
      gmail: { status: 'NOT_CONNECTED', emailAddress: null },
      accountEmail: 'admin@example.org',
      nextSyncAt: null,
      nextDigestAt: null,
      totals: { jobs: 0, alertCompanies: 0 },
    });
    expect(data.settings).toMatchObject({
      syncDays: [1, 4],
      historyDays: 90,
      retentionDays: 90,
    });
    // The database defaults must agree with the defaults shown before the first save.
    const row = await db.ingestionSettings.create({
      data: { userId: second.id },
    });
    const { digestRoles: _roles, ...defaults } = defaultIngestionSettings;
    expect(row).toMatchObject(defaults);
    await db.ingestionSettings.delete({ where: { userId: second.id } });
  });

  it('validates and saves settings for the current administrator only', async () => {
    for (const bad of [
      {},
      { syncDays: [] },
      { syncDays: [8] },
      { syncTime: '8:00' },
      { syncTime: '08:10' },
      { syncTime: '10:00' },
      { historyDays: 60 },
      { retentionDays: 5 },
      { digestRecipient: 'nobody' },
      { digestRoles: [] },
      { unknown: true },
    ])
      await patch('/settings', bad, admin, 400);
    const { data } = await patch('/settings', {
      syncDays: [5, 2, 2],
      syncTime: '18:00',
      digestRecipient: 'digest@example.org',
    });
    expect(data).toMatchObject({
      syncDays: [2, 5],
      syncTime: '18:00',
      digestDay: 1,
    });
    expect((await get()).data.settings.syncDays).toEqual([2, 5]);
    expect((await get('', second)).data.settings).toEqual(defaultIngestionSettings);
    const audit = await db.adminAuditEvent.findFirstOrThrow({
      where: { action: 'INGESTION_SETTINGS_UPDATED' },
    });
    expect(JSON.stringify(audit)).not.toContain('digest@example.org');
  });

  it('reports senders, jobs and runs without exposing them to anyone else', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 11, day));
    await db.gmailConnection.create({
      data: {
        userId: admin.id,
        emailAddress: 'jobs@example.org',
        access: 'stored-access',
        refresh: 'stored-refresh',
        expiresAt: at(1),
      },
    });
    const sender = await db.recruitmentSource.create({
      data: {
        userId: admin.id,
        companyName: 'Acme',
        senderEmail: 'careers@acme.example',
        senderDomain: 'acme.example',
        category: 'POSSIBLE',
        lastEmailAt: at(15),
      },
    });
    const emails = await Promise.all(
      [1, 8, 15].map((day) =>
        db.emailMessage.create({
          data: {
            userId: admin.id,
            sourceId: sender.id,
            gmailMessageId: 'm' + day,
            isJobAlert: true,
            receivedAt: at(day),
            status: 'PROCESSED',
          },
        }),
      ),
    );
    const source = await db.jobSource.create({
      data: {
        type: 'MANUAL_IMPORT',
        name: 'Imports',
        baseUrl: 'https://manual.invalid/',
      },
    });
    const addJob = (title: string, emailReferences?: object) =>
      db.job.create({
        data: {
          importedById: admin.id,
          importedCompany: 'Acme',
          title,
          description: 'Build services',
          externalId: title,
          fingerprint: title,
          sourceId: source.id,
          sourcePlatform: 'MANUAL_IMPORT',
          jobUrl: 'https://acme.example/' + title.length,
          applyUrl: 'https://acme.example/' + title.length,
          ...(emailReferences ? { emailReferences } : {}),
        },
      });
    const reference = {
      userId: admin.id,
      sourceId: sender.id,
      externalJobId: 'R-1',
    };
    const job = await addJob('100% Remote Engineer', {
      // The same job repeated in two alerts is still one job.
      create: [
        { ...reference, emailMessageId: emails[0]!.id, confidence: 60 },
        { ...reference, emailMessageId: emails[1]!.id, confidence: 95 },
      ],
    });
    await addJob('Tester', { create: [{ ...reference, confidence: 80 }] });
    await addJob('Pasted by hand');
    await db.gmailSyncRun.create({
      data: {
        userId: admin.id,
        trigger: 'MANUAL',
        status: 'SUCCEEDED',
        finishedAt: at(16),
        emailsChecked: 3,
        jobsAdded: 2,
        duplicateCount: 1,
      },
    });

    const res = await get();
    expect(res.data).toMatchObject({
      gmail: { status: 'CONNECTED', emailAddress: 'jobs@example.org' },
      lastSyncAt: at(16).toISOString(),
      totals: {
        jobs: 2,
        jobsThisWeek: 2,
        emailsProcessed: 3,
        duplicatesPrevented: 1,
      },
      sources: [{ companyName: 'Acme', alertEmails: 3, jobs: 2, averageGapDays: 7 }],
    });
    expect(res.data.nextSyncAt).not.toBeNull();
    expect(JSON.stringify(res)).not.toMatch(/stored-(access|refresh)/);

    const jobs = (await get('/jobs')).data;
    expect(jobs.total).toBe(2);
    const found = (await get('/jobs?q=' + encodeURIComponent('100%'))).data.items;
    expect(found).toMatchObject([{ id: job.id, confidence: 95, externalJobId: 'R-1' }]);
    expect((await get('/jobs?q=' + encodeURIComponent('1%Remote'))).data.total).toBe(0);
    expect((await get('/jobs?sourceId=' + sender.id)).data.total).toBe(2);
    expect((await get('/jobs?sourceId=' + randomUUID())).data.total).toBe(0);

    const other = await get('', second);
    expect(other.data).toMatchObject({
      gmail: { status: 'NOT_CONNECTED' },
      sources: [],
    });
    expect((await get('/jobs', second)).data.total).toBe(0);
    expect((await get('/activity', second)).data.items).toEqual([]);
    await patch('/sources/' + sender.id, { enabled: false }, second, 404);

    const changed = await patch('/sources/' + sender.id, {
      enabled: false,
      category: 'CONFIRMED_ALERTS',
    });
    expect(changed.data).toMatchObject({
      enabled: false,
      reviewed: true,
      jobs: 2,
    });
    // A second address of the same company is not a second company.
    await db.recruitmentSource.create({
      data: {
        userId: admin.id,
        companyName: 'ACME',
        senderEmail: 'alerts@acme.example',
        senderDomain: 'acme.example',
        category: 'CONFIRMED_ALERTS',
      },
    });
    expect((await get()).data.totals.alertCompanies).toBe(1);
    // Other administrators can read the audit log, so it must not reveal the sender.
    const audit = await db.adminAuditEvent.findFirstOrThrow({
      where: { targetId: sender.id },
    });
    expect(JSON.stringify(audit)).not.toMatch(/acme/i);
    const activity = (await get('/activity')).data.items;
    expect(activity.map((item: { summary: string }) => item.summary)).toEqual(
      expect.arrayContaining([
        'Acme: Recruitment sender disabled, marked as confirmed alerts',
        expect.stringContaining('3 emails checked, 2 jobs added'),
      ]),
    );

    // Retention removes the email reference but never the job or its company.
    await db.emailMessage.deleteMany({ where: { userId: admin.id } });
    expect((await get('/jobs')).data.total).toBe(2);
    // A revoked connection must not promise a next run.
    await db.gmailConnection.update({
      where: { userId: admin.id },
      data: { needsReauth: true },
    });
    expect((await get()).data).toMatchObject({
      gmail: { status: 'NEEDS_RECONNECT' },
      nextSyncAt: null,
      nextDigestAt: null,
    });
  });
});
