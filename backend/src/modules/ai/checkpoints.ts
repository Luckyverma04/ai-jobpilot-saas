import { safeErrorText } from './minimize.js';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  CoverLetterTone,
  type AdminRetryCheckpointsDto,
  type AdminRetryCheckpointsResultDto,
  type AiCheckpointOperation,
  type AiTaskCheckpointDto,
} from '@jobpilot/shared';
import { getPrismaClient } from '../../config/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { redactMailSecrets } from '../auth/mail.js';
import { loadRuntimeAiConfig } from './provider.js';

export const RECOVERABLE_AI_ERROR_KINDS = new Set([
  'AUTH',
  'QUOTA',
  'RATE_LIMIT',
  'CIRCUIT_OPEN',
  'TIMEOUT',
  'NETWORK',
  'SERVICE_UNAVAILABLE',
]);

const CAPTCHA_OR_MANUAL_BLOCK_PATTERN =
  /captcha|turnstile|cf-challenge|verify you are human|login|sign in|verification|submitted|confirmation unconfirmed|uncertain/i;

const AI_KEY_ERROR_MESSAGE_PATTERN =
  /\b(api key|gemini|quota|rate limit|circuit breaker|provider|401|429|503|ai draft|ai highlights|ai parse|ai review|external ai|capacity exhausted)\b/i;

function isMissingCheckpointTable(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === 'P2021' || code === 'P2022';
}

export function isRecoverableAiErrorKind(kind?: string | null): boolean {
  return Boolean(kind && RECOVERABLE_AI_ERROR_KINDS.has(kind.toUpperCase()));
}

export function isApplicationEligibleForAiResume(params: {
  status: string;
  appliedAt: Date | null;
  submissionResult: unknown;
  errorMessage: string | null;
  hasRecoverableCheckpoint: boolean;
}): boolean {
  if (params.appliedAt) return false;
  if (params.status !== 'FAILED' && params.status !== 'NEEDS_MANUAL_ACTION') return false;
  const sub =
    params.submissionResult && typeof params.submissionResult === 'object'
      ? (params.submissionResult as { uncertain?: boolean })
      : null;
  if (sub?.uncertain) return false;
  if (params.errorMessage && CAPTCHA_OR_MANUAL_BLOCK_PATTERN.test(params.errorMessage)) {
    return false;
  }
  if (params.hasRecoverableCheckpoint) return true;
  return Boolean(params.errorMessage && AI_KEY_ERROR_MESSAGE_PATTERN.test(params.errorMessage));
}

export async function recordRecoverableCheckpoint(params: {
  userId: string;
  operation: AiCheckpointOperation;
  targetId: string;
  completedSteps: string[];
  failedStep: string;
  errorKind: string;
  httpStatus?: number;
  vendor?: string;
  errorMessage?: string;
  context?: Record<string, unknown>;
}): Promise<void> {
  if (!isRecoverableAiErrorKind(params.errorKind)) return;
  const prisma = getPrismaClient();
  if (!prisma) return;
  const runtime = await loadRuntimeAiConfig().catch(() => null);
  const safeMessage = params.errorMessage
    ? safeErrorText(redactMailSecrets(params.errorMessage), 290)
    : null;
  try {
    await prisma.aiTaskCheckpoint.upsert({
      where: {
        userId_operation_targetId: {
          userId: params.userId,
          operation: params.operation,
          targetId: params.targetId,
        },
      },
      create: {
        id: randomUUID(),
        userId: params.userId,
        operation: params.operation,
        targetId: params.targetId,
        status: 'FAILED_RECOVERABLE',
        completedSteps: params.completedSteps,
        failedStep: params.failedStep,
        errorKind: params.errorKind,
        httpStatus: params.httpStatus ?? null,
        vendor: params.vendor ?? null,
        errorMessage: safeMessage,
        context: (params.context as Prisma.InputJsonValue) ?? undefined,
        configVersion: runtime?.configVersion ?? null,
        completedAt: null,
      },
      update: {
        status: 'FAILED_RECOVERABLE',
        completedSteps: params.completedSteps,
        failedStep: params.failedStep,
        errorKind: params.errorKind,
        httpStatus: params.httpStatus ?? null,
        vendor: params.vendor ?? null,
        errorMessage: safeMessage,
        context: (params.context as Prisma.InputJsonValue) ?? undefined,
        configVersion: runtime?.configVersion ?? null,
        completedAt: null,
      },
    });
  } catch (err) {
    if (!isMissingCheckpointTable(err)) throw err;
  }
}

