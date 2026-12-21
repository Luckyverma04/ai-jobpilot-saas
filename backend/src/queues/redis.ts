import { Redis } from 'ioredis';
import { QueueName } from '@jobpilot/shared';
import { Queue } from 'bullmq';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/AppError.js';

export const names = Object.values(QueueName);
export const channel = (name: QueueName) => name.toLowerCase().replaceAll('_', '-');
export const prefix = 'jobpilot-' + env.NODE_ENV;
export const heartbeatKey = prefix + ':workers';
export const unavailable = () =>
  new AppError(503, 'QUEUE_OFFLINE', 'Redis is offline. Use direct actions or retry later.');
export function options() {
  const u = env.REDIS_URL ? new URL(env.REDIS_URL) : null;
  const db = Number(u?.pathname.slice(1) || 0);
  if (!Number.isSafeInteger(db) || db < 0) throw unavailable();
  return {
    host: u ? u.hostname.replace(/^\[|\]$/g, '') : env.REDIS_HOST,
    port: u ? Number(u.port || 6379) : env.REDIS_PORT,
    username: u?.username ? decodeURIComponent(u.username) : undefined,
    password: u ? decodeURIComponent(u.password) || undefined : env.REDIS_PASSWORD || undefined,
    db,
    ...(u?.protocol === 'rediss:' || env.REDIS_TLS ? { tls: {} } : {}),
    connectTimeout: 1200,
  };
}
export type Envelope = { userId: string; taskId: string };
// Share only short non-blocking commands. BullMQ workers keep their own blocking sockets.
function createClient(key: string) {
  const redis = new Redis({
    ...options(),
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    commandTimeout: 2200,
    retryStrategy: () => null,
  });
  redis.on('error', () => {});
  const ready = redis.connect();
  return { key, redis, ready, users: 0, idle: undefined as NodeJS.Timeout | undefined };
}
let shared: ReturnType<typeof createClient> | undefined;
export function closeRedis() {
  if (!shared) return;
  clearTimeout(shared.idle);
  shared.redis.disconnect();
  shared = undefined;
}
export async function withConnection<T>(fn: (redis: Redis) => Promise<T>): Promise<T> {
  const key = JSON.stringify(options());
  if (!shared || shared.key !== key || shared.redis.status === 'end') {
    if (!shared?.users) closeRedis();
    shared = createClient(key);
  }
  const client = shared;
  clearTimeout(client.idle);
  client.users++;
  try {
    await client.ready;
    return await fn(client.redis);
  } finally {
    if (--client.users === 0) {
      if (client !== shared || client.redis.status !== 'ready') {
        client.redis.disconnect();
        if (client === shared) shared = undefined;
      } else {
        client.idle = setTimeout(() => {
          if (shared === client && !client.users) closeRedis();
        }, 30000);
        client.idle.unref();
      }
    }
  }
}
export async function health() {
  try {
    return await withConnection(async (redis) => ({
      redisConnected: (await redis.ping()) === 'PONG',
      workersEnabled: !!(await redis.zcount(heartbeatKey, Date.now(), '+inf')),
    }));
  } catch {
    return { redisConnected: false, workersEnabled: false };
  }
}
// A completed/missing BullMQ job cannot finish its SQL row after a worker crash.
export async function isOrphan(queue: QueueName, taskId: string) {
  return withConnection(async (connection) => {
    const client = new Queue<Envelope>(channel(queue), { prefix, connection });
    client.on('error', () => logger.warn('Queue reconciliation unavailable'));
    try {
      const state = await client.getJobState(taskId);
      return ['unknown', 'failed', 'completed'].includes(state);
    } finally {
      await client.close();
    }
  });
}
export async function publish(queue: QueueName, data: Envelope) {
  await withConnection(async (connection) => {
    const client = new Queue<Envelope>(channel(queue), { prefix, connection });
    client.on('error', () => logger.warn('Queue publish connection unavailable'));
    try {
      await client.add(queue, data, {
        jobId: data.taskId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 6000 },
        removeOnComplete: 500,
        removeOnFail: 500,
      });
    } finally {
      await client.close();
    }
  });
}
