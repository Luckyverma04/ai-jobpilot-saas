/** The refresh cookie is Lax for the app's own pages and None only for another allowed origin. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { getCookieOptions } from '../src/modules/auth/session.js';
import { startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

const before = { secure: env.SESSION_COOKIE_SECURE, hops: env.trustProxyHops };
env.SESSION_COOKIE_SECURE = 'true';
env.trustProxyHops = 1;
const api = request(createApp());
const other = env.corsOrigins[0]!;

beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  env.SESSION_COOKIE_SECURE = before.secure;
  env.trustProxyHops = before.hops;
  await stop?.();
});

const cookieOf = (res: request.Response) => String(res.headers['set-cookie']);
/** As a browser would send it: the page's origin, and the host the request was addressed to. */
const from = (origin: string | undefined, host: string) => ({
  ...(origin ? { Origin: origin } : {}),
  'X-Forwarded-Host': host,
});

async function session(headers: Record<string, string>, email: string) {
  const account = {
    email,
    fullName: 'Cookie Person',
    password: 'test-only-password',
    acceptedTerms: true,
    termsVersion: '2026-12-v1',
  };
  await api.post('/api/v1/auth/signup').set(headers).send(account).expect(201);
  const login = await api
    .post('/api/v1/auth/login')
    .set(headers)
    .send({ email, password: account.password })
    .expect(200);
  const refreshed = await api
    .post('/api/v1/auth/refresh')
    .set(headers)
    .set('Cookie', login.headers['set-cookie']!)
    .expect(200);
  const logout = await api
    .post('/api/v1/auth/logout')
    .set(headers)
    .set('Cookie', refreshed.headers['set-cookie']!)
    .expect(200);
  // The rotated cookie no longer opens a session.
  await api
    .post('/api/v1/auth/refresh')
    .set(headers)
    .set('Cookie', refreshed.headers['set-cookie']!)
    .expect(401);
  return [cookieOf(login), cookieOf(refreshed), cookieOf(logout)];
}

it('uses SameSite=Lax when the page and the API share a host', async () => {
  const host = new URL(other).host;
  const [login, refreshed, logout] = await session(from(other, host), 'same@example.org');
  for (const value of [login, refreshed, logout]) {
    expect(value).toContain('SameSite=Lax');
    expect(value).toContain('Secure');
    expect(value).toContain('Path=/api/v1/auth');
  }
  expect(logout).toMatch(/^jobpilot_refresh=;.*Expires=Thu, 01 Jan 1970/);
});

it('uses SameSite=None; Secure for another allowed origin', async () => {
  const [login, refreshed, logout] = await session(
    from(other, 'api.example.org'),
    'cross@example.org',
  );
  for (const value of [login, refreshed, logout])
    expect(value).toMatch(/Secure; SameSite=None/);
  expect(logout).toMatch(/^jobpilot_refresh=;.*Expires=Thu, 01 Jan 1970/);
});

it('decides from the request only when the setting is auto', () => {
  const request = (headers: Record<string, string>) => ({ get: (n: string) => headers[n] });
  const production = {
    SESSION_COOKIE_SECURE: 'auto',
    SESSION_COOKIE_SAME_SITE: 'auto',
    SESSION_COOKIE_DOMAIN: undefined,
    NODE_ENV: 'production',
    APP_BASE_URL: other,
    trustProxyHops: 1,
    isAllowedCorsOrigin: (origin: string) => origin === 'https://app.example.org',
  } as const;
  const sameSite = (headers: Record<string, string>, settings: object = {}) =>
    getCookieOptions(request(headers), { ...production, ...settings }).sameSite;
  const cross = { origin: 'https://app.example.org', host: 'api.example.org' };

  expect(sameSite({ host: 'app.example.org' })).toBe('lax');
  expect(sameSite({ origin: 'https://app.example.org', host: 'app.example.org:443' })).toBe('lax');
  expect(sameSite(cross)).toBe('none');
  // Not an allowed origin, so it gets no cross-site cookie.
  expect(sameSite({ origin: 'https://evil.example.org', host: 'api.example.org' })).toBe('lax');
  // The forwarded host is ignored without a trusted proxy.
  const forwarded = { ...cross, host: 'internal', 'x-forwarded-host': 'app.example.org' };
  expect(sameSite(forwarded)).toBe('lax');
  expect(sameSite(forwarded, { trustProxyHops: 0 })).toBe('none');
  for (const choice of ['strict', 'lax', 'none'])
    expect(sameSite(cross, { SESSION_COOKIE_SAME_SITE: choice })).toBe(choice);
});
