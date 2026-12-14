import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type Prisma } from '@prisma/client';
import {
  QueueName,
  EnqueueJobSyncSchema,
  EnqueueMatchingSchema,
  EnqueueApplicationPrepSchema,
  EnqueueBrowserAutomationSchema,
  type QueueReceiptDto,
  type QueueStatusDto,
} from '@jobpilot/shared';
import { assertOwnership } from '../utils/assertOwnership.js';
import { AppError } from '../utils/AppError.js';
import { db } from '../modules/auth/session.js';
import {
  serial,
  find,
  editable,
  conflict,
  logDto,
} from '../modules/applications/applications.service.js';
import { owned } from '../modules/resumes/resume.service.js';
import { preferences } from '../modules/job-preferences/preferences.service.js';
import { verify } from '../modules/automation/automation.service.js';
import { health, names, publish, unavailable, type Envelope } from './redis.js';

export const schemas = {
  JOB_SYNC: EnqueueJobSyncSchema,
  JOB_MATCHING: EnqueueMatchingSchema,
  APPLICATION_PREP: EnqueueApplicationPrepSchema,
  BROWSER_AUTOMATION: EnqueueBrowserAutomationSchema,
};
export const envelope = z.strictObject({ userId: z.string().uuid(), taskId: z.string().uuid() });
export const stored = z.strictObject({
  input: z.unknown(),
  key: z.string(),
  revision: z.string().optional(),
});
export const live = ['QUEUED', 'RUNNING', 'DELAYED'];
export async function record(
  tx: Prisma.TransactionClient,
  ref: Envelope,
  status: string,
  message: string,
  attempt = 0,
) {
  const { userId, taskId } = ref;
  const failed = status === 'FAILED' || status === 'NEEDS_MANUAL_ACTION';
  const row = await tx.automationTask.update({
    where: { userId, id: taskId },
    data: {
      status,
      errorMessage: failed ? message : null,
      ...(status === 'RUNNING' ? { startedAt: new Date() } : {}),
      completedAt: live.includes(status) ? null : new Date(),
    },
  });
  assertOwnership(userId, row);
  await tx.automationLog.create({
    data: {
      userId,
      taskId,
      taskUserId: userId,
      message,
      level: failed || status === 'DELAYED' ? 'WARN' : 'INFO',
      meta: { queue: row.taskType, attempt, status },
    },
  });
}
export async function enqueue(
  userId: string,
  queue: QueueName,
  raw: unknown,
): Promise<QueueReceiptDto> {
  const input = schemas[queue].parse(raw);
  const pref = await preferences(userId);
  if ('resumeId' in input && input.resumeId) await owned(db(), userId, input.resumeId);
  if ('applicationId' in input) await find(userId, input.applicationId);
  if (pref.automationState !== 'ACTIVE')
    throw conflict('Automation is ' + pref.automationState + '.');
  if (!(await health()).redisConnected) throw unavailable();
  const result = await serial(userId, async (tx) => {
    const current = await tx.jobPreference.findUnique({ where: { userId } });
    assertOwnership(userId, current);
    if (current.automationState !== 'ACTIVE')
      throw conflict('Automation is ' + current.automationState + '.');
    let revision: string | undefined;
    if ('applicationId' in input) {
      const row = await find(userId, input.applicationId, tx);
      editable(row);
      const mode = await verify(tx, userId, input.modeOverride);
      if (mode === 'APPROVE_AND_SUBMIT') throw conflict('Approve from the review screen.');
      input.modeOverride = mode;
      revision = row.updatedAt.toISOString();
    }
    if ('jobIds' in input && input.jobIds) input.jobIds = [...new Set(input.jobIds)].sort();
    const key = createHash('sha256')
      .update(JSON.stringify([userId, queue, input, revision]))
      .digest('hex');
    const prior = await tx.automationTask.findFirst({
      where: {
        userId,
        taskType: queue,
        status: { in: live },
        payload: { path: ['key'], equals: key },
      },
    });
    if (prior) {
      assertOwnership(userId, prior);
      return { id: prior.id, duplicate: true, status: prior.status };
    }
    const task = await tx.automationTask.create({
      data: {
        userId,
        taskType: queue,
        status: 'QUEUED',
        payload: { input, ...(revision ? { revision } : {}), key },
      },
    });
    assertOwnership(userId, task);
    await record(tx, { userId, taskId: task.id }, 'QUEUED', 'Queued for background execution.');
    return { id: task.id, duplicate: false, status: task.status };
  });
  const ref = { userId, taskId: result.id };
  if (result.status === 'QUEUED')
    try {
      await publish(queue, ref);
    } catch {
      if (!result.duplicate)
        await serial(userId, async (tx) => {
          const task = await tx.automationTask.findFirst({
            where: { userId, id: ref.taskId, status: 'QUEUED' },
          });
          if (task) {
            assertOwnership(userId, task);
            await record(
              tx,
              ref,
              'FAILED',
              'Redis could not accept the task. Retry when connected.',
            );
          }
        });
      throw unavailable();
    }
  return { queue, taskId: ref.taskId, jobId: ref.taskId, deduplicated: result.duplicate };
}
export async function status(userId: string) {
  const where = { userId, taskType: { in: names } };
  const [state, groups, rows] = await Promise.all([
    health(),
    db().automationTask.groupBy({ by: ['taskType', 'status'], where, _count: true }),
    db().automationTask.findMany({
      where,
      orderBy: [{ completedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: 25,
      include: { logs: { where: { userId, taskUserId: userId }, orderBy: { createdAt: 'asc' } } },
    }),
  ]);
  const queues = names.map((name) => {
    const count = (s: string) =>
      groups.find((g) => g.taskType === name && g.status === s)?._count ?? 0;
    return {
      name,
      counts: {
        WAITING: count('QUEUED'),
        ACTIVE: count('RUNNING'),
        COMPLETED: count('COMPLETED'),
        FAILED: count('FAILED'),
        DELAYED: count('DELAYED'),
        PAUSED: count('NEEDS_MANUAL_ACTION'),
      },
    };
  });
  const tasks = rows.map((row) => {
    assertOwnership(userId, row);
    const { id, taskType, status, createdAt, errorMessage } = row;
    return {
      id,
      taskType,
      status,
      createdAt: createdAt.toISOString(),
      errorMessage,
      logs: row.logs.map((l) => ({ ...logDto(userId, l), createdAt: l.createdAt.toISOString() })),
    };
  });
  return { ...state, queues, tasks } satisfies QueueStatusDto;
}
