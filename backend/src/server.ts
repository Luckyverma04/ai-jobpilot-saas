import { closeRedis } from './queues/redis.js';
import { startWorkers, startSyncWorker } from './queues/workers.js';
import { startScheduler } from './modules/job-sources/sources.service.js';
import { startAiNotificationScheduler } from './modules/ai/geminiPool.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { disconnectPrisma } from './config/prisma.js';
import { createApp } from './app.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(
    {
      port: env.PORT,
      environment: env.NODE_ENV,
      databaseConfigured: env.isDatabaseConfigured,
    },
    `${env.APP_NAME} listening on http://localhost:${env.PORT}`,
  );
});

const stopWorkers = startWorkers();
const stopSyncWorker = startSyncWorker();
const stopScheduler = startScheduler();
const stopAiAlerts = startAiNotificationScheduler();
let closing = false;
function shutdown(signal: string): void {
  if (closing) return;
  closing = true;
  stopScheduler();
  stopAiAlerts();
  const draining = Promise.allSettled([stopWorkers(), stopSyncWorker()]);
  logger.info({ signal }, 'Draining requests');
  const deadline = setTimeout(() => process.exit(1), 150_000);
  deadline.unref();
  server.close((error) => {
    if (error) process.exitCode = 1;
    void draining
      .then(() => {
        closeRedis();
        return disconnectPrisma();
      })
      .catch(() => {
        logger.error('Database disconnect failed');
        process.exitCode = 1;
      })
      .finally(() => clearTimeout(deadline));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
