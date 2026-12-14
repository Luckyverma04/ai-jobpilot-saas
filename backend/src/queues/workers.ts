import { randomUUID } from 'node:crypto';
import { Worker, UnrecoverableError } from 'bullmq';
import { QueueName } from '@jobpilot/shared';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';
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
  const instance = randomUUID();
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
      }
    });
    return worker;
  }
  async function tick() {
    try {
      await withConnection(async (redis) => {
        if (stopping) return;
        if (!workers.length) for (const name of names) workers.push(create(name));
        if (
          workers.length === names.length &&
          workers.every((w) => w.isRunning() && !w.isPaused())
        ) {
          const now = Date.now();
          await redis.zremrangebyscore(heartbeatKey, '-inf', now);
          await redis.zadd(heartbeatKey, now + 18000, instance);
          await redis.expire(heartbeatKey, 30);
          if (offline) logger.info('Queue connection restored');
          offline = false;
        }
      });
    } catch {
      warn();
    }
  }
  let pending = enabled ? tick() : Promise.resolve();
  const timer = enabled
    ? setInterval(() => {
        pending = pending.then(tick);
      }, 6000)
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
