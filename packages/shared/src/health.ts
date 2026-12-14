import { z } from 'zod';
import type { HealthCheckData } from './types.js';

const check = z.object({
  status: z.enum(['up', 'unconfigured', 'down']),
  message: z.string(),
  latencyMs: z.number().nonnegative().optional(),
});

export const healthSchema = z.object({
  status: z.enum(['ok', 'degraded', 'down']),
  service: z.string(),
  version: z.string(),
  environment: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.string().datetime(),
  checks: z.object({
    api: check.extend({ status: z.literal('up') }),
    database: check,
  }),
}).refine(({ status, checks }) =>
  status === ({ up: 'ok', unconfigured: 'degraded', down: 'down' })[checks.database.status]
) satisfies z.ZodType<HealthCheckData>;
