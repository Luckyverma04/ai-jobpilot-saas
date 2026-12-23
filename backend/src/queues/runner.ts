import { closeRedis } from './redis.js';
import { startSyncWorker, startWorkers } from './workers.js';
import { startScheduler } from '../modules/job-sources/sources.service.js';
import { disconnectPrisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';
import { initMonitoring } from '../config/monitoring.js';
void initMonitoring();
if (!env.ENABLE_BULLMQ_WORKERS) {
  logger.warn('Set ENABLE_BULLMQ_WORKERS=true in the worker environment to start consumers.');
} else {
  const close = startWorkers();
  const stopSyncWorker = startSyncWorker();
  const stopScheduler = startScheduler();
  let stopping = false;
  async function stop(signal: string) {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Draining worker consumers');
    const timeout = setTimeout(() => process.exit(1), env.SHUTDOWN_TIMEOUT_MS);
    timeout.unref();
    try {
      stopScheduler();
      await Promise.allSettled([close(), stopSyncWorker()]);
      closeRedis();
      await disconnectPrisma();
    } finally {
      clearTimeout(timeout);
    }
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
