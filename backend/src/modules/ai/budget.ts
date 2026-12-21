import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { randomUUID } from 'node:crypto';
import type { AiVendor } from '@jobpilot/shared';
import { getPrismaClient } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { withConnection } from '../../queues/redis.js';
import { VENDOR_SPECS, estimateCostUsd } from './catalog.js';

export type BudgetPool = 'FREE' | 'PREMIUM';

export interface ReservationResult {
  holdId?: string;
  allowed: boolean;
  reason?: 'DAILY_BUDGET_EXHAUSTED' | 'POOL_BUDGET_EXHAUSTED' | 'MONTHLY_SPEND_EXHAUSTED';
  dateKey: string;
  monthKey: string;
  reservedAll: number;
  dailyBudget: number;
}

export function getDateKeyForVendor(vendor: AiVendor, now = new Date()): string {
  const tz = VENDOR_SPECS[vendor].quotaTimezone;
  if (tz === 'UTC') return now.toISOString().slice(0, 10);
  // Format YYYY-MM-DD in provider's documented quota timezone (e.g., America/Los_Angeles for Gemini)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? now.toISOString().slice(0, 4);
  const m = parts.find((p) => p.type === 'month')?.value ?? now.toISOString().slice(5, 7);
  const d = parts.find((p) => p.type === 'day')?.value ?? now.toISOString().slice(8, 10);
  return `${y}-${m}-${d}`;
}

export function getMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

// In-memory fallback ledger used ONLY when PostgreSQL is unconfigured (e.g. standalone unit tests without DB).
const memoryUsage = new Map<
  string,
  {
    reservedCount: number;
    requestCount: number;
    successCount: number;
    failureCount: number;
    inputTokens: number;
    outputTokens: number;
    totalLatencyMs: number;
    estimatedCostUsd: number;
    alert50Sent: boolean;
    alert80Sent: boolean;
    alert90Sent: boolean;
    alert100Sent: boolean;
  }
>();

function memKey(vendor: string, dateKey: string, pool: string) {
  return `${vendor}:${dateKey}:${pool}`;
}

export function resetMemoryAiUsageForTests() {
  memoryUsage.clear();
}

const AI_CONFIG_VERSION_REDIS_KEY = 'jobpilot:ai:config_version';

export async function publishConfigVersionBump(version: number): Promise<void> {
  if (!env.REDIS_URL && !process.env.REDIS_HOST) return;
  await withConnection(async (redis) => {
    await redis.set(AI_CONFIG_VERSION_REDIS_KEY, String(version));
  }).catch(() => {
    // PostgreSQL remains authoritative when Redis is unavailable.
  });
}

