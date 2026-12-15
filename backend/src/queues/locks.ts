import { randomUUID } from 'node:crypto';
import { withConnection } from './redis.js';

const localLocks = new Set<string>();

export async function withDistributedLock<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ acquired: boolean; mode: 'redis' | 'local'; result?: T }> {
  const namespaced = 'jobpilot:lock:' + key;
  const token = randomUUID();
  let redisLock = false;
  let redisAvailable = false;

  try {
    redisLock = await withConnection(async (redis) => {
      redisAvailable = true;
      const reply = await redis.set(namespaced, token, 'PX', ttlMs, 'NX');
      return reply === 'OK';
    });
  } catch {
    redisAvailable = false;
  }

  if (redisAvailable) {
    if (!redisLock) return { acquired: false, mode: 'redis' };
    try {
      const result = await fn();
      return { acquired: true, mode: 'redis', result };
    } finally {
      await withConnection((redis) =>
        redis.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          namespaced,
          token,
        ),
      ).catch(() => {});
    }
  }

  if (localLocks.has(namespaced)) return { acquired: false, mode: 'local' };
  localLocks.add(namespaced);
  try {
    const result = await fn();
    return { acquired: true, mode: 'local', result };
  } finally {
    localLocks.delete(namespaced);
  }
}
