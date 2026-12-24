/**
 * Deleting an account must leave nothing behind. Every model with a userId column is seeded for two
 * users; after A is deleted, A has no rows except the ones listed here with a reason, and B is
 * untouched. A new model that the deletion does not handle makes this fail.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { userOwnedModels } from '../src/modules/profiles/export.service.js';
import { remove } from '../src/modules/profiles/profile.service.js';
import { createUser, delegate, seeder, startDatabase } from './legalHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
}, 60000);
afterAll(async () => {
  await stop?.();
}, 20000);

/** Rows that stay under the deleted (and anonymised) account's id. */
const KEPT: Record<string, string> = {
  BillingEvent: 'financial record; the account it points to is anonymised',
  StorageDeletionTask: 'queue that erases the deleted files',
};
/** Rows that stay, with the link to the account removed. */
const UNLINKED: Record<string, string> = {
  Invoice: 'financial record; name and email are also cleared',
  CreditNote: 'financial record',
  AiRequestLog: 'service usage log, pruned by retention',
};

it('erases every user-owned table and leaves other accounts alone', async () => {
  const a = await createUser(db, 'erase-a@example.org');
  const b = await createUser(db, 'erase-b@example.org');
  // Kept out of the export, so not in that list, but deletion must still remove them.
  const owned = [...userOwnedModels(), 'AdminRecoveryCode'];
  expect(owned.length).toBeGreaterThan(60);
  const seededA = seeder(db, a.id);
  const seededB = seeder(db, b.id);
  for (const model of owned) {
    await seededA.seed(model);
    await seededB.seed(model);
  }
  await seededA.seed('KnowledgeChunk');
  await seededB.seed('KnowledgeChunk');
  const imported = await seeder(db, a.id).seed('Job', { importedById: a.id });
  // Referrals join two accounts and use their own column names.
  const referee = await createUser(db, 'erase-referee@example.org');
  const referrer = await createUser(db, 'erase-referrer@example.org');
  await db.referral.create({
    data: { referrerUserId: a.id, refereeUserId: referee.id, code: 'one' },
  });
  await db.referral.create({
    data: { referrerUserId: referrer.id, refereeUserId: a.id, code: 'two' },
  });

  const count = (model: string, userId: string) => delegate(db, model).count({ where: { userId } });
  const before: Record<string, number> = {};
  for (const model of owned) {
    expect(await count(model, a.id), model + ' seeded for A').toBeGreaterThan(0);
    before[model] = await count(model, b.id);
    expect(before[model], model + ' seeded for B').toBeGreaterThan(0);
  }

  await remove(a.id);

  const left: string[] = [];
  for (const model of owned) if (!(model in KEPT) && (await count(model, a.id))) left.push(model);
  expect(left, 'tables that still hold rows of the deleted account').toEqual([]);
  for (const model of owned)
    expect(await count(model, b.id), model + ' of B').toBeGreaterThanOrEqual(before[model]!);
  for (const model of Object.keys(UNLINKED)) {
    const id = seededA.rows.get(model)!.id;
    expect((await delegate(db, model).findMany({ where: { id } }))[0]?.userId, model).toBeNull();
  }
  const invoice = await db.invoice.findUniqueOrThrow({
    where: { id: seededA.rows.get('Invoice')!.id as string },
  });
  expect([invoice.customerName, invoice.customerEmail]).toEqual([null, null]);
  const gone = await db.user.findUniqueOrThrow({ where: { id: a.id } });
  expect(gone.email).toMatch(/@deleted\.invalid$/);
  expect(gone.fullName).toBeNull();
  expect(await db.job.count({ where: { id: imported.id as string } })).toBe(0);
  expect(
    await db.referral.count({ where: { OR: [{ referrerUserId: a.id }, { refereeUserId: a.id }] } }),
  ).toBe(0);
  expect(await db.knowledgeChunk.count({ where: { ownerId: a.id } })).toBe(0);
  expect(await db.knowledgeChunk.count({ where: { ownerId: b.id } })).toBe(1);
}, 60000);
