import type { PrismaClient } from '@prisma/client';
import {
  type AiVendor,
  type FreeLimitMeterDto,
  type FreeLimitsResponseDto,
  type FreeLimitStatus,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getDateKeyForVendor } from '../ai/budget.js';
import {
  ALL_AI_VENDORS,
  envDailyBudgetForVendor,
  envKeyForVendor,
  VENDOR_SPECS,
} from '../ai/catalog.js';
import { ALERT_TIMEOUT_MS, boundedAlert, sendAdminAlert } from './alerts.js';

export function evaluateMeterStatus(
  used: number | null,
  limit: number | null,
): { percent: number | null; status: FreeLimitStatus } {
  if (used === null || limit === null || !Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
    return { percent: null, status: 'unknown' };
  }
  const ratio = Math.max(0, used) / limit;
  const percent = Math.min(100, Math.floor(ratio * 100));
  const status: FreeLimitStatus = ratio >= 1 ? 'full' : ratio >= 0.8 ? 'warning' : 'ok';
  return { percent, status };
}

function makeMeter(params: {
  key: string;
  name: string;
  unit: string;
  used: number | null;
  limit: number | null;
  disabled?: boolean;
}): FreeLimitMeterDto {
  const effectiveLimit =
    !params.disabled && params.limit !== null && params.limit > 0 ? params.limit : null;
  const evaluated = evaluateMeterStatus(params.used, effectiveLimit);
  const { percent } = evaluated;
  const status = params.disabled ? 'disabled' : evaluated.status;
  return {
    key: params.key,
    name: params.name,
    unit: params.unit,
    used: params.used,
    limit: effectiveLimit,
    percent,
    status,
  };
}

const JOB_API_METERS = [
  {
    key: 'job_adzuna_in',
    sourceKey: 'adzuna_in',
    name: 'Job API: Adzuna India',
    limit: () => env.ADZUNA_DAILY_BUDGET,
  },
  {
    key: 'job_jooble_in',
    sourceKey: 'jooble_in',
    name: 'Job API: Jooble India',
    limit: () => env.JOOBLE_DAILY_BUDGET,
  },
  {
    key: 'job_jsearch',
    sourceKey: 'jsearch',
    name: 'Job API: JSearch',
    limit: () => env.JSEARCH_DAILY_BUDGET,
  },
] as const;

async function safeMeasure<T>(
  label: string,
  fn: () => Promise<T>,
  onFailure?: () => void,
): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    onFailure?.();
    logger.warn?.(
      { meter: label, code: (err as { code?: string })?.code },
      'Free limit meter measurement failed',
    );
    return null;
  }
}

export async function collectFreeLimitMeters(
  db: PrismaClient | null | undefined,
  now = new Date(),
  onMeasureFailure?: () => void,
): Promise<FreeLimitMeterDto[]> {
  const measure = <T>(label: string, fn: () => Promise<T>) =>
    safeMeasure(label, fn, onMeasureFailure);
  const utcDateStr = now.toISOString().slice(0, 10);
  const utcDayDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const meters: FreeLimitMeterDto[] = [];

  // 1. Daily emails sent across all configured providers
  const emailLimit = env.EMAIL_DAILY_LIMIT > 0 ? env.EMAIL_DAILY_LIMIT : null;
  const emailsUsed = db
    ? await measure('email', async () => {
        const agg = await db.emailSendDaily.aggregate({
          where: { day: utcDayDate },
          _sum: { count: true },
        });
        return Math.max(0, Number(agg._sum.count ?? 0));
      })
    : null;
  meters.push(
    makeMeter({
      key: 'email',
      name: 'Emails today',
      unit: 'emails',
      used: emailsUsed,
      limit: emailLimit,
    }),
  );

  // 2. Database storage vs DB_STORAGE_LIMIT_MB
  const dbLimitMb = env.DB_STORAGE_LIMIT_MB > 0 ? env.DB_STORAGE_LIMIT_MB : null;
  const dbUsedMb = db
    ? await measure('db_storage', async () => {
        const rows = await db.$queryRaw<{ bytes: bigint | number | null }[]>`
          SELECT pg_database_size(current_database()) AS bytes
        `;
        return Math.max(0, Math.round(Number(rows?.[0]?.bytes ?? 0) / 1_048_576));
      })
    : null;
  meters.push(
    makeMeter({
      key: 'db_storage',
      name: 'Database storage',
      unit: 'MB',
      used: dbUsedMb,
      limit: dbLimitMb,
    }),
  );

  // 3. AI provider daily request budgets (respecting DB control-center budget overrides)
  const dbAiConfigs = db
    ? await measure('ai_configs', () =>
        db.aiProviderConfig.findMany({
          select: {
            vendor: true,
            dailyRequestBudget: true,
            enabled: true,
            encryptedApiKey: true,
            baseUrl: true,
          },
        }),
      )
    : null;
  const aiConfigMap = new Map((dbAiConfigs ?? []).map((c) => [c.vendor, c]));

  const geminiPoolKeys =
    db && !env.GEMINI_API_KEY
      ? await measure('ai_gemini_keys', () => db.geminiApiKey.count({ where: { enabled: true } }))
      : null;
  // A free vendor nobody has given a key is not in use. If the database could not be read, the
  // vendor stays listed rather than silently disappearing.
  const hasKey = (vendor: AiVendor) =>
    Boolean(envKeyForVendor(vendor)) ||
    Boolean(aiConfigMap.get(vendor)?.encryptedApiKey) ||
    !dbAiConfigs ||
    (vendor === 'gemini' && geminiPoolKeys !== 0);

  const vendorsToReport: AiVendor[] = ALL_AI_VENDORS.filter((vendor) => {
    if (vendor === 'ollama') {
      return Boolean(env.OLLAMA_BASE_URL || aiConfigMap.get(vendor)?.baseUrl?.trim());
    }
    if (!VENDOR_SPECS[vendor].isPaid) return hasKey(vendor);
    const cfgBudget = aiConfigMap.get(vendor)?.dailyRequestBudget ?? envDailyBudgetForVendor(vendor);
    return cfgBudget > 0;
  });

  for (const vendor of vendorsToReport) {
    const cfg = aiConfigMap.get(vendor);
    const budget = cfg?.dailyRequestBudget ?? envDailyBudgetForVendor(vendor);
    const effectiveLimit = budget > 0 ? budget : null;
    const dateKey = getDateKeyForVendor(vendor, now);
    const used = db
      ? await measure(`ai_${vendor}`, async () => {
          const row = await db.aiProviderUsage.findUnique({
            where: { vendor_dateKey_pool: { vendor, dateKey, pool: 'ALL' } },
            select: { reservedCount: true, requestCount: true },
          });
          return Math.max(0, row?.reservedCount ?? 0, row?.requestCount ?? 0);
        })
      : null;
    meters.push(
      makeMeter({
        key: `ai_${vendor}`,
        name: `AI: ${VENDOR_SPECS[vendor].name}`,
        unit: 'requests',
        used,
        limit: effectiveLimit,
        disabled: cfg ? !cfg.enabled : false,
      }),
    );
  }

  // 4. Job discovery external API daily budgets
  for (const spec of JOB_API_METERS) {
    const rawLimit = spec.limit();
    const effectiveLimit = rawLimit > 0 ? rawLimit : null;
    const used = db
      ? await measure(spec.key, async () => {
          const row = await db.aiProviderUsage.findUnique({
            where: {
              vendor_dateKey_pool: {
                vendor: `job_api:${spec.sourceKey}`,
                dateKey: utcDateStr,
                pool: 'JOB_API',
              },
            },
            select: { reservedCount: true, requestCount: true },
          });
          return Math.max(0, row?.reservedCount ?? 0, row?.requestCount ?? 0);
        })
      : null;
    meters.push(
      makeMeter({
        key: spec.key,
        name: spec.name,
        unit: 'requests',
        used,
        limit: effectiveLimit,
      }),
    );
  }

  return meters;
}

