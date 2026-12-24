import { randomUUID } from 'node:crypto';
import { Worker, UnrecoverableError } from 'bullmq';
import { QueueName } from '@jobpilot/shared';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';
import { captureError } from '../config/monitoring.js';
import {
  options,
  prefix,
  channel,
  names,
  withConnection,
  heartbeatKey,
  type Envelope,
} from './redis.js';
import { processTask, exhausted } from './processor.js';

export function startWorkers(enabled = env.ENABLE_BULLMQ_WORKERS) {
  const active = enabled && !env.DISABLE_SCHEDULED_JOBS;
  const instance = randomUUID();
  // WORKER_QUEUES narrows what this process consumes; producers can still enqueue every queue.
  const selected = env.WORKER_QUEUES.length
    ? names.filter((name) => env.WORKER_QUEUES.includes(name))
    : names;
  const cleanup = new Set<Promise<void>>();
  const workers: Worker<Envelope>[] = [];
  let stopping = false,
    offline = false;
  const warn = () => {
    if (!offline) logger.warn('Queue connection unavailable. Direct API routes remain available.');
    offline = true;
  };
  function create(name: QueueName) {
    const worker = new Worker<Envelope>(
      channel(name),
      async (job) => {
        if (job.name !== name) throw new UnrecoverableError('Queue mismatch');
        await processTask(name, job.data, job.id, job.attemptsMade + 1, job.opts.attempts ?? 3);
      },
      {
        prefix,
        connection: { ...options(), maxRetriesPerRequest: null },
        concurrency: name === QueueName.BROWSER_AUTOMATION || name === QueueName.JOB_SYNC ? 1 : 2,
      },
    );
    worker.on('error', warn);
    worker.on('failed', (job, error) => {
      if (
        job &&
        (error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 3))
      ) {
        const work = exhausted(name, job.data, job.id, job.attemptsMade).catch(() =>
          logger.warn('Failed to reconcile exhausted queue task'),
        );
        cleanup.add(work);
        void work.finally(() => cleanup.delete(work));
        // UnrecoverableError marks an expected refusal; anything else is unexpected.
        if (!(error instanceof UnrecoverableError)) captureError(error);
      }
    });
    return worker;
  }
  async function tick() {
    try {
      await withConnection(async (redis) => {
        if (stopping) return;
        // A constructor failure must not strand the remaining queue names.
        for (const name of selected)
          if (!workers.some((worker) => worker.name === channel(name))) workers.push(create(name));
        if (
          workers.length === selected.length &&
          workers.every((w) => w.isRunning() && !w.isPaused())
        ) {
          const now = Date.now();
          await redis.zremrangebyscore(heartbeatKey, '-inf', now);
          await redis.zadd(heartbeatKey, now + 45000, instance);
          await redis.expire(heartbeatKey, 60);
          if (offline) logger.info('Queue connection restored');
          offline = false;
        }
      });
    } catch {
      warn();
    }
  }
  let pending = active ? tick() : Promise.resolve();
  const timer = active
    ? setInterval(() => {
        pending = pending.then(tick);
      }, 15000)
    : undefined;
  return async () => {
    stopping = true;
    clearInterval(timer);
    await pending;
    if (workers.length)
      await withConnection((redis) => redis.zrem(heartbeatKey, instance)).catch(() => {});
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled(cleanup);
  };
}

/**
 * Dedicated job-sync-only BullMQ consumer that never starts Auto-Apply or unrelated workers.
 */
export function startSyncWorker(enabled = env.ENABLE_JOB_SYNC_WORKER) {
  if (env.DISABLE_SCHEDULED_JOBS || !enabled || env.ENABLE_BULLMQ_WORKERS || env.NODE_ENV === 'test') {
    return async () => {};
  }
  const cleanup = new Set<Promise<void>>();
  let worker: Worker<Envelope> | null = null;
  let stopping = false;
  let offline = false;

  const warn = () => {
    if (!offline) logger.warn('Job sync queue connection unavailable.');
    offline = true;
  };

  async function ensure() {
    if (stopping || worker?.isRunning()) return;
    try {
      await withConnection(async (redis) => {
        if (stopping || (await redis.ping()) !== 'PONG') return;
        if (!worker) {
          worker = new Worker<Envelope>(
            channel(QueueName.JOB_SYNC),
            async (job) => {
              if (job.name !== QueueName.JOB_SYNC) throw new UnrecoverableError('Queue mismatch');
              await processTask(
                QueueName.JOB_SYNC,
                job.data,
                job.id,
                job.attemptsMade + 1,
                job.opts.attempts ?? 3,
              );
            },
            {
              prefix,
              connection: { ...options(), maxRetriesPerRequest: null },
              concurrency: 1,
            },
          );
          worker.on('error', warn);
          worker.on('failed', (job, error) => {
            if (
              job &&
              (error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 3))
            ) {
              const work = exhausted(QueueName.JOB_SYNC, job.data, job.id, job.attemptsMade).catch(
                () => logger.warn('Failed to reconcile exhausted job sync task'),
              );
              cleanup.add(work);
              void work.finally(() => cleanup.delete(work));
            }
          });
        }
        offline = false;
      });
    } catch {
      warn();
    }
  }

  let pending = ensure();
  const timer = setInterval(() => {
    pending = pending.then(ensure);
  }, 15_000);
  timer.unref();

  return async () => {
    stopping = true;
    clearInterval(timer);
    await pending;
    if (worker) await worker.close();
    await Promise.allSettled(cleanup);
  };
}
