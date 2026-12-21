import { runMaintenanceCycle } from './modules/job-sources/sources.service.js';
import { disconnectPrisma } from './config/prisma.js';
import { closeRedis } from './queues/redis.js';
import { env } from './config/env.js';
try {
  if (!env.ENABLE_JOB_SYNC_SCHEDULER) throw Error('Scheduler disabled');
  const result = await runMaintenanceCycle();
  console.log(JSON.stringify(result));
  if (!result.acquired || result.result?.rematch.failed || result.result?.syncErrors)
    process.exitCode = 1;
} catch {
  console.error('Maintenance unavailable. Check scheduler configuration and database.');
  process.exitCode = 1;
} finally {
  closeRedis();
  await disconnectPrisma();
}
