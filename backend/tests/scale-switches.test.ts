import { QueueName } from '@jobpilot/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fakes = vi.hoisted(() => ({
  clients: [] as { url?: string; ranked: number; listed: number; disconnected: boolean }[],
  workers: [] as string[],
  heartbeats: 0,
}));
vi.mock('@prisma/client', async (original) => ({
  ...(await original<typeof import('@prisma/client')>()),
  PrismaClient: class {
    url?: string;
    ranked = 0;
    listed = 0;
    disconnected = false;
    constructor(options: { datasourceUrl?: string }) {
      this.url = options.datasourceUrl;
      fakes.clients.push(this);
    }
    job = {
      findMany: async (args: { select?: unknown }) => {
        if (!args.select) this.listed++;
        return [];
      },
    };
    jobMatch = {
      findMany: async () => {
        this.listed++;
        return [];
      },
    };
    discoveryProfile = { findUnique: async () => null };
    userProfile = { findUnique: async () => null };
    $queryRaw = async (strings: readonly string[]) => {
      // The per-request context read stays on the primary and is not the ranked list query.
      if (!strings.join('').includes('AS pending')) this.ranked++;
      return [];
    };
    async $disconnect() {
      this.disconnected = true;
    }
  },
}));
vi.mock('../src/modules/job-preferences/preferences.service.js', () => ({
  preferences: async () => ({ jobTitles: [] }),
  readPreferences: async () => ({ jobTitles: [] }),
}));
vi.mock('bullmq', async (original) => ({
  ...(await original<typeof import('bullmq')>()),
  Worker: class {
    constructor(public name: string) {
      fakes.workers.push(name);
    }
    on() {}
    isRunning() {
      return true;
    }
    isPaused() {
      return false;
    }
    async close() {}
  },
}));
vi.mock('../src/queues/redis.js', async (original) => ({
  ...(await original<typeof import('../src/queues/redis.js')>()),
  withConnection: async (fn: (redis: unknown) => unknown) =>
    fn({
      zremrangebyscore: async () => {},
      zadd: async () => {
        fakes.heartbeats++;
      },
      expire: async () => {},
      zrem: async () => {},
    }),
}));

import { env, parseEnv } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';
import { disconnectPrisma, getPrismaClient, getReadPrismaClient } from '../src/config/prisma.js';
import { db, readDb, resetReadFallback, withReadFallback } from '../src/modules/auth/session.js';
import { search } from '../src/modules/jobs/jobs.service.js';
import { feed } from '../src/modules/matching/matching.service.js';
import { startWorkers } from '../src/queues/workers.js';

const base = {
  NODE_ENV: 'test',
  JWT_ACCESS_SECRET: 'a'.repeat(48),
  JWT_REFRESH_SECRET: 'b'.repeat(48),
};
const primaryUrl = 'postgresql://user:x@primary.invalid/app';
const readUrl = 'postgresql://user:x@replica.invalid/app';
const original = { ...env };

beforeEach(() => {
  Object.assign(env, { DATABASE_URL: primaryUrl, isDatabaseConfigured: true });
});
afterEach(async () => {
  resetReadFallback();
  vi.useRealTimers();
  await disconnectPrisma();
  Object.assign(env, original);
  fakes.clients.length = 0;
  fakes.workers.length = 0;
  fakes.heartbeats = 0;
  vi.restoreAllMocks();
});

describe('environment', () => {
  it('treats DATABASE_READ_URL as optional and validates it', () => {
    expect(parseEnv(base).DATABASE_READ_URL).toBeUndefined();
    expect(parseEnv({ ...base, DATABASE_READ_URL: '' }).DATABASE_READ_URL).toBeUndefined();
    expect(parseEnv({ ...base, DATABASE_READ_URL: readUrl }).DATABASE_READ_URL).toBe(readUrl);
    expect(() => parseEnv({ ...base, DATABASE_READ_URL: 'nope' })).toThrow(/DATABASE_READ_URL/);
  });

  it('parses WORKER_QUEUES, with empty meaning all', () => {
    expect(parseEnv(base).WORKER_QUEUES).toEqual([]);
    expect(parseEnv({ ...base, WORKER_QUEUES: '  ' }).WORKER_QUEUES).toEqual([]);
    expect(
      parseEnv({ ...base, WORKER_QUEUES: ' JOB_SYNC, JOB_MATCHING,,JOB_SYNC' }).WORKER_QUEUES,
    ).toEqual([QueueName.JOB_SYNC, QueueName.JOB_MATCHING]);
    expect(() => parseEnv({ ...base, WORKER_QUEUES: 'JOB_SYNC,job-mail' })).toThrow(
      /WORKER_QUEUES.*Unknown queue name "job-mail".*JOB_MATCHING/,
    );
  });
});

