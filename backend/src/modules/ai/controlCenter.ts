import { redactMailSecrets } from '../auth/mail.js';
import { decryptSecret } from './crypto.js';
import { poolDay } from './geminiPool.js';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import type { Request } from 'express';
import {
  AiControlCenterOverviewSchema,
  AiVendorSchema,
  TestAiProviderResultSchema,
  type AiVendor,
  type CreateGeminiKeyDto,
  type SetAiProviderKeyDto,
  type TestGeminiAlertDto,
  type UpdateAiGlobalSettingsDto,
  type UpdateAiProviderDto,
  type UpdateGeminiKeyDto,
  type UpdatePlanAllowancesDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { health as redisHealth } from '../../queues/redis.js';
import { db, hasFreshLogin } from '../auth/session.js';
import { getConfiguredPlanAllowances } from '../billing/ledger.js';
import {
  ALL_AI_VENDORS,
  VENDOR_SPECS,
  envDailyBudgetForVendor,
  envKeyForVendor,
  envModelForVendor,
  isApprovedFreeOpenRouterModel,
} from './catalog.js';
import { encryptSecret, fingerprintSecret, isEncryptionConfigured, maskSecret } from './crypto.js';
import { getDateKeyForVendor, publishConfigVersionBump } from './budget.js';
import {
  invalidateAiConfigCache,
  loadRuntimeAiConfig,
  resetProviderCircuitBreaker,
} from './provider.js';
import { getEligibleCheckpointCounts } from './checkpoints.js';
import {
  approvalKey,
  grantApproval,
  loadApprovals,
  revokeApproval,
  type ApprovalTarget,
} from './approvals.js';
import { PERSONAL_NEVER } from './privacy.js';
import {
  createGeminiPoolKeyRecord,
  listGeminiPoolOverview,
  safePoolKeyAuditSummary,
  sendDailyGeminiRotationReminder,
} from './geminiPool.js';

/**
 * Passes with the administrator's correct password, or when this session was created by entering
 * the password in the last ten minutes. A refreshed access token does not count.
 */
export async function verifyAdminSensitiveAction(
  req: Request,
  adminUserId: string,
  confirmPassword?: string,
) {
  if (confirmPassword) {
    const user = await db().user.findUniqueOrThrow({
      where: { id: adminUserId },
      select: { passwordHash: true },
    });
    const ok = user.passwordHash ? await bcrypt.compare(confirmPassword, user.passwordHash) : false;
    if (!ok) {
      throw new AppError(401, 'INVALID_PASSWORD', 'Password confirmation failed.');
    }
    return;
  }
  if (await hasFreshLogin(adminUserId, req.sessionFamily)) return;
  throw new AppError(
    403,
    'RECENT_AUTH_REQUIRED',
    'Confirm your administrator password to change sensitive AI provider credentials.',
  );
}

function isMissingSchemaError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === 'P2021' || code === 'P2022';
}

export async function recordAdminAudit(params: {
  adminUserId: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}) {
  await db().adminAuditEvent.create({
    data: {
      id: randomUUID(),
      adminUserId: params.adminUserId,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      summary: params.summary.slice(0, 300),
      metadata: (params.metadata as object) ?? undefined,
    },
  });
}

/** Some vendors' free and default terms allow training on prompts: never approvable. */
function assertApprovable(vendor: AiVendor, input: { personalDataApproved?: boolean }) {
  if (input.personalDataApproved && PERSONAL_NEVER.includes(vendor))
    throw new AppError(
      400,
      'PERSONAL_DATA_NOT_ALLOWED',
      'This provider can never be approved for personal data.',
    );
}

/** Records or withdraws an admin's approval, with its own audit entry. */
async function applyApproval(
  adminUserId: string,
  target: { type: ApprovalTarget; id: string; vendor: AiVendor; keyMask: string | null },
  input: { personalDataApproved?: boolean; personalDataTermsRef?: string | null },
) {
  if (input.personalDataApproved === undefined) return;
  const approved = input.personalDataApproved;
  const termsRef = approved ? (input.personalDataTermsRef ?? '').trim() : null;
  await db()
    .$transaction(async (tx) => {
      // Locking the pool key keeps a withdrawal from racing an in-flight reservation.
      if (target.type === 'GEMINI_KEY')
        await tx.$queryRaw`SELECT "id" FROM "GeminiApiKey" WHERE "id"=${target.id}::uuid FOR UPDATE`;
      if (termsRef) await grantApproval(tx, target.type, target.id, termsRef, adminUserId);
      else
        await tx.aiPersonalDataApproval.deleteMany({
          where: { targetType: target.type, targetId: target.id },
        });
    })
    .catch((err) => {
      if (isMissingSchemaError(err))
        throw new AppError(503, 'MIGRATION_PENDING', 'Apply the pending database migration first.');
      throw err;
    });
  await recordAdminAudit({
    adminUserId,
    action: 'AI_PERSONAL_DATA_APPROVAL',
    targetType: target.type === 'PROVIDER' ? 'AI_PROVIDER' : 'GEMINI_KEY_POOL',
    targetId: target.id,
    summary: `${approved ? 'Approved' : 'Withdrew approval of'} ${VENDOR_SPECS[target.vendor].name} ${target.keyMask ?? ''} for personal data`,
    metadata: { vendor: target.vendor, keyMask: target.keyMask, termsRef, approved },
  });
}

