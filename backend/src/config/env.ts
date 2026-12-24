import dotenv from 'dotenv';
import { z } from 'zod';
import { QueueName } from '@jobpilot/shared';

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

const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val === '' ? undefined : val));

// Which queues a worker process consumes. Empty or unset means all of them.
const queueList = z
  .string()
  .optional()
  .transform((raw) => [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ])
  .pipe(
    z.array(
      z.enum(QueueName, {
        error: (issue) =>
          `Unknown queue name "${String(issue.input)}". Use: ${Object.values(QueueName).join(', ')}`,
      }),
    ),
  );

const boolFlag = (defaultValue: 'true' | 'false') =>
  z
    .string()
    .optional()
    .transform((raw) => {
      const normalized = raw?.trim().toLowerCase();
      if (!normalized) return defaultValue;
      if (normalized === '1' || normalized === 'yes' || normalized === 'on') return 'true';
      if (normalized === '0' || normalized === 'no' || normalized === 'off') return 'false';
      return normalized;
    })
    .pipe(z.enum(['true', 'false']))
    .transform((v) => v === 'true');

const trimmedEnum = <T extends readonly [string, ...string[]]>(
  values: T,
  defaultValue: T[number],
) =>
  z
    .string()
    .optional()
    .transform((raw) => {
      const normalized = raw?.trim().toLowerCase();
      return normalized || defaultValue;
    })
    .pipe(z.enum(values));

const fxFlag = (defaultValue: number) =>
  z.preprocess(
    (raw) => (typeof raw === 'string' && raw.trim() === '' ? undefined : raw),
    z.coerce.number().positive().max(100000).default(defaultValue),
  );
