import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { actor, db, lock, requireAdmin, requireVerified } from '../auth/session.js';
import { getUserEntitlementsAndPool } from '../billing/entitlements.js';
import { entitlementsOf, freshSnapshot } from '../billing/snapshot.js';
import { reserveCredits, settleCredits, releaseCredits } from '../billing/ledger.js';
import { PRIVACY_FALLBACK_MESSAGE, type AiPrivacyReason } from '@jobpilot/shared';
import { aiRoute, privacyReasonOf, type AiDataClass } from '../ai/privacy.js';
import { AppError } from '../../utils/AppError.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
const n = z.number().int().min(0).max(10000);
const tier = z.strictObject({
  questions: n,
  mocks: n,
  weeklyAiMocks: n,
  batches: n,
  evaluations: n,
  documents: n,
  history: n.min(1),
});
const schema = z.strictObject({
  enabled: z.boolean(),
  ai: z.boolean(),
  voice: z.boolean(),
  rag: z.boolean(),
  coding: z.boolean(),
  bank: z.boolean(),
  prompts: z.string().trim().max(6000).default(''),
  dailyAI: n,
  minutes: n.min(5).max(120),
  length: n.min(200).max(12000),
  perMock: n.min(1).max(20),
  FREE: tier,
  PRO: tier,
  SCALE: tier,
});
const defaults = () => ({
  enabled: true,
  ai: true,
  voice: true,
  rag: true,
  coding: true,
  bank: true,
  prompts: '',
  dailyAI: 20,
  minutes: env.INTERVIEW_MAX_SESSION_MINUTES,
  length: env.INTERVIEW_MAX_ANSWER_LENGTH,
  perMock: env.INTERVIEW_MAX_QUESTIONS,
  FREE: {
    questions: 10,
    mocks: 1,
    weeklyAiMocks: 1,
    batches: env.INTERVIEW_FREE_AI_BATCHES_PER_DAY,
    evaluations: env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY,
    documents: 5,
    history: 10,
  },
  PRO: {
    questions: 60,
    mocks: 5,
    weeklyAiMocks: 7,
    batches: 5,
    evaluations: 15,
    documents: 30,
    history: 100,
  },
  SCALE: {
    questions: 200,
    mocks: 20,
    weeklyAiMocks: 30,
    batches: 15,
    evaluations: 40,
    documents: 100,
    history: 500,
  },
});
const action = 'INTERVIEW_POLICY';
const storage = new AsyncLocalStorage<ReturnType<typeof defaults>>();
export const settings = () => storage.getStore() ?? defaults();
export const loadPolicy = asyncHandler(async (_req, _res, next) => {
  const latest = await db().adminAuditEvent.findFirst({
    where: { action },
    orderBy: { createdAt: 'desc' },
    select: { metadata: true },
  });
  const parsed = latest ? schema.safeParse(latest.metadata) : null;
  storage.run(parsed?.success ? parsed.data : defaults(), next);
});
export function effective() {
  const s = settings();
  return {
    ENABLE_INTERVIEW_PREP: env.ENABLE_INTERVIEW_PREP && s.enabled,
    ENABLE_INTERVIEW_AI: env.ENABLE_INTERVIEW_AI && s.ai,
    ENABLE_INTERVIEW_RAG: env.ENABLE_INTERVIEW_RAG && s.rag,
    ENABLE_INTERVIEW_VOICE: env.ENABLE_INTERVIEW_VOICE && s.voice,
    ENABLE_INTERVIEW_CODING: env.ENABLE_INTERVIEW_CODING && s.coding,
    INTERVIEW_MAX_SESSION_MINUTES: Math.min(s.minutes, env.INTERVIEW_MAX_SESSION_MINUTES),
    INTERVIEW_MAX_ANSWER_LENGTH: Math.min(s.length, env.INTERVIEW_MAX_ANSWER_LENGTH),
    INTERVIEW_MAX_QUESTIONS: Math.min(s.perMock, env.INTERVIEW_MAX_QUESTIONS),
  };
}
export async function allowance(userId: string) {
  const snapshot = await freshSnapshot(userId);
  const a = snapshot
    ? entitlementsOf(snapshot)
    : await db().$transaction((tx) => getUserEntitlementsAndPool(tx, userId));
  const name =
    a.pool === 'PREMIUM' &&
    a.currentPeriodEnd > new Date() &&
    (a.planCode === 'SCALE' || a.planCode === 'PRO')
      ? a.planCode
      : 'FREE';
  return {
    name,
    limits: settings()[name],
    pool: name === 'FREE' ? ('FREE' as const) : ('PREMIUM' as const),
  };
}
export const exhausted = (key: string) =>
  new AppError(429, 'INTERVIEW_LIMIT', key + ' limit reached. Review your plan in Billing.');