async function bumpConfigVersion(): Promise<number> {
  let configVersion = 2;
  try {
    const row = await db().aiGlobalSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        failoverEnabled: env.ENABLE_AI_FAILOVER,
        paidProvidersEnabled: env.ENABLE_PAID_AI_PROVIDERS,
        emergencyDisableExternalAi: false,
        configVersion: 2,
      },
      update: { configVersion: { increment: 1 } },
      select: { configVersion: true },
    });
    configVersion = row.configVersion;
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    const rows = await db().$queryRaw<{ configVersion: number }[]>`
      INSERT INTO "AiGlobalSettings" (
        "id", "failoverEnabled", "paidProvidersEnabled", "emergencyDisableExternalAi", "configVersion", "updatedAt"
      ) VALUES (
        'default', ${env.ENABLE_AI_FAILOVER}, ${env.ENABLE_PAID_AI_PROVIDERS}, false, 2, NOW()
      )
      ON CONFLICT ("id") DO UPDATE
      SET "configVersion" = "AiGlobalSettings"."configVersion" + 1,
          "updatedAt" = NOW()
      RETURNING "configVersion"
    `;
    configVersion = rows[0]?.configVersion ?? 2;
  }
  invalidateAiConfigCache();
  await publishConfigVersionBump(configVersion);
  return configVersion;
}

function validateOllamaLoopbackUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError(400, 'INVALID_URL', 'Provide a valid loopback Ollama URL.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    throw new AppError(400, 'INVALID_URL', 'Ollama URL must use localhost or 127.0.0.1.');
  }
  return url.origin;
}

// Validates provider credentials with zero-token read-only metadata endpoints before activation.
export async function probeProviderCredentials(params: {
  vendor: AiVendor;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  healthStatus: string;
  message: string;
  model: string;
}> {
  const { vendor } = params;
  const runtime = await loadRuntimeAiConfig(true);
  const existing = runtime.providers.find((p) => p.vendor === vendor);
  const model = params.model || existing?.model || envModelForVendor(vendor);
  if (vendor === 'openrouter' && !isApprovedFreeOpenRouterModel(model))
    throw new AppError(
      400,
      'PAID_MODEL_BLOCKED',
      'Select an approved :free model before testing credentials.',
    );
  const credential =
    vendor === 'ollama'
      ? params.baseUrl?.trim() || existing?.key || env.OLLAMA_BASE_URL || ''
      : params.apiKey?.trim() || existing?.key || envKeyForVendor(vendor) || '';

  if (!credential) {
    return {
      ok: false,
      latencyMs: 0,
      healthStatus: 'UNCONFIGURED',
      message: 'No credential or endpoint configured for this provider.',
      model,
    };
  }

  const start = performance.now();
  try {
    let url = '';
    let headers: Record<string, string> = {};
    if (vendor === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model);
      headers = { 'x-goog-api-key': credential };
    } else if (vendor === 'groq') {
      url = 'https://api.groq.com/openai/v1/models';
      headers = { Authorization: 'Bearer ' + credential };
    } else if (vendor === 'openrouter') {
      url = 'https://openrouter.ai/api/v1/auth/key';
      headers = { Authorization: 'Bearer ' + credential };
    } else if (vendor === 'mistral') {
      url = 'https://api.mistral.ai/v1/models';
      headers = { Authorization: 'Bearer ' + credential };
    } else if (vendor === 'deepseek') {
      url = 'https://api.deepseek.com/models';
      headers = { Authorization: 'Bearer ' + credential };
    } else if (vendor === 'together') {
      url = 'https://api.together.xyz/v1/models';
      headers = { Authorization: 'Bearer ' + credential };
    } else if (vendor === 'openai') {
      url = 'https://api.openai.com/v1/models';
      headers = { Authorization: 'Bearer ' + credential };
    } else {
      const origin = validateOllamaLoopbackUrl(credential);
      url = origin + '/api/tags';
    }

    let res = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers,
    });
    let resolvedModel = model;
    if (vendor === 'gemini' && (res.status === 404 || res.status === 410) && !params.model) {
      const listRes = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=20',
        {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          headers,
        },
      );
      if (listRes.ok) {
        const listJson = (await listRes.json().catch(() => null)) as {
          models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        } | null;
        const available = (listJson?.models ?? [])
          .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
          .map((m) => m.name?.replace(/^models\//, '') ?? '')
          .filter(Boolean);
        const preferred =
          VENDOR_SPECS.gemini.availableModels.find((m) => available.includes(m)) ??
          available.find((m) => m.includes('flash')) ??
          available[0];
        if (preferred) resolvedModel = preferred;
      }
      res = listRes;
    }
    const latencyMs = Math.round(performance.now() - start);

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        latencyMs,
        healthStatus: 'INVALID_CREDENTIALS',
        message: 'Provider rejected the API key (HTTP ' + res.status + ').',
        model: resolvedModel,
      };
    }
    if (res.status === 404 || res.status === 410) {
      return {
        ok: false,
        latencyMs,
        healthStatus: 'DEGRADED',
        message: 'Selected model or endpoint returned HTTP ' + res.status + '.',
        model: resolvedModel,
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        latencyMs,
        healthStatus: 'QUOTA_EXHAUSTED',
        message: 'Provider rate limit or quota reached (HTTP 429).',
        model: resolvedModel,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        healthStatus: 'DEGRADED',
        message: 'Provider health check returned HTTP ' + res.status + '.',
        model: resolvedModel,
      };
    }

    return {
      ok: true,
      latencyMs,
      healthStatus: 'HEALTHY',
      message: 'Verified connection without consuming generation quota.',
      model: resolvedModel,
    };
  } catch {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      healthStatus: 'DEGRADED',
      message: 'Could not reach provider endpoint within 10s.',
      model,
    };
  }
}