const intFlag = (min: number, max: number, defaultValue: number) =>
  z.preprocess(
    (raw) => {
      if (typeof raw !== 'string') return raw;
      const trimmed = raw.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.coerce.number().int().min(min).max(max).default(defaultValue),
  );

function isValidEncryptionKey(val: string): boolean {
  if (/^[0-9a-fA-F]{64}$/.test(val)) return true;
  try {
    const buf = Buffer.from(val, 'base64');
    return buf.length === 32 && val.length >= 43;
  } catch {
    return false;
  }
}

const envSchema = z
  .object({
    TRUST_PROXY_HOPS: intFlag(0, 5, 0),
    SESSION_COOKIE_SECURE: trimmedEnum(['auto', 'true', 'false'] as const, 'auto'),
    SESSION_COOKIE_SAME_SITE: trimmedEnum(['auto', 'strict', 'lax', 'none'] as const, 'auto'),
    SESSION_COOKIE_DOMAIN: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value : undefined)),
    CORS_ALLOW_RENDER_PREVIEWS: boolFlag('false'),
    EXTRA_ALLOWED_ORIGINS: z
      .string()
      .trim()
      .default('')
      .transform((value) =>
        value
          ? value
              .split(',')
              .map((origin) => origin.trim().replace(/\/$/, ''))
              .filter(Boolean)
          : [],
      )
      .refine(
        (origins) =>
          origins.every((origin) => validUrl(origin, ['http:', 'https:'], true)),
        'EXTRA_ALLOWED_ORIGINS must contain valid HTTP(S) origins',
      ),
    DISABLE_SCHEDULED_JOBS: boolFlag('false'),
    SERVE_FRONTEND: boolFlag('false'),
    SLOW_REQUEST_MS: intFlag(50, 60000, 1000),
    SLOW_QUERY_MS: intFlag(10, 60000, 250),
    // Must stay above the longest AI deadline (resume parsing allows 60s) so work isn't cut off mid-charge.
    REQUEST_TIMEOUT_MS: intFlag(1000, 300000, 90000),
    SHUTDOWN_TIMEOUT_MS: intFlag(1000, 300000, 30000),
    ENABLE_BILLING_SANDBOX: boolFlag('false'),
    ENABLE_LIVE_PAYMENTS: boolFlag('false'),
    REFERRAL_BONUS_CREDITS: intFlag(0, 1000, 20),
    REFERRAL_MONTHLY_CAP: intFlag(1, 100, 5),
    REFERRAL_HOLD_DAYS: intFlag(0, 60, 7),
    GST_RATE_BPS: intFlag(0, 5000, 1800),
    INVOICE_PREFIX: z.string().trim().min(1).max(12).default('JP'),
    BUSINESS_GSTIN: optionalString
      .transform((value) => value?.toUpperCase())
      .refine((v) => v === undefined || /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v), {
        message: 'BUSINESS_GSTIN must be a 15-character GSTIN, or empty',
      }),
    BUSINESS_LEGAL_NAME: optionalString,
    // GST registration date (YYYY-MM-DD, India time). Invoices issued before it never show the GSTIN.
    BUSINESS_GSTIN_FROM: optionalString.refine(
      (v) => v === undefined || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))),
      { message: 'BUSINESS_GSTIN_FROM must be a date like 2027-01-31, or empty' },
    ),
    DUNNING_GRACE_DAYS: intFlag(1, 30, 3),
    USD_TO_INR_PAISE: intFlag(1000, 50000, 8500),
    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    STRIPE_PRICE_PRO: optionalString,
    STRIPE_PRICE_SCALE: optionalString,
    RAZORPAY_KEY_ID: optionalString,
    RAZORPAY_KEY_SECRET: optionalString,
    RAZORPAY_WEBHOOK_SECRET: optionalString,
    NODE_ENV: trimmedEnum(['development', 'test', 'production'] as const, 'development'),
    PORT: intFlag(1, 65535, 4000),
    APP_NAME: z.string().trim().min(1).default('AI JobPilot API'),
    APP_VERSION: z.string().trim().min(1).default('0.1.0'),
    CORS_ORIGIN: z
      .string()
      .trim()
      .min(1)
      .default('http://localhost:5173')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim().replace(/\/$/, ''))
          .filter(Boolean),
      )
      .refine(
        (origins) =>
          origins.length > 0 &&
          origins.every((origin) => {
            if (origin.includes('*.')) {
              const match = /^(https?):\/\/\*\.([a-z0-9.-]+)$/i.exec(origin);
              if (!match?.[1] || !match[2] || !match[2].includes('.')) return false;
              return validUrl(`${match[1].toLowerCase()}://${match[2]}`, ['http:', 'https:'], true);
            }
            return validUrl(origin, ['http:', 'https:'], true);
          }),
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
    BREVO_API_KEY: optionalString,
    BREVO_FROM: z.preprocess(
      (raw) => typeof raw === 'string' ? raw.trim() || undefined : raw,
      z.string().email().optional(),
    ),
    SMTP_BACKUP_HOST: optionalString,
    SMTP_BACKUP_PORT: intFlag(1, 65535, 587),
    SMTP_BACKUP_USER: optionalString,
    SMTP_BACKUP_PASS: optionalString,
    SMTP_BACKUP_FROM: z.string().email().optional(),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: intFlag(1, 65535, 587),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    SMTP_FROM: z.preprocess(
      (raw) => (typeof raw === 'string' && raw.trim() === '' ? undefined : typeof raw === 'string' ? raw.trim() : raw),
      z.string().email().optional(),
    ),
    MAX_RESUME_SIZE_MB: intFlag(1, 25, 4),
    // Kill switch for browser automation. Off unless explicitly enabled.
    ENABLE_AUTO_APPLY: boolFlag('false'),
    S3_ENDPOINT: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || validUrl(v, ['https:'])),
    REDIS_URL: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || (validUrl(v, ['redis:', 'rediss:']) &&
        /^\/?\d*$/.test(new URL(v).pathname) && Number.isSafeInteger(Number(new URL(v).pathname.slice(1)))), {
        message: 'Use a redis:// or rediss:// URL with an optional numeric database index. Omit redis-cli and its flags.',
      }),
    REDIS_HOST: z.string().trim().min(1).default('127.0.0.1'),
    REDIS_PORT: intFlag(1, 65535, 6379),
    REDIS_PASSWORD: z.string().optional(),
    REDIS_TLS: boolFlag('false'),
    ENABLE_BULLMQ_WORKERS: boolFlag('false'),
    ENABLE_JOB_SYNC_SCHEDULER: boolFlag('false'),
    CRON_SECRET: optionalString.refine((v) => v === undefined || v.length >= 32, {
      message: 'CRON_SECRET must be at least 32 characters',
    }),
    ENABLE_MAINTENANCE_CRON: boolFlag('false'),
    ENABLE_JOB_SYNC_WORKER: boolFlag('false'),
    WORKER_QUEUES: queueList,
    JOB_SYNC_INTERVAL_MINUTES: intFlag(1, 10080, 60),
    DIGEST_MAX_EMAILS_PER_RUN: intFlag(1, 500, 50),
    DIGEST_MAX_EMAILS_PER_DAY: intFlag(1, 5000, 250),
    EMAIL_DAILY_LIMIT: intFlag(0, 100000, 300),
    // Phase 25: fixed INR conversion table for approximate salary normalization (no live FX calls).
    SALARY_FX_USD: fxFlag(84),
    SALARY_FX_EUR: fxFlag(91),
    SALARY_FX_GBP: fxFlag(106),
    SALARY_FX_AUD: fxFlag(54),
    SALARY_FX_CAD: fxFlag(60),
    SALARY_FX_SGD: fxFlag(62),
    SALARY_FX_AED: fxFlag(23),
    WATCHLIST_FREE: intFlag(0, 500, 10),
    WATCHLIST_PAID: intFlag(0, 1000, 50),
    S3_REGION: z.string().trim().min(1).default('auto'),
    S3_BUCKET: z.string().trim().optional(),
    S3_ACCESS_KEY_ID: z.string().trim().optional(),
    S3_SECRET_ACCESS_KEY: z.string().trim().optional(),
    S3_FORCE_PATH_STYLE: boolFlag('false'),
    ENABLE_MATCH_AI: boolFlag('true'),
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
    // Optional error monitoring. Nothing is loaded or sent while this is empty.
    SENTRY_DSN: optionalString,
    // Admins without two-factor login are locked out of admin pages. Enrol before turning it on.
    ADMIN_TOTP_REQUIRED: boolFlag('false'),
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
    ADZUNA_APP_ID: optionalString,
    ADZUNA_APP_KEY: optionalString,
    ADZUNA_DAILY_BUDGET: intFlag(0, 1000, 2),
    ADZUNA_MAX_PAGES: intFlag(1, 3, 1),
    // Keyword job APIs search each distinct target role set by users; this caps the searches per sync.
    JOB_SEARCH_MAX_ROLES: intFlag(1, 20, 6),
    // Gmail ingestion never reads email older than this, whatever the admin history setting says.
    EMAIL_SYNC_LOOKBACK_DAYS: intFlag(1, 90, 7),
    // Storage housekeeping run by daily maintenance.
    JOB_RETENTION_DAYS: intFlag(14, 365, 30),
    LOG_RETENTION_DAYS: intFlag(31, 365, 45),
    DB_STORAGE_LIMIT_MB: intFlag(0, 1_000_000, 0),
    JOOBLE_API_KEY: optionalString,
    JOOBLE_IN_API_KEY: optionalString,
    JOOBLE_DAILY_BUDGET: intFlag(0, 1000, 10),
    JSEARCH_API_KEY: optionalString,
    OPENWEBNINJA_API_KEY: optionalString,
    JSEARCH_DAILY_BUDGET: intFlag(0, 1000, 5),
    JSEARCH_MONTHLY_BUDGET: intFlag(0, 10000, 180),
    HIMALAYAS_API_KEY: optionalString,
    CAREERJET_API_KEY: optionalString,
    CAREERJET_REFERER: optionalString,
    ENABLE_REMOTIVE: boolFlag('false'),
    USAGE_RESET_TIMEZONE: z.string().trim().min(1).default('UTC'),
    AI_PROVIDER: trimmedEnum(
      [
        'auto',
        'gemini',
        'groq',
        'openrouter',
        'mistral',
        'deepseek',
        'together',
        'openai',
        'ollama',
        'deterministic',
      ] as const,
      'auto',
    ),
    AI_PROVIDER_PRIORITY: z
      .string()
      .trim()
      .default('gemini,groq,openrouter,mistral,deepseek,together,openai,ollama')
      .transform((s) =>
        s
          .split(',')
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean),
      ),
    AI_CONFIG_ENCRYPTION_KEY: optionalString.refine(
      (val) => val === undefined || isValidEncryptionKey(val),
      {
        message:
          'AI_CONFIG_ENCRYPTION_KEY must be a 64-character hex string or base64-encoded 32-byte key',
      },
    ),
    ENABLE_AI_FAILOVER: boolFlag('true'),
    ENABLE_PAID_AI_PROVIDERS: boolFlag('false'),
    ENABLE_INTERVIEW_PREP: boolFlag('false'),
    ENABLE_INTERVIEW_AI: boolFlag('false'),
    ENABLE_INTERVIEW_RAG: boolFlag('false'),
    ENABLE_INTERVIEW_VOICE: boolFlag('false'),
    ENABLE_INTERVIEW_CODING: boolFlag('false'),
    INTERVIEW_MAX_QUESTIONS: intFlag(1, 20, 5),
    INTERVIEW_MAX_ANSWER_LENGTH: intFlag(200, 12000, 4000),
    INTERVIEW_MAX_SESSION_MINUTES: intFlag(5, 120, 30),
    INTERVIEW_FREE_AI_BATCHES_PER_DAY: intFlag(0, 50, 1),
    INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY: intFlag(0, 100, 3),
    KNOWLEDGE_RETRIEVAL_MODE: trimmedEnum(['keyword', 'hybrid', 'contextvault'] as const, 'keyword'),
    KNOWLEDGE_MAX_RESULTS: intFlag(1, 20, 5),
    KNOWLEDGE_MAX_FILE_SIZE_MB: intFlag(1, 10, 4),
    CONTEXTVAULT_INTERNAL_URL: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || validUrl(v, ['http:', 'https:'], true), {
        message: 'CONTEXTVAULT_INTERNAL_URL must be an HTTP(S) origin',
      }),
    CONTEXTVAULT_INTERNAL_TOKEN: optionalString,
    GITHUB_TOKEN: optionalString,
    GITHUB_APP_ID: optionalString,
    GITHUB_APP_SLUG: optionalString,
    GMAIL_OAUTH_CLIENT_ID: optionalString,
    GMAIL_OAUTH_CLIENT_SECRET: optionalString,
    GITHUB_APP_CLIENT_ID: optionalString,
    GITHUB_APP_CLIENT_SECRET: optionalString,
    GITHUB_APP_PRIVATE_KEY: optionalString,
    GITHUB_MAX_REPO_KB: intFlag(1, 1_000_000, 51200),
    GITHUB_MAX_ARCHIVE_MB: intFlag(1, 100, 15),
    GITHUB_MAX_UNPACKED_MB: intFlag(1, 200, 60),
    GITHUB_ANALYSIS_BUDGET_MS: intFlag(1000, 55000, 25000),
    RESUME_DERIVED_FREE: intFlag(0, 100, 3),
    RESUME_DERIVED_PAID: intFlag(0, 10000, 0),
    AGENT_AI_DAILY_FREE: intFlag(0, 500, 5),
    AGENT_AI_DAILY_PAID: intFlag(0, 5000, 50),
    PROJECT_REPOS_FREE: intFlag(0, 100, 3),
    PROJECT_REPOS_PAID: intFlag(0, 100, 10),
    PROJECT_ANALYSES_PER_DAY: intFlag(1, 100, 5),
    GEMINI_API_KEY: optionalString,
    GEMINI_MODEL: z
      .string()
      .trim()
      .regex(/^[\w.-]+$/)
      .default('gemini-3.6-flash'),
    GEMINI_DAILY_BUDGET: intFlag(0, 100000, 20),
    GROQ_API_KEY: optionalString,
    GROQ_MODEL: z.string().trim().min(1).default('llama-3.3-70b-versatile'),
    GROQ_DAILY_BUDGET: intFlag(0, 100000, 100),
    OPENROUTER_API_KEY: optionalString,
    OPENROUTER_MODEL: z.string().trim().min(1).default('meta-llama/llama-3.3-70b-instruct:free'),
    OPENROUTER_DAILY_BUDGET: intFlag(0, 100000, 50),
    MISTRAL_API_KEY: optionalString,
    MISTRAL_MODEL: z.string().trim().min(1).default('mistral-small-latest'),
    MISTRAL_DAILY_BUDGET: intFlag(0, 100000, 50),
    DEEPSEEK_API_KEY: optionalString,
    DEEPSEEK_MODEL: z.string().trim().min(1).default('deepseek-chat'),
    DEEPSEEK_DAILY_BUDGET: intFlag(0, 100000, 0),
    TOGETHER_API_KEY: optionalString,
    TOGETHER_MODEL: z.string().trim().min(1).default('meta-llama/Llama-3.3-70B-Instruct-Turbo'),
    TOGETHER_DAILY_BUDGET: intFlag(0, 100000, 0),
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
    OPENAI_DAILY_BUDGET: intFlag(0, 100000, 0),
    DATABASE_URL: optionalPostgresUrl,
    DIRECT_URL: optionalPostgresUrl,
    // Optional read replica for job lists and matches. Empty means DATABASE_URL.
    DATABASE_READ_URL: optionalPostgresUrl,
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === 'production' &&
      [...data.CORS_ORIGIN, ...data.EXTRA_ALLOWED_ORIGINS].some(
        (origin) => !origin.startsWith('https://'),
      )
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
      Boolean(data.SMTP_BACKUP_HOST) !== Boolean(data.SMTP_BACKUP_FROM) ||
      Boolean(data.SMTP_BACKUP_USER) !== Boolean(data.SMTP_BACKUP_PASS) ||
      (!!data.SMTP_BACKUP_USER && !data.SMTP_BACKUP_HOST) ||
      (!!data.SMTP_BACKUP_HOST && !data.SMTP_HOST && !data.BREVO_API_KEY) ||
      Boolean(data.SMTP_USER) !== Boolean(data.SMTP_PASS) ||
      (!!data.SMTP_HOST && !data.SMTP_FROM) ||
      (!!data.BREVO_API_KEY && !(data.BREVO_FROM || data.SMTP_FROM)) ||
      (!!data.SMTP_FROM && !data.SMTP_HOST && !data.BREVO_API_KEY) ||
      (data.NODE_ENV === 'production' &&
        ((!data.SMTP_HOST && !data.BREVO_API_KEY) || !data.APP_BASE_URL.startsWith('https://')))
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Use distinct signing keys, valid sender settings and HTTPS with Brevo or SMTP in production',
      });
    }
    if (data.BUSINESS_GSTIN && !data.BUSINESS_GSTIN_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BUSINESS_GSTIN_FROM'],
        message: 'BUSINESS_GSTIN_FROM (the GST registration date) is required when BUSINESS_GSTIN is set',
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

export function parseEnv(source: Record<string, string | undefined>) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  const exactOrigins = new Set<string>();
  const wildcardSuffixes: Array<{ protocol: string; suffix: string }> = [];

  const registerOrigin = (candidate: string) => {
    const clean = candidate.trim().replace(/\/$/, '');
    if (!clean) return;
    if (clean.includes('*.')) {
      const m = /^(https?):\/\/\*\.([a-z0-9.-]+)$/i.exec(clean);
      if (m?.[1] && m[2]) {
        wildcardSuffixes.push({
          protocol: m[1].toLowerCase() + ':',
          suffix: '.' + m[2].toLowerCase(),
        });
      }
      return;
    }
    try {
      const parsed = new URL(clean);
      const normalized = `${parsed.protocol}//${parsed.host}`;
      exactOrigins.add(normalized);
      const host = parsed.hostname.toLowerCase();
      const port = parsed.port ? `:${parsed.port}` : '';
      const isSharedHost =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host.endsWith('.onrender.com') ||
        host.endsWith('.vercel.app');
      if (parsed.protocol === 'https:' && !isSharedHost) {
        if (host.startsWith('www.')) {
          exactOrigins.add(`https://${host.slice(4)}${port}`);
        } else if (host.split('.').length === 2) {
          exactOrigins.add(`https://www.${host}${port}`);
        }
      }
    } catch {
      // Ignore malformed optional external URLs.
    }
  };

  for (const origin of result.data.CORS_ORIGIN) registerOrigin(origin);
  for (const origin of result.data.EXTRA_ALLOWED_ORIGINS) registerOrigin(origin);
  registerOrigin(result.data.APP_BASE_URL);
  if (source.RENDER_EXTERNAL_URL) {
    if (result.data.NODE_ENV !== 'production' || source.RENDER_EXTERNAL_URL.startsWith('https://')) {
      registerOrigin(source.RENDER_EXTERNAL_URL);
    }
  }
  if (result.data.CORS_ALLOW_RENDER_PREVIEWS) {
    wildcardSuffixes.push({ protocol: 'https:', suffix: '.onrender.com' });
  }

  const corsOrigins = [...exactOrigins];
  const isAllowedCorsOrigin = (origin: string): boolean => {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    const normalized = `${parsed.protocol}//${parsed.host}`;
    if (exactOrigins.has(normalized) || corsOrigins.includes(normalized)) return true;
    const hostname = parsed.hostname.toLowerCase();
    return wildcardSuffixes.some(
      (rule) =>
        parsed.protocol === rule.protocol &&
        hostname.endsWith(rule.suffix) &&
        hostname.length > rule.suffix.length &&
        !parsed.port,
    );
  };

  const hasExplicitProxyHops =
    source.TRUST_PROXY_HOPS !== undefined && source.TRUST_PROXY_HOPS.trim() !== '';
  const trustProxyHops = hasExplicitProxyHops
    ? result.data.TRUST_PROXY_HOPS
    : result.data.NODE_ENV === 'production' || Boolean(source.RENDER || source.VERCEL)
      ? 1
      : 0;

  return {
    ...result.data,
    // Vercel rejects request bodies above 4.5 MB, so a larger upload limit cannot be honoured there.
    MAX_RESUME_SIZE_MB: source.VERCEL
      ? Math.min(result.data.MAX_RESUME_SIZE_MB, 4)
      : result.data.MAX_RESUME_SIZE_MB,
    trustProxyHops,
    corsOrigins,
    isAllowedCorsOrigin,
    isDatabaseConfigured: Boolean(result.data.DATABASE_URL),
  };
}

export const env = parseEnv(process.env);
