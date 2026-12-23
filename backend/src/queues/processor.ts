import { notify } from '../modules/notifications/notifications.service.js';
import { UnrecoverableError } from 'bullmq';
import { QueueName } from '@jobpilot/shared';
import { AppError } from '../utils/AppError.js';
import { assertOwnership } from '../utils/assertOwnership.js';
import { serial, generate } from '../modules/applications/applications.service.js';
import { run } from '../modules/automation/automation.service.js';
import { assertAutoApply, autoApplyOff } from '../modules/automation/killSwitch.js';
import { env } from '../config/env.js';
import { score } from '../modules/matching/matching.service.js';
import { syncOne, syncAll } from '../modules/job-sources/sources.service.js';
import { envelope, record, schemas, stored } from './tasks.js';
import { db, isAdmin } from '../modules/auth/session.js';
import type { Envelope } from './redis.js';

export async function dispatch(userId: string, name: QueueName, raw: unknown, revision?: string) {
  switch (name) {
    case QueueName.JOB_SYNC: {
      const { sourceId } = schemas.JOB_SYNC.parse(raw);
      const results = sourceId ? [await syncOne(sourceId)] : await syncAll();
      if (results.some((r) => r.errors.length))
        throw new AppError(502, 'SYNC_FAILED', 'Source sync failed. Check source health.');
      break;
    }
    case QueueName.JOB_MATCHING:
      await score(userId, schemas.JOB_MATCHING.parse(raw));
      break;
    case QueueName.APPLICATION_PREP:
      await generate(userId, schemas.APPLICATION_PREP.parse(raw));
      break;
    case QueueName.BROWSER_AUTOMATION: {
      assertAutoApply();
      const request = schemas.BROWSER_AUTOMATION.parse(raw);
      if (!revision || !request.modeOverride)
        throw new AppError(409, 'MISSING_REVIEW', 'Review this draft before scheduling again.');
      const result = await run(userId, request, false, revision);
      if (result.status !== 'SUBMITTED')
        return result.errorMessage ?? 'Check the application timeline.';
    }
  }
  return null;
}
async function transition(
  ref: Envelope,
  name: QueueName,
  status: string,
  message: string,
  attempt: number,
) {
  const changed = await db().$transaction(async (tx) => {
    const row = await tx.automationTask.findFirst({
      where: { id: ref.taskId, userId: ref.userId, taskType: name, status: 'RUNNING' },
    });
    if (!row) return;
    assertOwnership(ref.userId, row);
    await record(tx, ref, status, message, attempt);
    return true;
  });
  if (changed && status === 'FAILED')
    notify(ref.userId, 'Background task failed', name.replaceAll('_', ' ') + ' — ' + message);
}
export async function processTask(
  name: QueueName,
  data: unknown,
  jobId: string | undefined,
  attempt = 1,
  max = 3,
) {
  const ref = envelope.parse(data);
  if (jobId !== ref.taskId) throw new UnrecoverableError('Invalid task identity');
  const { userId, taskId } = ref;
  const payload = await serial(userId, async (tx) => {
    const row = await tx.automationTask.findFirst({
      where: { userId, id: taskId, taskType: name },
    });
    assertOwnership(userId, row);
    if (!['RUNNING', 'QUEUED', 'DELAYED'].includes(row.status)) return;
    const account = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (!account.emailVerified || (name === QueueName.JOB_SYNC && !isAdmin(account))) {
      await record(tx, ref, 'NEEDS_MANUAL_ACTION', 'Account authorization changed.', attempt);
      return;
    }
    if (row.status === 'RUNNING') {
      await record(
        tx,
        ref,
        'NEEDS_MANUAL_ACTION',
        'Interrupted run. Check results before starting again.',
        attempt,
      );
      return;
    }
    if (!['QUEUED', 'DELAYED'].includes(row.status)) return;
    // A browser run queued before the switch was turned off is refused, never executed.
    if (name === QueueName.BROWSER_AUTOMATION && !env.ENABLE_AUTO_APPLY) {
      const { message, code } = autoApplyOff();
      await record(tx, ref, 'FAILED', `${message} (${code})`, attempt);
      return;
    }
    const p = await tx.jobPreference.findUnique({ where: { userId } });
    assertOwnership(userId, p);
    if (p.automationState !== 'ACTIVE') {
      await record(
        tx,
        ref,
        'NEEDS_MANUAL_ACTION',
        'Skipped because automation is ' + p.automationState + '.',
        attempt,
      );
      return;
    }
    await record(tx, ref, 'RUNNING', 'Started attempt ' + attempt + '.', attempt);
    return row.payload;
  });
  if (payload === undefined) return;
  let reason: string | null;
  try {
    const { input, revision } = stored.parse(payload);
    reason = await dispatch(userId, name, input, revision);
  } catch (error) {
    const operational = error instanceof AppError;
    const transient = operational
      ? error.statusCode >= 500 || error.statusCode === 429
      : error instanceof Error &&
        [
          'ETIMEDOUT',
          'ECONNRESET',
          'ECONNREFUSED',
          'EAI_AGAIN',
          'P1001',
          'P1002',
          'P2024',
        ].includes(String((error as NodeJS.ErrnoException).code));
    const retry = transient && attempt < max && name !== QueueName.BROWSER_AUTOMATION;
    const message = operational
      ? error.message
      : transient
        ? 'Temporary network or database error.'
        : 'Task execution failed. Check the request and retry.';
    const blocked = operational && error.statusCode === 409;
    await transition(
      ref,
      name,
      retry ? 'DELAYED' : blocked ? 'NEEDS_MANUAL_ACTION' : 'FAILED',
      message +
        (retry
          ? ' Retrying with backoff.'
          : transient && attempt >= max
            ? ' Retry limit reached.'
            : ''),
      attempt,
    );
    if (retry) throw new Error(message);
    if (!blocked) throw new UnrecoverableError(message);
    return;
  }
  await transition(
    ref,
    name,
    reason ? 'NEEDS_MANUAL_ACTION' : 'COMPLETED',
    reason ?? 'Task completed.',
    attempt,
  );
}
// Covers errors before the claim or after dispatch, without replaying a side effect.
export async function exhausted(
  name: QueueName,
  data: unknown,
  id: string | undefined,
  attempt: number,
) {
  const ref = envelope.safeParse(data);
  if (!ref.success || ref.data.taskId !== id) return;
  const { userId, taskId } = ref.data;
  const failed = await serial(userId, async (tx) => {
    const row = await tx.automationTask.findFirst({
      where: {
        userId,
        id: taskId,
        taskType: name,
        status: { in: ['QUEUED', 'DELAYED', 'RUNNING'] },
      },
    });
    if (!row) return;
    assertOwnership(userId, row);
    await record(
      tx,
      ref.data,
      row.status === 'RUNNING' ? 'NEEDS_MANUAL_ACTION' : 'FAILED',
      'Worker stopped after retries. Verify the last result.',
      attempt,
    );
    return row.status !== 'RUNNING';
  });
  if (failed)
    notify(userId, 'Background task failed', name.replaceAll('_', ' ') + ' stopped after retries.');
}