export async function getAiControlCenterOverview() {
  const client = db();
  const [
    runtime,
    dbConfigs,
    globalSettings,
    geminiReminderSettings,
    geminiKeyPool,
    recentFailures,
    auditEvents,
    planAllowances,
    redis,
    resumableSummary,
  ] = await Promise.all([
    loadRuntimeAiConfig(true),
    client.aiProviderConfig.findMany(),
    client.aiGlobalSettings
      .findUnique({
        where: { id: 'default' },
        select: { updatedAt: true },
      })
      .catch(() => null),
    client.aiGlobalSettings
      .findUnique({
        where: { id: 'default' },
        select: {
          geminiDailyReminderEnabled: true,
          geminiDailyReminderHourUtc: true,
          geminiAdminAlertEmail: true,
          lastGeminiReminderDateKey: true,
        },
      })
      .catch(() => null),
    listGeminiPoolOverview(),
    client.aiRequestLog.findMany({
      where: { success: false },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
    }),
    client.adminAuditEvent.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 30,
    }),
    getConfiguredPlanAllowances(client),
    !env.REDIS_URL && !process.env.REDIS_HOST
      ? { redisConnected: false, workersEnabled: false }
      : redisHealth().catch(() => ({ redisConnected: false, workersEnabled: false })),
    getEligibleCheckpointCounts(24),
  ]);

  const dateKeys = [...new Set(ALL_AI_VENDORS.map((v) => getDateKeyForVendor(v)))];
  const [dailyRows, monthlyAgg] = await Promise.all([
    client.aiProviderUsage.findMany({
      where: { pool: 'ALL', dateKey: { in: dateKeys } },
    }),
    client.aiProviderUsage.groupBy({
      by: ['vendor'],
      where: {
        pool: 'ALL',
        OR: ALL_AI_VENDORS.map((vendor) => ({
          vendor,
          monthKey: getDateKeyForVendor(vendor).slice(0, 7),
        })),
      },
      _sum: { estimatedCostUsd: true },
    }),
  ]);

  const approvals = await loadApprovals();
  const dbByVendor = new Map(dbConfigs.map((c) => [c.vendor, c]));
  const monthlyByVendor = new Map(
    monthlyAgg.map((m) => [m.vendor, Number((m._sum.estimatedCostUsd ?? 0).toFixed(6))]),
  );

  // Determine active primary provider among enabled, configured, eligible candidates
  const primaryVendor = !runtime.emergencyDisableExternalAi
    ? runtime.providers.find(
        (p) =>
          p.enabled &&
          (env.AI_PROVIDER === 'auto' || env.AI_PROVIDER === p.vendor) &&
          (p.vendor !== 'openrouter' || isApprovedFreeOpenRouterModel(p.model)) &&
          p.cooldownUntil <= Date.now() &&
          Boolean(p.key) &&
          p.dailyRequestBudget > 0 &&
          (!p.isPaid || runtime.paidProvidersEnabled),
      )?.vendor
    : undefined;

  let overallDailyRequests = 0;
  let overallMonthlyEstimatedCostUsd = 0;

  const providers = runtime.providers.map((p) => {
    const spec = VENDOR_SPECS[p.vendor];
    const row = dbByVendor.get(p.vendor);
    const dateKey = getDateKeyForVendor(p.vendor);
    const usage = dailyRows.find((u) => u.vendor === p.vendor && u.dateKey === dateKey);
    const hasKey = Boolean(p.key);
    const keyMask =
      p.vendor === 'ollama'
        ? hasKey
          ? p.key
          : null
        : (row?.keyMask ??
          (envKeyForVendor(p.vendor) ? maskSecret(envKeyForVendor(p.vendor)!) : null));
    const keySource: 'DATABASE' | 'ENV' | 'NONE' = !hasKey ? 'NONE' : p.keySource;

    const observedRequestsToday = usage?.reservedCount ?? 0;
    const successfulCallsToday = usage?.successCount ?? 0;
    const failedCallsToday = usage?.failureCount ?? 0;
    const completed = successfulCallsToday + failedCallsToday;
    const avgLatencyMs = completed > 0 ? Math.round((usage?.totalLatencyMs ?? 0) / completed) : 0;
    const estimatedCostTodayUsd = Number((usage?.estimatedCostUsd ?? 0).toFixed(6));
    const estimatedCostMonthUsd = monthlyByVendor.get(p.vendor) ?? 0;
    overallDailyRequests += observedRequestsToday;
    overallMonthlyEstimatedCostUsd += estimatedCostMonthUsd;

    const healthStatus = !p.enabled
      ? 'DISABLED'
      : !hasKey
        ? 'UNCONFIGURED'
        : ((row?.healthStatus as
            | 'HEALTHY'
            | 'DEGRADED'
            | 'OPEN_CIRCUIT'
            | 'INVALID_CREDENTIALS'
            | 'QUOTA_EXHAUSTED'
            | 'UNCONFIGURED'
            | 'DISABLED') ?? 'HEALTHY');

    const role = !p.enabled
      ? ('DISABLED' as const)
      : p.vendor === primaryVendor
        ? ('PRIMARY' as const)
        : ('BACKUP' as const);

    const termsRef = approvals.get(approvalKey('PROVIDER', p.vendor)) ?? null;
    return {
      personalDataAllowed: !PERSONAL_NEVER.includes(p.vendor),
      personalDataApproved: termsRef !== null,
      personalDataTermsRef: termsRef,
      vendor: p.vendor,
      name: spec.name,
      enabled: p.enabled,
      role,
      priority: p.priority,
      selectedModel: p.model,
      availableModels: spec.availableModels,
      hasApiKey: hasKey,
      keySource,
      keyMask,
      baseUrl: p.vendor === 'ollama' ? p.key || null : null,
      healthStatus,
      isPaid: p.isPaid,
      observedRequestsToday,
      dailyRequestBudget: p.dailyRequestBudget,
      remainingAppBudget: Math.max(0, p.dailyRequestBudget - observedRequestsToday),
      freePoolDailyBudget: p.freePoolDailyBudget,
      premiumPoolDailyBudget: p.premiumPoolDailyBudget,
      monthlySpendLimitUsd: p.monthlySpendLimitUsd,
      estimatedCostTodayUsd,
      estimatedCostMonthUsd,
      successfulCallsToday,
      failedCallsToday,
      inputTokensToday: usage?.inputTokens ?? 0,
      outputTokensToday: usage?.outputTokens ?? 0,
      avgLatencyMs,
      lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
      lastFailureAt: row?.lastFailureAt?.toISOString() ?? null,
      lastError: row?.lastError ?? null,
      lastErrorKind: row?.lastErrorKind ?? null,
      cooldownUntil: p.cooldownUntil > Date.now() ? new Date(p.cooldownUntil).toISOString() : null,
      quotaWindowNote: spec.quotaWindowNote,
    };
  });

  return AiControlCenterOverviewSchema.parse({
    settings: {
      failoverEnabled: runtime.failoverEnabled,
      paidProvidersEnabled: runtime.paidProvidersEnabled,
      emergencyDisableExternalAi: runtime.emergencyDisableExternalAi,
      geminiDailyReminderEnabled: geminiReminderSettings?.geminiDailyReminderEnabled ?? true,
      geminiDailyReminderHourUtc: geminiReminderSettings?.geminiDailyReminderHourUtc ?? 9,
      geminiAdminAlertEmail: geminiReminderSettings?.geminiAdminAlertEmail ?? null,
      lastGeminiReminderDateKey: geminiReminderSettings?.lastGeminiReminderDateKey ?? null,
      configVersion: runtime.configVersion,
      updatedAt: globalSettings?.updatedAt?.toISOString() ?? null,
    },
    encryptionConfigured: isEncryptionConfigured(),
    redisAvailable: Boolean(redis.redisConnected),
    overallDailyRequests,
    overallMonthlyEstimatedCostUsd: Number(overallMonthlyEstimatedCostUsd.toFixed(6)),
    providers,
    geminiKeyPool,
    resumableSummary,
    recentFailures: recentFailures.map((f) => ({
      id: f.id,
      operation: f.operation,
      vendor: f.vendor,
      model: f.model,
      pool: f.pool,
      errorKind: f.errorKind,
      httpStatus: f.httpStatus,
      latencyMs: f.latencyMs,
      fallbackUsed: f.fallbackUsed,
      createdAt: f.createdAt.toISOString(),
    })),
    auditEvents: auditEvents.map((a) => ({
      id: a.id,
      adminUserId: a.adminUserId,
      action: a.action,
      targetType: a.targetType,
      targetId: a.targetId,
      summary: a.summary,
      createdAt: a.createdAt.toISOString(),
    })),
    planAllowances,
  });
}

