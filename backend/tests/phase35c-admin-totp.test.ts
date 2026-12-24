/** Admin two-factor login: authenticator codes, recovery codes and what stays out of sight. */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import request from 'supertest';
import { symbols } from 'pino';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';
import { encryptSecret } from '../src/modules/ai/crypto.js';
import { recoveryCodeHash } from '../src/modules/auth/mfa.service.js';
import { issue } from '../src/modules/auth/session.js';
import { base32Decode, base32Encode, hotp, matchTotp, totpStep } from '../src/modules/auth/totp.js';
import { startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

// Everything the server logs, at every level. Set before the app creates its child loggers.
const logged: string[] = [];
logger.level = 'trace';
const stream = (logger as unknown as Record<symbol, { write: (line: string) => void }>)[
  symbols.streamSym as unknown as symbol
]!;
vi.spyOn(stream, 'write').mockImplementation((line: string) => void logged.push(line));

const api = request(createApp());
const original = {
  admins: env.ADMIN_EMAILS,
  key: env.AI_CONFIG_ENCRYPTION_KEY,
  required: env.ADMIN_TOTP_REQUIRED,
};

beforeAll(async () => {
  ({ db, stop } = await startDb());
  env.AI_CONFIG_ENCRYPTION_KEY = 'a'.repeat(64);
}, 60000);
beforeEach(() => {
  env.ADMIN_TOTP_REQUIRED = false;
});
afterAll(async () => {
  env.ADMIN_EMAILS = original.admins;
  env.AI_CONFIG_ENCRYPTION_KEY = original.key;
  env.ADMIN_TOTP_REQUIRED = original.required;
  await stop?.();
});

async function signIn(userId: string) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  const result = await issue(db, user, { ip: '127.0.0.1', get: () => undefined } as never);
  const auth = { Authorization: 'Bearer ' + result.session.accessToken };
  return {
    refresh: result.refresh,
    get: (path: string) => api.get('/api/v1' + path).set(auth),
    post: (path: string, body: object = {}) => api.post('/api/v1' + path).set(auth).send(body),
    del: (path: string) => api.delete('/api/v1' + path).set(auth),
  };
}
type Client = Awaited<ReturnType<typeof signIn>>;

async function account(admin = true) {
  const email = `totp-${randomUUID()}@example.org`;
  const { id } = await db.user.create({
    data: { email, passwordHash: '!', emailVerified: true },
  });
  if (admin) env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email];
  return { id, email, client: await signIn(id) };
}

/** The code an authenticator app would show now. */
const codeFor = (secret: string) => hotp(base32Decode(secret), totpStep());
const wrongCode = (secret: string) => {
  const near = [-2, -1, 0, 1, 2].map((n) => hotp(base32Decode(secret), totpStep() + n));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find(
    (c) => !near.includes(c),
  )!;
};
/** Stands in for waiting for the next 30-second code. */
const nextCode = (id: string) => db.user.update({ where: { id }, data: { totpLastStep: null } });

async function enrol() {
  const admin = await account();
  const setup = await admin.client.post('/auth/mfa/setup').expect(200);
  const secret = setup.body.data.secret as string;
  const enabled = await admin.client
    .post('/auth/mfa/enable', { code: codeFor(secret) })
    .expect(200);
  return { ...admin, secret, codes: enabled.body.data.recoveryCodes as string[] };
}
const adminRoute = (client: Client) => client.get('/admin/overview');

describe('TOTP', () => {
  // RFC 6238 appendix B, SHA-1, shortened from 8 to 6 digits.
  const secret = Buffer.from('12345678901234567890');

  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches the RFC vector at %i seconds', (seconds, code) => {
    expect(hotp(secret, totpStep(seconds * 1000))).toBe(code);
    expect(matchTotp(secret, code, null, seconds * 1000)).toBe(Math.floor(seconds / 30));
  });

  it('accepts one step either side, not two, and never an earlier or repeated step', () => {
    const at = 1111111111 * 1000;
    const step = totpStep(at);
    for (const offset of [-1, 0, 1])
      expect(matchTotp(secret, hotp(secret, step + offset), null, at)).toBe(step + offset);
    for (const offset of [-2, 2])
      expect(matchTotp(secret, hotp(secret, step + offset), null, at)).toBeNull();
    expect(matchTotp(secret, hotp(secret, step), step, at)).toBeNull();
    expect(matchTotp(secret, hotp(secret, step - 1), step, at)).toBeNull();
    expect(matchTotp(secret, hotp(secret, step + 1), step, at)).toBe(step + 1);
    expect(matchTotp(secret, '12345', null, at)).toBeNull();
  });

  it('encodes and decodes base32 as in RFC 4648', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('mzxw6ytboi======').toString()).toBe('foobar');
    expect(base32Encode(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(() => base32Decode('not base32!')).toThrow();
  });
});

