import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { SignupSchema, UpdateUserProfileSchema, EducationSchema } from '@jobpilot/shared';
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
    .send({ email, fullName: 'Test User', password })
    .expect(201);
it('rejects forged ownership, inverted ranges and invalid dates', () => {
  expect(
    SignupSchema.safeParse({ email: 'a@example.com', fullName: 'A', password, userId: 'forged' })
      .success,
  ).toBe(false);
  expect(UpdateUserProfileSchema.safeParse({ salaryMin: 10, salaryMax: 5 }).success).toBe(false);
  expect(
    EducationSchema.safeParse({ institution: 'School', startDate: '2020-02-31', current: true })
      .success,
  ).toBe(false);
});
it('requires authentication and rejects bad credentials', async () => {
  await api.get(profile).expect(401);
  await api
    .get(auth + 'me')
    .set('Authorization', 'Bearer forged')
    .expect(401);
  await api
    .post(auth + 'login')
    .send({ email: 'missing@example.org', password })
    .expect(401);
});
it('signs up, verifies, logs in, rotates, detects replay and logs out', async () => {
  const email = 'session@example.org';
  const first = await signup(email);
  expect(first.text).not.toContain('passwordHash');
  const token = vi.mocked(deliver).mock.calls.at(-1)?.[2];
  await api
    .post(auth + 'verify-email')
    .send({ token })
    .expect(200);
  await api
    .post(auth + 'verify-email')
    .send({ token })
    .expect(400);
  const login = await api
    .post(auth + 'login')
    .send({ email, password })
    .expect(200);
  expect(login.body.data.user.emailVerified).toBe(true);
  const old = login.headers['set-cookie'][0].split(';')[0];
  const refresh = await api
    .post(auth + 'refresh')
    .set('Cookie', old)
    .expect(200);
  const rotated = refresh.headers['set-cookie'][0].split(';')[0];
  expect(old).not.toEqual(rotated);
  await api
    .post(auth + 'refresh')
    .set('Cookie', old)
    .expect(401);
  await api
    .post(auth + 'refresh')
    .set('Cookie', rotated)
    .expect(401);
  const current = first.headers['set-cookie'][0].split(';')[0];
  await api
    .post(auth + 'logout')
    .set('Cookie', current)
    .expect(200);
  await api
    .post(auth + 'refresh')
    .set('Cookie', current)
    .expect(401);
}, 20000);
it('isolates two profiles and blocks foreign CRUD for all collections', async () => {
  const a = 'Bearer ' + (await signup('a@example.org')).body.data.accessToken;
  const b = 'Bearer ' + (await signup('b@example.org')).body.data.accessToken;
  await api.put(profile).set('Authorization', a).send({ location: 'Paris' }).expect(200);
  expect((await api.get(profile).set('Authorization', b)).body.data.profile.location).toBeNull();
  for (const [collection, data] of Object.entries({
    skills: { name: 'SQL' },
    education: { institution: 'School', current: true, startDate: '2020-01-01' },
    experience: { company: 'Test', title: 'Test', current: false, startDate: '2021-01-01' },
  })) {
    const path = profile + '/' + collection;
    const res = await api.post(path).set('Authorization', a).send(data).expect(201);
    const url = path + '/' + res.body.data.id;
    await api.get(url).set('Authorization', b).expect(404);
    await api.put(url).set('Authorization', b).send(data).expect(404);
    await api.delete(url).set('Authorization', b).expect(404);
    await api.get(url).set('Authorization', a).expect(200);
  }
  await api
    .delete(profile + '/account')
    .set('Authorization', a)
    .expect(200);
  await api.get(profile).set('Authorization', a).expect(401);
  await api.get(profile).set('Authorization', b).expect(200);
}, 30000);
it('resets a password once and invalidates existing sessions', async () => {
  const email = 'reset@example.org';
  const first = await signup(email);
  const response = await api
    .post(auth + 'forgot-password')
    .send({ email })
    .expect(200);
  const missing = await api
    .post(auth + 'forgot-password')
    .send({ email: 'none@example.org' })
    .expect(200);
  expect(response.body.data).toEqual(missing.body.data);
  await vi.waitFor(() => expect(vi.mocked(deliver).mock.calls.at(-1)?.[1]).toBe('reset-password'));
  const token = vi.mocked(deliver).mock.calls.at(-1)?.[2];
  await api
    .post(auth + 'reset-password')
    .send({ token, password: 'another-password' })
    .expect(200);
  await api
    .post(auth + 'reset-password')
    .send({ token, password })
    .expect(400);
  await api
    .get(profile)
    .set('Authorization', 'Bearer ' + first.body.data.accessToken)
    .expect(401);
}, 20000);
it('checks current password, revokes sessions and blocks suspended accounts', async () => {
  const email = 'change@example.org';
  const first = await signup(email);
  const header = 'Bearer ' + first.body.data.accessToken;
  const newPassword = 'replacement-password';
  await api
    .patch(profile + '/password')
    .set('Authorization', header)
    .send({ currentPassword: 'wrong', newPassword })
    .expect(400);
  await api
    .patch(profile + '/password')
    .set('Authorization', header)
    .send({ currentPassword: password, newPassword })
    .expect(200);
  await api
    .get(auth + 'me')
    .set('Authorization', header)
    .expect(401);
  await api
    .post(auth + 'login')
    .send({ email, password })
    .expect(401);
  const login = await api
    .post(auth + 'login')
    .send({ email, password: newPassword })
    .expect(200);
  await db.user.update({
    where: { id: first.body.data.user.id },
    data: { accountStatus: 'SUSPENDED' },
  });
  await api
    .get(auth + 'me')
    .set('Authorization', 'Bearer ' + login.body.data.accessToken)
    .expect(401);
  await api
    .post(auth + 'login')
    .send({ email, password: newPassword })
    .expect(401);
}, 20000);
