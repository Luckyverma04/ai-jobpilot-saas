import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { TrialCreditsSummaryDto } from '@jobpilot/shared';
import type { getPrismaClient } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';

export const TRIAL_CREDITS_AMOUNT = 15;
export const TRIAL_CREDITS_DAYS = 7;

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

async function withSavepoint<T>(client: DbOrTx, name: string, fn: () => Promise<T>): Promise<T | null> {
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
    if (isMissingSchema(err)) return null;
    throw err;
  }
}

export function formatTrialSummary(
  row: { granted: number; remaining: number; expiresAt: Date; expiredAt: Date | null } | null,
  now = new Date(),
): TrialCreditsSummaryDto | null {
  if (!row || row.granted <= 0 || row.remaining <= 0 || row.expiredAt !== null || row.expiresAt <= now) {
    return null;
  }
  const daysLeft = Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 86_400_000));
  return {
    granted: row.granted,
    remaining: row.remaining,
    expiresAt: row.expiresAt.toISOString(),
    daysLeft,
  };
}

export async function readActiveTrialSummarySafe(
  client: DbOrTx,
  userId: string,
  now = new Date(),
): Promise<TrialCreditsSummaryDto | null> {
  try {
    const rows = await withSavepoint(client, 'sp_trial_read', () =>
      client.$queryRaw<
        Array<{ granted: number; remaining: number; expiresAt: Date; expiredAt: Date | null }>
      >`
        SELECT "granted", "remaining", "expiresAt", "expiredAt"
        FROM "TrialCreditGrant"
        WHERE "userId" = ${userId}::uuid
        LIMIT 1
      `,
    );
    return formatTrialSummary(rows?.[0] ?? null, now);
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
  try {
    const rows = await withSavepoint(client, 'sp_trial_due', () =>
      client.$queryRaw<Array<{ userId: string }>>`
        SELECT "userId"
        FROM "TrialCreditGrant"
        WHERE "userId" = ${userId}::uuid
          AND "expiredAt" IS NULL
          AND "expiresAt" <= ${now}
        LIMIT 1
      `,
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

export async function restoreTrialPortionInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  bonusRefunded: number,
  now = new Date(),
): Promise<number> {
  if (bonusRefunded <= 0) return 0;
  const result = await withSavepoint(tx, 'sp_trial_restore', async () => {
    const rows = await tx.$queryRaw<Array<{ granted: number; remaining: number }>>`
      SELECT "granted", "remaining"
      FROM "TrialCreditGrant"
      WHERE "userId" = ${userId}::uuid
        AND "expiredAt" IS NULL
        AND "expiresAt" > ${now}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row || row.remaining >= row.granted) return 0;
    const restored = Math.min(bonusRefunded, row.granted - row.remaining);
    if (restored <= 0) return 0;
    await tx.$executeRaw`
      UPDATE "TrialCreditGrant"
      SET "remaining" = LEAST("granted", "remaining" + ${restored}), "updatedAt" = ${now}
      WHERE "userId" = ${userId}::uuid
        AND "expiredAt" IS NULL
    `;
    return restored;
  });
  return result ?? 0;
}

export async function expireTrialGrantInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  now = new Date(),
): Promise<number> {
  const expired = await withSavepoint(tx, 'sp_trial_expire', async () => {
    const rows = await tx.$queryRaw<Array<{ granted: number; remaining: number; expiresAt: Date }>>`
      SELECT "granted", "remaining", "expiresAt"
      FROM "TrialCreditGrant"
      WHERE "userId" = ${userId}::uuid
        AND "expiredAt" IS NULL
        AND "expiresAt" <= ${now}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return 0;

    const usage = await tx.usageCredit.findUnique({ where: { userId } });
    const toExpire = usage
      ? Math.max(0, Math.min(row.remaining, usage.bonusRemaining, usage.aiCreditsRemaining))
      : 0;

    await tx.$executeRaw`
      UPDATE "TrialCreditGrant"
      SET "remaining" = 0, "expiredAt" = ${now}, "updatedAt" = ${now}
      WHERE "userId" = ${userId}::uuid
        AND "expiredAt" IS NULL
    `;

    if (usage && toExpire > 0) {
      const updated = await tx.usageCredit.update({
        where: { userId },
        data: {
          bonusRemaining: Math.max(0, usage.bonusRemaining - toExpire),
          aiCreditsRemaining: Math.max(0, usage.aiCreditsRemaining - toExpire),
        },
      });
      const externalEventId = `trial-expired:${userId}`;
      const seen = await tx.billingEvent.findUnique({
        where: { externalEventId },
        select: { id: true },
      });
      if (!seen) {
        await tx.billingEvent.create({
          data: {
            id: randomUUID(),
            userId,
            kind: 'TRIAL_EXPIRED',
            description: 'Unused welcome trial credits expired',
            delta: -toExpire,
            balance: updated.aiCreditsRemaining,
            externalEventId,
          },
        });
      }
    }
    return toExpire;
  });
  return expired ?? 0;
}