describe('enrolment', () => {
  it('needs a recent sign-in and a configured key, and stores the secret encrypted', async () => {
    const { id, email, client } = await account();
    await db.refreshToken.updateMany({
      where: { userId: id },
      data: { createdAt: new Date(Date.now() - 11 * 60_000) },
    });
    const stale = await client.post('/auth/mfa/setup').expect(401);
    expect(stale.body.error.code).toBe('REAUTH_REQUIRED');

    const fresh = await signIn(id);
    const key = env.AI_CONFIG_ENCRYPTION_KEY;
    env.AI_CONFIG_ENCRYPTION_KEY = undefined;
    const unconfigured = await fresh.post('/auth/mfa/setup').expect(503);
    env.AI_CONFIG_ENCRYPTION_KEY = key;
    expect(unconfigured.body.error.code).toBe('ENCRYPTION_UNCONFIGURED');

    const first = await fresh.post('/auth/mfa/setup').expect(200);
    const second = await fresh.post('/auth/mfa/setup').expect(200);
    const { secret, otpauthUri } = second.body.data;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(secret).not.toBe(first.body.data.secret);
    expect(otpauthUri).toBe(
      `otpauth://totp/AI%20JobPilot:${encodeURIComponent(email)}?secret=${secret}` +
        '&issuer=AI%20JobPilot&digits=6&period=30',
    );
    const stored = await db.user.findUniqueOrThrow({ where: { id } });
    expect(stored.totpSecretEnc).toMatch(/^v1:/);
    expect(stored.totpSecretEnc).not.toContain(secret);
    expect(stored.totpEnabledAt).toBeNull();
  });

  it('turns on only with a right code, and returns ten recovery codes once', async () => {
    const { id, client } = await account();
    const secret = (await client.post('/auth/mfa/setup').expect(200)).body.data.secret as string;
    const bad = await client.post('/auth/mfa/enable', { code: wrongCode(secret) }).expect(400);
    expect(bad.body.error.code).toBe('INVALID_MFA_CODE');
    expect((await db.user.findUniqueOrThrow({ where: { id } })).totpEnabledAt).toBeNull();

    const code = codeFor(secret);
    const ok = await client.post('/auth/mfa/enable', { code }).expect(200);
    const codes = ok.body.data.recoveryCodes as string[];
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
    const rows = await db.adminRecoveryCode.findMany({ where: { userId: id } });
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row.codeHash).toMatch(/^[a-f0-9]{64}$/);
      expect(codes).not.toContain(row.codeHash);
    }
    // The session that enrolled is verified, and the code cannot be replayed.
    await adminRoute(client).expect(200);
    await client.post('/auth/mfa/verify', { code }).expect(400);

    const after = await client.get('/auth/mfa/status').expect(200);
    expect(after.body.data).toEqual({
      enrolled: true,
      required: false,
      verifiedForSession: true,
      recoveryCodesLeft: 10,
    });
    expect((await client.post('/auth/mfa/setup').expect(409)).body.error.code).toBe(
      'MFA_ALREADY_ENABLED',
    );
    expect((await db.user.findUniqueOrThrow({ where: { id } })).totpSecretEnc).toBeTruthy();
  });
});

