import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { resetMemoryAiUsageForTests } from '../src/modules/ai/budget.js';
import {
  aiRoute,
  isPersonalEligible,
  PERSONAL_NEVER,
  type AiDataClass,
} from '../src/modules/ai/privacy.js';
import {
  clearAiProviderCooldownsForTests,
  structuredWithMeta,
  type StructuredCallOptions,
  type StructuredFailureInfo,
} from '../src/modules/ai/provider.js';
import {
  addPoolKey,
  addProvider,
  makeUser,
  mockVendors,
  startDb,
  useEncryption,
} from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async (original) => ({
  ...(await original<typeof import('../src/modules/auth/mail.js')>()),
  sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
}));

const previousEnv = { ...env };
beforeAll(async () => ({ db, stop } = await startDb()), 60000);
afterAll(async () => {
  Object.assign(env, previousEnv);
  await stop();
}, 20000);
beforeEach(async () => {
  Object.assign(env, previousEnv, { AI_PROVIDER: 'auto', ENABLE_AI_FAILOVER: true });
  useEncryption();
  clearAiProviderCooldownsForTests();
  resetMemoryAiUsageForTests();
  await db.aiRequestLog.deleteMany();
  await db.aiProviderUsage.deleteMany();
  await db.aiProviderConfig.deleteMany();
  await db.aiGlobalSettings.deleteMany();
  await db.geminiApiKey.deleteMany();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const schema = { type: 'object' };
const messages = [
  { role: 'system' as const, content: 'Return JSON.' },
  { role: 'user' as const, content: 'payload' },
];
async function call(dataClass: unknown, userId?: string, extra: Partial<StructuredCallOptions> = {}) {
  const failures: StructuredFailureInfo[] = [];
  const result = await structuredWithMeta('t', schema, messages, {
    dataClass: dataClass as AiDataClass,
    userId,
    onFailure: (f) => failures.push(f),
    ...extra,
  });
  return { result, failures };
}

it('keeps the never-list and terms requirement in code', () => {
  expect([...PERSONAL_NEVER].sort()).toEqual(['deepseek', 'mistral', 'openrouter']);
  for (const vendor of PERSONAL_NEVER)
    expect(isPersonalEligible(vendor, { approved: true, termsRef: 'terms' })).toBe(false);
  expect(isPersonalEligible('groq', { approved: true, termsRef: 'terms' })).toBe(true);
  expect(isPersonalEligible('groq', { approved: false, termsRef: 'terms' })).toBe(false);
  for (const termsRef of [undefined, null, '', '   '])
    expect(isPersonalEligible('groq', { approved: true, termsRef })).toBe(false);
});

describe('class × consent × approval', () => {
  const cases = [
    ['PUBLIC', false, false, true],
    ['GENERIC', false, false, true],
    ['PUBLIC', true, true, true],
    ['GENERIC', 'stale', false, true],
    ['PERSONAL', false, false, 'CONSENT_REQUIRED'],
    ['PERSONAL', false, true, 'CONSENT_REQUIRED'],
    ['PERSONAL', 'stale', true, 'CONSENT_REQUIRED'],
    ['PERSONAL', true, false, 'NO_APPROVED_PROVIDER'],
    ['PERSONAL', true, true, true],
    ['SOMETHING_ELSE', false, true, 'CONSENT_REQUIRED'],
    [undefined, true, false, 'NO_APPROVED_PROVIDER'],
    ['public', false, true, 'CONSENT_REQUIRED'],
  ] as const;
  it.each(cases)('class %s consent %s approved %s', async (dataClass, consent, approved, expected) => {
    await addProvider(db, 'groq', { key: 'groq-db', approved });
    const user = await makeUser(db, consent);
    const vendors = mockVendors();
    const { result, failures } = await call(dataClass, user.id);
    if (expected === true) {
      expect(result?.vendor).toBe('groq');
      expect(vendors.keys()).toEqual(['groq-db']);
      expect(failures).toEqual([]);
    } else {
      expect(result).toBeNull();
      expect(vendors.fetchMock).not.toHaveBeenCalled();
      expect(failures).toMatchObject([{ errorKind: 'PRIVACY_BLOCKED', reason: expected }]);
      // Blocked before any provider budget is reserved.
      expect(await db.aiProviderUsage.count()).toBe(0);
    }
  });

  it('fails closed without a user id', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const vendors = mockVendors();
    const { result, failures } = await call('PERSONAL');
    expect(result).toBeNull();
    expect(failures[0]).toMatchObject({ reason: 'NO_USER' });
    expect(vendors.fetchMock).not.toHaveBeenCalled();
  });

  it('treats a call with a bare timeout (no class) as PERSONAL', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const vendors = mockVendors();
    await expect(
      structuredWithMeta('t', schema, messages, 20000 as unknown as StructuredCallOptions),
    ).resolves.toBeNull();
    expect(vendors.fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an approval without a recorded terms reference', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true, termsRef: null });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).result).toBeNull();
    expect(vendors.fetchMock).not.toHaveBeenCalled();
  });
});

describe('every provider path', () => {
  it('never sends personal data to never-list vendors, whatever the database says', async () => {
    let priority = 1;
    for (const vendor of PERSONAL_NEVER)
      await addProvider(db, vendor, { key: vendor + '-db', approved: true, priority: priority++ });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).failures[0]?.reason).toBe('NO_APPROVED_PROVIDER');
    expect(vendors.fetchMock).not.toHaveBeenCalled();
    expect((await call('PUBLIC', user.id)).result).not.toBeNull();
    expect(vendors.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never uses environment keys for personal data', async () => {
    env.GROQ_API_KEY = 'groq-env';
    env.GEMINI_API_KEY = 'gemini-env';
    env.TOGETHER_API_KEY = 'together-env';
    // Even an approved row does not cover a key that comes from the environment.
    await addProvider(db, 'groq', { approved: true });
    await addProvider(db, 'gemini', { approved: true });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).failures[0]?.reason).toBe('NO_APPROVED_PROVIDER');
    expect(vendors.fetchMock).not.toHaveBeenCalled();
    expect((await call('PUBLIC')).result).not.toBeNull();
    expect(vendors.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses only approved Gemini pool keys and leaves skipped keys untouched', async () => {
    const skipped = await addPoolKey(db, 'AIza-unapproved-1', false, 1);
    await addPoolKey(db, 'AIza-approved-22', true, 2);
    await addPoolKey(db, 'AIza-unapproved-3', false, 3);
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).result?.vendor).toBe('gemini');
    expect(vendors.keys()).toEqual(['AIza-approved-22']);
    expect(await db.geminiApiKey.findUnique({ where: { id: skipped.id } })).toMatchObject({
      requestsToday: 0,
      healthStatus: 'HEALTHY',
      lastAdminAlertAt: null,
      cooldownUntil: null,
    });
    // Public work keeps the normal priority order.
    await call('PUBLIC');
    expect(vendors.keys()[1]).toBe('AIza-unapproved-1');
  });

  it('keeps unapproved keys out of failover between keys and vendors', async () => {
    await addPoolKey(db, 'AIza-approved-11', true, 1);
    await addPoolKey(db, 'AIza-unapproved-2', false, 2);
    await addPoolKey(db, 'AIza-approved-33', true, 3);
    await addProvider(db, 'mistral', { key: 'mistral-db', approved: true, priority: 20 });
    await addProvider(db, 'together', { key: 'together-db', priority: 30 });
    await addProvider(db, 'groq', { key: 'groq-db', approved: true, priority: 40 });
    await db.aiProviderConfig.create({
      data: {
        vendor: 'gemini',
        priority: 1,
        selectedModel: 'gemini-3.6-flash',
        dailyRequestBudget: 100,
      },
    });
    const user = await makeUser(db, true);
    const vendors = mockVendors({ status: (key) => (key.startsWith('AIza') ? 401 : 200) });
    expect((await call('PERSONAL', user.id)).result?.vendor).toBe('groq');
    expect(vendors.keys()).toEqual(['AIza-approved-11', 'AIza-approved-33', 'groq-db']);
  });

  it('retries only the approved provider', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true, priority: 1 });
    await addProvider(db, 'together', { key: 'together-db', priority: 2 });
    const user = await makeUser(db, true);
    const vendors = mockVendors({ status: () => 500 });
    expect((await call('PERSONAL', user.id)).result).toBeNull();
    expect(vendors.keys()).toEqual(['groq-db', 'groq-db']);
  });

  it('uses the stored primary Gemini key only when its own row is approved', async () => {
    await addPoolKey(db, 'AIza-unapproved-1', false);
    await addProvider(db, 'gemini', { key: 'primary-db-key', priority: 1 });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).failures[0]?.reason).toBe('NO_APPROVED_PROVIDER');
    expect(vendors.fetchMock).not.toHaveBeenCalled();

    await addProvider(db, 'gemini', { key: 'primary-db-key', approved: true, priority: 1 });
    expect((await call('PERSONAL', user.id)).result?.vendor).toBe('gemini');
    expect(vendors.keys()).toEqual(['primary-db-key']);
  });

  it('does not treat the primary key as a failover when failover is off', async () => {
    await addPoolKey(db, 'AIza-unapproved-1', false);
    await addProvider(db, 'gemini', { key: 'primary-db-key', approved: true });
    env.ENABLE_AI_FAILOVER = false;
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).result).toBeNull();
    expect(vendors.fetchMock).not.toHaveBeenCalled();
    expect(await aiRoute(user.id, 'PERSONAL')).toEqual({
      allowed: false,
      reason: 'NO_APPROVED_PROVIDER',
    });
  });

  it('never falls back from approved pool keys to an unapproved primary key', async () => {
    await addPoolKey(db, 'AIza-approved-11', true);
    await addProvider(db, 'gemini', { key: 'primary-db-key' });
    const user = await makeUser(db, true);
    const vendors = mockVendors({ status: () => 500 });
    await call('PERSONAL', user.id);
    expect(vendors.keys()).toEqual(['AIza-approved-11']);
  });

  it('honours freeOnly, the emergency switch and deterministic mode as before', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    env.AI_PROVIDER = 'deterministic';
    expect(await call('PERSONAL', user.id)).toEqual({ result: null, failures: [] });
    env.AI_PROVIDER = 'auto';
    await db.aiGlobalSettings.create({
      data: { id: 'default', emergencyDisableExternalAi: true },
    });
    for (const dataClass of ['PUBLIC', 'PERSONAL'] as const)
      expect((await call(dataClass, user.id)).failures[0]?.errorKind).toBe('SERVICE_UNAVAILABLE');
    expect(vendors.fetchMock).not.toHaveBeenCalled();
  });
});