export async function readRedisConfigVersion(): Promise<number | null> {
  try {
    if (!env.REDIS_URL && !process.env.REDIS_HOST) return null;
    const raw = await withConnection((redis) => redis.get(AI_CONFIG_VERSION_REDIS_KEY));
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export async function reserveProviderBudget(
  params: {
    vendor: AiVendor;
    pool: BudgetPool;
    dailyBudget: number;
    poolBudget: number | null;
    monthlySpendLimitUsd: number;
    estimatedMaxUsd?: number;
    now?: Date;
  },
  transaction?: Prisma.TransactionClient,
): Promise<ReservationResult> {
  const { vendor, pool, dailyBudget, poolBudget, monthlySpendLimitUsd } = params;
  const now = params.now ?? new Date();
  const amountUsd = params.estimatedMaxUsd ?? 0;
  if (!Number.isFinite(amountUsd) || amountUsd < 0) throw Error('Invalid cost estimate');
  const dateKey = getDateKeyForVendor(vendor, now);
  const monthKey = dateKey.slice(0, 7);

  if (dailyBudget <= 0 || (poolBudget !== null && poolBudget <= 0)) {
    return {
      allowed: false,
      reason:
        poolBudget !== null && poolBudget <= 0 ? 'POOL_BUDGET_EXHAUSTED' : 'DAILY_BUDGET_EXHAUSTED',
      dateKey,
      monthKey,
      reservedAll: 0,
      dailyBudget,
    };
  }

  const prisma = getPrismaClient();
  if (!prisma && (env.NODE_ENV === 'production' || (env.NODE_ENV !== 'test' && amountUsd > 0)))
    throw new Error('AI budget database unavailable');
  if (!prisma) {
    // Memory-only fallback when no DB client is attached (unit tests without DB)
    const allKey = memKey(vendor, dateKey, 'ALL');
    const allRow = memoryUsage.get(allKey) ?? {
      reservedCount: 0,
      requestCount: 0,
      successCount: 0,
      failureCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalLatencyMs: 0,
      estimatedCostUsd: 0,
      alert50Sent: false,
      alert80Sent: false,
      alert90Sent: false,
      alert100Sent: false,
    };
    if (monthlySpendLimitUsd > 0 && allRow.estimatedCostUsd >= monthlySpendLimitUsd) {
      return {
        allowed: false,
        reason: 'MONTHLY_SPEND_EXHAUSTED',
        dateKey,
        monthKey,
        reservedAll: allRow.reservedCount,
        dailyBudget,
      };
    }
    if (allRow.reservedCount >= dailyBudget) {
      return {
        allowed: false,
        reason: 'DAILY_BUDGET_EXHAUSTED',
        dateKey,
        monthKey,
        reservedAll: allRow.reservedCount,
        dailyBudget,
      };
    }
    if (poolBudget !== null) {
      const pKey = memKey(vendor, dateKey, pool);
      const pRow = memoryUsage.get(pKey) ?? {
        reservedCount: 0,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalLatencyMs: 0,
        estimatedCostUsd: 0,
        alert50Sent: false,
        alert80Sent: false,
        alert90Sent: false,
        alert100Sent: false,
      };
      if (pRow.reservedCount >= poolBudget) {
        return {
          allowed: false,
          reason: 'POOL_BUDGET_EXHAUSTED',
          dateKey,
          monthKey,
          reservedAll: allRow.reservedCount,
          dailyBudget,
        };
      }
      pRow.reservedCount += 1;
      memoryUsage.set(pKey, pRow);
    }
    allRow.reservedCount += 1;
    memoryUsage.set(allKey, allRow);
    return {
      allowed: true,
      dateKey,
      monthKey,
      reservedAll: allRow.reservedCount,
      dailyBudget,
    };
  }

  // PostgreSQL atomic transaction ensures strict concurrency safety across all replicas, even when Redis is offline.
  const reserve = async (tx: Prisma.TransactionClient) => {
    if (monthlySpendLimitUsd > 0) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${vendor + monthKey}))::text`;
      const pending = await tx.aiCostHold.aggregate({
        where: { vendor, monthKey },
        _sum: { amountUsd: true },
      });
      const agg = await tx.aiProviderUsage.aggregate({
        where: { vendor, monthKey, pool: 'ALL' },
        _sum: { estimatedCostUsd: true },
      });
      const spent = (agg._sum.estimatedCostUsd ?? 0) + (pending._sum.amountUsd ?? 0);
      if (spent >= monthlySpendLimitUsd || spent + amountUsd > monthlySpendLimitUsd) {
        return {
          allowed: false as const,
          reason: 'MONTHLY_SPEND_EXHAUSTED' as const,
          reservedAll: 0,
        };
      }
    }

    await tx.aiProviderUsage.upsert({
      where: { vendor_dateKey_pool: { vendor, dateKey, pool: 'ALL' } },
      create: { id: randomUUID(), vendor, dateKey, monthKey, pool: 'ALL' },
      update: { monthKey },
    });

    const updatedAll = await tx.$queryRaw<{ reservedCount: number }[]>`
        UPDATE "AiProviderUsage"
        SET "reservedCount" = "reservedCount" + 1, "updatedAt" = NOW()
        WHERE "vendor" = ${vendor} AND "dateKey" = ${dateKey} AND "pool" = 'ALL' AND "reservedCount" < ${dailyBudget}
        RETURNING "reservedCount"
      `;

    if (!updatedAll.length) {
      return {
        allowed: false as const,
        reason: 'DAILY_BUDGET_EXHAUSTED' as const,
        reservedAll: dailyBudget,
      };
    }

    if (poolBudget !== null) {
      await tx.aiProviderUsage.upsert({
        where: { vendor_dateKey_pool: { vendor, dateKey, pool } },
        create: { id: randomUUID(), vendor, dateKey, monthKey, pool },
        update: { monthKey },
      });
      const updatedPool = await tx.$queryRaw<{ reservedCount: number }[]>`
          UPDATE "AiProviderUsage"
          SET "reservedCount" = "reservedCount" + 1, "updatedAt" = NOW()
          WHERE "vendor" = ${vendor} AND "dateKey" = ${dateKey} AND "pool" = ${pool} AND "reservedCount" < ${poolBudget}
          RETURNING "reservedCount"
        `;
      if (!updatedPool.length) {
        // Roll back ALL reservation inside same transaction so global count isn't leaked on pool rejection.
        await tx.$executeRaw`
            UPDATE "AiProviderUsage"
            SET "reservedCount" = GREATEST(0, "reservedCount" - 1), "updatedAt" = NOW()
            WHERE "vendor" = ${vendor} AND "dateKey" = ${dateKey} AND "pool" = 'ALL'
          `;
        return {
          allowed: false as const,
          reason: 'POOL_BUDGET_EXHAUSTED' as const,
          reservedAll: updatedAll[0]!.reservedCount - 1,
        };
      }
    }

    const holdId =
      amountUsd > 0
        ? (await tx.aiCostHold.create({ data: { id: randomUUID(), vendor, monthKey, amountUsd } }))
            .id
        : undefined;
    return { holdId, allowed: true as const, reservedAll: updatedAll[0]!.reservedCount };
  };
  const outcome = transaction
    ? await reserve(transaction)
    : await prisma.$transaction(reserve, { timeout: 10000 });

  if (outcome.allowed) {
    void checkAndEmitBudgetThresholds(vendor, dateKey, outcome.reservedAll, dailyBudget).catch(
      () => {},
    );
  }

  return {
    ...outcome,
    dateKey,
    monthKey,
    dailyBudget,
  };
}

async function checkAndEmitBudgetThresholds(
  vendor: AiVendor,
  dateKey: string,
  reservedAll: number,
  dailyBudget: number,
) {
  const prisma = getPrismaClient();
  if (!prisma || dailyBudget <= 0) return;
  const pct = (reservedAll / dailyBudget) * 100;
  const row = await prisma.aiProviderUsage.findUnique({
    where: { vendor_dateKey_pool: { vendor, dateKey, pool: 'ALL' } },
  });
  if (!row) return;
  const updates: Record<string, boolean> = {};
  const crossed: number[] = [];
  if (pct >= 50 && !row.alert50Sent) {
    updates.alert50Sent = true;
    crossed.push(50);
  }
  if (pct >= 80 && !row.alert80Sent) {
    updates.alert80Sent = true;
    crossed.push(80);
  }
  if (pct >= 90 && !row.alert90Sent) {
    updates.alert90Sent = true;
    crossed.push(90);
  }
  if (pct >= 100 && !row.alert100Sent) {
    updates.alert100Sent = true;
    crossed.push(100);
  }
  if (!crossed.length) return;
  const highest = Math.max(...crossed);
  const claim = await prisma.aiProviderUsage.updateMany({
    where: { id: row.id, ['alert' + highest + 'Sent']: false },
    data: updates,
  });
  if (!claim.count) return;
  logger.warn(
    { vendor, dateKey, reservedAll, dailyBudget, thresholdPct: highest },
    'AI provider daily budget threshold reached',
  );
  if (highest >= 80) {
    const admins = await prisma.user.findMany({
      where: {
        deletedAt: null,
        emailVerified: true,
        role: 'ADMIN',
      },
      select: { id: true },
    });
    if (admins.length) {
      await prisma.notification.createMany({
        data: admins.map((a) => ({
          userId: a.id,
          title:
            highest >= 100
              ? `AI budget exhausted: ${VENDOR_SPECS[vendor].name}`
              : `AI budget alert (${highest}%): ${VENDOR_SPECS[vendor].name}`,
          body: `${VENDOR_SPECS[vendor].name} reached ${reservedAll}/${dailyBudget} daily application requests (${dateKey}).`,
        })),
      });
    }
  }
}

export async function recordProviderAttempt(params: {
  holdId?: string;
  userId?: string;
  operation: string;
  vendor: AiVendor;
  model: string;
  pool: BudgetPool;
  dateKey: string;
  monthKey: string;
  success: boolean;
  errorKind?: string;
  httpStatus?: number;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  fallbackUsed?: boolean;
}) {
  let cost = estimateCostUsd(params.vendor, params.inputTokens, params.outputTokens);
  const prisma = getPrismaClient();
  if (!prisma) {
    for (const p of ['ALL', params.pool]) {
      const k = memKey(params.vendor, params.dateKey, p);
      const row = memoryUsage.get(k);
      if (row) {
        row.requestCount += 1;
        if (params.success) row.successCount += 1;
        else row.failureCount += 1;
        row.inputTokens += params.inputTokens ?? 0;
        row.outputTokens += params.outputTokens ?? 0;
        row.totalLatencyMs += params.latencyMs;
        row.estimatedCostUsd += cost;
      }
    }
    return;
  }

  await prisma.$transaction(async (tx) => {
    if (params.holdId) {
      const { vendor, monthKey } = params;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${vendor + monthKey}))::text`;
      const where = { id: params.holdId, vendor, monthKey, state: 'RESERVED' };
      const measured =
        Number.isSafeInteger(params.inputTokens) &&
        Number.isSafeInteger(params.outputTokens) &&
        params.inputTokens! > 0 &&
        params.outputTokens! >= 0;
      const rejected =
        !params.success && [400, 401, 403, 404, 429].includes(params.httpStatus ?? 0);
      if (!measured) cost = 0;
      const change =
        measured || rejected
          ? await tx.aiCostHold.deleteMany({ where })
          : await tx.aiCostHold.updateMany({ where, data: { state: 'UNCERTAIN' } });
      if (!change.count) return;
    }
    for (const p of ['ALL', params.pool]) {
      await tx.aiProviderUsage.upsert({
        where: { vendor_dateKey_pool: { vendor: params.vendor, dateKey: params.dateKey, pool: p } },
        create: {
          id: randomUUID(),
          vendor: params.vendor,
          dateKey: params.dateKey,
          monthKey: params.monthKey,
          pool: p,
          requestCount: 1,
          successCount: params.success ? 1 : 0,
          failureCount: params.success ? 0 : 1,
          inputTokens: params.inputTokens ?? 0,
          outputTokens: params.outputTokens ?? 0,
          totalLatencyMs: params.latencyMs,
          estimatedCostUsd: cost,
        },
        update: {
          requestCount: { increment: 1 },
          ...(params.success
            ? { successCount: { increment: 1 } }
            : { failureCount: { increment: 1 } }),
          inputTokens: { increment: params.inputTokens ?? 0 },
          outputTokens: { increment: params.outputTokens ?? 0 },
          totalLatencyMs: { increment: params.latencyMs },
          estimatedCostUsd: { increment: cost },
        },
      });
    }

    await tx.aiRequestLog.create({
      data: {
        id: randomUUID(),
        userId: params.userId ?? null,
        operation: params.operation,
        vendor: params.vendor,
        model: params.model,
        pool: params.pool,
        success: params.success,
        errorKind: params.errorKind ?? null,
        httpStatus: params.httpStatus ?? null,
        latencyMs: Math.max(0, Math.round(params.latencyMs)),
        inputTokens: params.inputTokens ?? null,
        outputTokens: params.outputTokens ?? null,
        estimatedCostUsd: cost,
        fallbackUsed: params.fallbackUsed ?? false,
      },
    });
  });
}