export async function setProviderApiKey(
  req: Request,
  adminUserId: string,
  rawVendor: string,
  input: SetAiProviderKeyDto,
) {
  const vendor = AiVendorSchema.parse(rawVendor);
  await verifyAdminSensitiveAction(req, adminUserId, input.confirmPassword);

  if (vendor !== 'ollama' && !isEncryptionConfigured()) {
    throw new AppError(
      503,
      'ENCRYPTION_UNCONFIGURED',
      'AI_CONFIG_ENCRYPTION_KEY is not configured. Database secret storage is disabled safely; environment variables remain active.',
    );
  }

  const probe = await probeProviderCredentials({
    vendor,
    apiKey: vendor === 'ollama' ? undefined : input.apiKey,
    baseUrl: vendor === 'ollama' ? input.baseUrl || input.apiKey : undefined,
  });

  if (!probe.ok) {
    // Preserve previous working configuration when validation fails.
    throw new AppError(
      400,
      'PROVIDER_VALIDATION_FAILED',
      `Credential validation failed (${probe.healthStatus}): ${probe.message} Previous configuration preserved.`,
    );
  }

  const spec = VENDOR_SPECS[vendor];
  const mask =
    vendor === 'ollama'
      ? validateOllamaLoopbackUrl(input.baseUrl || input.apiKey)
      : maskSecret(input.apiKey);
  const encryptedApiKey = vendor === 'ollama' ? null : encryptSecret(input.apiKey.trim());
  const keyFingerprint = vendor === 'ollama' ? null : fingerprintSecret(input.apiKey);
  const baseUrl =
    vendor === 'ollama' ? validateOllamaLoopbackUrl(input.baseUrl || input.apiKey) : null;

  // A new credential may belong to a different project: it must be approved again.
  await revokeApproval('PROVIDER', vendor);
  await db().aiProviderConfig.upsert({
    where: { vendor },
    create: {
      vendor,
      enabled: true,
      priority: spec.defaultPriority,
      selectedModel: probe.model,
      encryptedApiKey,
      keyMask: mask,
      keyFingerprint,
      baseUrl,
      dailyRequestBudget: envDailyBudgetForVendor(vendor),
      isPaid: spec.isPaid,
      healthStatus: 'HEALTHY',
      lastSuccessAt: new Date(),
    },
    update: {
      selectedModel: probe.model,
      encryptedApiKey,
      keyMask: mask,
      keyFingerprint,
      baseUrl,
      healthStatus: 'HEALTHY',
      cooldownUntil: null,
      lastError: null,
      lastErrorKind: null,
      lastSuccessAt: new Date(),
      configVersion: { increment: 1 },
    },
  });

  resetProviderCircuitBreaker(vendor);
  const [configVersion, resumable] = await Promise.all([
    bumpConfigVersion(),
    getEligibleCheckpointCounts(24),
  ]);
  await recordAdminAudit({
    adminUserId,
    action: 'AI_KEY_SET',
    targetType: 'AI_PROVIDER',
    targetId: vendor,
    summary: `Updated encrypted credential (${mask}) for ${spec.name} · v${configVersion} · ${resumable.total} resumable AI task(s) eligible`,
    metadata: {
      adminUserId,
      vendor,
      configVersion,
      eligibleResumableCount: resumable.total,
      eligibleByOperation: resumable.byOperation,
    },
  });

  return getAiControlCenterOverview();
}

