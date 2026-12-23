import type { Request, Response } from 'express';
import { rateLimit, type IncrementResponse, type Options, type Store } from 'express-rate-limit';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { signalRateLimitFallback } from '../modules/monitoring/alerts.js';
import { options as redisOptions, prefix as redisPrefix } from '../queues/redis.js';
import { asyncHandler } from './asyncHandler.js';
import { buildSuccessResponse } from './apiResponse.js';
import { AppError } from './AppError.js';

let sharedClient: Redis | null = null;
let redisHealthy = false;
let lastProbe = 0;

function getRateLimitRedis(): Redis | null {
  if (
    env.NODE_ENV === 'test' ||
    (!env.REDIS_URL && !process.env.REDIS_HOST)
  )
    return null;
  if (!sharedClient) {
    sharedClient = new Redis({
      ...redisOptions(),
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    sharedClient.on('end', () => {
      redisHealthy = false;
    });
    sharedClient.on('error', () => {
      redisHealthy = false;
    });
    sharedClient.on('ready', () => {
      redisHealthy = true;
    });
  }
  const now = Date.now();
  if (sharedClient.status === 'ready') return sharedClient;
  if (!redisHealthy && now - lastProbe > 15_000) {
    lastProbe = now;
    void sharedClient
      .connect()
      .then(() => {
        redisHealthy = true;
      })
      .catch((error: unknown) => {
        redisHealthy = false;
        // A connect already in progress is not a failure.
        if (!String((error as Error)?.message).includes('already')) signalRateLimitFallback();
      });
  }
  return redisHealthy ? sharedClient : null;
}

let sequence = 0;
export class ResilientRateLimitStore implements Store {
  private windowMs = 15 * 60 * 1000;
  constructor(
    private readonly ns: string,
    private readonly connection: () => Redis | null = getRateLimitRedis,
  ) {}
  private nextSweep = 0;
  readonly localKeys = true;
  get prefix() {
    return this.ns + ':';
  }
  private readonly hits = new Map<string, { totalHits: number; resetTime: Date }>();

  init(options: Options) {
    this.windowMs = options.windowMs;
  }

  private memIncrement(key: string): IncrementResponse {
    const now = Date.now();
    if (now >= this.nextSweep) {
      for (const [k, v] of this.hits) if (v.resetTime.getTime() <= now) this.hits.delete(k);
      this.nextSweep = now + this.windowMs;
    }
    const existing = this.hits.get(key);
    if (!existing || existing.resetTime.getTime() <= now) {
      const entry = { totalHits: 1, resetTime: new Date(now + this.windowMs) };
      this.hits.set(key, entry);
      return entry;
    }
    existing.totalHits += 1;
    return existing;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const client = this.connection();
    if (!client) return this.memIncrement(key);
    const fullKey = `${redisPrefix}:rl:${this.ns}:${key}`;
    try {
      const [totalHits, ttl] = (await client.eval(
        "local n=redis.call('incr',KEYS[1]); local ttl=redis.call('pttl',KEYS[1]); if ttl<0 then redis.call('pexpire',KEYS[1],ARGV[1]);ttl=tonumber(ARGV[1]) end; return {n,ttl}",
        1,
        fullKey,
        this.windowMs,
      )) as [number, number];
      return { totalHits, resetTime: new Date(Date.now() + ttl) };
    } catch {
      redisHealthy = false;
      signalRateLimitFallback();
      return this.memIncrement(key);
    }
  }

  async decrement(key: string): Promise<void> {
    const client = this.connection();
    if (!client) {
      const entry = this.hits.get(key);
      if (entry && entry.totalHits > 0) entry.totalHits -= 1;
      return;
    }
    const fullKey = `${redisPrefix}:rl:${this.ns}:${key}`;
    await client.decr(fullKey).catch(() => {});
  }

  async resetKey(key: string): Promise<void> {
    this.hits.delete(key);
    const client = this.connection();
    if (client) await client.del(`${redisPrefix}:rl:${this.ns}:${key}`).catch(() => {});
  }
}

export function endpoint(fn: (req: Request, res: Response) => Promise<unknown>, status = 200) {
  return asyncHandler(async (req, res) => {
    const data = await fn(req, res);
    res.status(status).json(buildSuccessResponse(data, req.requestId));
  });
}

export const limit = (
  n: number,
  localOnly = false,
  /** Defaults to 15 minutes, counted per IP address. */
  scope: { windowMs?: number; keyGenerator?: (req: Request) => string } = {},
) =>
  rateLimit({
    windowMs: scope.windowMs ?? 15 * 60 * 1000,
    ...(scope.keyGenerator ? { keyGenerator: scope.keyGenerator } : {}),
    limit: n,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new ResilientRateLimitStore(n + '-' + sequence++, localOnly ? () => null : getRateLimitRedis),
    handler: (_req, _res, next) =>
      next(new AppError(429, 'RATE_LIMIT', 'Too many attempts. Try again later.')),
  });
