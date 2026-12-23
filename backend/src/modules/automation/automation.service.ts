import { logger } from '../../config/logger.js';
import { Prisma, type SubmissionMode } from '@prisma/client';
import type { TriggerBrowserApply } from '@jobpilot/shared';
import { getConfiguredPlans, resolvePlanTier, event } from '../billing/ledger.js';
import { notify } from '../notifications/notifications.service.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { preferences } from '../job-preferences/preferences.service.js';
import {
  find,
  detail,
  conflict,
  editable,
  serial,
  logDto,
} from '../applications/applications.service.js';
import { readResume } from '../../services/storage/index.js';
import { discard, saveShot } from './screenshots.js';
import { execute, type Mode, type Outcome } from './browser.js';
import { Pause, type FormDataSet } from './adapters.js';
import { assertAutoApply } from './killSwitch.js';
import { publicUrl } from '../job-sources/http.js';

async function quota(tx: Prisma.TransactionClient, userId: string) {
  const now = new Date(),
    next = new Date();
  next.setUTCHours(24, 0, 0, 0);
  const reset = await tx.usageCredit.updateMany({
    where: { userId, dailyResetAt: { lte: now } },
    data: { dailyApplicationsUsed: 0, dailyResetAt: next },
  });
  const usage = await tx.usageCredit.findUnique({ where: { userId } });
  assertOwnership(userId, usage);
  if (reset.count)
    await event(tx, userId, 'DAILY_RESET', 'New UTC day', 0, usage.aiCreditsRemaining);
  return usage.dailyApplicationsUsed;
}
const browserModes = ['FILL_ONLY', 'REVIEW_BEFORE_SUBMIT', 'APPROVE_AND_SUBMIT', 'AUTO_SUBMIT'];
// The watchdog closes Chromium after 90s. Leave room for input and artifact I/O.
// Run in an independent transaction so a later preflight rejection cannot undo recovery.
async function recoverRuns(userId: string, failedTaskId?: string) {
  const warnings = await serial(userId, async (tx) => {
    const warnings: Prisma.AutomationLogCreateManyInput[] = [];
    const runs = await tx.automationTask.findMany({
      where: {
        userId,
        status: 'RUNNING',
        taskType: { in: browserModes },
        ...(failedTaskId
          ? { id: failedTaskId }
          : { updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } }),
      },
    });
    for (const run of runs) {
      const id = (run.payload as { applicationId?: unknown } | null)?.applicationId;
      const uncertain = ['AUTO_SUBMIT', 'APPROVE_AND_SUBMIT'].includes(run.taskType);
      const errorMessage = uncertain
        ? 'Run interrupted. Verify submission with the employer before retrying.'
        : 'Run interrupted before submission. Review and retry.';
      const status = 'NEEDS_MANUAL_ACTION';
      if (typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) {
        await tx.application.updateMany({
          where: { userId, id, status: 'IN_PROGRESS' },
          data: {
            status,
            errorMessage,
            submissionResult: uncertain ? { uncertain: true } : Prisma.DbNull,
          },
        });
      }
      await tx.automationTask.update({
        where: { userId, id: run.id },
        data: { status, errorMessage, completedAt: new Date() },
      });
      warnings.push({
        userId,
        taskId: run.id,
        taskUserId: userId,
        message: errorMessage,
        level: 'WARN',
      });
    }
    return warnings;
  });
  // A log-write failure may itself have caused the finalization rollback.
  if (warnings.length)
    await db()
      .automationLog.createMany({ data: warnings })
      .catch(() => logger.warn('Could not record browser recovery logs'));
  return warnings.length;
}
export async function logs(userId: string, q: { page: number; limit: number }) {
  await recoverRuns(userId);
  const p = await preferences(userId);
  const dailyApplicationsUsed = await serial(userId, (tx) => quota(tx, userId));
  const items = await db().automationTask.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    skip: (q.page - 1) * q.limit,
    take: q.limit,
    include: { logs: { where: { userId, taskUserId: userId }, orderBy: { createdAt: 'asc' } } },
  });
  return {
    dailyApplicationsUsed,
    maxApplicationsPerDay: p.maxApplicationsPerDay,
    automationState: p.automationState,
    submissionMode: p.submissionMode,
    total: await db().automationTask.count({ where: { userId } }),
    items: items.map((row) => {
      assertOwnership(userId, row);
      const { id, taskType, status, createdAt, errorMessage } = row;
      return {
        id,
        taskType,
        status,
        createdAt,
        errorMessage,
        logs: row.logs.map((l) => logDto(userId, l)),
      };
    }),
  };
}
export async function verify(tx: Prisma.TransactionClient, userId: string, requested?: Mode) {
  assertAutoApply();
  const p = await tx.jobPreference.findUnique({ where: { userId } });
  assertOwnership(userId, p);
  if (p.submissionMode === 'SEARCH_ONLY') throw conflict('SEARCH_ONLY blocks browser execution.');
  if (p.automationState !== 'ACTIVE') throw conflict('Automation is ' + p.automationState + '.');
  const mode = requested ?? p.submissionMode;
  const levels: Record<SubmissionMode, number> = {
    SEARCH_ONLY: 0,
    FILL_ONLY: 1,
    REVIEW_BEFORE_SUBMIT: 2,
    AUTO_SUBMIT: 3,
  };
  if (
    levels[mode === 'APPROVE_AND_SUBMIT' ? 'REVIEW_BEFORE_SUBMIT' : mode] > levels[p.submissionMode]
  )
    throw conflict('Mode exceeds your submission preference.');
  const plan = await tx.subscription.findUnique({ where: { userId } });
  assertOwnership(userId, plan);
  if (
    (await quota(tx, userId)) >=
    Math.min(
      p.maxApplicationsPerDay,
      resolvePlanTier(plan, await getConfiguredPlans(tx)).maxDailyApplications,
    )
  )
    throw conflict('Daily application limit reached.');
  return mode;
}
export function splitName(fullName: string | null | undefined) {
  const name = (fullName ?? '').trim();
  const parts = name ? name.split(/\s+/) : [];
  return {
    name,
    first: parts[0] ?? '',
    last: parts.length > 1 ? parts.slice(1).join(' ') : '',
  };
}
async function inputs(userId: string, row: Awaited<ReturnType<typeof find>>): Promise<FormDataSet> {
  const u = await db().user.findUniqueOrThrow({
    where: { id: userId },
    include: { profile: true, experience: { where: { userId, current: true } } },
  });
  const p = u.profile;
  if (p) assertOwnership(userId, p);
  for (const e of u.experience) assertOwnership(userId, e);
  const { name, first, last } = splitName(p?.fullName ?? u.fullName);
  const fields = {
    name,
    first,
    last,
    email: u.email,
    phone: p?.phone ?? '',
    linkedin: p?.linkedinUrl ?? '',
    github: p?.githubUrl ?? '',
    portfolio: p?.portfolioUrl ?? '',
    company: u.experience.length === 1 ? u.experience[0]!.company : '',
    cover: row.coverLetter ?? '',
    summary: row.tailoredSummary ?? '',
  };
  const data: FormDataSet = { fields, answers: row.answers };
  if (row.resumeVersionId && row.resumeId) {
    const v = await db().resumeVersion.findFirst({
      where: { userId, id: row.resumeVersionId, resumeId: row.resumeId },
    });
    assertOwnership(userId, v);
    const buffer = await readResume(userId, v).catch(() => {
      throw new Pause('Selected resume file unavailable.');
    });
    if (buffer.length !== v.fileSizeBytes) throw new Pause('Resume size mismatch.');
    data.resume = { name: 'resume.' + v.fileType.toLowerCase(), mimeType: v.mimeType, buffer };
  }
  return data;
}
export async function run(
  userId: string,
  q: TriggerBrowserApply,
  approve = false,
  expectedRevision?: string,
) {
  assertAutoApply();
  const id = q.applicationId;
  await preferences(userId);
  await recoverRuns(userId);
  const { row, mode, task, review } = await serial(userId, async (tx) => {
    const row = await find(userId, id, tx);
    editable(row);
    if (expectedRevision && row.updatedAt.toISOString() !== expectedRevision)
      throw conflict('Draft changed after scheduling. Review before running again.');
    const mode = await verify(tx, userId, approve ? 'APPROVE_AND_SUBMIT' : q.modeOverride);
    const result = row.submissionResult as { review?: string; uncertain?: boolean } | null;
    if (result?.uncertain)
      throw conflict('Verify the previous submission directly before editing or retrying.');
    if (
      approve &&
      (!result?.review ||
        row.status !== 'NEEDS_MANUAL_ACTION' ||
        row.submissionMode !== 'REVIEW_BEFORE_SUBMIT' ||
        !row.screenshotKey)
    )
      throw conflict('A fresh review is required.');
    if (row.job.isExpired || row.applyUrl !== row.job.applyUrl)
      throw conflict('Job expired or destination changed.');
    publicUrl(row.applyUrl);
    if (
      await tx.automationTask.count({
        where: {
          userId,
          status: 'RUNNING',
          taskType: {
            in: browserModes,
          },
        },
      })
    )
      throw conflict('Another application is running.');
    const task = await tx.automationTask.create({
      data: {
        userId,
        taskType: mode,
        status: 'RUNNING',
        startedAt: new Date(),
        payload: { applicationId: id },
      },
    });
    assertOwnership(userId, task);
    await tx.application.update({
      where: { id, userId },
      data: {
        status: 'IN_PROGRESS',
        submissionMode: approve ? 'REVIEW_BEFORE_SUBMIT' : (mode as SubmissionMode),
        submissionResult: Prisma.DbNull,
        errorMessage: null,
      },
    });
    return { row, mode, task, review: result?.review };
  });
  const steps = ['Preflight checks passed.'];
  async function ensureCurrentTask(tx: Prisma.TransactionClient) {
    const active = await tx.automationTask.findFirst({
      where: { userId, id: task.id, status: 'RUNNING' },
      select: { id: true },
    });
    if (!active) throw conflict('Run is no longer active.');
  }
  const beforeClick = async () => {
    await serial(userId, async (tx) => {
      await ensureCurrentTask(tx);
      await verify(tx, userId, mode);
      const current = await find(userId, id, tx);
      if (
        current.status !== 'IN_PROGRESS' ||
        current.job.isExpired ||
        current.job.applyUrl !== row.applyUrl ||
        current.resumeVersionId !== row.resumeVersionId
      )
        throw conflict('Application changed.');
    });
  };
  let outcome: Outcome;
  try {
    outcome = await execute({
      url: row.applyUrl,
      data: await inputs(userId, row),
      mode,
      steps,
      review,
      beforeClick,
    });
  } catch (error) {
    outcome = {
      reason:
        error instanceof Pause ? error.message : 'Unable to verify destination or browser inputs.',
    };
  }
  let screenshotKey: string | null = null;
  if (outcome.shot)
    try {
      screenshotKey = await saveShot(userId, outcome.shot);
    } catch {
      steps.push('Screenshot storage unavailable.');
      if (outcome.review) {
        outcome.review = undefined;
        outcome.reason = 'Screenshot unavailable. Run review again.';
      }
    }
  const status = outcome.submitted ? 'SUBMITTED' : 'NEEDS_MANUAL_ACTION';
  try {
    await serial(userId, async (tx) => {
      await ensureCurrentTask(tx);
      const current = await find(userId, id, tx);
      if (current.status !== 'IN_PROGRESS') throw conflict('Run state changed.');
      if (outcome.submitted) {
        await quota(tx, userId);
        await tx.usageCredit.update({
          where: { userId },
          data: { dailyApplicationsUsed: { increment: 1 } },
        });
      }
      const now = new Date();
      await tx.application.update({
        where: { userId, id },
        data: {
          status,
          screenshotKey,
          confirmationCode: outcome.code ?? null,
          errorMessage: outcome.reason,
          appliedAt: outcome.submitted ? now : null,
          submissionResult:
            outcome.review && screenshotKey
              ? { review: outcome.review }
              : outcome.uncertain
                ? { uncertain: true }
                : Prisma.DbNull,
        },
      });
      await tx.automationTask.update({
        where: { userId, id: task.id },
        data: { status, errorMessage: outcome.reason, completedAt: now },
      });
      steps.push(outcome.reason ?? 'Submission confirmed.');
      await tx.automationLog.createMany({
        data: steps.map((message, i) => ({
          userId,
          taskId: task.id,
          taskUserId: userId,
          message,
          level: outcome.reason && i === steps.length - 1 ? 'WARN' : 'INFO',
          createdAt: new Date(task.createdAt.getTime() + i),
        })),
      });
    });
  } catch (error) {
    // A commit acknowledgement may have been lost. Never delete a committed shot or replay a click.
    const recovered = await recoverRuns(userId, task.id).catch(() => 0);
    if (recovered) await discard(userId, screenshotKey);
    throw error;
  }
  if (outcome.submitted)
    notify(userId, 'Application submitted', row.job.title + ' was submitted successfully.');
  else
    notify(
      userId,
      'Application needs manual action',
      row.job.title + ' — ' + (outcome.reason ?? 'Review the application.'),
    );
  await discard(userId, row.screenshotKey);
  return detail(userId, id);
}
