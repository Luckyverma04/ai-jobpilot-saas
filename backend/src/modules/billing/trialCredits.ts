import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { TRIAL_CREDITS, type TrialCreditsSummaryDto } from '@jobpilot/shared';
import type { getPrismaClient } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';

/** One source of truth shared with the landing page and onboarding copy. */
export const TRIAL_CREDITS_AMOUNT = TRIAL_CREDITS.amount;
export const TRIAL_CREDITS_DAYS = TRIAL_CREDITS.days;

type DbOrTx = Prisma.TransactionClient | NonNullable<ReturnType<typeof getPrismaClient>>;

export const isMissingSchema = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; meta?: { code?: string }; message?: string };
  if (e.code === 'P2021' || e.code === 'P2022' || e.code === '42P01' || e.code === '42703') {
    return true;
  }
  if (e.code === 'P2010' && (e.meta?.code === '42P01' || e.meta?.code === '42703')) return true;
  return typeof e.message === 'string' && /relation ".*" does not exist/i.test(e.message);
};

// A table found missing (migration still pending) is not queried again on the read paths for a few
// minutes. It is re-checked after that, so applying the migration needs no restart.
const MISSING_RECHECK_MS = 5 * 60_000;
let grantMissingUntil = 0;
const rememberGrantMissing = () => {
  grantMissingUntil = Date.now() + MISSING_RECHECK_MS;
};
const grantKnownMissing = () => Date.now() < grantMissingUntil;
export const resetTrialSchemaCache = () => {
  grantMissingUntil = 0;
};

async function withSavepoint<T>(
  client: DbOrTx,
  name: string,
  fn: () => Promise<T>,
  onMissing?: () => void,
): Promise<T | null> {
  const isTx = typeof (client as { $transaction?: unknown }).$transaction !== 'function';
  const hasRawExec =
    '$executeRawUnsafe' in client &&
    typeof (client as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === 'function';
  const useSavepoint = isTx && hasRawExec;
  if (useSavepoint) {
    await (client as Prisma.TransactionClient).$executeRawUnsafe(`SAVEPOINT ${name}`).catch(() => {});
  }
  try {
    const out = await fn();
    if (useSavepoint) {
      await (client as Prisma.TransactionClient)
        .$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`)
        .catch(() => {});
    }
    return out;
  } catch (err) {
    if (useSavepoint) {
      await (client as Prisma.TransactionClient)
        .$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`)
        .catch(() => {});
    }
    if (isMissingSchema(err)) {
      onMissing?.();
      return null;
    }
    throw err;
  }
}

export function formatTrialSummary(
  row: { granted: number; remaining: number; expiresAt: Date; expiredAt: Date | null } | null,
  now = new Date(),
  bonusRemaining = Number.POSITIVE_INFINITY,
): TrialCreditsSummaryDto | null {
  if (!row || row.granted <= 0 || row.expiredAt !== null || row.expiresAt <= now) return null;
  // Never advertise more trial credits than the bonus balance actually holds.
  const remaining = Math.min(row.remaining, bonusRemaining);
  if (remaining <= 0) return null;
  const daysLeft = Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 86_400_000));
  return { granted: row.granted, remaining, expiresAt: row.expiresAt.toISOString(), daysLeft };
}

/** `bonusRemaining` is the account's current bonus balance: with none, there is nothing to read. */
export async function readActiveTrialSummarySafe(
  client: DbOrTx,
  userId: string,
  bonusRemaining: number,
  now = new Date(),
): Promise<TrialCreditsSummaryDto | null> {
  if (bonusRemaining <= 0 || grantKnownMissing()) return null;
  try {
    const rows = await withSavepoint(
      client,
      'sp_trial_read',
      () =>
        client.$queryRaw<
          Array<{ granted: number; remaining: number; expiresAt: Date; expiredAt: Date | null }>
        >`
          SELECT "granted", "remaining", "expiresAt", "expiredAt"
          FROM "TrialCreditGrant"
          WHERE "userId" = ${userId}::uuid
          LIMIT 1
        `,
      rememberGrantMissing,
    );
    return formatTrialSummary(rows?.[0] ?? null, now, bonusRemaining);
  } catch (error) {
    logger.warn({ err: error, userId }, 'Could not read trial credit summary');
    return null;
  }
}

