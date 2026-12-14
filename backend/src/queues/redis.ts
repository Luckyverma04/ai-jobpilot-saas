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
  return {
    host: u ? u.hostname.replace(/^\[|\]$/g, '') : env.REDIS_HOST,
    port: u ? Number(u.port || 6379) : env.REDIS_PORT,
    username: u?.username ? decodeURIComponent(u.username) : undefined,
    password: u ? decodeURIComponent(u.password) || undefined : env.REDIS_PASSWORD || undefined,
    db: u ? Number(u.pathname.slice(1) || 0) : 0,
    ...(u?.protocol === 'rediss:' || env.REDIS_TLS ? { tls: {} } : {}),
    connectTimeout: 1200,
  };
}
export type Envelope = { userId: string; taskId: string };
export async function withConnection<T>(fn: (redis: Redis) => Promise<T>): Promise<T> {
  const redis = new Redis({
    ...options(),
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    commandTimeout: 2200,
    retryStrategy: () => null,
  });
  redis.on('error', () => {});
  try {
    await redis.connect();
    return await fn(redis);
  } finally {
    redis.disconnect();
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
