import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { runMaintenanceCycle } from '../job-sources/sources.service.js';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Only Vercel Cron, or another caller that knows CRON_SECRET, may start scheduled work. */
export function authorizeCron(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.set('Allow', 'GET, POST');
    throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  }
  const secret = env.CRON_SECRET;
  if (!secret) throw new AppError(404, 'NOT_FOUND', 'Not found');
  const match = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  if (!match || !timingSafeEqual(digest(match[1]!), digest(secret)))
    throw new AppError(401, 'UNAUTHORIZED', 'Unauthorized');
}

export const maintenanceRouter = Router();

maintenanceRouter.all(
  '/run',
  limit(30),
  endpoint(async (req, res) => {
    authorizeCron(req, res);
    // CRON_SECRET also starts Gmail synchronization, so it must not switch on the job provider sync by itself.
    if (!env.ENABLE_MAINTENANCE_CRON) return { status: 'DISABLED' };
    const started = Date.now();
    try {
      const out = await runMaintenanceCycle({ trigger: 'http', deadlineMs: 45_000, leaseMs: 90_000 });
      if (!out.acquired || !out.result) return { status: 'SKIPPED' };
      return { status: out.result.status, runId: out.result.runId, durationMs: Date.now() - started };
    } catch {
      logger.warn('HTTP maintenance run failed');
      throw new AppError(500, 'MAINTENANCE_FAILED', 'Maintenance failed');
    }
  }),
);