export async function trialExpiryDueSafe(
  client: DbOrTx,
  userId: string,
  now = new Date(),
): Promise<boolean> {
  if (grantKnownMissing()) return false;
  try {
    const rows = await withSavepoint(
      client,
      'sp_trial_due',
      () =>
        client.$queryRaw<Array<{ userId: string }>>`
          SELECT "userId"
          FROM "TrialCreditGrant"
          WHERE "userId" = ${userId}::uuid
            AND "expiredAt" IS NULL
            AND "expiresAt" <= ${now}
          LIMIT 1
        `,
      rememberGrantMissing,
    );
    return Boolean(rows?.length);
  } catch {
    return false;
  }
}

export async function insertTrialGrantSafe(
  tx: Prisma.TransactionClient,
  userId: string,
  now = new Date(),
): Promise<'GRANTED' | 'SKIPPED' | 'MISSING_TABLE'> {
  const expiresAt = new Date(now.getTime() + TRIAL_CREDITS_DAYS * 86_400_000);
  const inserted = await withSavepoint(tx, 'sp_trial_grant', () =>
    tx.$executeRaw`
      INSERT INTO "TrialCreditGrant" ("userId", "granted", "remaining", "expiresAt", "createdAt", "updatedAt")
      VALUES (${userId}::uuid, ${TRIAL_CREDITS_AMOUNT}, ${TRIAL_CREDITS_AMOUNT}, ${expiresAt}, ${now}, ${now})
      ON CONFLICT ("userId") DO NOTHING
    `,
  );
  if (inserted === null) return 'MISSING_TABLE';
  resetTrialSchemaCache();
  return inserted > 0 ? 'GRANTED' : 'SKIPPED';
}