export async function updateProviderConfig(
  req: Request,
  adminUserId: string,
  rawVendor: string,
  input: UpdateAiProviderDto,
) {
  const vendor = AiVendorSchema.parse(rawVendor);
  if (
    input.enabled !== undefined ||
    input.selectedModel !== undefined ||
    input.baseUrl !== undefined ||
    input.personalDataApproved !== undefined
  ) {
    await verifyAdminSensitiveAction(req, adminUserId, input.confirmPassword);
  }

  assertApprovable(vendor, input);
  const spec = VENDOR_SPECS[vendor];
  if (
    vendor === 'openrouter' &&
    input.selectedModel &&
    !isApprovedFreeOpenRouterModel(input.selectedModel)
  ) {
    throw new AppError(
      400,
      'PAID_MODEL_BLOCKED',
      'Unapproved OpenRouter model. Choose an approved :free model.',
    );
  }

  const safeBaseUrl =
    vendor === 'ollama' && input.baseUrl
      ? validateOllamaLoopbackUrl(input.baseUrl)
      : input.baseUrl === null
        ? null
        : undefined;

  // A different server is a different data processor.
  if (vendor === 'ollama' && input.baseUrl !== undefined)
    await revokeApproval('PROVIDER', vendor);

  const saved = await db().aiProviderConfig.upsert({
    where: { vendor },
    create: {
      vendor,
      enabled: input.enabled ?? true,
      priority: input.priority ?? spec.defaultPriority,
      selectedModel: input.selectedModel ?? envModelForVendor(vendor),
      dailyRequestBudget: input.dailyRequestBudget ?? envDailyBudgetForVendor(vendor),
      freePoolDailyBudget: input.freePoolDailyBudget ?? null,
      premiumPoolDailyBudget: input.premiumPoolDailyBudget ?? null,
      monthlySpendLimitUsd: input.monthlySpendLimitUsd ?? 0,
      baseUrl: safeBaseUrl ?? null,
      isPaid: spec.isPaid,
    },
    update: {
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.selectedModel !== undefined ? { selectedModel: input.selectedModel } : {}),
      ...(input.dailyRequestBudget !== undefined
        ? { dailyRequestBudget: input.dailyRequestBudget }
        : {}),
      ...(input.freePoolDailyBudget !== undefined
        ? { freePoolDailyBudget: input.freePoolDailyBudget }
        : {}),
      ...(input.premiumPoolDailyBudget !== undefined
        ? { premiumPoolDailyBudget: input.premiumPoolDailyBudget }
        : {}),
      ...(input.monthlySpendLimitUsd !== undefined
        ? { monthlySpendLimitUsd: input.monthlySpendLimitUsd }
        : {}),
      ...(safeBaseUrl !== undefined ? { baseUrl: safeBaseUrl } : {}),
      configVersion: { increment: 1 },
    },
  });

  await applyApproval(
    adminUserId,
    { type: 'PROVIDER', id: vendor, vendor, keyMask: saved.keyMask },
    input,
  );
  await bumpConfigVersion();
  const changedFields = Object.keys(input)
    .filter((k) => k !== 'confirmPassword')
    .join(', ');
  await recordAdminAudit({
    adminUserId,
    action: 'AI_PROVIDER_UPDATE',
    targetType: 'AI_PROVIDER',
    targetId: vendor,
    summary: `Updated ${spec.name} (${changedFields})`,
  });

  return getAiControlCenterOverview();
}

