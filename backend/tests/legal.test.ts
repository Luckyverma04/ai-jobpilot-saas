/** Terms acceptance at signup and afterwards, and the optional AI consent. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import type { PGlite } from '@electric-sql/pglite';
import { LEGAL } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { startDatabase } from './legalHarness.js';

let db: PrismaClient;
let pg: PGlite;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true })),
  redactMailSecrets: (s: string) => s,
}));

beforeAll(async () => {
  ({ db, pg, stop } = await startDatabase());
}, 60000);
afterAll(async () => {
  await stop?.();
}, 20000);

const api = request(createApp());
const accept = { acceptedTerms: true, termsVersion: LEGAL.version };
const form = (email: string) => ({ email, fullName: 'Test User', password: 'test-only-password' });
const signup = async (body: object) => {
  const res = await api.post('/api/v1/auth/signup').send(body).expect(201);
  const id = res.body.data.user.id as string;
  return { id, auth: { Authorization: 'Bearer ' + res.body.data.accessToken } };
};
const me = async (auth: Record<string, string>) =>
  (await api.get('/api/v1/auth/me').set(auth).expect(200)).body.data;

it('refuses signup without accepting the terms and creates no account', async () => {
  for (const body of [
    form('no-terms@example.org'),
    { ...form('no-terms@example.org'), termsVersion: LEGAL.version },
    { ...form('no-terms@example.org'), acceptedTerms: false, termsVersion: LEGAL.version },
    { ...form('no-terms@example.org'), acceptedTerms: true },
  ])
    await api.post('/api/v1/auth/signup').send(body).expect(400);
  expect(await db.user.count({ where: { email: 'no-terms@example.org' } })).toBe(0);
});

it('records the accepted version and leaves AI consent off unless ticked', async () => {
  const plain = await signup({ ...form('terms@example.org'), ...accept });
  const row = await db.userTermsAcceptance.findUniqueOrThrow({ where: { userId: plain.id } });
  expect(row.version).toBe(LEGAL.version);
  expect(Date.now() - row.acceptedAt.getTime()).toBeLessThan(60000);
  expect(await db.userAiConsent.count({ where: { userId: plain.id } })).toBe(0);
  expect((await me(plain.auth)).termsAccepted).toBe(true);

  const opted = await signup({ ...form('terms-ai@example.org'), ...accept, aiConsent: true });
  // The same record the Settings switch writes.
  await db.user.update({ where: { id: opted.id }, data: { emailVerified: true } });
  const status = await api.get('/api/v1/profile/ai-privacy').set(opted.auth).expect(200);
  expect(status.body.data.consented).toBe(true);
});

it('lets an existing user accept later without ever being locked out', async () => {
  const user = await signup({ ...form('existing@example.org'), ...accept });
  await db.user.update({ where: { id: user.id }, data: { emailVerified: true } });
  await db.userTermsAcceptance.delete({ where: { userId: user.id } });
  expect((await me(user.auth)).termsAccepted).toBe(false);
  await api.get('/api/v1/profile').set(user.auth).expect(200);

  const stale = await api
    .post('/api/v1/profile/accept-terms')
    .set(user.auth)
    .send({ termsVersion: '2000-01-v0' })
    .expect(409);
  expect(stale.body.error.code).toBe('TERMS_VERSION_CHANGED');
  await api
    .post('/api/v1/profile/accept-terms')
    .set(user.auth)
    .send({ termsVersion: LEGAL.version })
    .expect(200);
  expect((await me(user.auth)).termsAccepted).toBe(true);

  await db.userTermsAcceptance.update({ where: { userId: user.id }, data: { version: 'older' } });
  expect((await me(user.auth)).termsAccepted).toBe(false);
});

it('states the retention periods the server actually uses', () => {
  expect(LEGAL.jobRetentionDays).toBe(env.JOB_RETENTION_DAYS);
  expect(LEGAL.logRetentionDays).toBe(env.LOG_RETENTION_DAYS);
});

it('keeps signup and sign-in working before the migration has run', async () => {
  await pg.exec('ALTER TABLE "UserTermsAcceptance" RENAME TO "UserTermsAcceptancePending"');
  try {
    const user = await signup({ ...form('lag@example.org'), ...accept });
    await db.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    expect(await me(user.auth)).not.toHaveProperty('termsAccepted');
    const res = await api
      .post('/api/v1/profile/accept-terms')
      .set(user.auth)
      .send({ termsVersion: LEGAL.version })
      .expect(503);
    expect(res.body.error.code).toBe('MIGRATION_PENDING');
    const exported = await api.get('/api/v1/profile/export').set(user.auth).expect(200);
    expect(exported.body.unavailable).toEqual(['UserTermsAcceptance']);
  } finally {
    await pg.exec('ALTER TABLE "UserTermsAcceptancePending" RENAME TO "UserTermsAcceptance"');
  }
});