export async function consumeTrialPortionInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  fromBonus: number,
  now = new Date(),
): Promise<number> {
  if (fromBonus <= 0) return 0;
  const result = await withSavepoint(tx, 'sp_trial_consume', async () => {
    const rows = await tx.$queryRaw<Array<{ remaining: number }>>`
      SELECT "remaining"
      FROM "TrialCreditGrant"
      WHERE "userId" = ${userId}::uuid
        AND "expiredAt" IS NULL
        AND "remaining" > 0
        AND "expiresAt" > ${now}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return 0;
    const used = Math.min(fromBonus, row.remaining);
    if (used <= 0) return 0;
    await tx.$executeRaw`
      UPDATE "TrialCreditGrant"
      SET "remaining" = GREATEST(0, "remaining" - ${used}), "updatedAt" = ${now}
      WHERE "userId" = ${userId}::uuid
        AND "expiredAt" IS NULL
    `;
    return used;
  });
  return result ?? 0;
}

/** Remembers how much of a reservation came from the trial, so a release returns exactly that. */
export async function recordTrialHoldInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  idempotencyKey: string,
  amount: number,
): Promise<void> {
  if (amount <= 0) return;
  await withSavepoint(
    tx,
    'sp_trial_hold',
    () => tx.$executeRaw`
      INSERT INTO "TrialCreditHold" ("userId", "idempotencyKey", "amount")
      VALUES (${userId}::uuid, ${idempotencyKey}, ${amount})
      ON CONFLICT ("userId", "idempotencyKey") DO UPDATE SET "amount" = ${amount}
    `,
  );
}

/** Deletes a reservation's hold and returns its trial amount (0 when there is none). */
export async function takeTrialHoldInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  idempotencyKey: string,
): Promise<number> {
  const rows = await withSavepoint(
    tx,
    'sp_trial_take',
    () => tx.$queryRaw<Array<{ amount: number }>>`
      DELETE FROM "TrialCreditHold"
      WHERE "userId" = ${userId}::uuid AND "idempotencyKey" = ${idempotencyKey}
      RETURNING "amount"
    `,
  );
  return rows?.[0]?.amount ?? 0;
}

/**
 * Gives held trial credits back to a live trial. Returns the part that must NOT be refunded
 * because the trial has expired since the reservation.
 */
export async function returnTrialHoldInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  held: number,
  now = new Date(),
): Promise<number> {
  if (held <= 0) return 0;
  const rows = await withSavepoint(
    tx,
    'sp_trial_restore',
    () => tx.$queryRaw<Array<{ live: boolean }>>`
      UPDATE "TrialCreditGrant"
      SET "remaining" = CASE
            WHEN "expiredAt" IS NULL AND "expiresAt" > ${now}
              THEN LEAST("granted", "remaining" + ${held})
            ELSE "remaining"
          END,
          "updatedAt" = ${now}
      WHERE "userId" = ${userId}::uuid
      RETURNING ("expiredAt" IS NULL AND "expiresAt" > ${now}) AS "live"
    `,
  );
  return rows?.[0] && !rows[0].live ? held : 0;
}

/**
 * Call after anything other than spending lowers the bonus balance (clawback, admin edit), so the
 * trial never claims credits that are later bought or granted again.
 */
export async function clampTrialToBonusInTx(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  if (grantKnownMissing()) return;
  await withSavepoint(
    tx,
    'sp_trial_clamp',
    () => tx.$executeRaw`
      UPDATE "TrialCreditGrant" g
      SET "remaining" = GREATEST(0, u."bonusRemaining")
      FROM "UsageCredit" u
      WHERE g."userId" = ${userId}::uuid
        AND u."userId" = g."userId"
        AND g."expiredAt" IS NULL
        AND g."remaining" > u."bonusRemaining"
    `,
    rememberGrantMissing,
  );
}

/**
 * Removes the unused trial part of an overdue grant. One statement: it locks the account row (a
 * no-op for callers that already hold it), claims the expiry so it can happen only once, and
 * decrements the balance relatively, never below zero.
 */
export async function expireTrialGrantInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  now = new Date(),
): Promise<number> {
  if (grantKnownMissing()) return 0;
  const expired = await withSavepoint(
    tx,
    'sp_trial_expire',
    async () => {
      const rows = await tx.$queryRaw<Array<{ removed: number; balance: number }>>`
        WITH owner AS (
          SELECT u."id"
          FROM "User" u
          JOIN "TrialCreditGrant" g ON g."userId" = u."id"
          WHERE u."id" = ${userId}::uuid AND g."expiredAt" IS NULL AND g."expiresAt" <= ${now}
          FOR UPDATE OF u
        ), claim AS (
          UPDATE "TrialCreditGrant" g
          SET "expiredAt" = ${now}, "updatedAt" = ${now}
          FROM owner
          WHERE g."userId" = owner."id" AND g."expiredAt" IS NULL AND g."expiresAt" <= ${now}
          RETURNING g."userId", g."remaining"
        ), cut AS (
          SELECT c."userId",
                 GREATEST(0, LEAST(c."remaining", u."bonusRemaining", u."aiCreditsRemaining")) AS n
          FROM "UsageCredit" u
          JOIN claim c ON c."userId" = u."userId"
          FOR UPDATE OF u
        )
        UPDATE "UsageCredit" u
        SET "bonusRemaining" = u."bonusRemaining" - cut.n,
            "aiCreditsRemaining" = u."aiCreditsRemaining" - cut.n
        FROM cut
        WHERE u."userId" = cut."userId"
        RETURNING cut.n AS "removed", u."aiCreditsRemaining" AS "balance"
      `;
      const row = rows[0];
      if (!row || row.removed <= 0) return 0;
      await tx.billingEvent.create({
        data: {
          id: randomUUID(),
          userId,
          kind: 'TRIAL_EXPIRED',
          description: 'Unused welcome trial credits expired',
          delta: -row.removed,
          balance: row.balance,
          externalEventId: `trial-expired:${userId}`,
        },
      });
      return row.removed;
    },
    rememberGrantMissing,
  );
  return expired ?? 0;
}
