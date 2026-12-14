import type { HealthCheckData, ServiceCheckResult } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { getPrismaClient } from '../../config/prisma.js';

export async function checkSystemHealth(): Promise<{
  httpStatus: number;
  payload: HealthCheckData;
}> {
  const databaseCheck = await checkDatabase();

  const overallStatus =
    databaseCheck.status === 'up'
      ? 'ok'
      : databaseCheck.status === 'unconfigured'
        ? 'degraded'
        : 'down';

  const httpStatus = databaseCheck.status === 'down' ? 503 : 200;

  return {
    httpStatus,
    payload: {
      status: overallStatus,
      service: env.APP_NAME,
      version: env.APP_VERSION,
      environment: env.NODE_ENV,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: {
        api: {
          status: 'up',
          message: 'Express API server is responding',
        },
        database: databaseCheck,
      },
    },
  };
}

async function checkDatabase(): Promise<ServiceCheckResult> {
  const startedAt = performance.now();
  let timeout: NodeJS.Timeout | undefined;
  try {
    const prisma = getPrismaClient();
    if (!prisma) return { status: 'unconfigured', message: 'Database is not configured.' };

    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Probe timed out')), 5000);
      }),
    ]);
    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - startedAt),
      message: 'Connected to PostgreSQL via Prisma',
    };
  } catch {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - startedAt),
      message: 'Database is unavailable.',
    };
  } finally {
    clearTimeout(timeout);
  }
}
