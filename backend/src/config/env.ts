import dotenv from 'dotenv';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test') dotenv.config();

function validUrl(value: string, protocols: string[], originOnly = false): boolean {
  try {
    const url = new URL(value);
    return (
      Boolean(url.hostname) &&
      !url.hostname.includes('*') &&
      protocols.includes(url.protocol) &&
      (!originOnly || value === url.origin)
    );
  } catch {
    return false;
  }
}

const optionalPostgresUrl = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val === '' ? undefined : val))
  .refine((val) => val === undefined || validUrl(val, ['postgres:', 'postgresql:']), {
    message: 'Must be a valid PostgreSQL connection string (postgresql:// or postgres://)',
  });

const envSchema = z
  .object({
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    SESSION_COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
    ENABLE_BILLING_SANDBOX: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    STRIPE_SECRET_KEY: z.string().trim().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
    STRIPE_PRICE_PRO: z.string().trim().optional(),
    STRIPE_PRICE_SCALE: z.string().trim().optional(),
    RAZORPAY_KEY_ID: z.string().trim().optional(),
    RAZORPAY_KEY_SECRET: z.string().trim().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().trim().optional(),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    APP_NAME: z.string().trim().min(1).default('AI JobPilot API'),
    APP_VERSION: z.string().trim().min(1).default('0.1.0'),
    CORS_ORIGIN: z
      .string()
      .trim()
      .min(1)
      .default('http://localhost:5173')
      .transform((value) => value.split(',').map((origin) => origin.trim().replace(/\/$/, '')))
      .refine(
        (origins) => origins.every((origin) => validUrl(origin, ['http:', 'https:'], true)),
        'Expected comma-separated HTTP(S) origins',
      ),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .regex(/^[1-9]\d{0,3}[smhd]$/)
      .default('15m'),
    JWT_REFRESH_EXPIRES_IN: z
      .string()
      .regex(/^[1-9]\d{0,3}[smhd]$/)
      .default('7d'),
    APP_BASE_URL: z
      .string()
      .refine((v) => validUrl(v, ['http:', 'https:'], true))
      .default('http://localhost:5173'),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    SMTP_FROM: z.string().email().optional(),
    MAX_RESUME_SIZE_MB: z.coerce.number().int().min(1).max(25).default(5),
    S3_ENDPOINT: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || validUrl(v, ['https:'])),
    REDIS_URL: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || validUrl(v, ['redis:', 'rediss:']), {
        message: 'Use a redis:// or rediss:// URL only. Omit redis-cli and its flags.',
      }),
    REDIS_HOST: z.string().trim().min(1).default('127.0.0.1'),
    REDIS_PORT: z.coerce.number().int().positive().max(65535).default(6379),
    REDIS_PASSWORD: z.string().optional(),
    REDIS_TLS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    ENABLE_BULLMQ_WORKERS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    ENABLE_JOB_SYNC_SCHEDULER: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    ENABLE_JOB_SYNC_WORKER: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    JOB_SYNC_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(10080).default(60),
    S3_REGION: z.string().trim().min(1).default('auto'),
    S3_BUCKET: z.string().trim().optional(),
    S3_ACCESS_KEY_ID: z.string().trim().optional(),
    S3_SECRET_ACCESS_KEY: z.string().trim().optional(),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    ENABLE_MATCH_AI: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    OLLAMA_BASE_URL: z
      .string()
      .trim()
      .optional()
      .refine((value) => {
        if (!value) return true;
        try {
          const url = new URL(value);
          return (
            ['http:', 'https:'].includes(url.protocol) &&
            ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
            url.origin === value
          );
        } catch {
          return false;
        }
      }, 'Use a loopback origin without a path'),
    OLLAMA_MODEL: z.string().trim().min(1).default('llama3.2'),
    ADMIN_EMAILS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.email())),
    ADZUNA_APP_ID: z.string().trim().optional(),
    ADZUNA_APP_KEY: z.string().trim().optional(),
    JOOBLE_API_KEY: z.string().trim().optional(),
    JSEARCH_API_KEY: z.string().trim().optional(),
    AI_PROVIDER: z
      .enum(['auto', 'openai', 'gemini', 'groq', 'ollama', 'deterministic'])
      .default('auto'),
    GEMINI_API_KEY: z.string().trim().optional(),
    GEMINI_MODEL: z
      .string()
      .regex(/^[\w.-]+$/)
      .default('gemini-3.6-flash'),
    GROQ_API_KEY: z.string().trim().optional(),
    GROQ_MODEL: z.string().trim().min(1).default('llama-3.3-70b-versatile'),
    OPENAI_API_KEY: z.string().trim().optional(),
    OPENAI_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
    DATABASE_URL: optionalPostgresUrl,
    DIRECT_URL: optionalPostgresUrl,
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === 'production' &&
      data.CORS_ORIGIN.some((origin) => !origin.startsWith('https://'))
    )
      ctx.addIssue({ code: 'custom', message: 'Production CORS origins must use HTTPS' });
    const s3 = [data.S3_BUCKET, data.S3_ACCESS_KEY_ID, data.S3_SECRET_ACCESS_KEY];
    if (
      (data.NODE_ENV === 'production' || data.S3_ENDPOINT || s3.some(Boolean)) &&
      !s3.every(Boolean)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Private S3 bucket and both credentials are required together and in production',
      });
    }
    if (
      data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET ||
      Boolean(data.SMTP_USER) !== Boolean(data.SMTP_PASS) ||
      Boolean(data.SMTP_HOST) !== Boolean(data.SMTP_FROM) ||
      (data.NODE_ENV === 'production' &&
        (!data.SMTP_HOST || !data.APP_BASE_URL.startsWith('https://')))
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Use distinct signing keys, paired SMTP settings and HTTPS with SMTP in production',
      });
    }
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
