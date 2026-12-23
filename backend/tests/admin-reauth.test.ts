/** Sensitive admin changes need the password: typed with the request, or at a sign-in just now. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

const api = request(createApp());
const admins = env.ADMIN_EMAILS;
const email = 'reauth-admin@example.org';
const password = 'test-only-password';

beforeAll(async () => {
  ({ db, stop } = await startDb());
  env.ADMIN_EMAILS = [email];
}, 60000);
afterAll(async () => {
  env.ADMIN_EMAILS = admins;
  await stop?.();
});

const keyId = '00000000-0000-4000-8000-000000000001';
/** Every route that asks for recent authentication. */
const sensitive: ['post' | 'patch' | 'delete', string, object][] = [
  ['patch', 'settings', { failoverEnabled: false }],
  ['patch', 'providers/groq', { enabled: false }],
  ['post', 'providers/groq/key', { apiKey: 'gsk-test-placeholder-000000' }],
  ['post', 'gemini-keys', { label: 'Spare', apiKey: 'AIza-test-placeholder-000000' }],
  ['patch', 'gemini-keys/' + keyId, { enabled: false }],
  ['delete', 'gemini-keys/' + keyId, {}],
  ['post', 'gemini-keys/' + keyId + '/reset', {}],
];

it('does not treat a refreshed token as a recent sign-in', async () => {
  const signup = await api
    .post('/api/v1/auth/signup')
    .send({ email, fullName: 'Admin', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  const userId = signup.body.data.user.id as string;
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  const bearer = (token: string) => ({ Authorization: 'Bearer ' + token });
  const settings = (token: string, body: object) =>
    api.patch('/api/v1/admin/ai/settings').set(bearer(token)).send(body);

  // Just signed in: no password needed.
  await settings(signup.body.data.accessToken, { failoverEnabled: true }).expect(200);

  // The sign-in was eleven minutes ago, and the token has only just been refreshed.
  await db.refreshToken.updateMany({
    where: { userId },
    data: { createdAt: new Date(Date.now() - 11 * 60_000) },
  });
  const refreshed = await api
    .post('/api/v1/auth/refresh')
    .set('Cookie', signup.headers['set-cookie']!)
    .expect(200);
  const token = refreshed.body.data.accessToken as string;

  for (const [method, path, body] of sensitive) {
    const res = await api[method]('/api/v1/admin/ai/' + path).set(bearer(token)).send(body);
    expect(res.status, method + ' ' + path).toBe(403);
    expect(res.body.error.code, method + ' ' + path).toBe('RECENT_AUTH_REQUIRED');
  }
  const wrong = await settings(token, { failoverEnabled: false, confirmPassword: 'not-it' });
  expect(wrong.status).toBe(401);
  expect(wrong.body.error.code).toBe('INVALID_PASSWORD');
  await settings(token, { failoverEnabled: false, confirmPassword: password }).expect(200);

  // Signing in again starts a new session, which counts.
  const login = await api.post('/api/v1/auth/login').send({ email, password }).expect(200);
  await settings(login.body.data.accessToken, { failoverEnabled: true }).expect(200);
});
