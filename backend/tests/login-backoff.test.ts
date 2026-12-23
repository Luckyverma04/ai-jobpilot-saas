/** Per-account backoff after wrong passwords: invisible to the caller, and never a dead end. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { deliver } from '../src/modules/auth/mail.js';
import { clearLoginFailures, recordLoginFailure } from '../src/modules/auth/loginThrottle.js';
import { startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

// One proxy hop, so each request below can come from its own address and the per-address limit
// stays out of the way of the per-account one.
const hops = env.trustProxyHops;
env.trustProxyHops = 1;
const api = request(createApp());
const password = 'test-only-password';
let address = 0;
const login = (email: string, secret = password) =>
  api
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', '10.0.' + Math.floor(++address / 250) + '.' + (address % 250))
    .send({ email, password: secret });

beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  env.trustProxyHops = hops;
  await stop?.();
});

async function account(email: string) {
  const res = await api
    .post('/api/v1/auth/signup')
    .send({ email, fullName: 'Person', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  const id = res.body.data.user.id as string;
  await db.user.update({ where: { id }, data: { emailVerified: true } });
  return { id, email, token: res.body.data.accessToken as string };
}
const throttle = (userId: string) => db.loginThrottle.findUnique({ where: { userId } });
const cleared = { failedCount: 0, lockedUntil: null };
const fail = async (email: string, times: number) => {
  for (let i = 0; i < times; i++) await login(email, 'wrong-password-value').expect(401);
};
const expire = (userId: string) =>
  db.loginThrottle.update({ where: { userId }, data: { lockedUntil: new Date(Date.now() - 1000) } });
const minutesLeft = async (userId: string) =>
  ((await throttle(userId))!.lockedUntil!.getTime() - Date.now()) / 60_000;
const shape = (res: request.Response) => {
  const body = structuredClone(res.body);
  delete body.meta?.requestId;
  delete body.meta?.timestamp;
  delete body.error?.requestId;
  return { status: res.status, body, cookie: res.headers['set-cookie'] };
};

it('locks after five failures and answers exactly like a wrong password', async () => {
  const user = await account('locked@example.org');
  await fail(user.email, 4);
  expect(await throttle(user.id)).toMatchObject({ failedCount: 4, lockedUntil: null });
  const wrong = await login(user.email, 'wrong-password-value');
  expect(await minutesLeft(user.id)).toBeGreaterThan(0.9);
  expect(await minutesLeft(user.id)).toBeLessThanOrEqual(1);

  const locked = await login(user.email);
  const unknown = await login('nobody@example.org');
  expect(shape(locked)).toEqual(shape(wrong));
  expect(shape(unknown)).toEqual(shape(wrong));
  expect(locked.status).toBe(401);
  // Attempts during a lock are refused unread, so they do not extend it.
  expect((await throttle(user.id))!.failedCount).toBe(5);

  await expire(user.id);
  await login(user.email).expect(200);
  expect(await throttle(user.id)).toMatchObject(cleared);
});

it('doubles the lock for each further failure, up to fifteen minutes', async () => {
  const user = await account('doubling@example.org');
  await fail(user.email, 5);
  for (const minutes of [2, 4, 8, 15, 15]) {
    await expire(user.id);
    await fail(user.email, 1);
    expect(await minutesLeft(user.id)).toBeGreaterThan(minutes - 0.1);
    expect(await minutesLeft(user.id)).toBeLessThanOrEqual(minutes);
  }
});

it('forgets earlier failures after a successful sign-in', async () => {
  const user = await account('typo@example.org');
  await fail(user.email, 4);
  await login(user.email).expect(200);
  await fail(user.email, 4);
  await login(user.email).expect(200);
});

it('counts every concurrent failure', async () => {
  const user = await account('burst@example.org');
  await Promise.all(Array.from({ length: 20 }, () => recordLoginFailure(user.id)));
  expect((await throttle(user.id))!.failedCount).toBe(20);
  expect(await minutesLeft(user.id)).toBeGreaterThan(14.9);

  await clearLoginFailures(user.id);
  await Promise.all(Array.from({ length: 4 }, () => login(user.email, 'wrong-password-value')));
  expect((await throttle(user.id))!.failedCount).toBe(4);
});

it('is cleared by a password reset and by a password change', async () => {
  const user = await account('reset@example.org');
  await fail(user.email, 5);
  await api.post('/api/v1/auth/forgot-password').send({ email: user.email }).expect(200);
  const link = vi.mocked(deliver).mock.calls.filter((c) => c[1] === 'reset-password').at(-1)!;
  await api
    .post('/api/v1/auth/reset-password')
    .send({ token: link[2], password: 'another-test-password' })
    .expect(200);
  expect(await throttle(user.id)).toMatchObject(cleared);
  const session = await login(user.email, 'another-test-password').expect(200);

  await fail(user.email, 5);
  await api
    .patch('/api/v1/profile/password')
    .set('Authorization', 'Bearer ' + session.body.data.accessToken)
    .send({ currentPassword: 'another-test-password', newPassword: password })
    .expect(200);
  await login(user.email).expect(200);
});

it('keeps a known lock while the counter cannot be read', async () => {
  const user = await account('outage@example.org');
  const other = await account('outage-other@example.org');
  await fail(user.email, 5);
  const read = vi.spyOn(db.loginThrottle, 'findUnique').mockRejectedValue(new Error('down'));
  try {
    await login(user.email).expect(401);
    await login(other.email).expect(200);
  } finally {
    read.mockRestore();
  }
});

// Last: it removes the table.
it('signs people in while the migration is still pending', async () => {
  const user = await account('pending@example.org');
  await db.$executeRawUnsafe('DROP TABLE "LoginThrottle"');
  await fail(user.email, 6);
  await login(user.email).expect(200);
});
