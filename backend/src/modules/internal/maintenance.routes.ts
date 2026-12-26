import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { runMaintenanceCycle } from '../job-sources/sources.service.js';
import { sendAdminAlert } from '../monitoring/alerts.js';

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

/** Steps stop starting new work after this (each checks the deadline between units of work). */
export const MAINTENANCE_BUDGET_MS = 42_000;
/** The route always answers by now, under Vercel's 60 s function limit. */
export const MAINTENANCE_WATCHDOG_MS = 52_000;

export const maintenanceRouter = Router();

maintenanceRouter.all(
  '/run',
  limit(30),
  endpoint(async (req, res) => {
    authorizeCron(req, res);
    // CRON_SECRET also starts Gmail synchronization, so it must not switch on the job provider sync by itself.
    if (env.DISABLE_SCHEDULED_JOBS || !env.ENABLE_MAINTENANCE_CRON) return { status: 'DISABLED' };
    const started = Date.now();
    const cycle = runMaintenanceCycle({ trigger: 'http', deadlineMs: MAINTENANCE_BUDGET_MS, leaseMs: 90_000 });
    // Answer before the platform's hard limit (60 s on Vercel) even if one step overruns, so the
    // outcome is always logged. Work still in flight is finished by the next run.
    let timer: NodeJS.Timeout | undefined;
    const watchdog = new Promise<'TIMEOUT'>((resolve) => {
      timer = setTimeout(() => resolve('TIMEOUT'), MAINTENANCE_WATCHDOG_MS);
    });
    try {
      const out = await Promise.race([cycle, watchdog]);
      if (out === 'TIMEOUT') {
        cycle.catch(() => logger.warn('HTTP maintenance run failed after the watchdog answered'));
        logger.warn({ durationMs: Date.now() - started }, 'Maintenance still running at the watchdog limit');
        return { status: 'TIMED_OUT', durationMs: Date.now() - started };
      }
      if (!out.acquired || !out.result) return { status: 'SKIPPED' };
      logger.info({ ...out.result, durationMs: Date.now() - started }, 'Maintenance run finished');
      const { status, problems, runId } = out.result;
      return { status, problems, runId, durationMs: Date.now() - started };
    } catch (error) {
      logger.warn({ code: (error as { code?: string })?.code, message: (error as Error)?.message?.slice(0, 200) }, 'HTTP maintenance run failed');
      throw new AppError(500, 'MAINTENANCE_FAILED', 'Maintenance failed');
    } finally {
      clearTimeout(timer);
    }
  }),
);

maintenanceRouter.all(
  '/alert',
  limit(10),
  endpoint(async (req, res) => {
    authorizeCron(req, res);
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }
    const kind =
      req.body && typeof req.body === 'object' && 'event' in req.body
        ? String((req.body as { event?: unknown }).event ?? '')
        : 'backup-failed';
    if (kind !== 'backup-failed') {
      throw new AppError(400, 'INVALID_ALERT_EVENT', 'Unsupported alert event');
    }
    const sent = await sendAdminAlert(
      'nightly-backup',
      'AI JobPilot: nightly database backup failed',
      'The nightly GitHub Actions database backup workflow failed. Inspect the workflow logs in GitHub Actions and verify production/standby database health.',
    );
    return { notified: sent };
  }),
);
