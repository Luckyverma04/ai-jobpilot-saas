import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { AiControlCenterOverviewSchema, AiPrivacyStatusSchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { CURRENT_AI_CONSENT_VERSION } from '../src/modules/ai/privacy.js';
import { addPoolKey, addProvider, mockVendors, startDb, TERMS, useEncryption } from './aiPrivacyHarness.js';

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
const route = '/api/v1/profile/ai-privacy';

beforeAll(async () => {
  ({ db, stop } = await startDb());
  useEncryption();
  env.ADMIN_EMAILS = ['privacy-admin@example.org'];
}, 60000);
afterAll(async () => {
  env.ADMIN_EMAILS = admins;
  vi.unstubAllGlobals();
  await stop?.();
});

async function signup(email: string) {
  const res = await api
    .post('/api/v1/auth/signup')
    .send({ email, fullName: 'Test Person', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  const id = res.body.data.user.id as string;
  await db.user.update({ where: { id }, data: { emailVerified: true } });
  return { id, auth: { Authorization: 'Bearer ' + res.body.data.accessToken } };
}
const status = (body: { data: unknown }) => AiPrivacyStatusSchema.parse(body.data);

describe('consent API', () => {
  it('requires sign-in', async () => {
    await api.get(route).expect(401);
    await api.put(route).send({ consent: true }).expect(401);
  });

  it('records and withdraws consent for the signed-in user only', async () => {
    const user = await signup('consent@example.org');
    const other = await signup('consent-other@example.org');
    expect(status((await api.get(route).set(user.auth).expect(200)).body)).toEqual({
      consented: false,
      consentVersion: null,
      currentVersion: CURRENT_AI_CONSENT_VERSION,
      personalAiAvailable: false,
    });
    const given = status(
      (await api.put(route).set(user.auth).send({ consent: true }).expect(200)).body,
    );
    expect(given).toMatchObject({ consented: true, consentVersion: CURRENT_AI_CONSENT_VERSION });
    const row = await db.userAiConsent.findUnique({ where: { userId: user.id } });
    expect(row?.consentedAt).toBeInstanceOf(Date);
    expect(await db.userAiConsent.findUnique({ where: { userId: other.id } })).toBeNull();

    await api.put(route).set(user.auth).send({ consent: false }).expect(200);
    expect(await db.userAiConsent.findUnique({ where: { userId: user.id } })).toBeNull();
    await api.put(route).set(user.auth).send({ consent: 'yes' }).expect(400);
  });

  it('reports availability as a plain yes or no, without provider details', async () => {
    const user = await signup('availability@example.org');
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const body = (await api.get(route).set(user.auth).expect(200)).body;
    expect(status(body)).toMatchObject({ consented: false, personalAiAvailable: true });
    expect(JSON.stringify(body)).not.toMatch(/groq|terms\.example/i);
    await db.aiProviderConfig.deleteMany();
    await db.aiPersonalDataApproval.deleteMany();
  });

  it('limits repeated consent changes', async () => {
    const user = await signup('flood@example.org');
    const codes: number[] = [];
    for (let i = 0; i < 25; i++)
      codes.push((await api.put(route).set(user.auth).send({ consent: false })).status);
    expect(codes).toContain(429);
  });
});

describe('admin approval API', () => {
  let admin: Awaited<ReturnType<typeof signup>>;
  const patch = (path: string, body: object) =>
    api.patch('/api/v1/admin/ai/' + path).set(admin.auth).send(body);
  const approve = { personalDataApproved: true, personalDataTermsRef: TERMS };
  const audits = () =>
    db.adminAuditEvent.findMany({
      where: { action: 'AI_PERSONAL_DATA_APPROVAL' },
      orderBy: { createdAt: 'asc' },
    });
  const card = (body: { data: unknown }, vendor: string) =>
    AiControlCenterOverviewSchema.parse(body.data).providers.find((p) => p.vendor === vendor)!;

  beforeAll(async () => {
    admin = await signup('privacy-admin@example.org');
  });

  it('is admin only', async () => {
    const user = await signup('not-admin@example.org');
    const res = await api
      .patch('/api/v1/admin/ai/providers/groq')
      .set(user.auth)
      .send(approve);
    expect([403, 404]).toContain(res.status);
  });

  it('requires a terms reference', async () => {
    await patch('providers/groq', { personalDataApproved: true }).expect(400);
    await patch('providers/groq', { ...approve, personalDataTermsRef: 'ab' }).expect(400);
    await patch('providers/groq', { ...approve, personalDataTermsRef: 'x'.repeat(301) }).expect(400);
    expect(await db.aiPersonalDataApproval.count()).toBe(0);
  });

  it('never approves the excluded vendors', async () => {
    for (const vendor of ['openrouter', 'deepseek', 'mistral']) {
      const res = await patch('providers/' + vendor, approve).expect(400);
      expect(res.body.error.code).toBe('PERSONAL_DATA_NOT_ALLOWED');
      const overview = await api.get('/api/v1/admin/ai/overview').set(admin.auth).expect(200);
      expect(card(overview.body, vendor)).toMatchObject({
        personalDataAllowed: false,
        personalDataApproved: false,
      });
    }
    expect(await db.aiPersonalDataApproval.count()).toBe(0);
    expect(await audits()).toHaveLength(0);
  });

  it('approves and withdraws a provider with an audit trail and a config version bump', async () => {
    await addProvider(db, 'groq', { key: 'gsk-secret-value-123456' });
    const version = async () =>
      (await db.aiGlobalSettings.findUnique({ where: { id: 'default' } }))?.configVersion ?? 0;
    const before = await version();
    const res = await patch('providers/groq', approve).expect(200);
    expect(card(res.body, 'groq')).toMatchObject({
      personalDataAllowed: true,
      personalDataApproved: true,
      personalDataTermsRef: TERMS,
    });
    expect(await version()).toBeGreaterThan(before);
    const [event] = await audits();
    expect(event).toMatchObject({ adminUserId: admin.id, targetId: 'groq' });
    expect(event!.metadata).toMatchObject({ vendor: 'groq', termsRef: TERMS, approved: true });
    expect(JSON.stringify(event)).not.toContain('gsk-secret-value-123456');

    const off = await patch('providers/groq', { personalDataApproved: false }).expect(200);
    expect(card(off.body, 'groq').personalDataApproved).toBe(false);
    expect(await audits()).toHaveLength(2);
  });

  it('approves a pool key and forgets the approval when the key is replaced', async () => {
    const row = await addPoolKey(db, 'AIzaSyPoolKeyForApproval000001', false);
    const res = await patch('gemini-keys/' + row.id, approve).expect(200);
    const pool = AiControlCenterOverviewSchema.parse(res.body.data).geminiKeyPool!;
    expect(pool[0]).toMatchObject({ personalDataApproved: true, personalDataTermsRef: TERMS });
    const event = (await audits()).at(-1)!;
    expect(event.targetId).toBe(row.id);
    expect(JSON.stringify(event)).not.toContain('AIzaSyPoolKeyForApproval000001');

    mockVendors();
    await patch('gemini-keys/' + row.id, { apiKey: 'AIzaSyReplacementKey0000000002' }).expect(200);
    expect(await db.aiPersonalDataApproval.count({ where: { targetId: row.id } })).toBe(0);
  });

  it('forgets a provider approval when its stored key is replaced', async () => {
    await addProvider(db, 'groq', { key: 'gsk-old', approved: true });
    mockVendors();
    await api
      .post('/api/v1/admin/ai/providers/groq/key')
      .set(admin.auth)
      .send({ apiKey: 'gsk-new-credential-0000000000' })
      .expect(200);
    expect(await db.aiPersonalDataApproval.count({ where: { targetId: 'groq' } })).toBe(0);
  });
});