export function getMemoryUsageSnapshot(vendor: AiVendor, dateKey: string, pool = 'ALL') {
  return memoryUsage.get(memKey(vendor, dateKey, pool)) ?? null;
}

export async function reserveExternalApiQuota(params: {
  sourceKey: string;
  units?: number;
  dailyLimit: number;
  monthlyLimit?: number | null;
  now?: Date;
}): Promise<{
  allowed: boolean;
  reason?: 'DAILY_LIMIT' | 'MONTHLY_LIMIT';
  dailyUsed: number;
  monthlyUsed: number;
}> {
  const units = Math.max(1, Math.floor(params.units ?? 1));
  const now = params.now ?? new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const monthKey = getMonthKey(now);
  const vendor = `job_api:${params.sourceKey}`;
  const pool = 'JOB_API';

  if (params.dailyLimit <= 0) {
    return { allowed: false, reason: 'DAILY_LIMIT', dailyUsed: 0, monthlyUsed: 0 };
  }
  if (params.monthlyLimit != null && params.monthlyLimit <= 0) {
    return { allowed: false, reason: 'MONTHLY_LIMIT', dailyUsed: 0, monthlyUsed: 0 };
  }

  const prisma = getPrismaClient();
  if (!prisma && env.NODE_ENV === 'production')
    throw new Error('Discovery quota database unavailable');
  if (!prisma) {
    const key = memKey(vendor, dateKey, pool);
    const row = memoryUsage.get(key) ?? {
      reservedCount: 0,
      requestCount: 0,
      successCount: 0,
      failureCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalLatencyMs: 0,
      estimatedCostUsd: 0,
      alert50Sent: false,
      alert80Sent: false,
      alert90Sent: false,
      alert100Sent: false,
    };
    let monthlyUsed = 0;
    for (const [k, v] of memoryUsage.entries()) {
      if (k.startsWith(`${vendor}:${monthKey}`)) monthlyUsed += v.reservedCount;
    }
    if (params.monthlyLimit != null && monthlyUsed + units > params.monthlyLimit) {
      return { allowed: false, reason: 'MONTHLY_LIMIT', dailyUsed: row.reservedCount, monthlyUsed };
    }
    if (row.reservedCount + units > params.dailyLimit) {
      return { allowed: false, reason: 'DAILY_LIMIT', dailyUsed: row.reservedCount, monthlyUsed };
    }
    row.reservedCount += units;
    row.requestCount += units;
    memoryUsage.set(key, row);
    return {
      allowed: true,
      dailyUsed: row.reservedCount,
      monthlyUsed: monthlyUsed + units,
    };
  }

  return prisma.$transaction(async (tx) => {
    // Serialize monthly checks across dates and replicas.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${vendor}))::text`;
    await tx.aiProviderUsage.upsert({
      where: { vendor_dateKey_pool: { vendor, dateKey, pool } },
      create: { id: randomUUID(), vendor, dateKey, monthKey, pool },
      update: { monthKey },
    });

    const agg = await tx.aiProviderUsage.aggregate({
      where: { vendor, monthKey, pool },
      _sum: { reservedCount: true },
    });
    const monthlyUsed = agg._sum.reservedCount ?? 0;
    if (params.monthlyLimit != null && monthlyUsed + units > params.monthlyLimit) {
      return { allowed: false, reason: 'MONTHLY_LIMIT' as const, dailyUsed: 0, monthlyUsed };
    }

    const updated = await tx.$queryRaw<{ reservedCount: number }[]>`
      UPDATE "AiProviderUsage"
      SET "reservedCount" = "reservedCount" + ${units},
          "requestCount" = "requestCount" + ${units},
          "updatedAt" = NOW()
      WHERE "vendor" = ${vendor} AND "dateKey" = ${dateKey} AND "pool" = ${pool}
        AND ("reservedCount" + ${units}) <= ${params.dailyLimit}
      RETURNING "reservedCount"
    `;

    if (!updated.length) {
      const current = await tx.aiProviderUsage.findUnique({
        where: { vendor_dateKey_pool: { vendor, dateKey, pool } },
        select: { reservedCount: true },
      });
      return {
        allowed: false,
        reason: 'DAILY_LIMIT' as const,
        dailyUsed: current?.reservedCount ?? params.dailyLimit,
        monthlyUsed,
      };
    }

    return {
      allowed: true,
      dailyUsed: updated[0]!.reservedCount,
      monthlyUsed: monthlyUsed + units,
    };
  });
}