describe('admin pages', () => {
  it('asks each session for its own code, for twelve hours', async () => {
    const { id, client, secret } = await enrol();
    const other = await signIn(id);
    const refused = await adminRoute(other).expect(403);
    expect(refused.body.error.code).toBe('ADMIN_MFA_REQUIRED');
    // Every router that uses requireAdmin refuses alike.
    for (const path of ['/admin/activity', '/growth/cohorts/admin', '/interview/admin']) {
      const res = await other.get(path);
      if (res.status !== 404) expect(res.body.error?.code, path).toBe('ADMIN_MFA_REQUIRED');
    }
    await adminRoute(client).expect(200);

    await nextCode(id);
    await other.post('/auth/mfa/verify', { code: codeFor(secret) }).expect(200);
    await adminRoute(other).expect(200);

    // A refreshed session keeps its proof.
    const refreshed = await api
      .post('/api/v1/auth/refresh')
      .set('Cookie', 'jobpilot_refresh=' + other.refresh)
      .expect(200);
    await api
      .get('/api/v1/admin/overview')
      .set('Authorization', 'Bearer ' + refreshed.body.data.accessToken)
      .expect(200);

    await db.refreshToken.updateMany({
      where: { userId: id, mfaVerifiedAt: { not: null } },
      data: { mfaVerifiedAt: new Date(Date.now() - 12 * 3600_000 - 1000) },
    });
    expect((await adminRoute(other).expect(403)).body.error.code).toBe('ADMIN_MFA_REQUIRED');
    const me = await other.get('/auth/me').expect(200);
    expect(me.body.data.mfa).toEqual({
      enrolled: true,
      required: false,
      verifiedForSession: false,
    });
  });

  it('asks for the code before an admin shares interview knowledge with everyone', async () => {
    const prep = [env.ENABLE_INTERVIEW_PREP, env.ENABLE_INTERVIEW_RAG] as const;
    env.ENABLE_INTERVIEW_PREP = true;
    env.ENABLE_INTERVIEW_RAG = true;
    onTestFinished(() => {
      [env.ENABLE_INTERVIEW_PREP, env.ENABLE_INTERVIEW_RAG] = prep;
    });
    const { id, secret } = await enrol();
    const other = await signIn(id);
    const shared = {
      title: 'Shared system design notes',
      content: 'Notes everyone can read once an admin shares them.',
      visibility: 'ADMIN_APPROVED_SHARED',
    };
    const refused = await other.post('/interview/library/documents', shared).expect(403);
    expect(refused.body.error.code).toBe('ADMIN_ONLY');
    // Private notes need no second factor.
    await other
      .post('/interview/library/documents', { ...shared, visibility: 'PRIVATE' })
      .expect(201);
    await nextCode(id);
    await other.post('/auth/mfa/verify', { code: codeFor(secret) }).expect(200);
    await other.post('/interview/library/documents', shared).expect(201);
  });

  it('leaves an admin who has not enrolled as before, unless the server requires it', async () => {
    const { client } = await account();
    await adminRoute(client).expect(200);
    env.ADMIN_TOTP_REQUIRED = true;
    expect((await adminRoute(client).expect(403)).body.error.code).toBe('ADMIN_MFA_SETUP_REQUIRED');
    const me = await client.get('/auth/me').expect(200);
    expect(me.body.data.mfa).toEqual({
      enrolled: false,
      required: true,
      verifiedForSession: false,
    });
    // Enrolment stays reachable.
    await client.post('/auth/mfa/setup').expect(200);
  });

  it('is closed to everyone else', async () => {
    const { client } = await account(false);
    await client.get('/auth/mfa/status').expect(403);
    for (const path of ['setup', 'enable', 'verify', 'recovery-codes/regenerate', 'disable']) {
      const res = await client.post('/auth/mfa/' + path, { code: '123456' }).expect(403);
      expect(res.body.error.code).toBe('ADMIN_ONLY');
    }
    expect((await client.get('/auth/me').expect(200)).body.data).not.toHaveProperty('mfa');
    await api.get('/api/v1/auth/mfa/status').expect(401);
  });
});

describe('recovery codes', () => {
  it('work once, send a notice, and stop working when replaced', async () => {
    // Enrolled directly, so that all five allowed attempts are left for what follows.
    const { id } = await account();
    const secret = base32Encode(randomBytes(20));
    const codes = ['aaaa-bbbb-cccc', 'dddd-eeee-ffff'];
    await db.user.update({
      where: { id },
      data: { totpSecretEnc: encryptSecret(secret), totpEnabledAt: new Date() },
    });
    await db.adminRecoveryCode.createMany({
      data: codes.map((code) => ({ userId: id, codeHash: recoveryCodeHash(id, code) })),
    });
    const second = await signIn(id);
    await second
      .post('/auth/mfa/verify', { recoveryCode: codes[0]!.toUpperCase().replace(/-/g, ' ') })
      .expect(200);
    await adminRoute(second).expect(200);
    await vi.waitFor(async () =>
      expect(
        await db.notification.count({ where: { userId: id, title: 'A recovery code was used' } }),
      ).toBe(1),
    );
    const third = await signIn(id);
    await third.post('/auth/mfa/verify', { recoveryCode: codes[0] }).expect(400);
    expect((await third.get('/auth/mfa/status')).body.data.recoveryCodesLeft).toBe(1);

    const replaced = await third
      .post('/auth/mfa/recovery-codes/regenerate', { code: codeFor(secret) })
      .expect(200);
    const fresh = replaced.body.data.recoveryCodes as string[];
    expect(fresh).toHaveLength(10);
    await third.post('/auth/mfa/verify', { recoveryCode: codes[1] }).expect(400);
    await third.post('/auth/mfa/verify', { recoveryCode: fresh[0] }).expect(200);

    await db.refreshToken.updateMany({
      where: { userId: id },
      data: { createdAt: new Date(Date.now() - 11 * 60_000) },
    });
    for (const path of ['recovery-codes/regenerate', 'disable']) {
      const res = await third.post('/auth/mfa/' + path, { code: codeFor(secret) }).expect(401);
      expect(res.body.error.code).toBe('REAUTH_REQUIRED');
    }
  });
});

