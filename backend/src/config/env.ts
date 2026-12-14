import dotenv from 'dotenv';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test') dotenv.config();

function validUrl(value: string, protocols: string[], originOnly = false): boolean {
  try {
    const url = new URL(value);
    return Boolean(url.hostname) && protocols.includes(url.protocol)
      && (!originOnly || value === url.origin);
  } catch {
    return false;
  }
}

const optionalPostgresUrl = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val === '' ? undefined : val))
  .refine(
    (val) => val === undefined || validUrl(val, ['postgres:', 'postgresql:']),
    { message: 'Must be a valid PostgreSQL connection string (postgresql:// or postgres://)' }
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    APP_NAME: z.string().trim().min(1).default('AI JobPilot API'),
    APP_VERSION: z.string().trim().min(1).default('0.1.0'),
    CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:5173')
      .transform(value => value.split(',').map(origin => origin.trim().replace(/\/$/, '')))
      .refine(origins => origins.every(origin => validUrl(origin, ['http:', 'https:'], true)),
        'Expected comma-separated HTTP(S) origins'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: optionalPostgresUrl,
    DIRECT_URL: optionalPostgresUrl,
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production' && !data.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required in production mode',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const formatted = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration: ${formatted}`);
}

export const env = {
  ...parsed.data,
  corsOrigins: parsed.data.CORS_ORIGIN,
  isDatabaseConfigured: Boolean(parsed.data.DATABASE_URL),
};