export async function updateGlobalAiSettings(
  req: Request,
  adminUserId: string,
  input: UpdateAiGlobalSettingsDto,
) {
  await verifyAdminSensitiveAction(req, adminUserId, input.confirmPassword);
  if (input.paidProvidersEnabled && !env.ENABLE_PAID_AI_PROVIDERS)
    throw new AppError(400, 'PAID_PROVIDER_BLOCKED', 'Paid providers are disabled on this server.');

  try {
    await db().aiGlobalSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        failoverEnabled: input.failoverEnabled ?? env.ENABLE_AI_FAILOVER,
        paidProvidersEnabled: input.paidProvidersEnabled ?? env.ENABLE_PAID_AI_PROVIDERS,
        emergencyDisableExternalAi: input.emergencyDisableExternalAi ?? false,
        geminiDailyReminderEnabled: input.geminiDailyReminderEnabled ?? true,
        geminiDailyReminderHourUtc: input.geminiDailyReminderHourUtc ?? 9,
        geminiAdminAlertEmail: input.geminiAdminAlertEmail ?? null,
        configVersion: 2,
      },
      update: {
        ...(input.failoverEnabled !== undefined ? { failoverEnabled: input.failoverEnabled } : {}),
        ...(input.paidProvidersEnabled !== undefined
          ? { paidProvidersEnabled: input.paidProvidersEnabled }
          : {}),
        ...(input.emergencyDisableExternalAi !== undefined
          ? { emergencyDisableExternalAi: input.emergencyDisableExternalAi }
          : {}),
        ...(input.geminiDailyReminderEnabled !== undefined
          ? { geminiDailyReminderEnabled: input.geminiDailyReminderEnabled }
          : {}),
        ...(input.geminiDailyReminderHourUtc !== undefined
          ? { geminiDailyReminderHourUtc: input.geminiDailyReminderHourUtc }
          : {}),
        ...(input.geminiAdminAlertEmail !== undefined
          ? { geminiAdminAlertEmail: input.geminiAdminAlertEmail?.toLowerCase() ?? null }
          : {}),
        configVersion: { increment: 1 },
      },
    });
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    if (
      input.geminiDailyReminderEnabled !== undefined ||
      input.geminiDailyReminderHourUtc !== undefined ||
      input.geminiAdminAlertEmail !== undefined
    ) {
      throw new AppError(
        503,
        'MIGRATION_PENDING',
        'Gemini notification settings require database migration 20261219180000_gemini_key_pool_notifications.',
      );
    }
    await db().$executeRaw`
      INSERT INTO "AiGlobalSettings" (
        "id", "failoverEnabled", "paidProvidersEnabled", "emergencyDisableExternalAi", "configVersion", "updatedAt"
      ) VALUES (
        'default',
        ${input.failoverEnabled ?? env.ENABLE_AI_FAILOVER},
        ${input.paidProvidersEnabled ?? env.ENABLE_PAID_AI_PROVIDERS},
        ${input.emergencyDisableExternalAi ?? false},
        2,
        NOW()
      )
      ON CONFLICT ("id") DO UPDATE
      SET "failoverEnabled" = COALESCE(${input.failoverEnabled ?? null}::boolean, "AiGlobalSettings"."failoverEnabled"),
          "paidProvidersEnabled" = COALESCE(${input.paidProvidersEnabled ?? null}::boolean, "AiGlobalSettings"."paidProvidersEnabled"),
          "emergencyDisableExternalAi" = COALESCE(${input.emergencyDisableExternalAi ?? null}::boolean, "AiGlobalSettings"."emergencyDisableExternalAi"),
          "configVersion" = "AiGlobalSettings"."configVersion" + 1,
          "updatedAt" = NOW()
    `;
  }

  invalidateAiConfigCache();
  const latest = await db().aiGlobalSettings.findUnique({
    where: { id: 'default' },
    select: { configVersion: true },
  });
  if (latest) await publishConfigVersionBump(latest.configVersion);

  await recordAdminAudit({
    adminUserId,
    action:
      input.emergencyDisableExternalAi !== undefined ? 'AI_EMERGENCY_SWITCH' : 'AI_SETTINGS_UPDATE',
    targetType: 'AI_SETTINGS',
    targetId: 'default',
    summary: `Updated global AI controls (${Object.keys(input)
      .filter((k) => k !== 'confirmPassword')
      .join(', ')})`,
  });

  return getAiControlCenterOverview();
}

export async function updatePlanAllowances(adminUserId: string, input: UpdatePlanAllowancesDto) {
  const current = await getConfiguredPlanAllowances(db());
  const next = {
    ...current,
    [input.planCode]: {
      ...current[input.planCode],
      ...input.entitlements,
    },
  };

  try {
    await db().aiGlobalSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        failoverEnabled: env.ENABLE_AI_FAILOVER,
        paidProvidersEnabled: env.ENABLE_PAID_AI_PROVIDERS,
        emergencyDisableExternalAi: false,
        planAllowances: next,
        configVersion: 2,
      },
      update: {
        planAllowances: next,
        configVersion: { increment: 1 },
      },
    });
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    await db().$executeRaw`
      INSERT INTO "AiGlobalSettings" (
        "id", "failoverEnabled", "paidProvidersEnabled", "emergencyDisableExternalAi", "planAllowances", "configVersion", "updatedAt"
      ) VALUES (
        'default', ${env.ENABLE_AI_FAILOVER}, ${env.ENABLE_PAID_AI_PROVIDERS}, false, ${JSON.stringify(next)}::jsonb, 2, NOW()
      )
      ON CONFLICT ("id") DO UPDATE
      SET "planAllowances" = ${JSON.stringify(next)}::jsonb,
          "configVersion" = "AiGlobalSettings"."configVersion" + 1,
          "updatedAt" = NOW()
    `;
  }

  await bumpConfigVersion();
  await recordAdminAudit({
    adminUserId,
    action: 'PLAN_ENTITLEMENTS_UPDATE',
    targetType: 'BILLING_PLANS',
    targetId: input.planCode,
    summary: `Updated ${input.planCode} default entitlements (${Object.keys(input.entitlements).join(', ')})`,
  });

  return getAiControlCenterOverview();
}

export async function testProviderConnection(
  adminUserId: string,
  rawVendor: string,
  model?: string,
) {
  const vendor = AiVendorSchema.parse(rawVendor);
  const res = await probeProviderCredentials({ vendor, model });
  await db().aiProviderConfig.upsert({
    where: { vendor },
    create: {
      vendor,
      selectedModel: res.model,
      isPaid: VENDOR_SPECS[vendor].isPaid,
      priority: VENDOR_SPECS[vendor].defaultPriority,
      dailyRequestBudget: envDailyBudgetForVendor(vendor),
      healthStatus: res.healthStatus,
      ...(res.ok
        ? { lastSuccessAt: new Date() }
        : { lastFailureAt: new Date(), lastError: res.message }),
    },
    update: {
      healthStatus: res.healthStatus,
      ...(res.ok
        ? { lastSuccessAt: new Date(), lastError: null, lastErrorKind: null, cooldownUntil: null }
        : { lastFailureAt: new Date(), lastError: res.message }),
    },
  });

  if (res.ok) {
    resetProviderCircuitBreaker(vendor);
  }

  await recordAdminAudit({
    adminUserId,
    action: 'AI_PROVIDER_TEST',
    targetType: 'AI_PROVIDER',
    targetId: vendor,
    summary: `Connection test for ${VENDOR_SPECS[vendor].name}: ${res.healthStatus}`,
  });

  return TestAiProviderResultSchema.parse({
    vendor,
    ...res,
  });
}

