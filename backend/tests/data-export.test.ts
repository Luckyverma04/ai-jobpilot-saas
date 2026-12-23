/** "Download my data": complete, private to the caller, free of secrets, and hard to misuse. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { LEGAL } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { storage } from '../src/services/storage/index.js';
import {
  EXPORT_EXCLUDED_FIELDS,
  EXPORT_OTHER_OWNERS,
  EXPORT_SKIPPED,
  isExportable,
  userOwnedModels,
} from '../src/modules/profiles/export.service.js';
import { createUser, seeder, startDatabase } from './legalHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true })),
  redactMailSecrets: (s: string) => s,
}));

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
}, 60000);
afterAll(async () => {
  await stop?.();
}, 20000);

const api = request(createApp());
const password = 'test-only-password';
const path = '/api/v1/profile/export';

async function account(email: string) {
  const user = await createUser(db, email);
  await db.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(password, 4) },
  });
  const login = async () => {
    const res = await api.post('/api/v1/auth/login').send({ email, password }).expect(200);
    return {
      token: 'Bearer ' + res.body.data.accessToken,
      cookie: res.headers['set-cookie'] as unknown as string[],
    };
  };
  return { id: user.id, email, login };
}

it('classifies every table, so a new one cannot be left out unnoticed', () => {
  const all = Prisma.dmmf.datamodel.models.map((m) => m.name).sort();
  expect(
    [
      ...userOwnedModels(),
      ...Object.keys(EXPORT_OTHER_OWNERS),
      ...Object.keys(EXPORT_SKIPPED),
    ].sort(),
  ).toEqual(all);
});

it('names the secret fields that are never exported', () => {
  for (const field of [
    'passwordHash',
    'tokenHash',
    'inputHash',
    'ipHash',
    'unsubscribeToken',
    'token',
    'encryptedApiKey',
    'keyFingerprint',
    'access',
    'refresh',
    'digest',
    'storageKey',
    'grantedByAdminId',
  ])
    expect(isExportable(field), field).toBe(false);
  for (const field of ['email', 'userId', 'digestEnabled', 'structuredData', 'candidateAnswer'])
    expect(isExportable(field), field).toBe(true);
});

it('exports every table of the caller, nothing of anyone else and no secrets', async () => {
  const a = await account('export-a@example.org');
  const b = await account('export-b@example.org');
  const seededA = seeder(db, a.id);
  const seededB = seeder(db, b.id);
  for (const model of userOwnedModels()) {
    await seededA.seed(model);
    await seededB.seed(model);
  }
  await seededA.seed('KnowledgeChunk');
  await seededB.seed('KnowledgeChunk');
  const importedA = await seeder(db, a.id).seed('Job', { importedById: a.id });
  const importedB = await seeder(db, b.id).seed('Job', { importedById: b.id });
  await db.referral.create({
    data: { referrerUserId: a.id, refereeUserId: b.id, code: 'PAIR-CODE', ipHash: 'ip-digest' },
  });
  const sign = vi
    .spyOn(storage, 'sign')
    .mockResolvedValue({ url: 'https://files.invalid/signed', local: false, expiresIn: 900 });

  const { token } = await a.login();
  const res = await api.get(path).set('Authorization', token).expect(200);
  expect(res.headers['content-disposition']).toMatch(
    /^attachment; filename="jobpilot-export-\d{4}-\d{2}-\d{2}\.json"$/,
  );
  expect(res.headers['cache-control']).toBe('no-store');
  const body = res.body;
  expect(body.version).toBe(LEGAL.version);
  expect(Date.parse(body.exportedAt)).not.toBeNaN();
  expect(body.user).toMatchObject({ id: a.id, email: a.email });
  expect(body.unavailable).toEqual([]);
  for (const model of [...userOwnedModels(), ...Object.keys(EXPORT_OTHER_OWNERS)])
    expect(body.data[model]?.length, model).toBeGreaterThan(0);
  expect(body.data.Job.map((j: { id: string }) => j.id)).toEqual([importedA.id]);
  expect(body.data.UserAiConsent[0]).toMatchObject({ userId: a.id });
  expect(body.data.Referral[0]).not.toHaveProperty('refereeUserId');
  expect(body.data.ResumeVersion[0].downloadUrl).toBe('https://files.invalid/signed');
  expect(sign).toHaveBeenCalledWith(a.id, expect.anything(), 900);

  for (const [model, rows] of Object.entries(body.data as Record<string, object[]>))
    for (const row of rows)
      for (const field of Object.keys(row))
        expect(isExportable(field), model + '.' + field).toBe(true);
  // No value of any excluded column, for either account.
  for (const seeded of [seededA, seededB])
    for (const [model, row] of seeded.rows)
      for (const [field, value] of Object.entries(row))
        if (!isExportable(field) && typeof value === 'string' && value.length > 6)
          expect(res.text, model + '.' + field).not.toContain(value);
  expect(EXPORT_EXCLUDED_FIELDS).toContain('storageKey');
  for (const secret of ['ip-digest', 'PAIR-CODE', '$2b$']) expect(res.text).not.toContain(secret);
  // Nothing that identifies the other account: its id, email or any of its row ids.
  const foreign = [b.id, b.email, importedB.id as string];
  for (const row of seededB.rows.values()) if (typeof row.id === 'string') foreign.push(row.id);
  for (const value of foreign) expect(res.text).not.toContain(value);

  sign.mockResolvedValue({ url: '/api/v1/resumes/local', local: true, expiresIn: 900 });
  const local = await api.get(path).set('Authorization', token).expect(200);
  expect(local.body.data.ResumeVersion[0]).not.toHaveProperty('downloadUrl');
  expect(local.body.data.ResumeVersion[0].downloadNote).toContain('Resumes page');
  sign.mockRestore();
}, 60000);

it('needs a recent password entry, which a token refresh does not provide', async () => {
  await api.get(path).expect(401);
  const user = await account('export-fresh@example.org');
  const session = await user.login();
  await db.refreshToken.updateMany({
    where: { userId: user.id },
    data: { createdAt: new Date(Date.now() - 11 * 60000) },
  });
  const stale = await api.get(path).set('Authorization', session.token).expect(401);
  expect(stale.body.error.code).toBe('REAUTH_REQUIRED');
  const refreshed = await api
    .post('/api/v1/auth/refresh')
    .set('Cookie', session.cookie)
    .expect(200);
  const again = await api
    .get(path)
    .set('Authorization', 'Bearer ' + refreshed.body.data.accessToken)
    .expect(401);
  expect(again.body.error.code).toBe('REAUTH_REQUIRED');
  const entered = await user.login();
  await api.get(path).set('Authorization', entered.token).expect(200);
});

it('allows three downloads an hour for each user, not counting password prompts', async () => {
  const first = await account('export-limit@example.org');
  const second = await account('export-limit-other@example.org');
  const { token } = await first.login();
  await db.refreshToken.updateMany({
    where: { userId: first.id },
    data: { createdAt: new Date(Date.now() - 11 * 60000) },
  });
  for (let i = 0; i < 4; i++) await api.get(path).set('Authorization', token).expect(401);
  const fresh = await first.login();
  for (let i = 0; i < 3; i++) await api.get(path).set('Authorization', fresh.token).expect(200);
  const limited = await api.get(path).set('Authorization', fresh.token).expect(429);
  expect(limited.body.error.code).toBe('RATE_LIMIT');
  // Same IP address, different account: the count is per user.
  await api
    .get(path)
    .set('Authorization', (await second.login()).token)
    .expect(200);
});