describe('read database', () => {
  it('uses the primary when DATABASE_READ_URL is unset', () => {
    const primary = getPrismaClient();
    expect(getReadPrismaClient()).toBe(primary);
    expect(readDb()).toBe(primary);
    expect(fakes.clients).toHaveLength(1);
  });

  it('builds one distinct client on the read URL and disconnects it', async () => {
    env.DATABASE_READ_URL = readUrl;
    const replica = getReadPrismaClient();
    expect(replica).not.toBe(getPrismaClient());
    expect(getReadPrismaClient()).toBe(replica);
    expect(readDb()).toBe(replica);
    expect(fakes.clients.map((c) => c.url)).toEqual([readUrl, primaryUrl]);
    await disconnectPrisma();
    expect(fakes.clients.every((c) => c.disconnected)).toBe(true);
  });

  it('fails like db() when no database is configured', () => {
    env.isDatabaseConfigured = false;
    env.DATABASE_READ_URL = readUrl;
    expect(() => db()).toThrow('Service unavailable');
    expect(() => readDb()).toThrow('Service unavailable');
  });

  it('falls back to the primary on connection errors and warns once', async () => {
    env.DATABASE_READ_URL = readUrl;
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    const replica = readDb();
    for (const error of [{ code: 'P1001' }, { name: 'PrismaClientInitializationError' }]) {
      resetReadFallback();
      warn.mockClear();
      const used: unknown[] = [];
      const result = await withReadFallback(async (client) => {
        used.push(client);
        if (client === replica) throw Object.assign(new Error('down'), error);
        return 'primary';
      });
      expect(result).toBe('primary');
      expect(used).toEqual([replica, db()]);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  });

  it('skips the replica for a minute after it fails, then tries it again', async () => {
    vi.useFakeTimers();
    env.DATABASE_READ_URL = readUrl;
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    const replica = readDb();
    let replicaUp = false;
    const used: unknown[] = [];
    const run = async (client: unknown) => {
      used.push(client);
      if (client === replica && !replicaUp) {
        throw Object.assign(new Error('down'), { code: 'P1001' });
      }
      return 'ok';
    };
    await withReadFallback(run);
    expect(used).toEqual([replica, db()]);
    used.length = 0;
    vi.advanceTimersByTime(59_000);
    await withReadFallback(run);
    expect(used).toEqual([db()]);
    used.length = 0;
    replicaUp = true;
    vi.advanceTimersByTime(2_000);
    await withReadFallback(run);
    expect(used).toEqual([replica]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not retry query errors', async () => {
    env.DATABASE_READ_URL = readUrl;
    const run = vi.fn(async () => {
      throw Object.assign(new Error('bad query'), { code: 'P2010' });
    });
    await expect(withReadFallback(run)).rejects.toThrow('bad query');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('routes only the job and match lists to the read database', async () => {
    env.DATABASE_READ_URL = readUrl;
    const replica = readDb() as unknown as (typeof fakes.clients)[number];
    const primary = db() as unknown as (typeof fakes.clients)[number];
    const query = { page: 1, limit: 20, sort: 'RELEVANCE' as const };
    const counts = () => [replica.ranked, replica.listed, primary.ranked, primary.listed];

    await search('user', query as never);
    expect(counts()).toEqual([1, 1, 0, 0]);
    await feed('user', query as never);
    expect(counts()).toEqual([2, 2, 0, 0]);
    // Saved view (read right after saving) and digest windows stay on the primary.
    await search('user', { ...query, savedOnly: true } as never);
    await search('user', query as never, { since: new Date(0) });
    expect(counts()).toEqual([2, 2, 2, 2]);
  });
});

describe('queue-specific workers', () => {
  it.each([
    ['all queues by default', [], ['job-sync', 'job-matching', 'application-prep', 'browser-automation']],
    ['only the selected queues', [QueueName.JOB_MATCHING, QueueName.JOB_SYNC], ['job-sync', 'job-matching']],
  ])('starts %s and reports ready', async (_label, selected, expected) => {
    Object.assign(env, { DISABLE_SCHEDULED_JOBS: false, WORKER_QUEUES: selected });
    const close = startWorkers(true);
    await vi.waitFor(() => expect(fakes.heartbeats).toBe(1));
    expect(fakes.workers).toEqual(expected);
    await close();
  });
});
