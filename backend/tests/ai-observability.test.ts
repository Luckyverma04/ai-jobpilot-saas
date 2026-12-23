import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../src/config/logger.js';
import {
  clearAiProviderCooldownsForTests,
  structuredWithMeta,
} from '../src/modules/ai/provider.js';
import { recordRecoverableCheckpoint } from '../src/modules/ai/checkpoints.js';
import { safeErrorText } from '../src/modules/ai/minimize.js';
import { addProvider, makeUser, mockVendors, startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await stop?.();
});

const resume = 'Priya Raman priya.raman@example.org Led the Kestrel billing migration';
const secrets = /priya\.raman@example\.org|Kestrel billing migration/;

it.each([400, 401, 429, 500])(
  'keeps a provider error that echoes the prompt (%s) out of stored diagnostics and logs',
  async (status) => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    await db.aiProviderConfig.update({ where: { vendor: 'groq' }, data: { cooldownUntil: null } });
    clearAiProviderCooldownsForTests();
    const user = await makeUser(db, true);
    const vendors = mockVendors({ status: () => status });
    const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level),
    );
    const failures: unknown[] = [];
    await structuredWithMeta(
      'observability',
      { type: 'object' },
      [{ role: 'user', content: resume }],
      {
        dataClass: 'PERSONAL',
        userId: user.id,
        onFailure: (f) => failures.push(f),
      },
    );
    expect(vendors.calls.length).toBeGreaterThan(0);
    const stored = JSON.stringify([
      await db.aiProviderConfig.findMany(),
      await db.aiRequestLog.findMany(),
      failures,
      spies.flatMap((s) => s.mock.calls),
    ]);
    expect(stored).not.toMatch(secrets);
    spies.forEach((s) => s.mockRestore());
  },
  20000,
);

it('redacts identifiers from diagnostics text and truncates it', async () => {
  const text = 'Failed for priya.raman@example.org on +91 98765 43210 ' + 'x'.repeat(500);
  expect(safeErrorText(text)).not.toMatch(/priya|98765/);
  expect(safeErrorText(text).length).toBeLessThanOrEqual(300);
  const user = await makeUser(db, true);
  await recordRecoverableCheckpoint({
    userId: user.id,
    operation: 'RESUME_PARSE',
    targetId: user.id,
    completedSteps: [],
    failedStep: 'AI',
    errorKind: 'QUOTA',
    errorMessage: text,
  });
  const row = await db.aiTaskCheckpoint.findFirstOrThrow({ where: { userId: user.id } });
  expect(row.errorMessage).not.toMatch(/priya|98765/);
});