function validatePoolLabel(label?: string, key?: string) {
  if (
    label &&
    (redactMailSecrets(label) !== label || /[\r\n]/.test(label) || (key && label.includes(key)))
  )
    throw new AppError(
      400,
      'INVALID_KEY_LABEL',
      'Use a short descriptive label without credentials.',
    );
}
function poolWriteError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'P2002')
    throw new AppError(409, 'DUPLICATE_GEMINI_KEY', 'This Gemini API key is already in the pool.');
  if (code === 'P2025')
    throw new AppError(409, 'GEMINI_KEY_CHANGED', 'Key changed. Refresh the pool and retry.');
  if (code === 'P2021' || code === 'P2022')
    throw new AppError(
      503,
      'MIGRATION_PENDING',
      'Gemini key pool tables require running pending Prisma migrations (prisma migrate deploy).',
    );
  throw new AppError(503, 'GEMINI_POOL_UNAVAILABLE', 'Unable to update the key pool.');
}
export async function keyAction(
  req: Request,
  adminUserId: string,
  id: string,
  action: 'ping' | 'reset',
  password?: string,
) {
  await verifyAdminSensitiveAction(req, adminUserId, password);
  const row = await db().geminiApiKey.findUnique({ where: { id } }).catch(poolWriteError);
  if (!row) throw new AppError(404, 'GEMINI_KEY_NOT_FOUND', 'Gemini pool key not found.');
  const where = { id, keyFingerprint: row.keyFingerprint, updatedAt: row.updatedAt };
  if (action === 'ping') {
    let key: string;
    try {
      key = decryptSecret(row.encryptedApiKey);
    } catch {
      throw new AppError(503, 'KEY_UNAVAILABLE', 'Unable to decrypt this key.');
    }
    const probe = await probeProviderCredentials({ vendor: 'gemini', apiKey: key });
    if (!probe.ok)
      throw new AppError(
        400,
        'PROVIDER_VALIDATION_FAILED',
        'Key check failed: ' + probe.healthStatus,
      );
    if (row.healthStatus === 'INVALID_CREDENTIALS')
      await db()
        .geminiApiKey.update({
          where,
          data: { healthStatus: 'HEALTHY', lastErrorKind: null, cooldownUntil: null },
        })
        .catch(poolWriteError);
  } else {
    await db()
      .geminiApiKey.update({ where, data: { requestsToday: 0, dateKey: poolDay() } })
      .catch(poolWriteError);
  }
  resetProviderCircuitBreaker('gemini');
  const [configVersion, resumable] = await Promise.all([
    bumpConfigVersion(),
    getEligibleCheckpointCounts(24),
  ]);
  await recordAdminAudit({
    adminUserId,
    action: action === 'ping' ? 'GEMINI_KEY_CHECK' : 'GEMINI_COUNT_RESET',
    targetType: 'GEMINI_KEY_POOL',
    targetId: id,
    summary:
      (action === 'ping' ? 'Gemini credential check passed' : 'Reset Gemini local daily count') +
      ` · v${configVersion} · ${resumable.total} resumable AI task(s) eligible`,
    metadata: {
      adminUserId,
      configVersion,
      eligibleResumableCount: resumable.total,
      eligibleByOperation: resumable.byOperation,
    },
  });
  return { ok: true };
}
export async function addGeminiPoolKey(
  req: Request,
  adminUserId: string,
  input: CreateGeminiKeyDto,
) {
  await verifyAdminSensitiveAction(req, adminUserId, input.confirmPassword);
  if (!isEncryptionConfigured()) {
    throw new AppError(
      503,
      'ENCRYPTION_UNCONFIGURED',
      'AI_CONFIG_ENCRYPTION_KEY is not configured. Database secret storage is disabled safely.',
    );
  }

  const probe = await probeProviderCredentials({ vendor: 'gemini', apiKey: input.apiKey });
  if (!probe.ok) {
    throw new AppError(
      400,
      'PROVIDER_VALIDATION_FAILED',
      `Gemini key validation failed (${probe.healthStatus}): ${probe.message}`,
    );
  }

  validatePoolLabel(input.label, input.apiKey);
  const keyFingerprint = fingerprintSecret(input.apiKey);
  const existing = await db()
    .geminiApiKey.findUnique({ where: { keyFingerprint } })
    .catch(poolWriteError);
  if (existing) {
    throw new AppError(409, 'DUPLICATE_GEMINI_KEY', 'This Gemini API key is already in the pool.');
  }

  const keyMask = maskSecret(input.apiKey);
  await createGeminiPoolKeyRecord({
    label: input.label,
    encryptedApiKey: encryptSecret(input.apiKey.trim()),
    keyMask,
    keyFingerprint,
    dailyLimit: input.dailyLimit,
    priority: input.priority,
  }).catch(poolWriteError);

  resetProviderCircuitBreaker('gemini');
  const [configVersion, resumable] = await Promise.all([
    bumpConfigVersion(),
    getEligibleCheckpointCounts(24),
  ]);
  await recordAdminAudit({
    adminUserId,
    action: 'GEMINI_POOL_KEY_ADDED',
    targetType: 'GEMINI_KEY_POOL',
    targetId: 'gemini',
    summary: `Added Gemini pool key ${safePoolKeyAuditSummary(input.label, keyMask)} · v${configVersion} · ${resumable.total} resumable AI task(s) eligible`,
    metadata: {
      adminUserId,
      configVersion,
      eligibleResumableCount: resumable.total,
      eligibleByOperation: resumable.byOperation,
    },
  });

  return getAiControlCenterOverview();
}

