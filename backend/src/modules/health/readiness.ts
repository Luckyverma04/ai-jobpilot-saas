import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { chromium } from 'playwright';
import { DeploymentReadinessSchema } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { buildSuccessResponse } from '../../utils/apiResponse.js';
import { checkSystemHealth } from './health.service.js';
import { health } from '../../queues/redis.js';
export const getReadiness = asyncHandler(async (req, res) => {
  const redisConfigured = !!(env.REDIS_URL || process.env.REDIS_HOST || env.ENABLE_BULLMQ_WORKERS || env.ENABLE_JOB_SYNC_WORKER);
  const [system, redis, playwrightAvailable] = await Promise.all([
    checkSystemHealth(),
    (env.ENABLE_BULLMQ_WORKERS || env.ENABLE_JOB_SYNC_WORKER) ? health() : null,
    access(chromium.executablePath(), constants.X_OK).then(
      () => true,
      () => false,
    ),
  ]);
  const s3Configured = !!(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
  const check = (name: string, configured: boolean, ok: boolean, required = false) => ({
    name,
    status: !configured ? 'unconfigured' : ok ? 'ready' : 'unavailable',
    required,
  });
  const payload = DeploymentReadinessSchema.parse({
    environment: env.NODE_ENV,
    databaseConfigured: env.isDatabaseConfigured,
    redisConfigured,
    openaiConfigured: !!env.OPENAI_API_KEY,
    ollamaConfigured: !!env.OLLAMA_BASE_URL,
    s3Configured,
    playwrightAvailable,
    checks: [
      check(
        'database',
        env.isDatabaseConfigured,
        system.payload.checks.database.status === 'up',
        true,
      ),
      ...(redis ? [check('redis', redisConfigured, redis.redisConnected, true)] : []),
      check(
        'workers',
        env.ENABLE_BULLMQ_WORKERS || !!redis?.workersEnabled,
        !!redis?.workersEnabled,
        env.ENABLE_BULLMQ_WORKERS,
      ),
      check(
        'private storage configuration',
        s3Configured,
        s3Configured,
        env.NODE_ENV === 'production',
      ),
      check(
        'Email configuration',
        !!(env.BREVO_API_KEY || env.SMTP_HOST),
        !!(env.SMTP_FROM || env.BREVO_FROM),
        env.NODE_ENV === 'production',
      ),
      check('Chromium executable', true, playwrightAvailable),
    ],
  });
  const ready = payload.checks.every((c) => !c.required || c.status === 'ready');
  res.status(ready ? 200 : 503).json(buildSuccessResponse(payload, req.requestId));
});