export async function markCheckpointCompleted(
  userId: string,
  operation: AiCheckpointOperation,
  targetId: string,
): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.aiTaskCheckpoint.updateMany({
      where: {
        userId,
        operation,
        targetId,
        status: { in: ['FAILED_RECOVERABLE', 'RETRYING'] },
      },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        errorMessage: null,
      },
    });
  } catch (err) {
    if (!isMissingCheckpointTable(err)) throw err;
  }
}

// Retry ownership is acquired atomically, without holding a DB transaction across provider I/O.
async function releaseInterruptedRetries(userId?: string) {
  await getPrismaClient()?.aiTaskCheckpoint.updateMany({
    where: { userId, status: 'RETRYING', retriedAt: { lt: new Date(Date.now() - 15 * 60_000) } },
    data: { status: 'FAILED_RECOVERABLE' },
  });
}
export async function listUserCheckpoints(userId: string): Promise<AiTaskCheckpointDto[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    await releaseInterruptedRetries(userId);
    const rows = await prisma.aiTaskCheckpoint.findMany({
      where: { userId, status: 'FAILED_RECOVERABLE' },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 30,
    });
    return rows.map((row) => ({
      id: row.id,
      operation: row.operation as AiCheckpointOperation,
      targetId: row.targetId,
      status: row.status,
      completedSteps: row.completedSteps,
      failedStep: row.failedStep,
      errorKind: row.errorKind,
      httpStatus: row.httpStatus,
      vendor: row.vendor,
      errorMessage: row.errorMessage,
      configVersion: row.configVersion,
      retriedAt: row.retriedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  } catch (err) {
    if (isMissingCheckpointTable(err)) return [];
    throw err;
  }
}

export async function getEligibleCheckpointCounts(
  sinceHours = 24,
): Promise<{ total: number; byOperation: Record<string, number> }> {
  const prisma = getPrismaClient();
  if (!prisma) return { total: 0, byOperation: {} };
  const since = new Date(Date.now() - sinceHours * 3_600_000);
  try {
    const groups = await prisma.aiTaskCheckpoint.groupBy({
      by: ['operation'],
      where: { status: 'FAILED_RECOVERABLE', updatedAt: { gte: since } },
      _count: true,
    });
    const byOperation: Record<string, number> = {};
    let total = 0;
    for (const g of groups) {
      byOperation[g.operation] = g._count;
      total += g._count;
    }
    return { total, byOperation };
  } catch (err) {
    if (isMissingCheckpointTable(err)) return { total: 0, byOperation: {} };
    throw err;
  }
}

export async function resumeCheckpoint(
  userId: string,
  checkpointId: string,
): Promise<{
  resumed: boolean;
  operation: AiCheckpointOperation;
  targetId: string;
  skippedSteps: string[];
  executedStep: string;
  checkpointStatus: string;
  message: string;
}> {
  const prisma = getPrismaClient();
  if (!prisma) throw new AppError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
  let row;
  try {
    await releaseInterruptedRetries(userId);
    row = await prisma.aiTaskCheckpoint.findFirst({
      where: { id: checkpointId, userId },
    });
  } catch (err) {
    if (isMissingCheckpointTable(err)) {
      throw new AppError(
        503,
        'MIGRATION_PENDING',
        'AI checkpoint table requires applying migration 20261220140000_ai_task_checkpoints.',
      );
    }
    throw err;
  }
  assertOwnership(userId, row);

  if (row.status === 'COMPLETED') {
    return {
      resumed: false,
      operation: row.operation as AiCheckpointOperation,
      targetId: row.targetId,
      skippedSteps: row.completedSteps,
      executedStep: row.failedStep,
      checkpointStatus: 'COMPLETED',
      message: 'This checkpoint has already been completed.',
    };
  }

  const ctx =
    row.context && typeof row.context === 'object' ? (row.context as Record<string, unknown>) : {};
  const operation = row.operation as AiCheckpointOperation;

  const retriedAt = new Date();
  const claim = await prisma.aiTaskCheckpoint.updateMany({
    where: { id: row.id, userId, status: 'FAILED_RECOVERABLE', updatedAt: row.updatedAt },
    data: { status: 'RETRYING', retriedAt },
  });
  if (!claim.count)
    throw new AppError(
      409,
      'RETRY_CONFLICT',
      'This checkpoint is already being retried or has changed.',
    );
  try {
    if (operation === 'RESUME_PARSE') {
      const resumeId = typeof ctx.resumeId === 'string' ? ctx.resumeId : '';
      const version = await prisma.resumeVersion.findFirst({
        where: { userId, id: row.targetId, ...(resumeId ? { resumeId } : {}) },
        select: { id: true, userId: true, resumeId: true, aiModel: true },
      });
      assertOwnership(userId, version);
      const { reparse } = await import('../resumes/resume.service.js');
      await reparse({ userId, resumeId: version.resumeId, id: version.id }, true);
      const after = await prisma.aiTaskCheckpoint.findUnique({ where: { id: row.id } });
      const done = after?.status === 'COMPLETED';
      return {
        resumed: true,
        operation,
        targetId: row.targetId,
        skippedSteps: row.completedSteps,
        executedStep: row.failedStep,
        checkpointStatus: done ? 'COMPLETED' : 'FAILED_RECOVERABLE',
        message: done
          ? 'Resumed AI resume parsing from saved extracted text.'
          : 'Resume parse retry did not complete AI structuring; checkpoint remains recoverable.',
      };
    }

    if (operation === 'MATCH_REVIEW') {
      const { score } = await import('../matching/matching.service.js');
      const jobIds = Array.isArray(ctx.jobIds)
        ? ctx.jobIds.filter((id): id is string => typeof id === 'string')
        : undefined;
      const resumeId = typeof ctx.resumeId === 'string' ? ctx.resumeId : undefined;
      const roleQuery = typeof ctx.roleQuery === 'string' ? ctx.roleQuery : undefined;
      const minScore = typeof ctx.minScore === 'number' ? ctx.minScore : undefined;
      await score(
        userId,
        {
          ...(resumeId ? { resumeId } : {}),
          ...(jobIds?.length ? { jobIds } : {}),
          ...(roleQuery ? { roleQuery } : {}),
          ...(minScore !== undefined ? { minScore } : {}),
          forceRecalculate: true,
        },
        { skipRunCount: true },
      );
      const after = await prisma.aiTaskCheckpoint.findUnique({ where: { id: row.id } });
      const done = after?.status === 'COMPLETED';
      return {
        resumed: true,
        operation,
        targetId: row.targetId,
        skippedSteps: row.completedSteps,
        executedStep: row.failedStep,
        checkpointStatus: done ? 'COMPLETED' : 'FAILED_RECOVERABLE',
        message: done
          ? 'Resumed AI match evidence review without counting a duplicate daily search/match run.'
          : 'AI match review retry finished with deterministic fallback; checkpoint remains recoverable.',
      };
    }

    if (operation === 'APPLICATION_DRAFT') {
      const { generate, editable } = await import('../applications/applications.service.js');
      const prismaDb = prisma;
      const existingApp = await prismaDb.application.findFirst({
        where: { userId, OR: [{ id: row.targetId }, { jobId: row.targetId }] },
        include: { job: true },
      });
      if (existingApp) {
        editable(existingApp);
        if (
          existingApp.errorMessage &&
          CAPTCHA_OR_MANUAL_BLOCK_PATTERN.test(existingApp.errorMessage)
        )
          throw new AppError(409, 'MANUAL_REVIEW', 'Review this application manually.');
      }
      const targetJobId =
        existingApp?.jobId ?? (typeof ctx.jobId === 'string' ? ctx.jobId : row.targetId);
      const targetResumeId =
        existingApp?.resumeId ?? (typeof ctx.resumeId === 'string' ? ctx.resumeId : undefined);
      const tone: CoverLetterTone =
        ctx.tone === CoverLetterTone.CONCISE
          ? CoverLetterTone.CONCISE
          : ctx.tone === CoverLetterTone.ENTHUSIASTIC
            ? CoverLetterTone.ENTHUSIASTIC
            : CoverLetterTone.PROFESSIONAL;
      const customQuestions = Array.isArray(ctx.customQuestions)
        ? ctx.customQuestions.filter((q): q is string => typeof q === 'string')
        : undefined;
      await generate(userId, {
        jobId: targetJobId,
        resumeId: targetResumeId,
        tone,
        ...(customQuestions?.length ? { customQuestions } : {}),
        regenerate: true,
      });
      const after = await prisma.aiTaskCheckpoint.findUnique({ where: { id: row.id } });
      const done = after?.status === 'COMPLETED';
      return {
        resumed: true,
        operation,
        targetId: row.targetId,
        skippedSteps: row.completedSteps,
        executedStep: row.failedStep,
        checkpointStatus: done ? 'COMPLETED' : 'FAILED_RECOVERABLE',
        message: done
          ? 'Resumed AI cover letter and highlights generation from saved application draft context.'
          : 'Application draft retry stayed in deterministic mode; checkpoint remains recoverable.',
      };
    }

    throw new AppError(
      400,
      'UNSUPPORTED_CHECKPOINT',
      `Checkpoint operation ${operation} must be retried directly from its workspace.`,
    );
  } finally {
    await prisma.aiTaskCheckpoint.updateMany({
      where: { id: row.id, userId, status: 'RETRYING', retriedAt },
      data: { status: 'FAILED_RECOVERABLE' },
    });
  }
}

export async function resumeApplicationFromCheckpoint(userId: string, applicationId: string) {
  const { find, editable, detail, generate, serial, conflict } =
    await import('../applications/applications.service.js');
  const prisma = getPrismaClient();
  if (!prisma) throw new AppError(503, 'DB_UNAVAILABLE', 'Database unavailable.');

  await releaseInterruptedRetries(userId).catch((err) => {
    if (!isMissingCheckpointTable(err)) throw err;
  });
  const prep = await serial(userId, async (tx) => {
    const row = await find(userId, applicationId, tx);
    editable(row);
    if (row.status !== 'FAILED' && row.status !== 'NEEDS_MANUAL_ACTION') {
      throw conflict('Only failed or manual-action applications can be resumed from a checkpoint.');
    }
    const sub =
      row.submissionResult && typeof row.submissionResult === 'object'
        ? (row.submissionResult as { uncertain?: boolean })
        : null;
    if (sub?.uncertain) {
      throw conflict('Verify the previous submission directly before resuming.');
    }
    if (row.errorMessage && CAPTCHA_OR_MANUAL_BLOCK_PATTERN.test(row.errorMessage)) {
      throw conflict(
        'CAPTCHA, login, verification, or manual form stops require human action and cannot be resumed via AI key rotation.',
      );
    }
    let cp: { id: string; status: string } | null = null;
    try {
      cp = await tx.aiTaskCheckpoint.findUnique({
        where: {
          userId_operation_targetId: {
            userId,
            operation: 'APPLICATION_DRAFT',
            targetId: applicationId,
          },
        },
        select: { id: true, status: true },
      });
    } catch (err) {
      if (!isMissingCheckpointTable(err)) throw err;
    }

    if (cp?.status === 'RETRYING') throw conflict('Retry already in progress.');
    if (cp?.status !== 'FAILED_RECOVERABLE') cp = null;
    const eligible = isApplicationEligibleForAiResume({
      status: row.status,
      appliedAt: row.appliedAt,
      submissionResult: row.submissionResult,
      errorMessage: row.errorMessage,
      hasRecoverableCheckpoint: Boolean(cp),
    });
    if (!eligible) {
      throw conflict(
        'This application did not fail on a recoverable AI/provider step. Review the execution timeline manually.',
      );
    }
    return { row, cp };
  });

  if (prep.cp) {
    await resumeCheckpoint(userId, prep.cp.id);
  } else {
    // Legacy AI failures can predate the checkpoint table. Do not resurrect completed context.
    await generate(userId, {
      jobId: prep.row.jobId,
      resumeId: prep.row.resumeId ?? undefined,
      tone: CoverLetterTone.PROFESSIONAL,
      regenerate: true,
    });
  }
  return detail(userId, applicationId);
}

export async function adminRetryFailedAiCheckpoints(
  adminUserId: string,
  input: AdminRetryCheckpointsDto,
): Promise<AdminRetryCheckpointsResultDto> {
  const prisma = getPrismaClient();
  if (!prisma) throw new AppError(503, 'DB_UNAVAILABLE', 'Database unavailable.');

  const since = new Date(Date.now() - input.hours * 3_600_000);
  const ops = input.operations ?? ['RESUME_PARSE', 'MATCH_REVIEW', 'APPLICATION_DRAFT'];

  let eligibleCount = 0;
  let candidates: Array<{
    id: string;
    userId: string;
    operation: string;
    targetId: string;
    failedStep: string;
    errorKind: string;
  }> = [];

  try {
    if (!input.dryRun) await releaseInterruptedRetries();
    const where: Prisma.AiTaskCheckpointWhereInput = {
      status: 'FAILED_RECOVERABLE',
      operation: { in: ops },
      updatedAt: { gte: since },
    };
    eligibleCount = await prisma.aiTaskCheckpoint.count({ where });
    candidates = await prisma.aiTaskCheckpoint.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: input.limit,
      select: {
        id: true,
        userId: true,
        operation: true,
        targetId: true,
        failedStep: true,
        errorKind: true,
      },
    });
  } catch (err) {
    if (isMissingCheckpointTable(err)) {
      throw new AppError(
        503,
        'MIGRATION_PENDING',
        'AI checkpoint table requires applying migration 20261220140000_ai_task_checkpoints.',
      );
    }
    throw err;
  }

  if (input.dryRun) {
    return {
      dryRun: true,
      hours: input.hours,
      eligibleCount,
      processedCount: 0,
      succeededCount: 0,
      failedCount: 0,
      items: candidates.map((c) => ({
        id: c.id,
        operation: c.operation as AiCheckpointOperation,
        targetId: c.targetId,
        failedStep: c.failedStep,
        errorKind: c.errorKind,
        outcome: 'ELIGIBLE',
        message: 'Ready to resume from checkpoint using updated provider config.',
      })),
    };
  }

  let succeededCount = 0;
  let failedCount = 0;
  const items: AdminRetryCheckpointsResultDto['items'] = [];

  for (const cp of candidates) {
    try {
      const outcome = await resumeCheckpoint(cp.userId, cp.id);
      const ok = outcome.checkpointStatus === 'COMPLETED';
      if (ok) succeededCount++;
      else failedCount++;
      items.push({
        id: cp.id,
        operation: cp.operation as AiCheckpointOperation,
        targetId: cp.targetId,
        failedStep: cp.failedStep,
        errorKind: cp.errorKind,
        outcome: ok ? 'RESUMED' : 'FAILED',
        message: outcome.message,
      });
    } catch (err) {
      failedCount++;
      items.push({
        id: cp.id,
        operation: cp.operation as AiCheckpointOperation,
        targetId: cp.targetId,
        failedStep: cp.failedStep,
        errorKind: cp.errorKind,
        outcome: 'FAILED',
        message: err instanceof Error ? err.message.slice(0, 160) : 'Retry failed.',
      });
    }
  }

  const { recordAdminAudit } = await import('./controlCenter.js');
  await recordAdminAudit({
    adminUserId,
    action: 'AI_CHECKPOINTS_RETRIED',
    targetType: 'AI_CHECKPOINTS',
    targetId: 'batch',
    summary: `Retried ${candidates.length} of ${eligibleCount} failed AI checkpoint(s) from last ${input.hours}h: ${succeededCount} resumed, ${failedCount} remaining`,
    metadata: {
      hours: input.hours,
      limit: input.limit,
      operations: ops,
      eligibleCount,
      processedCount: candidates.length,
      succeededCount,
      failedCount,
    },
  });

  return {
    dryRun: false,
    hours: input.hours,
    eligibleCount,
    processedCount: candidates.length,
    succeededCount,
    failedCount,
    items,
  };
}