export const today = () => new Date(new Date().toISOString().slice(0, 10));
export async function usage(userId: string) {
  const start = today(),
    week = new Date(start);
  week.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const [plan, questions, storedMocks, storedWeekly, documents, units, counter] = await Promise.all(
    [
      allowance(userId),
      db().interviewQuestion.count({
        where: {
          userId,
          createdAt: { gte: start },
          questionSet: { generationMode: 'DETERMINISTIC' },
        },
      }),
      db().interviewSession.count({
        where: {
          userId,
          createdAt: { gte: start },
          questionSet: { generationMode: 'DETERMINISTIC' },
        },
      }),
      db().interviewSession.count({
        where: { userId, createdAt: { gte: week }, questionSet: { generationMode: 'AI_BATCHED' } },
      }),
      db().knowledgeDocument.count({ where: { userId } }),
      db().aiProviderUsage.findMany({
        where: {
          dateKey: start.toISOString().slice(0, 10),
          pool: 'JOB_API',
          vendor: {
            in: ['job_api:interview_ai_batch:' + userId, 'job_api:interview_ai_eval:' + userId],
          },
        },
      }),
      db().interviewOperation.findUnique({ where: { userId } }),
    ],
  );
  const day = start.toISOString(),
    weekKey = week.toISOString();
  const mocks = Math.max(storedMocks, counter?.day === day ? counter.dailyMocks : 0),
    weeklyAiMocks = Math.max(storedWeekly, counter?.week === weekKey ? counter.weeklyMocks : 0);
  return {
    ...plan,
    day,
    weekKey,
    used: {
      questions,
      mocks,
      weeklyAiMocks,
      documents,
      batches: units.find((x) => x.vendor.includes('_batch:'))?.reservedCount ?? 0,
      evaluations: units.find((x) => x.vendor.includes('_eval:'))?.reservedCount ?? 0,
    },
  };
}
export async function reserve(userId: string, kind: 'batch' | 'eval', dailyLimit: number) {
  const dateKey = today().toISOString().slice(0, 10),
    pool = 'JOB_API';
  const vendors = ['job_api:interview_global', 'job_api:interview_ai_' + kind + ':' + userId];
  const limits = [settings().dailyAI, dailyLimit];
  const taken = await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('job_api:interview_global'))::text`;
    const rows = await tx.aiProviderUsage.findMany({
      where: { vendor: { in: vendors }, dateKey, pool },
    });
    if (
      vendors.some((v, i) => (rows.find((r) => r.vendor === v)?.reservedCount ?? 0) >= limits[i]!)
    )
      return false;
    for (const vendor of vendors)
      await tx.aiProviderUsage.upsert({
        where: { vendor_dateKey_pool: { vendor, dateKey, pool } },
        create: { vendor, dateKey, monthKey: dateKey.slice(0, 7), pool, reservedCount: 1 },
        update: { reservedCount: { increment: 1 } },
      });
    return true;
  });
  if (!taken) return null;
  let released: Promise<void> | undefined;
  return () =>
    (released ??= db()
      .aiProviderUsage.updateMany({
        where: { vendor: { in: vendors }, dateKey, pool, reservedCount: { gt: 0 } },
        data: { reservedCount: { decrement: 1 } },
      })
      .then(() => {}));
}

export type InterviewCreditReservation = {
  allowed: boolean;
  fallbackReason: string | null;
  privacyReason?: AiPrivacyReason;
  quotaPool: 'FREE' | 'PREMIUM';
  dailyLimit: number;
  settle: (meta?: { vendor?: string | null; model?: string | null }) => Promise<number>;
  release: () => Promise<void>;
};

export async function reserveInterviewAi(params: {
  userId: string;
  useAi: boolean;
  quotaKind: 'batch' | 'eval';
  cost: number;
  idempotencyKey: string;
  operation: string;
  description: string;
  disabledMessage: string;
  insufficientMessage: string;
  dailyLimitReachedMessage: (dailyLimit: number) => string;
  /** Class of the payload this reservation pays for. */
  dataClass: AiDataClass;
}): Promise<InterviewCreditReservation> {
  const { pool, limits } = await allowance(params.userId);
  const dailyLimit = params.quotaKind === 'eval' ? limits.evaluations : limits.batches;
  const noopSettle = async () => 0;
  const noopRelease = async () => {};

  if (!params.useAi) {
    return {
      allowed: false,
      fallbackReason: null,
      quotaPool: pool,
      dailyLimit,
      settle: noopSettle,
      release: noopRelease,
    };
  }

  if (!effective().ENABLE_INTERVIEW_AI) {
    return {
      allowed: false,
      fallbackReason: params.disabledMessage,
      quotaPool: pool,
      dailyLimit,
      settle: noopSettle,
      release: noopRelease,
    };
  }

  // Decided before any quota or credit is reserved.
  const privacyReason = privacyReasonOf(await aiRoute(params.userId, params.dataClass));
  if (privacyReason) {
    return {
      allowed: false,
      fallbackReason: PRIVACY_FALLBACK_MESSAGE,
      privacyReason,
      quotaPool: pool,
      dailyLimit,
      settle: noopSettle,
      release: noopRelease,
    };
  }

  const releaseQuota = await reserve(params.userId, params.quotaKind, dailyLimit);
  if (!releaseQuota) {
    const dateKey = today().toISOString().slice(0, 10);
    const vendorKey = `job_api:interview_ai_${params.quotaKind}:${params.userId}`;
    const todayUsage = await db().aiProviderUsage.findUnique({
      where: { vendor_dateKey_pool: { vendor: vendorKey, dateKey, pool: 'JOB_API' } },
      select: { reservedCount: true },
    });
    const fallbackReason =
      (todayUsage?.reservedCount ?? 0) >= dailyLimit
        ? params.dailyLimitReachedMessage(dailyLimit)
        : 'AI budget reached. Using limited deterministic practice.';
    return {
      allowed: false,
      fallbackReason,
      quotaPool: pool,
      dailyLimit,
      settle: noopSettle,
      release: noopRelease,
    };
  }

  let creditRes: { reserved: boolean; existing?: boolean };
  try {
    creditRes = await reserveCredits(params.userId, params.cost, {
      idempotencyKey: params.idempotencyKey,
      operation: params.operation,
      description: params.description,
    });
  } catch (err) {
    await releaseQuota().catch(() => {});
    throw err;
  }

  if (!creditRes.reserved || creditRes.existing) {
    await releaseQuota().catch(() => {});
    return {
      allowed: false,
      fallbackReason: creditRes.existing
        ? 'An AI operation with this key is already in progress; used deterministic fallback.'
        : params.insufficientMessage,
      quotaPool: pool,
      dailyLimit,
      settle: noopSettle,
      release: noopRelease,
    };
  }

  let finalized = false;
  return {
    allowed: true,
    fallbackReason: null,
    quotaPool: pool,
    dailyLimit,
    settle: async (meta = {}) => {
      if (finalized) return 0;
      finalized = true;
      const settled = await settleCredits(params.userId, params.idempotencyKey, meta);
      return settled ? params.cost : 0;
    },
    release: async () => {
      if (finalized) return;
      finalized = true;
      await Promise.allSettled([
        releaseCredits(params.userId, params.idempotencyKey),
        releaseQuota(),
      ]);
    },
  };
}
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export async function retryWrite<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (
        i >= 2 ||
        !(e instanceof Error && 'code' in e && ['P2034', 'P2024'].includes(String(e.code)))
      )
        throw e;
      await new Promise((r) => setTimeout(r, 40 * 2 ** i + Math.random() * 25));
    }
  }
}
// Serialize costly requests across replicas without keeping a connection during provider calls.
const activeLease = new AsyncLocalStorage<string>();
export async function fence(tx: Prisma.TransactionClient, userId: string) {
  const token = activeLease.getStore();
  if (
    token &&
    !(await tx.interviewOperation.findFirst({
      where: { userId, token, expires: { gt: new Date() } },
      select: { token: true },
    }))
  )
    throw new AppError(409, 'LEASE_EXPIRED', 'Request timed out. Retry with the same key.');
}
export function exclusive(fn: (req: Request) => Promise<unknown>) {
  return async (req: Request) => {
    const userId = actor(req).id,
      token = randomUUID();
    for (let i = 0; ; i++) {
      const acquired = await db().$transaction(async (tx) => {
        await lock(tx, userId);
        const row = await tx.interviewOperation.findUnique({ where: { userId } });
        if (row && row.expires > new Date()) return false;
        const data = { token, expires: new Date(Date.now() + 180000) };
        await tx.interviewOperation.upsert({
          where: { userId },
          create: { userId, ...data },
          update: data,
        });
        return true;
      });
      if (acquired) break;
      if (i >= 5)
        throw new AppError(
          409,
          'INTERVIEW_BUSY',
          'Another request is in progress. Retry with the same key.',
        );
      await new Promise((r) => setTimeout(r, 60 * 2 ** i));
    }
    // Store only an opaque receipt. A client retry must resupply the answer.
    const fingerprint = digest(
      JSON.stringify([
        userId,
        req.path,
        req.body?.idempotencyKey ??
          req.get('Idempotency-Key') ??
          digest(JSON.stringify(req.body ?? {})),
      ]),
    );
    let failed = false,
      success = false;
    try {
      const result = await activeLease.run(token, () => fn(req));
      success = true;
      return result;
    } catch (e) {
      failed =
        (!(e instanceof AppError) && !(e instanceof z.ZodError)) ||
        (e instanceof AppError && e.statusCode >= 500);
      throw e;
    } finally {
      await retryWrite(() =>
        db().$transaction(async (tx) => {
          const released = await tx.interviewOperation.updateMany({
            where: { userId, token },
            data: {
              expires: new Date(0),
              ...(failed ? { failures: { increment: 1 }, failedAt: new Date() } : {}),
            },
          });
          if (!released.count) return;
          if (failed)
            await tx.interviewFailure.upsert({
              where: { userId_fingerprint: { userId, fingerprint } },
              create: { userId, fingerprint },
              update: { attempts: { increment: 1 }, failedAt: new Date() },
            });
          else if (success)
            await tx.interviewFailure.deleteMany({ where: { userId, fingerprint } });
        }),
      );
    }
  };
}
export const adminControls = Router();
adminControls.use(requireVerified, requireAdmin);
adminControls.get(
  '/',
  limit(40),
  endpoint(async () => {
    const [sessions, evaluations, errors, usage, shared] = await Promise.all([
      db().interviewSession.count(),
      db().interviewEvaluation.count(),
      db().interviewOperation.aggregate({ _sum: { failures: true }, _max: { failedAt: true } }),
      db().aiProviderUsage.findMany({
        where: {
          dateKey: today().toISOString().slice(0, 10),
          OR: [{ vendor: 'job_api:interview_global' }, { pool: { not: 'JOB_API' } }],
        },
        select: { vendor: true, reservedCount: true, failureCount: true, pool: true },
      }),
      db().knowledgeDocument.findMany({
        where: { visibility: 'ADMIN_APPROVED_SHARED' },
        select: { id: true, title: true },
        take: 100,
      }),
    ]);
    return {
      pending: await db().interviewFailure.count(),
      policy: settings(),
      sessions,
      evaluations,
      failures: errors._sum.failures ?? 0,
      lastFailure: errors._max.failedAt,
      usage,
      shared,
      providers: env.AI_PROVIDER_PRIORITY,
      effective: effective(),
    };
  }),
);
adminControls.delete(
  '/shared/:id',
  limit(10),
  endpoint(async (req) => {
    const id = z.uuid().parse(req.params.id);
    return db().$transaction(async (tx) => {
      const changed = await tx.knowledgeDocument.updateMany({
        where: { id, visibility: 'ADMIN_APPROVED_SHARED' },
        data: { visibility: 'PRIVATE' },
      });
      if (!changed.count) throw new AppError(404, 'NOT_FOUND', 'Resource unavailable');
      await tx.knowledgeChunk.updateMany({
        where: { documentId: id },
        data: { visibility: 'PRIVATE' },
      });
      await tx.adminAuditEvent.create({
        data: {
          adminUserId: actor(req).id,
          action: 'INTERVIEW_UNSHARE',
          targetType: 'DOCUMENT',
          targetId: id,
          summary: 'Unpublished shared resource',
        },
      });
      return { id };
    });
  }),
);
adminControls.patch(
  '/',
  limit(10),
  endpoint(async (req) => {
    const policy = schema.parse(req.body);
    await db().adminAuditEvent.create({
      data: {
        adminUserId: actor(req).id,
        action,
        targetType: 'INTERVIEW',
        targetId: 'global',
        summary: 'Updated interview limits and feature switches',
        metadata: policy,
      },
    });
    return policy;
  }),
);
