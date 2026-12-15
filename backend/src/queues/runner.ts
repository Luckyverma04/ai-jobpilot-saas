import { startWorkers } from './workers.js';
import { startScheduler } from '../modules/job-sources/sources.service.js';
import { disconnectPrisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';
if (!env.ENABLE_BULLMQ_WORKERS) {
  logger.warn('Set ENABLE_BULLMQ_WORKERS=true in the worker environment to start consumers.');
} else {
  const close = startWorkers();
  const stopScheduler = startScheduler();
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => process.exit(1), 150000);
    timeout.unref();
    try {
      stopScheduler();
      await close();
      await disconnectPrisma();
    } finally {
      clearTimeout(timeout);
    }
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