describe('fail closed and immediate withdrawal', () => {
  it('fails closed when consent cannot be read', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    vi.spyOn(db.user, 'findUnique').mockRejectedValue(new Error('database down'));
    const { result, failures } = await call('PERSONAL', user.id);
    expect(result).toBeNull();
    expect(failures[0]?.reason).toBe('PRIVACY_CONFIG_UNAVAILABLE');
    expect(await aiRoute(user.id, 'PERSONAL')).toEqual({
      allowed: false,
      reason: 'PRIVACY_CONFIG_UNAVAILABLE',
    });
    expect(vendors.fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed when the approval records cannot be read', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    vi.spyOn(db.aiProviderConfig, 'findMany').mockRejectedValue(new Error('database down'));
    expect((await call('PERSONAL', user.id)).failures[0]?.reason).toBe(
      'PRIVACY_CONFIG_UNAVAILABLE',
    );
    expect((await aiRoute(user.id, 'PERSONAL')).reason).toBe('PRIVACY_CONFIG_UNAVAILABLE');
    expect(vendors.fetchMock).not.toHaveBeenCalled();
  });

  it('applies a withdrawal and a revocation on the very next call', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const user = await makeUser(db, true);
    const vendors = mockVendors();
    expect((await call('PERSONAL', user.id)).result).not.toBeNull();
    await db.aiProviderConfig.update({
      where: { vendor: 'groq' },
      data: { personalDataApproved: false },
    });
    expect((await call('PERSONAL', user.id)).result).toBeNull();
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    await db.user.update({
      where: { id: user.id },
      data: { aiProcessingConsentAt: null, aiProcessingConsentVersion: null },
    });
    expect((await call('PERSONAL', user.id)).result).toBeNull();
    expect(vendors.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports the same decision from the preflight', async () => {
    const user = await makeUser(db, false);
    expect(await aiRoute(user.id, 'PERSONAL')).toEqual({
      allowed: false,
      reason: 'AI_UNAVAILABLE',
    });
    await addProvider(db, 'groq', { key: 'groq-db' });
    expect(await aiRoute(user.id, 'PUBLIC')).toEqual({ allowed: true });
    expect(await aiRoute(undefined, 'PERSONAL')).toEqual({ allowed: false, reason: 'NO_USER' });
    expect((await aiRoute(user.id, 'PERSONAL')).reason).toBe('CONSENT_REQUIRED');
  });
});

it('minimises what is sent without changing the class', async () => {
  await addProvider(db, 'groq', { key: 'groq-db', approved: true });
  const user = await makeUser(db, true, 'Priya Raman');
  const vendors = mockVendors();
  await structuredWithMeta(
    't',
    schema,
    [
      messages[0]!,
      {
        role: 'user',
        content: JSON.stringify({ resume: 'Priya Raman priya@example.org +91 98765 43210' }),
      },
    ],
    { dataClass: 'PERSONAL', userId: user.id },
  );
  const body = vendors.calls[0]!.body;
  for (const secret of ['Priya', 'Raman', 'priya@example.org', '98765'])
    expect(body).not.toContain(secret);
  expect(body).toContain('the candidate [email] [phone]');
});