export async function getFreeLimitsReport(
  db: PrismaClient | null | undefined,
  now = new Date(),
): Promise<FreeLimitsResponseDto> {
  const meters = await collectFreeLimitMeters(db, now);
  return {
    checkedAt: now.toISOString(),
    meters,
  };
}

export async function evaluateAndAlertMeters(
  meters: FreeLimitMeterDto[],
  deadline?: number,
): Promise<{
  checked: number;
  warned: number;
  full: number;
  errors: number;
}> {
  let checked = 0;
  let warned = 0;
  let full = 0;
  let errors = 0;

  for (const meter of meters) {
    try {
      if (meter.used === null || meter.limit === null || meter.limit <= 0) {
        continue;
      }
      const ratio = meter.used / meter.limit;
      // No room left for another send: stop before claiming its 6-hour slot.
      if (ratio >= 0.8 && deadline !== undefined && deadline - Date.now() < ALERT_TIMEOUT_MS) {
        logger.warn?.('Free limit alerts stopped near the maintenance deadline');
        break;
      }
      checked += 1;
      if (ratio >= 1) {
        full += 1;
        await boundedAlert(
          sendAdminAlert(
            `free-limit-full:${meter.key}`,
            `AI JobPilot: ${meter.name} reached 100% of free limit`,
            `${meter.name} has reached ${meter.used}/${meter.limit} ${meter.unit} (${meter.percent ?? 100}%). Check the Free limits panel in Admin -> Sources & Billing.`,
          ),
        );
      } else if (ratio >= 0.8) {
        warned += 1;
        await boundedAlert(
          sendAdminAlert(
            `free-limit:${meter.key}`,
            `AI JobPilot: ${meter.name} reached ${meter.percent ?? 80}% of free limit`,
            `${meter.name} has reached ${meter.used}/${meter.limit} ${meter.unit} (${meter.percent ?? 80}%). Check the Free limits panel in Admin -> Sources & Billing.`,
          ),
        );
      }
    } catch (err) {
      errors += 1;
      logger.warn?.(
        { meter: meter.key, code: (err as { code?: string })?.code },
        'Free limit alert check failed for meter',
      );
    }
  }

  return { checked, warned, full, errors };
}

/**
 * Hourly maintenance step: checks each enabled free limit and sends deduplicated 80% / 100%
 * admin alerts. It never throws, so the run carries on; any `errors` mark the run PARTIAL with
 * FREE_LIMIT_CHECK_FAILED. `errors` counts both meters that could not be measured and alerts that failed.
 */
export async function checkFreeLimitsAndAlert(
  db: PrismaClient | null | undefined,
  now = new Date(),
  deadline?: number,
): Promise<{ checked: number; warned: number; full: number; errors: number }> {
  try {
    let unmeasured = 0;
    const meters = await collectFreeLimitMeters(db, now, () => {
      unmeasured += 1;
    });
    const result = await evaluateAndAlertMeters(meters, deadline);
    return { ...result, errors: result.errors + unmeasured };
  } catch (err) {
    logger.warn?.(
      { code: (err as { code?: string })?.code },
      'Free limit maintenance check failed',
    );
    return { checked: 0, warned: 0, full: 0, errors: 1 };
  }
}
