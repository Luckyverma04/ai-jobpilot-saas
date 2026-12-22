import { PrismaClient } from '@prisma/client';
import { env } from './env.js';
import { logger } from './logger.js';
import { recordDbQuery, summarizeQueryShape } from '../modules/monitoring/metrics.js';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  poolingWarned?: boolean;
};

export function checkDatabasePoolingConfig(
  databaseUrl = env.DATABASE_URL,
  nodeEnv = env.NODE_ENV,
): { warned: boolean; reason?: string } {
  if (nodeEnv !== 'production' || !databaseUrl) {
    return { warned: false };
  }
  try {
    const parsed = new URL(databaseUrl);
    const hasPooler = parsed.searchParams.get('pgbouncer') === 'true';
    const hasLimit = parsed.searchParams.has('connection_limit');
    const hasPoolTimeout = parsed.searchParams.has('pool_timeout');
    if (!hasPooler && !hasLimit && !hasPoolTimeout) {
      const reason =
        'DATABASE_URL in production lacks pooling parameters (e.g. ?pgbouncer=true&connection_limit=1&pool_timeout=20)';
      logger.warn({ poolingHint: 'pgbouncer&connection_limit&pool_timeout' }, reason);
      return { warned: true, reason };
    }
    return { warned: false };
  } catch {
    return { warned: false };
  }
}

export function attachPrismaMonitoring(client: PrismaClient): void {
  const withEvents = client as unknown as {
    $on?: (
      event: 'query',
      cb: (e: { duration: number; query: string; target?: string }) => void,
    ) => void;
  };
  if (typeof withEvents.$on !== 'function') return;
  withEvents.$on('query', (event) => {
    const durationMs = Number.isFinite(event.duration) ? event.duration : 0;
    const slow = durationMs >= env.SLOW_QUERY_MS;
    recordDbQuery({ durationMs, slow });
    if (slow) {
      logger.warn(
        {
          durationMs: Math.round(durationMs),
          thresholdMs: env.SLOW_QUERY_MS,
          queryShape: summarizeQueryShape(event.query),
        },
        'Slow database query detected',
      );
    }
  });
}

/**
 * Returns the shared PrismaClient instance when DATABASE_URL is configured.
 * Returns null in development/test before a Neon/PostgreSQL URL is added.
 */
export function getPrismaClient(): PrismaClient | null {
  if (!env.isDatabaseConfigured) {
    return null;
  }

  if (!globalForPrisma.prisma) {
    if (!globalForPrisma.poolingWarned) {
      globalForPrisma.poolingWarned = true;
      checkDatabasePoolingConfig(env.DATABASE_URL, env.NODE_ENV);
    }
    const client = new PrismaClient({
      datasourceUrl: env.DATABASE_URL,
      log: [{ emit: 'event', level: 'query' }],
    });
    attachPrismaMonitoring(client);
    globalForPrisma.prisma = client;
  }

  return globalForPrisma.prisma;
}

export async function disconnectPrisma(): Promise<void> {
  if (globalForPrisma.prisma) {
    await globalForPrisma.prisma.$disconnect();
    globalForPrisma.prisma = undefined;
  }
}
