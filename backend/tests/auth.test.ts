import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { SignupSchema, UpdateUserProfileSchema, EducationSchema, ActivityInput, NotificationListQuerySchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env, parseEnv } from '../src/config/env.js';
import { getCookieOptions } from '../src/modules/auth/session.js';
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
  await db.user.update({where:{email:'a@example.org'},data:{emailVerified:true}});
  await db.user.update({where:{email:'b@example.org'},data:{emailVerified:true}});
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
  await db.user.update({where:{email:'change@example.org'},data:{emailVerified:true}});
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

import { sample, docx } from './resumeFixtures.js';
import { resumeMime, ResumeDetailSchema } from '@jobpilot/shared';
it('isolates private resumes, versions, edits, defaults, sync and signed downloads', async () => {
  const signupA = (await signup('resume-a@example.org')).body.data;
  const a = 'Bearer ' + signupA.accessToken;
  const b = 'Bearer ' + (await signup('resume-b@example.org')).body.data.accessToken;
  await db.user.update({where:{email:'resume-a@example.org'},data:{emailVerified:true}});
  await db.user.update({where:{email:'resume-b@example.org'},data:{emailVerified:true}});
  const base = '/api/v1/resumes';
  const file = await docx();
  const opts = { filename: 'resume.docx', contentType: resumeMime.DOCX };
  await api.get(base).expect(401);
  await api
    .post(base)
    .set('Authorization', a)
    .field('title', 'Bad')
    .attach('file', Buffer.from('corrupt'), opts)
    .expect(400);
  const upload = () =>
    api
      .post(base)
      .set('Authorization', a)
      .field('title', 'Developer')
      .field('isDefault', 'true')
      .attach('file', file, opts)
      .expect(201);
  const first = (await upload()).body.data;
  const root = base + '/' + first.id;
  const path = root + '/versions/' + first.activeVersionId;
  expect(first.versions[0].parseStatus).toBe('COMPLETED');
  expect(first.versions[0].aiModel).toBe('DETERMINISTIC_FALLBACK');
  expect(first.versions[0].storageKey).toBeUndefined();
  ResumeDetailSchema.parse(first);
  await api.get(root).set('Authorization', b).expect(404);
  await api
    .put(path + '/parsed-data')
    .set('Authorization', b)
    .send({ structuredData: sample })
    .expect(404);
  await api
    .get(path + '/download-url')
    .set('Authorization', b)
    .expect(404);
  await api.delete(root).set('Authorization', b).expect(404);
  await api
    .post(root + '/versions')
    .set('Authorization', b)
    .attach('file', file, opts)
    .expect(404);
  expect((await api.get(base).set('Authorization', b)).body.data).toEqual([]);
  const url = (
    await api
      .get(path + '/download-url')
      .set('Authorization', a)
      .expect(200)
  ).body.data.url;
  await api.get(url).set('Authorization', b).expect(404);
  await api
    .get(url + '0')
    .set('Authorization', a)
    .expect(403);
  await api.get(url).set('Authorization', a).expect(200);
  const edited = await api
    .put(path + '/parsed-data')
    .set('Authorization', a)
    .send({ structuredData: sample })
    .expect(200);
  expect(edited.body.data.versions[0].parsedData.userEdited).toBe(true);
  await db.user.update({where:{email:'resume-a@example.org'},data:{emailVerified:false}});
  await api.post(path + '/reparse').set('Authorization', a).expect(403);
  await db.user.update({where:{email:'resume-a@example.org'},data:{emailVerified:true}});
  await api
    .post(path + '/apply-to-profile')
    .set('Authorization', a)
    .send({ sections: ['basics', 'skills'] })
    .expect(200);
  const profileData = (await api.get(profile).set('Authorization', a)).body.data;
  expect(profileData.profile.fullName).toBe('Test User');
  expect(profileData.profile.location).toBe('London');
  expect(profileData.skills[0].name).toBe('TypeScript');
  const second = (
    await api
      .post(root + '/versions')
      .set('Authorization', a)
      .attach('file', file, opts)
      .expect(201)
  ).body.data;
  expect(second.versions.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([2, 1]);
  await api
    .post(base)
    .set('Authorization', a)
    .field('title', 'Second Resume Blocked On Free')
    .field('isDefault', 'true')
    .attach('file', file, opts)
    .expect(403);
  await db.subscription.update({ where: { userId: signupA.user.id }, data: { planCode: 'PRO' } });
  const other = (await upload()).body.data;
  expect((await api.get(root).set('Authorization', a)).body.data.isDefault).toBe(false);
  await api
    .patch(root + '/default')
    .set('Authorization', a)
    .send({ isDefault: true })
    .expect(200);
  expect((await api.get(base).set('Authorization', a)).body.data[0].id).toBe(first.id);
  await api.delete(root).set('Authorization', a).expect(200);
  await api.get(url).set('Authorization', a).expect(404);
  await api
    .delete(profile + '/account')
    .set('Authorization', a)
    .expect(200);
  expect(await db.resume.count({ where: { id: other.id } })).toBe(0);
  expect(await db.resumeVersion.count({ where: { resumeId: first.id } })).toBe(0);
}, 30000);

import { erasureTests } from './erasureCases.js';
erasureTests(() => db);

import { preferenceTests } from './preferenceCases.js';
preferenceTests(() => db);

it('supports cross-origin trazooglobal/Render CORS origins and SameSite=None; Secure HTTPS cookies', async () => {
  const prodEnv = parseEnv({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db?sslmode=require',
    JWT_ACCESS_SECRET: 'access-secret-value-at-least-32-bytes-long',
    JWT_REFRESH_SECRET: 'refresh-secret-value-at-least-32-bytes-long',
    S3_BUCKET: 'private-bucket',
    S3_ACCESS_KEY_ID: 'access-key',
    S3_SECRET_ACCESS_KEY: 'secret-key',
    BREVO_API_KEY: 'xkeysib-example-key-for-test-validation',
    BREVO_FROM: 'noreply@trazooglobal.com',
    APP_BASE_URL: 'https://trazooglobal.com',
    CORS_ORIGIN: 'https://trazooglobal.com,https://app-pr-12.onrender.com',
    CORS_ALLOW_RENDER_PREVIEWS: 'true',
  });

  expect(prodEnv.isAllowedCorsOrigin('https://trazooglobal.com')).toBe(true);
  expect(prodEnv.isAllowedCorsOrigin('https://www.trazooglobal.com')).toBe(true);
  expect(prodEnv.isAllowedCorsOrigin('https://app-pr-12.onrender.com')).toBe(true);
  expect(prodEnv.isAllowedCorsOrigin('https://jobpilot-preview.onrender.com')).toBe(true);
  expect(prodEnv.isAllowedCorsOrigin('https://evil.example.com')).toBe(false);
  expect(prodEnv.trustProxyHops).toBe(1);

  const crossOriginOpts = getCookieOptions(undefined, prodEnv);
  expect(crossOriginOpts.secure).toBe(true);
  expect(crossOriginOpts.sameSite).toBe('none');
  expect(crossOriginOpts.httpOnly).toBe(true);

  const localHttpOpts = getCookieOptions(undefined, {
    SESSION_COOKIE_SECURE: 'auto',
    SESSION_COOKIE_SAME_SITE: 'auto',
    SESSION_COOKIE_DOMAIN: undefined,
    NODE_ENV: 'test',
    APP_BASE_URL: 'http://localhost:5173',
  });
  expect(localHttpOpts.secure).toBe(false);
  expect(localHttpOpts.sameSite).toBe('lax');

  expect(NotificationListQuerySchema.safeParse({ page: '1', limit: '8', unreadOnly: 'false' }).success).toBe(true);
  expect(NotificationListQuerySchema.safeParse({ page: '1', limit: '8', unreadOnly: '' }).success).toBe(true);
  expect(ActivityInput.safeParse({ route: '/automation', action: 'visit' }).success).toBe(true);
  expect(ActivityInput.safeParse({ route: '/interview/coding', action: 'visit' }).success).toBe(true);

  await api.get('/api/v1/notifications?page=1&limit=8&unreadOnly=false').expect(401);
  const resSignup = await signup('notif-check@example.org');
  await db.user.update({
    where: { id: resSignup.body.data.user.id },
    data: { emailVerified: true },
  });
  const token = resSignup.body.data.accessToken as string;
  const activeOrigin = env.corsOrigins[0] ?? 'http://localhost:5173';
  const notifRes = await api
    .get('/api/v1/notifications?page=1&limit=8&unreadOnly=false')
    .set('Authorization', 'Bearer ' + token)
    .set('Origin', activeOrigin)
    .expect(200);
  expect(notifRes.headers['access-control-allow-origin']).toBe(activeOrigin);
  expect(notifRes.headers['access-control-allow-credentials']).toBe('true');
  expect(notifRes.body.data.page).toBe(1);
});
