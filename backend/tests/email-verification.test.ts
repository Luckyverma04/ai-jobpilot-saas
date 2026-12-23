import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';
import { deliver } from '../src/modules/auth/mail.js';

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
const profile = '/api/v1/profile';
const password = 'test-only-password';
const signup = (email: string) =>
  api
    .post(auth + 'signup')
    .send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
it('blocks pending sessions and consumes either the OTP or link once, even concurrently', async () => {
  const account = await signup('otp@example.org');
  const header = 'Bearer ' + account.body.data.accessToken;
  const [, , token, code] = vi.mocked(deliver).mock.calls.at(-1)!;
  expect(code).toMatch(/^\d{6}$/);
  expect(account.text).not.toContain(token);
  await api.get(profile).set('Authorization', header).expect(403);
  await api.get('/api/v1/jobs').set('Authorization', header).expect(403);
  const verify = (value: string) =>
    api
      .post(auth + 'verify-code')
      .set('Authorization', header)
      .send({ code: value });
  await verify(code === '999999' ? '888888' : '999999').expect(400);
  const both = await Promise.all([verify(code!), verify(code!)]);
  expect(both.map((x) => x.status).sort()).toEqual([200, 400]);
  await api
    .post(auth + 'verify-email')
    .send({ token })
    .expect(400);
  await api.get(profile).set('Authorization', header).expect(200);
});
it('limits resends, expires codes, and invalidates previous links', async () => {
  const account = await signup('resend@example.org');
  const header = 'Bearer ' + account.body.data.accessToken;
  const [, , token, code] = vi.mocked(deliver).mock.calls.at(-1)!;
  const resend = () =>
    api
      .post(auth + 'resend-verification')
      .set('Authorization', header)
      .send({});
  const verify = (value: string) =>
    api
      .post(auth + 'verify-code')
      .set('Authorization', header)
      .send({ code: value });
  await resend().expect(429);
  await db.verificationToken.updateMany({
    where: { userId: account.body.data.user.id },
    data: { createdAt: new Date(Date.now() - 660000) },
  });
  await verify(code!).expect(400);
  await resend().expect(200);
  await api
    .post(auth + 'verify-email')
    .send({ token })
    .expect(400);
  const [, , newLink, next] = vi.mocked(deliver).mock.calls.at(-1)!;
  for (let i = 0; i < 5; i++) await verify(next === '111111' ? '222222' : '111111').expect(400);
  await verify(next!).expect(400);
  await api
    .post(auth + 'verify-email')
    .send({ token: newLink })
    .expect(200);
});

it('keeps access restricted when mail fails and exposes delivery status', async () => {
  vi.mocked(deliver).mockRejectedValueOnce(new Error('offline'));
  const account = await signup('offline@example.org');
  const header = 'Bearer ' + account.body.data.accessToken;
  await api.get(profile).set('Authorization', header).expect(403);
  expect(
    (
      await api
        .get(auth + 'verification')
        .set('Authorization', header)
        .expect(200)
    ).body.data,
  ).toMatchObject({available:false,delivery:'FAILED'});
});

it('issues a replacement on login for an expired pending account only once', async () => {
  const email = 'expired@example.org';
  const account = await signup(email);
  const login = () =>
    api
      .post(auth + 'login')
      .send({ email, password })
      .expect(200);
  const count = vi.mocked(deliver).mock.calls.length;
  await login();
  expect(deliver).toHaveBeenCalledTimes(count);
  await db.verificationToken.updateMany({
    where: { userId: account.body.data.user.id },
    data: { createdAt: new Date(Date.now() - 660000) },
  });
  const [signedIn] = await Promise.all([login(), login()]);
  expect(deliver).toHaveBeenCalledTimes(count + 1);
  const code = vi.mocked(deliver).mock.calls.at(-1)![3];
  await api
    .post(auth + 'verify-code')
    .set('Authorization', 'Bearer ' + signedIn.body.data.accessToken)
    .send({ code })
    .expect(200);
  await login();
  expect(deliver).toHaveBeenCalledTimes(count + 1);
}, 20000);