export async function updateGeminiPoolKey(
  req: Request,
  adminUserId: string,
  keyId: string,
  input: UpdateGeminiKeyDto,
) {
  await verifyAdminSensitiveAction(req, adminUserId, input.confirmPassword);
  validatePoolLabel(input.label, input.apiKey);
  const row = await db()
    .geminiApiKey.findUnique({ where: { id: keyId } })
    .catch(poolWriteError);
  if (!row) throw new AppError(404, 'GEMINI_KEY_NOT_FOUND', 'Gemini pool key not found.');

  let encryptedApiKey: string | undefined;
  let keyMask: string | undefined;
  let keyFingerprint: string | undefined;
  if (input.apiKey) {
    if (!isEncryptionConfigured()) {
      throw new AppError(
        503,
        'ENCRYPTION_UNCONFIGURED',
        'AI_CONFIG_ENCRYPTION_KEY is not configured. Database secret storage is disabled safely.',
      );
    }
    const probe = await probeProviderCredentials({ vendor: 'gemini', apiKey: input.apiKey });
    if (!probe.ok) {
      throw new AppError(
        400,
        'PROVIDER_VALIDATION_FAILED',
        `Replacement Gemini key validation failed (${probe.healthStatus}): ${probe.message}`,
      );
    }
    keyFingerprint = fingerprintSecret(input.apiKey);
    const conflict = await db()
      .geminiApiKey.findFirst({
        where: { keyFingerprint, id: { not: keyId } },
      })
      .catch(poolWriteError);
    if (conflict) {
      throw new AppError(
        409,
        'DUPLICATE_GEMINI_KEY',
        'This Gemini API key is already in the pool.',
      );
    }
    encryptedApiKey = encryptSecret(input.apiKey.trim());
    keyMask = maskSecret(input.apiKey);
  }

  if (keyFingerprint && keyFingerprint !== row.keyFingerprint)
    await revokeApproval('GEMINI_KEY', keyId);

  await db()
    .geminiApiKey.update({
      where: { id: keyId, keyFingerprint: row.keyFingerprint },
      data: {
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.dailyLimit !== undefined ? { dailyLimit: input.dailyLimit } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(encryptedApiKey
          ? {
              encryptedApiKey,
              keyMask,
              keyFingerprint,
              ...(keyFingerprint !== row.keyFingerprint
                ? {
                    requestsToday: 0,
                    dateKey: poolDay(),
                    lastAdminAlertAt: null,
                    lastAdminAlertDateKey: null,
                    lastUsedAt: null,
                  }
                : {}),
              healthStatus: 'HEALTHY',
              cooldownUntil: null,
              lastErrorKind: null,
            }
          : {}),
      },
    })
    .catch(poolWriteError);
  await applyApproval(
    adminUserId,
    { type: 'GEMINI_KEY', id: keyId, vendor: 'gemini', keyMask: keyMask ?? row.keyMask },
    input,
  );

  resetProviderCircuitBreaker('gemini');
  const [configVersion, resumable] = await Promise.all([
    bumpConfigVersion(),
    getEligibleCheckpointCounts(24),
  ]);
  await recordAdminAudit({
    adminUserId,
    action: 'GEMINI_POOL_KEY_UPDATED',
    targetType: 'GEMINI_KEY_POOL',
    targetId: keyId,
    summary: `Updated Gemini pool key ${safePoolKeyAuditSummary(input.label ?? row.label, keyMask ?? row.keyMask)} · v${configVersion} · ${resumable.total} resumable AI task(s) eligible`,
    metadata: {
      adminUserId,
      configVersion,
      eligibleResumableCount: resumable.total,
      eligibleByOperation: resumable.byOperation,
    },
  });

  return getAiControlCenterOverview();
}

export async function deleteGeminiPoolKey(
  req: Request,
  adminUserId: string,
  keyId: string,
  confirmPassword?: string,
) {
  await verifyAdminSensitiveAction(req, adminUserId, confirmPassword);
  const row = await db()
    .geminiApiKey.findUnique({ where: { id: keyId } })
    .catch(poolWriteError);
  if (!row) throw new AppError(404, 'GEMINI_KEY_NOT_FOUND', 'Gemini pool key not found.');

  await db()
    .geminiApiKey.delete({ where: { id: keyId, keyFingerprint: row.keyFingerprint } })
    .catch(poolWriteError);
  await revokeApproval('GEMINI_KEY', keyId);
  await bumpConfigVersion();
  await recordAdminAudit({
    adminUserId,
    action: 'GEMINI_POOL_KEY_REMOVED',
    targetType: 'GEMINI_KEY_POOL',
    targetId: keyId,
    summary: `Removed Gemini pool key ${safePoolKeyAuditSummary(row.label, row.keyMask)}`,
  });

  return getAiControlCenterOverview();
}

export async function triggerTestGeminiAlert(adminUserId: string, input: TestGeminiAlertDto) {
  const result = await sendDailyGeminiRotationReminder({
    force: true,
    kind: input.kind,
  });

  await recordAdminAudit({
    adminUserId,
    action: 'GEMINI_ALERT_TEST',
    targetType: 'GEMINI_KEY_POOL',
    targetId: input.kind,
    summary: `${result.sent ? 'Email accepted' : 'Not sent:'} test Gemini ${input.kind} email (${result.recipients} recipient(s))`,
  });

  return result;
}
