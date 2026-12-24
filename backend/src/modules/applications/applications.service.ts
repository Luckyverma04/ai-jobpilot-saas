import { recordSignal } from '../jobs/discoveryProfile.js';
import { AI_CREDIT_COSTS, releaseCredits, reserveCredits, settleCredits } from '../billing/ledger.js';
import { getPoolForUser } from '../billing/entitlements.js';
import { notify } from '../notifications/notifications.service.js';
import { GeminiPoolExhaustedError } from '../ai/geminiPool.js';
import { previewUrl } from '../automation/screenshots.js';
import { Prisma, type Application } from '@prisma/client';
import type {
  ApplicationListQuery,
  GenerateApplicationPackage,
  UpdateApplicationDraft,
  ApplicationTracking,
} from '@jobpilot/shared';
import { db, lock } from '../auth/session.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { catalog, company, keyword } from '../jobs/jobs.service.js';
import { snapshot } from '../matching/candidate.js';
import { owned } from '../resumes/resume.service.js';
import { compose } from './generator.js';
import { discard } from '../automation/screenshots.js';
import {
  isApplicationEligibleForAiResume,
  markCheckpointCompleted,
  recordRecoverableCheckpoint,
} from '../ai/checkpoints.js';
import { currentPrivacyReason } from '../ai/privacy.js';
import { ParsedResumeContentSchema } from '@jobpilot/shared';
export const conflict = (message: string) => new AppError(409, 'APPLICATION_CONFLICT', message);
export const serial = <T>(userId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      return fn(tx);
    },
    { timeout: 30000 },
  );