describe('turning it off', () => {
  it('is refused while the server requires it, and otherwise removes everything', async () => {
    const { id, client, secret } = await enrol();
    env.ADMIN_TOTP_REQUIRED = true;
    await nextCode(id);
    const refused = await client.post('/auth/mfa/disable', { code: codeFor(secret) }).expect(409);
    expect(refused.body.error.code).toBe('MFA_REQUIRED_BY_SERVER');
    env.ADMIN_TOTP_REQUIRED = false;
    await client.post('/auth/mfa/disable', { code: wrongCode(secret) }).expect(400);
    await client.post('/auth/mfa/disable', { code: codeFor(secret) }).expect(200);
    expect(await db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({
      totpSecretEnc: null,
      totpEnabledAt: null,
      totpLastStep: null,
    });
    expect(await db.adminRecoveryCode.count({ where: { userId: id } })).toBe(0);
    expect(
      await db.refreshToken.count({ where: { userId: id, mfaVerifiedAt: { not: null } } }),
    ).toBe(0);
    await adminRoute(client).expect(200);
  });
});

it('allows five code attempts in fifteen minutes for each account', async () => {
  const { id } = await enrol(); // One attempt.
  const client = await signIn(id);
  for (let attempt = 2; attempt <= 5; attempt++)
    await client.post('/auth/mfa/verify', { recoveryCode: 'aaaa-bbbb-cccc' }).expect(400);
  const limited = await client
    .post('/auth/mfa/verify', { recoveryCode: 'aaaa-bbbb-cccc' })
    .expect(429);
  expect(limited.body.error.code).toBe('RATE_LIMIT');
  // Signing in again does not reset it, and another account is unaffected.
  await (await signIn(id)).post('/auth/mfa/disable', { code: '123456' }).expect(429);
  const other = await enrol();
  await other.client.get('/auth/mfa/status').expect(200);
});

it('shows no secret, code or digest outside enrolment, in logs or in the audit trail', async () => {
  logged.length = 0;
  const { id, client, secret, codes } = await enrol();
  const used = codeFor(secret);
  const bad = wrongCode(secret);
  const responses = [
    await client.get('/auth/mfa/status'),
    await client.get('/auth/me'),
    await client.post('/auth/mfa/verify', { code: bad }),
    await client.post('/auth/mfa/verify', { code: used }),
    await client.post('/auth/mfa/verify', { recoveryCode: codes[0] }),
    await client.post('/auth/mfa/disable', { code: bad }),
    await client.get('/profile/export'),
  ];
  const stored = await db.user.findUniqueOrThrow({ where: { id } });
  const hashes = (await db.adminRecoveryCode.findMany({ where: { userId: id } })).map(
    (r) => r.codeHash,
  );
  const events = await db.adminAuditEvent.findMany({ where: { adminUserId: id } });
  expect(events.map((e) => e.action).sort()).toEqual(
    [
      'MFA_SETUP',
      'MFA_ENABLE',
      'MFA_VERIFY_FAILED',
      'MFA_VERIFY_FAILED',
      'MFA_VERIFY',
      'MFA_DISABLE_FAILED',
    ].sort(),
  );
  expect(logged.length).toBeGreaterThan(0);
  const places = {
    responses: responses.map((r) => r.text).join('\n'),
    logs: logged.join('\n'),
    audit: JSON.stringify(events),
  };
  for (const [place, text] of Object.entries(places)) {
    for (const value of [secret, stored.totpSecretEnc!, ...codes, ...hashes])
      expect(text, place).not.toContain(value);
    for (const code of [used, bad]) expect(text, place).not.toContain('"' + code + '"');
  }
});

it('exports only whether it is on, and erases it with the account', async () => {
  const { id, client, secret } = await enrol();
  const exported = await client.get('/profile/export').expect(200);
  expect(exported.body.user.twoFactorEnabled).toBe(true);
  expect(exported.body.data).not.toHaveProperty('AdminRecoveryCode');
  expect(exported.text).not.toMatch(/totpSecretEnc|totpEnabledAt|totpLastStep|codeHash/);
  expect(exported.text).not.toContain(secret);
  const plain = await account(false);
  const other = await plain.client.get('/profile/export').expect(200);
  expect(other.body.user.twoFactorEnabled).toBe(false);

  await client.del('/profile/account').expect(200);
  expect(await db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({
    totpSecretEnc: null,
    totpEnabledAt: null,
    totpLastStep: null,
  });
  expect(await db.adminRecoveryCode.count({ where: { userId: id } })).toBe(0);
});
