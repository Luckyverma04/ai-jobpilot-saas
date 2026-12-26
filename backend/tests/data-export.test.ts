/** "Download my data": complete, private to the caller, free of secrets, and hard to misuse. */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { LEGAL } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { storage } from '../src/services/storage/index.js';
import { getExport } from '../src/modules/profiles/profile.controller.js';
import {
  EXPORT_EXCLUDED_FIELDS,
  EXPORT_OTHER_OWNERS,
  EXPORT_PAGE_SIZE,
  EXPORT_SIGN_CONCURRENCY,
  EXPORT_SKIPPED,
  isExportable,
  userOwnedModels,
  writeExport,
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
  expect(body.warnings).toEqual([]);
  for (const model of [...userOwnedModels(), ...Object.keys(EXPORT_OTHER_OWNERS)])
    expect(body.data[model]?.length, model).toBeGreaterThan(0);
  expect(body.data.Job.map((j: { id: string }) => j.id)).toEqual([importedA.id]);
  expect(body.data.UserAiConsent[0]).toMatchObject({ userId: a.id });
  expect(body.data.Referral[0]).not.toHaveProperty('refereeUserId');
  // The id is read to page through the table, but it is not one of the referral's exported fields.
  expect(body.data.Referral[0]).not.toHaveProperty('id');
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
  expect(local.body.warnings).toEqual(['1 resume file is not linked; download it from Resumes.']);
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

/** The whole export as writeExport produces it, one array entry per chunk. */
async function chunks(userId: string) {
  const written: string[] = [];
  await writeExport(userId, (chunk) => {
    written.push(chunk);
  });
  return written;
}

/** Runs `body` with every findMany passing through `seen`. */
async function watching(seen: (model: string) => void, body: () => Promise<void>) {
  const real = db;
  db = real.$extends({
    query: {
      $allModels: {
        findMany({ model, args, query }) {
          seen(model);
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
  try {
    await body();
  } finally {
    db = real;
  }
}

it('pages through large tables completely, in order, owner by owner', async () => {
  const a = await account('export-pages-a@example.org');
  const b = await account('export-pages-b@example.org');
  const count = EXPORT_PAGE_SIZE * 2 + 1;
  for (const [user, rows] of [
    [a, count],
    [b, 3],
  ] as const) {
    await db.notification.createMany({
      data: Array.from({ length: rows }, () => ({ userId: user.id, title: 't', body: user.id })),
    });
    // A composite primary key, and a table with a column that must stay behind.
    await db.interviewFailure.createMany({
      data: Array.from({ length: rows }, (_, i) => ({ userId: user.id, fingerprint: 'f' + i })),
    });
    await db.refreshToken.createMany({
      data: Array.from({ length: rows }, () => ({
        userId: user.id,
        tokenHash: 'secret-digest-' + randomUUID(),
        familyId: randomUUID(),
        expiresAt: new Date(),
      })),
    });
  }
  const reads: string[] = [];
  let text = '';
  let written: string[] = [];
  await watching(
    (model) => reads.push(model),
    async () => {
      written = await chunks(a.id);
      text = written.join('');
    },
  );
  const body = JSON.parse(text);
  const ids = (
    await db.notification.findMany({ where: { userId: a.id }, orderBy: { id: 'asc' } })
  ).map((row) => row.id);
  expect(body.data.Notification.map((row: { id: string }) => row.id)).toEqual(ids);
  expect(
    new Set(body.data.InterviewFailure.map((r: { fingerprint: string }) => r.fingerprint)).size,
  ).toBe(count);
  expect(body.data.InterviewFailure).toHaveLength(count);
  expect(body.data.RefreshToken).toHaveLength(count);
  for (const value of [b.id, 'secret-digest-', 'tokenHash']) expect(text).not.toContain(value);
  for (const model of ['Notification', 'InterviewFailure', 'RefreshToken'])
    expect(reads.filter((read) => read === model)).toHaveLength(3);
  // One page per chunk, never a whole table at once.
  expect(written.filter((c) => c.includes('"title":"t"'))).toHaveLength(3);
}, 60000);

it('signs resume links at most four at a time and counts the ones it could not', async () => {
  const user = await account('export-sign@example.org');
  const resume = await db.resume.create({ data: { userId: user.id, title: 'CV' } });
  for (let i = 1; i <= 11; i++)
    await seeder(db, user.id).seed('ResumeVersion', { resumeId: resume.id, versionNumber: i });
  let running = 0;
  let most = 0;
  let calls = 0;
  const sign = vi.spyOn(storage, 'sign').mockImplementation(async () => {
    const call = ++calls;
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 5));
    running--;
    if (call <= 2) throw new Error('storage down');
    return { url: 'https://files.invalid/signed', local: false, expiresIn: 900 };
  });
  try {
    const body = JSON.parse((await chunks(user.id)).join(''));
    expect(calls).toBe(11);
    expect(most).toBe(EXPORT_SIGN_CONCURRENCY);
    const versions = body.data.ResumeVersion;
    expect(versions).toHaveLength(11);
    expect(versions.filter((v: { downloadUrl?: string }) => v.downloadUrl)).toHaveLength(9);
    for (const version of versions) expect(version).not.toHaveProperty('storageKey');
    expect(body.warnings).toEqual([
      '2 resume files are not linked; download them from Resumes.',
    ]);
  } finally {
    sign.mockRestore();
  }
}, 60000);

it('names a table it could not read', async () => {
  const user = await account('export-missing@example.org');
  await watching(
    (model) => {
      if (model === 'SavedJob') throw Object.assign(new Error('no table'), { code: 'P2021' });
    },
    async () => {
      const body = JSON.parse((await chunks(user.id)).join(''));
      expect(body.unavailable).toEqual(['SavedJob']);
      expect(body.warnings).toEqual(['Your download is missing: SavedJob.']);
      expect(body.data).not.toHaveProperty('SavedJob');
    },
  );
});

/** A response whose first write reports a full buffer. */
function slowResponse() {
  const res = Object.assign(new EventEmitter(), {
    written: [] as string[],
    headersSent: false,
    destroyed: false,
    ended: false,
    status: () => res,
    set: () => res,
    write(chunk: string) {
      res.headersSent = true;
      res.written.push(chunk);
      return res.written.length > 1;
    },
    end() {
      res.ended = true;
    },
    destroy() {
      res.destroyed = true;
    },
  });
  return res;
}
const pause = () => new Promise((done) => setTimeout(done, 100));

it.each(['drain', 'close'] as const)(
  'reads nothing more while the client is behind, until it sends %s',
  async (event) => {
    const user = await account('export-' + event + '@example.org');
    const res = slowResponse();
    const next = vi.fn();
    let reads = 0;
    await watching(
      () => reads++,
      async () => {
        getExport({ user: { id: user.id } } as never, res as never, next);
        await vi.waitFor(() => expect(res.written).toHaveLength(1));
        const before = reads;
        await pause();
        expect(res.written).toHaveLength(1);
        expect(reads).toBe(before);
        res.emit(event);
        if (event === 'drain') {
          await vi.waitFor(() => expect(res.ended).toBe(true), { timeout: 10000 });
          expect(JSON.parse(res.written.join('')).warnings).toEqual([]);
        } else {
          await vi.waitFor(() => expect(res.destroyed).toBe(true));
          await pause();
          expect(res.written).toHaveLength(1);
          // At most the page already being prepared, not the rest of the tables.
          expect(reads - before).toBeLessThanOrEqual(1);
          expect(res.ended).toBe(false);
        }
      },
    );
    expect(next).not.toHaveBeenCalled();
  },
  30000,
);