export async function find(userId: string, id: string, tx: Prisma.TransactionClient = db()) {
  const row = await tx.application.findFirst({
    where: { userId, id },
    include: {
      job: { include: { company: true } },
      resume: true,
      answers: { where: { userId }, orderBy: { createdAt: 'asc' } },
    },
  });
  assertOwnership(userId, row);
  if (row.resume) assertOwnership(userId, row.resume);
  for (const item of row.answers) assertOwnership(userId, item);
  return row;
}
export function editable(row: Application) {
  if ((row.submissionResult as { uncertain?: boolean } | null)?.uncertain)
    throw conflict('Check with the employer first. Mark as saved only if no submission was made.');
  if (
    row.appliedAt ||
    ['IN_PROGRESS', 'SUBMITTED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(row.status)
  )
    throw conflict('Application is running or already submitted.');
}
export function logDto(userId: string, row: Prisma.AutomationLogGetPayload<{}>) {
  assertOwnership(userId, row);
  const { id, taskId, level, message, createdAt } = row;
  return { id, taskId, level, message, createdAt };
}
type Row = Awaited<ReturnType<typeof find>>;
type CheckpointSummary = {
  id: string;
  operation: string;
  failedStep: string;
  errorKind: string;
  completedSteps: string[];
  updatedAt: string;
};
function dto(userId: string, row: Row, checkpoint?: CheckpointSummary | null) {
  assertOwnership(userId, row);
  const {
    id,
    jobId,
    status,
    submissionMode,
    engineMode,
    createdAt,
    updatedAt,
    appliedAt,
    confirmationCode,
    errorMessage,
    coverLetter,
    tailoredSummary,
    resume,
    job,
    answers,
    screenshotKey,
    submissionResult,
    notes,
    nextFollowUpAt,
    interviewAt,
    stageUpdatedAt,
    outcomeAskedAt,
    outcomeSource,
    outcomeUpdatedAt,
  } = row;
  if (resume) assertOwnership(userId, resume);
  const canResumeFromCheckpoint = isApplicationEligibleForAiResume({
    status,
    appliedAt,
    submissionResult,
    errorMessage,
    hasRecoverableCheckpoint: Boolean(checkpoint),
  });
  return {
    id,
    userId,
    jobId,
    status,
    submissionMode,
    engineMode,
    createdAt,
    updatedAt,
    appliedAt,
    confirmationCode,
    errorMessage,
    coverLetter,
    tailoredSummary,
    awaitingApproval:
      status === 'NEEDS_MANUAL_ACTION' &&
      !!screenshotKey &&
      !!submissionResult &&
      typeof submissionResult === 'object' &&
      'review' in submissionResult,
    canResumeFromCheckpoint,
    resumableCheckpoint: checkpoint ?? null,
    screenshotUrl: screenshotKey ? previewUrl(userId, id, screenshotKey) : null,
    resume: resume ? { id: resume.id, title: resume.title } : null,
    job: {
      title: job.title,
      companyName: job.importedCompany ?? job.company?.name ?? null,
      applyUrl: row.applyUrl,
    },
    answers: answers.map((item) => {
      assertOwnership(userId, item);
      const { id, question, answer, editedByUser } = item;
      return { id, question, answer, editedByUser };
    }),
    automationLogs: [],
    notes,
    nextFollowUpAt: nextFollowUpAt?.toISOString() ?? null,
    interviewAt: interviewAt?.toISOString() ?? null,
    stageUpdatedAt: stageUpdatedAt?.toISOString() ?? null,
    outcomeAskedAt: outcomeAskedAt?.toISOString() ?? null,
    outcomeSource: (outcomeSource as 'USER_TAP' | 'MANUAL' | null) ?? null,
    outcomeUpdatedAt: outcomeUpdatedAt?.toISOString() ?? null,
    applicationDeadline: job.applicationDeadline?.toISOString() ?? null,
    deadlineSource: job.deadlineSource as 'SOURCE' | 'PARSED' | null,
  };
}
async function loadAppCheckpoints(
  userId: string,
  ids: string[],
): Promise<Map<string, CheckpointSummary>> {
  const map = new Map<string, CheckpointSummary>();
  if (!ids.length) return map;
  try {
    const rows = await db().aiTaskCheckpoint.findMany({
      where: {
        userId,
        operation: 'APPLICATION_DRAFT',
        targetId: { in: ids },
        status: 'FAILED_RECOVERABLE',
      },
    });
    for (const r of rows) {
      map.set(r.targetId, {
        id: r.id,
        operation: r.operation,
        failedStep: r.failedStep,
        errorKind: r.errorKind,
        completedSteps: r.completedSteps,
        updatedAt: r.updatedAt.toISOString(),
      });
    }
  } catch {
    /* Schema-lag safe fallback when checkpoint table is pending */
  }
  return map;
}
export async function detail(userId: string, id: string) {
  const row = await find(userId, id);
  const [privacyReason, logs, cpMap] = await Promise.all([
    row.engineMode === 'DETERMINISTIC_FALLBACK' ? currentPrivacyReason(userId) : null,
    db().automationLog.findMany({
      where: {
        userId,
        taskUserId: userId,
        task: { userId, payload: { path: ['applicationId'], equals: id } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    loadAppCheckpoints(userId, [id]),
  ]);
  return {
    ...dto(userId, row, cpMap.get(id) ?? null),
    ...(privacyReason ? { privacyReason } : {}),
    automationLogs: logs.map((r) => logDto(userId, r)),
  };
}
export async function list(userId: string, q: ApplicationListQuery) {
  const where: Prisma.ApplicationWhereInput = {
    userId,
    status: q.status,
    ...(q.search ? { job: { OR: [keyword(q.search), company(q.search)] } } : {}),
  };
  const [items, total, stats] = await Promise.all([
    db().application.findMany({
      where,
      include: {
        job: { include: { company: true } },
        resume: true,
        answers: { where: { userId } },
      },
      take: q.limit,
      skip: (q.page - 1) * q.limit,
      orderBy: [
        q.sort === 'UPDATED'
          ? { updatedAt: 'desc' }
          : { createdAt: q.sort === 'NEWEST' ? 'desc' : 'asc' },
        { id: 'asc' },
      ],
    }),
    db().application.count({ where }),
    db().application.groupBy({ by: ['status'], where: { userId }, _count: true }),
  ]);
  const cpMap = await loadAppCheckpoints(
    userId,
    items.map((r) => r.id),
  );
  const privacyReason = items.some((r) => r.engineMode === 'DETERMINISTIC_FALLBACK')
    ? await currentPrivacyReason(userId)
    : null;
  return {
    total,
    items: items.map((r) => ({
      ...dto(userId, r, cpMap.get(r.id) ?? null),
      ...(privacyReason && r.engineMode === 'DETERMINISTIC_FALLBACK' ? { privacyReason } : {}),
    })),
    counts: Object.fromEntries(stats.map((r) => [r.status, r._count])),
  };
}
const clear = { screenshotKey: null, errorMessage: null, submissionResult: Prisma.DbNull };
export async function generate(userId: string, q: GenerateApplicationPackage) {
  const jobId = q.jobId;
  const prior = await db().application.findFirst({ where: { userId, jobId } });
  if (prior) {
    assertOwnership(userId, prior);
    if (!q.regenerate) return detail(userId, prior.id);
    editable(prior);
  }
  const job = await db().job.findFirst({
    where: { ...catalog(userId), id: jobId, isExpired: false },
  });
  if (!job) throw new AppError(404, 'JOB_UNAVAILABLE', 'Active job unavailable');
  const candidate = await snapshot(userId, q.resumeId);
  const version = candidate.resumeVersionId
    ? await db().resumeVersion.findFirst({
        where: { userId, id: candidate.resumeVersionId },
        include: { parsedData: true },
      })
    : null;
  if (candidate.resumeVersionId) assertOwnership(userId, version);
  if (version?.parsedData) assertOwnership(userId, version.parsedData);
  const parsed = ParsedResumeContentSchema.safeParse(version?.parsedData?.structuredData).data;
  const profile = await db().userProfile.findUnique({ where: { userId } });
  if (profile) assertOwnership(userId, profile);
  const experience = await db().experience.findMany({
    where: { userId },
    orderBy: { startDate: 'desc' },
  });
  const facts = experience.flatMap((r) => {
    assertOwnership(userId, r);
    return [r.title + ' — ' + r.company, r.description ?? ''];
  });
  facts.push(
    profile?.summary ?? '',
    parsed?.basics.summary ?? '',
    ...(parsed?.experience.flatMap((e) => e.bullets) ?? []),
    ...(parsed?.projects.map((e) => e.description ?? '') ?? []),
  );
  if (version && !parsed && !version.parsedData?.userEdited) {
    // Preserve explicit skill statements verbatim if structured parsing was unavailable.
    const skillLines = version.extractedText
      .split(/\r?\n/)
      .filter(
        (line) => /^\s*(technical )?skills\s*:\s*\S/i.test(line) && !/@|https?:\/\//i.test(line),
      );
    facts.push(...skillLines.slice(0, 3));
  }
  const credit = await db().usageCredit.findUnique({ where: { userId } });
  assertOwnership(userId, credit);
  const pool = await getPoolForUser(userId);
  // Decided before reserving: a privacy block never touches the balance or the ledger.
  const blocked = await currentPrivacyReason(userId);
  const idempotencyKey = `app-pkg:${userId}:${jobId}:${prior?.updatedAt.getTime() ?? 'new'}`;
  // Reserve before the provider call so parallel drafts cannot overspend the balance.
  const reservation =
    !blocked && credit.aiCreditsRemaining >= AI_CREDIT_COSTS.AI_APPLICATION_PACKAGE
      ? await reserveCredits(userId, AI_CREDIT_COSTS.AI_APPLICATION_PACKAGE, {
          idempotencyKey,
          operation: 'APPLICATION_DRAFT',
          description: 'Application package',
        })
      : { reserved: false, existing: false };
  const canUseAI = reservation.reserved;
  let owned = reservation.reserved && !reservation.existing;
  const releaseOwned = async () => {
    if (owned) await releaseCredits(userId, idempotencyKey).catch(() => {});
    owned = false;
  };
  let draft: Awaited<ReturnType<typeof compose>>;
  try {
    draft = await compose(job, candidate, profile, facts, q, canUseAI, { userId, pool });
  } catch (err) {
    await releaseOwned();
    if (!(err instanceof GeminiPoolExhaustedError)) throw err;
    await recordRecoverableCheckpoint({
      userId,
      operation: 'APPLICATION_DRAFT',
      targetId: prior?.id ?? jobId,
      completedSteps: ['JOB_CONTEXT'],
      failedStep: 'AI_HIGHLIGHTS',
      errorKind: 'QUOTA',
      httpStatus: 503,
      vendor: 'gemini',
      errorMessage: err instanceof Error ? err.message : 'Gemini capacity exhausted.',
      context: {
        jobId,
        ...(q.resumeId ? { resumeId: q.resumeId } : {}),
        ...(q.tone ? { tone: q.tone } : {}),
        ...(q.customQuestions?.length ? { customQuestions: q.customQuestions } : {}),
      },
    });
    throw err;
  }
  if (!draft.ai) await releaseOwned();
  let id: string;
  try {
    id = await serial(userId, async (tx) => {
    const current = await tx.application.findFirst({ where: { userId, jobId } });
    if (current) assertOwnership(userId, current);
    if (current?.updatedAt.getTime() !== prior?.updatedAt.getTime())
      throw conflict('Draft changed. Reload before generating.');
    const data = {
      ...clear,
      coverLetter: draft.coverLetter,
      tailoredSummary: draft.tailoredSummary,
      engineMode: draft.ai ? ('AI_STRUCTURED' as const) : ('DETERMINISTIC_FALLBACK' as const),
      submissionMode: candidate.preference.submissionMode,
      applyUrl: job.applyUrl,
      resumeId: version?.resumeId ?? null,
      resumeVersionId: version?.id ?? null,
      status: 'PENDING' as const,
    };
    const row = await tx.application.upsert({
      where: { userId_jobId: { userId, jobId } },
      create: { userId, jobId, ...data },
      update: data,
    });
    assertOwnership(userId, row);
    if (!current) await recordSignal(tx, userId, jobId, 'APPLY');
    await tx.applicationAnswer.deleteMany({ where: { userId, applicationId: row.id } });
    await tx.applicationAnswer.createMany({
      data: draft.answers.map((item) => ({ ...item, userId, applicationId: row.id })),
    });
    return row.id;
    });
  } catch (err) {
    await releaseOwned();
    throw err;
  }
  if (owned)
    await settleCredits(userId, idempotencyKey, {
      vendor: draft.vendor ?? 'ai',
      model: draft.model ?? 'unknown',
    });
  await discard(userId, prior?.screenshotKey ?? null);
  if (draft.ai) {
    await markCheckpointCompleted(userId, 'APPLICATION_DRAFT', id);
    await markCheckpointCompleted(userId, 'APPLICATION_DRAFT', jobId);
  } else if (draft.aiFailure) {
    await recordRecoverableCheckpoint({
      userId,
      operation: 'APPLICATION_DRAFT',
      targetId: id,
      completedSteps: ['JOB_CONTEXT', 'DETERMINISTIC_DRAFT'],
      failedStep: 'AI_HIGHLIGHTS',
      errorKind: draft.aiFailure.errorKind,
      httpStatus: draft.aiFailure.httpStatus,
      vendor: draft.aiFailure.vendor,
      errorMessage: draft.aiFailure.message,
      context: {
        jobId,
        ...(q.resumeId ? { resumeId: q.resumeId } : {}),
        ...(q.tone ? { tone: q.tone } : {}),
        ...(q.customQuestions?.length ? { customQuestions: q.customQuestions } : {}),
      },
    });
  }
  return detail(userId, id);
}
export async function update(userId: string, id: string, q: UpdateApplicationDraft) {
  const key = await serial(userId, async (tx) => {
    const row = await find(userId, id, tx);
    editable(row);
    const resume = q.resumeId ? await owned(tx, userId, q.resumeId) : null;
    for (const item of q.answers ?? []) {
      const data = { question: item.question, answer: item.answer, editedByUser: true };
      if (item.id) {
        assertOwnership(
          userId,
          row.answers.find((a) => a.id === item.id),
        );
        await tx.applicationAnswer.update({
          where: { id: item.id, userId, applicationId: id },
          data,
        });
      } else await tx.applicationAnswer.create({ data: { ...data, userId, applicationId: id } });
    }
    await tx.application.update({
      where: { id, userId },
      data: {
        ...clear,
        status: 'PENDING',
        coverLetter: q.coverLetter,
        tailoredSummary: q.tailoredSummary,
        ...(resume ? { resumeId: resume.id, resumeVersionId: resume.activeVersionId } : {}),
      },
    });
    return row.screenshotKey;
  });
  await discard(userId, key);
  return detail(userId, id);
}
export async function status(
  userId: string,
  id: string,
  status: 'SAVED' | 'SUBMITTED' | 'INTERVIEW' | 'OFFER' | 'REJECTED',
) {
  const submitted = await serial(userId, async (tx) => {
    const row = await find(userId, id, tx);
    if (row.status === 'IN_PROGRESS' || (status === 'SAVED' && row.appliedAt))
      throw conflict('Cannot change this status.');
    const now = new Date();
    const isOutcome = ['INTERVIEW', 'OFFER', 'REJECTED'].includes(status) && row.status !== status;
    await tx.application.update({
      where: { id, userId },
      data: {
        status,
        ...(row.status !== status ? { stageUpdatedAt: now } : {}),
        ...(isOutcome ? { outcomeSource: 'MANUAL', outcomeUpdatedAt: now } : {}),
        errorMessage: null,
        submissionResult: Prisma.DbNull,
        appliedAt: status === 'SAVED' ? null : (row.appliedAt ?? now),
      },
    });
    return status === 'SUBMITTED' && row.status !== 'SUBMITTED' ? row.job.title : null;
  });
  if (submitted) notify(userId, 'Application submitted', submitted + ' was marked as submitted.');
  return detail(userId, id);
}
export async function track(userId: string, id: string, q: ApplicationTracking) {
  await serial(userId, async (tx) => {
    const row = await find(userId, id, tx);
    const follow = q.nextFollowUpAt === undefined ? undefined : toDate(q.nextFollowUpAt);
    await tx.application.update({
      where: { id, userId },
      data: {
        ...(q.notes !== undefined ? { notes: q.notes?.trim() || null } : {}),
        ...(q.interviewAt !== undefined ? { interviewAt: toDate(q.interviewAt) } : {}),
        // A new follow-up date re-arms the reminder.
        ...(follow !== undefined && follow?.getTime() !== row.nextFollowUpAt?.getTime()
          ? { nextFollowUpAt: follow, followUpNotifiedAt: null }
          : {}),
      },
    });
  });
  return detail(userId, id);
}
const toDate = (v: string | null) => (v ? new Date(v) : null);
export async function remove(userId: string, id: string) {
  const key = await serial(userId, async (tx) => {
    const row = await find(userId, id, tx);
    editable(row);
    await tx.application.delete({ where: { id, userId } });
    return row.screenshotKey;
  });
  await discard(userId, key);
  return { deleted: true };
}
