/** Shared PGlite setup and provider mocks for the AI privacy suites. */
import { randomInt, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { vi } from 'vitest';
import { env } from '../src/config/env.js';
import { encryptSecret, fingerprintSecret, maskSecret } from '../src/modules/ai/crypto.js';
import { CURRENT_AI_CONSENT_VERSION } from '../src/modules/ai/privacy.js';

export async function startDb() {
  const pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort())
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  const port = randomInt(30000, 49000);
  const server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  const db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
  return {
    db,
    stop: async () => {
      await db.$disconnect();
      await server.stop();
      await pg.close();
    },
  };
}

export const TERMS = 'https://terms.example/paid-project (no training)';

/** Records an approval, or removes it when `termsRef` is null. */
export async function setApproval(
  db: PrismaClient,
  targetType: 'PROVIDER' | 'GEMINI_KEY',
  targetId: string,
  termsRef: string | null = TERMS,
) {
  await db.aiPersonalDataApproval.deleteMany({ where: { targetType, targetId } });
  if (termsRef !== null)
    await db.aiPersonalDataApproval.create({
      data: { targetType, targetId, termsRef, approvedAt: new Date() },
    });
}

/** Consent for each user, plus an admin-approved stored credential for one vendor. */
export async function allowPersonalAi(
  db: PrismaClient,
  userIds: string[],
  vendor: string,
  options: { key: string; priority?: number; model?: string; budget?: number },
) {
  for (const userId of userIds)
    await db.userAiConsent.upsert({
      where: { userId },
      create: { userId, consentedAt: new Date(), version: CURRENT_AI_CONSENT_VERSION },
      update: { version: CURRENT_AI_CONSENT_VERSION },
    });
  useEncryption();
  const fields = {
    enabled: true,
    priority: options.priority ?? 10,
    selectedModel: options.model ?? '',
    dailyRequestBudget: options.budget ?? 100,
    encryptedApiKey: encryptSecret(options.key),
    keyMask: maskSecret(options.key),
  };
  await db.aiProviderConfig.upsert({
    where: { vendor },
    create: { vendor, ...fields },
    update: fields,
  });
  await setApproval(db, 'PROVIDER', vendor);
}

export async function removeProvider(db: PrismaClient, vendor: string) {
  await setApproval(db, 'PROVIDER', vendor, null);
  await db.aiProviderConfig.deleteMany({ where: { vendor } });
}

export function useEncryption() {
  env.AI_CONFIG_ENCRYPTION_KEY ||= randomBytes(32).toString('hex');
}

export async function makeUser(
  db: PrismaClient,
  consent: boolean | 'stale' = false,
  fullName = 'Priya Raman',
) {
  return db.user.create({
    data: {
      id: randomUUID(),
      email: randomUUID() + '@example.org',
      passwordHash: '!',
      fullName,
      emailVerified: true,
      subscription: { create: {} },
      usageCredit: {
        create: { dailyResetAt: new Date(Date.now() + 86_400_000), aiCreditsRemaining: 50 },
      },
      ...(consent
        ? {
            aiConsent: {
              create: {
                consentedAt: new Date(),
                version: consent === 'stale' ? '2000-01-v0' : CURRENT_AI_CONSENT_VERSION,
              },
            },
          }
        : {}),
    },
  });
}

export async function addProvider(
  db: PrismaClient,
  vendor: string,
  data: {
    key?: string;
    priority?: number;
    approved?: boolean;
    termsRef?: string | null;
    model?: string;
  } = {},
) {
  useEncryption();
  const fields = {
    enabled: true,
    priority: data.priority ?? 10,
    selectedModel:
      data.model ??
      (vendor === 'gemini'
        ? 'gemini-3.6-flash'
        : vendor === 'openrouter'
          ? 'meta-llama/llama-3.3-70b-instruct:free'
          : 'test-model'),
    dailyRequestBudget: 100,
    encryptedApiKey: data.key ? encryptSecret(data.key) : null,
    keyMask: data.key ? maskSecret(data.key) : null,
  };
  await setApproval(
    db,
    'PROVIDER',
    vendor,
    data.approved ? (data.termsRef !== undefined ? data.termsRef : TERMS) : null,
  );
  return db.aiProviderConfig.upsert({
    where: { vendor },
    create: { vendor, ...fields },
    update: fields,
  });
}

export async function addPoolKey(
  db: PrismaClient,
  key: string,
  approved: boolean,
  priority = 1,
) {
  useEncryption();
  const id = randomUUID();
  await setApproval(db, 'GEMINI_KEY', id, approved ? TERMS : null);
  return db.geminiApiKey.create({
    data: {
      id,
      label: 'pool ' + priority,
      encryptedApiKey: encryptSecret(key),
      keyMask: maskSecret(key),
      keyFingerprint: fingerprintSecret(key),
      dailyLimit: 50,
      priority,
    },
  });
}

/** Mocks every AI vendor. `status` picks the HTTP status for a given key. */
export function mockVendors(
  options: { content?: (body: string) => string; status?: (key: string) => number } = {},
) {
  const calls: { host: string; key: string; body: string }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const key = headers['x-goog-api-key'] ?? headers.Authorization?.replace('Bearer ', '') ?? '';
    const host = new URL(url).host;
    const body = String(init.body);
    calls.push({ host, key, body });
    const status = options.status?.(key) ?? 200;
    if (status !== 200) return new Response('upstream said: ' + body, { status });
    const content = options.content?.(body) ?? '{"ok":true}';
    return new Response(
      JSON.stringify(
        host === 'generativelanguage.googleapis.com'
          ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: content }] } }] }
          : { choices: [{ finish_reason: 'stop', message: { content } }] },
      ),
      { status: 200 },
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock, keys: () => calls.map((c) => c.key) };
}