// Only call when no request has been dispatched. A failed HTTP call may still consume quota.
export async function releaseUnusedReservation(
  vendor: AiVendor,
  reservation: ReservationResult,
  pool: BudgetPool | null,
  key?: { id: string; fingerprint: string; dateKey: string; requestsToday: number },
) {
  if (!reservation.allowed) return;
  const pools = pool ? ['ALL', pool] : ['ALL'];
  const db = getPrismaClient();
  if (!db) {
    for (const p of pools) {
      const row = memoryUsage.get(memKey(vendor, reservation.dateKey, p));
      if (row?.reservedCount) row.reservedCount--;
    }
    return;
  }
  await db
    .$transaction(async (tx) => {
      if (
        reservation.holdId &&
        !(
          await tx.aiCostHold.deleteMany({
            where: { id: reservation.holdId, vendor, state: 'RESERVED' },
          })
        ).count
      )
        return;
      // Match the lock order used during reservation and never debit a rotated credential.
      if (key)
        await tx.geminiApiKey.updateMany({
          where: {
            id: key.id,
            keyFingerprint: key.fingerprint,
            dateKey: key.dateKey,
            requestsToday: { gte: key.requestsToday },
          },
          data: { requestsToday: { decrement: 1 } },
        });
      for (const p of pools)
        await tx.aiProviderUsage.updateMany({
          where: { vendor, dateKey: reservation.dateKey, pool: p, reservedCount: { gt: 0 } },
          data: { reservedCount: { decrement: 1 } },
        });
    })
    .catch(() => logger.warn('Could not release unused AI reservation'));
}
