import { approvalKey, loadApprovals } from './approvals.js';
import OpenAI from 'openai';
import { setTimeout as delay } from 'node:timers/promises';
import type { AiPrivacyReason, AiVendor } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getPrismaClient } from '../../config/prisma.js';
import {
  ALL_AI_VENDORS,
  estimateCostUsd, VENDOR_SPECS,
  envDailyBudgetForVendor,
  envKeyForVendor,
  envModelForVendor,
  isApprovedFreeOpenRouterModel,
} from './catalog.js';
import { decryptSecret, maskSecret } from './crypto.js';
import { minimizeMessages, safeErrorText } from './minimize.js';
import {
  consentBlock,
  isPersonalEligible,
  normalizeDataClass,
  privacyFailure,
  type AiDataClass,
} from './privacy.js';
import {
  GeminiPoolExhaustedError,
  listActiveGeminiPoolKeys,
  listGeminiPoolOverview,
  markGeminiPoolKeyOutcome,
  notifyAdminGeminiQuotaExhausted,
  notifyUserGeminiQuotaReached,
  reserveGeminiPoolKeySlot,
} from './geminiPool.js';
import {
  readRedisConfigVersion,
  releaseUnusedReservation,
  recordProviderAttempt,
  reserveProviderBudget,
  type BudgetPool,
} from './budget.js';

const SHUTDOWN_GEMINI_MODELS = new Set([
  'gemini-2.0-flash',
  'gemini-2.0-flash-001',
  'gemini-2.0-flash-exp',
]);

const NO_SAMPLING_GEMINI_MODELS = new Set([
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
]);

export type AiErrorKind =
  | 'AUTH'
  | 'QUOTA'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'MODEL_UNAVAILABLE'
  | 'VALIDATION'
  | 'SERVER_ERROR';

export interface ResolvedProvider {
  vendor: AiVendor;
  key: string;
  primaryDbKey?: string;
  keySource: 'DATABASE' | 'ENV';
  model: string;
  enabled: boolean;
  priority: number;
  isPaid: boolean;
  dailyRequestBudget: number;
  freePoolDailyBudget: number | null;
  premiumPoolDailyBudget: number | null;
  monthlySpendLimitUsd: number;
  cooldownUntil: number;
  personalDataApproved: boolean;
  personalDataTermsRef: string | null;
  /** At least one enabled Gemini pool key is approved for personal data. */
  poolPersonalApproved: boolean;
}

export interface RuntimeAiConfig {
  providers: ResolvedProvider[];
  failoverEnabled: boolean;
  paidProvidersEnabled: boolean;
  emergencyDisableExternalAi: boolean;
  configVersion: number;
  loadedAt: number;
  /** Settings could not be read; nothing may be routed. */
  unavailable?: boolean;
}

const localCooldownUntil = new Map<string, number>();
const consecutiveFailures = new Map<string, number>();

let lastSeenConfigVersion: number | null = null;
let configCache: RuntimeAiConfig | null = null;
const CACHE_TTL_MS = 10_000;

export function invalidateAiConfigCache() {
  configCache = null;
}

export function resetProviderCircuitBreaker(vendor: AiVendor) {
  localCooldownUntil.delete(vendor);
  consecutiveFailures.delete(vendor);
  configCache = null;
}

export function clearAiProviderCooldownsForTests() {
  localCooldownUntil.clear();
  consecutiveFailures.clear();
  lastSeenConfigVersion = null;
  configCache = null;
}

function normalizeModel(vendor: AiVendor, model: string): string {
  if (vendor === 'gemini' && SHUTDOWN_GEMINI_MODELS.has(model)) return 'gemini-3.6-flash';
  return model;
}

function defaultPriorityMap(): Map<AiVendor, number> {
  const map = new Map<AiVendor, number>();
  let idx = 1;
  for (const name of env.AI_PROVIDER_PRIORITY) {
    if (ALL_AI_VENDORS.includes(name as AiVendor) && !map.has(name as AiVendor)) {
      map.set(name as AiVendor, idx++);
    }
  }
  for (const v of ALL_AI_VENDORS) {
    if (!map.has(v)) map.set(v, VENDOR_SPECS[v].defaultPriority + 10);
  }
  return map;
}

export async function loadRuntimeAiConfig(force = false): Promise<RuntimeAiConfig> {
  const now = Date.now();
  if (
    !force &&
    env.NODE_ENV !== 'test' &&
    configCache &&
    now - configCache.loadedAt < CACHE_TTL_MS
  ) {
    const redisVersion = await readRedisConfigVersion();
    if (redisVersion === null || redisVersion === configCache.configVersion) {
      return configCache;
    }
  }

  const priorities = defaultPriorityMap();
  const prisma = getPrismaClient();
  let dbProviders: Awaited<ReturnType<NonNullable<typeof prisma>['aiProviderConfig']['findMany']>> =
    [];
  let globalRow: {
    paidProvidersEnabled: boolean;
    failoverEnabled: boolean;
    emergencyDisableExternalAi: boolean;
    configVersion: number;
  } | null = null;

  let allGeminiPoolKeys: Awaited<ReturnType<typeof listGeminiPoolOverview>> = [];

  const approvals = await loadApprovals();

  if (prisma) {
    try {
      [dbProviders, globalRow, allGeminiPoolKeys] = await Promise.all([
        prisma.aiProviderConfig.findMany(),
        prisma.aiGlobalSettings.findUnique({
          where: { id: 'default' },
          select: {
            paidProvidersEnabled: true,
            failoverEnabled: true,
            emergencyDisableExternalAi: true,
            configVersion: true,
          },
        }),
        listGeminiPoolOverview(),
      ]);
    } catch {
      logger.warn('AI controls unavailable, using local fallback');
      return {
        providers: [],
        paidProvidersEnabled: false,
        emergencyDisableExternalAi: true,
        failoverEnabled: false,
        configVersion: 0,
        loadedAt: now,
        unavailable: true,
      };
    }
  }

  const dbByVendor = new Map(dbProviders.map((r) => [r.vendor, r]));
  const paidProvidersEnabled =
    env.ENABLE_PAID_AI_PROVIDERS && (globalRow?.paidProvidersEnabled ?? true);
  const failoverEnabled = globalRow?.failoverEnabled ?? env.ENABLE_AI_FAILOVER;
  const emergencyDisableExternalAi = globalRow?.emergencyDisableExternalAi ?? false;
  const configVersion = globalRow?.configVersion ?? 1;
  const versionChanged = lastSeenConfigVersion !== null && configVersion !== lastSeenConfigVersion;
  lastSeenConfigVersion = configVersion;

  const resolved: ResolvedProvider[] = [];
  for (const vendor of ALL_AI_VENDORS) {
    const spec = VENDOR_SPECS[vendor];
    const row = dbByVendor.get(vendor);
    if (versionChanged && (!row || !row.cooldownUntil)) {
      localCooldownUntil.delete(vendor);
      consecutiveFailures.delete(vendor);
    }
    let key = '';
    let primaryDbKey: string | undefined;
    let keySource: 'DATABASE' | 'ENV' = 'ENV';

    if (row?.encryptedApiKey) {
      try {
        primaryDbKey = decryptSecret(row.encryptedApiKey);
      } catch {
        logger.warn({ vendor }, 'Stored credential unavailable, skipping provider');
      }
    }

    if (vendor === 'gemini' && allGeminiPoolKeys.some((k) => k.enabled)) {
      key = '__GEMINI_POOL__';
      keySource = 'DATABASE';
    } else if (vendor === 'ollama') {
      key = row?.baseUrl?.trim() || env.OLLAMA_BASE_URL || '';
      keySource = row?.baseUrl ? 'DATABASE' : 'ENV';
    } else if (row?.encryptedApiKey) {
      key = primaryDbKey ?? '';
      keySource = 'DATABASE';
    } else {
      key = envKeyForVendor(vendor) ?? '';
      keySource = 'ENV';
    }

    const model = normalizeModel(vendor, row?.selectedModel || envModelForVendor(vendor));
    const enabled = row ? row.enabled : true;
    const priority = row ? row.priority : (priorities.get(vendor) ?? spec.defaultPriority);
    const isPaid =
      spec.isPaid || (vendor === 'openrouter' && !isApprovedFreeOpenRouterModel(model));

    // Env defaults still permit configured providers when DB row isn't created yet
    const envBudget = envDailyBudgetForVendor(vendor);
    // Adding keys increases availability, not the configured spending ceiling.
    const dailyRequestBudget = row?.dailyRequestBudget ?? envBudget;
    const freePoolDailyBudget = row?.freePoolDailyBudget ?? null;
    const premiumPoolDailyBudget = row?.premiumPoolDailyBudget ?? null;
    const monthlySpendLimitUsd = row?.monthlySpendLimitUsd ?? 0;
    const hasEnabledGeminiPool = vendor === 'gemini' && allGeminiPoolKeys.some((k) => k.enabled);
    const cooldownUntil = hasEnabledGeminiPool
      ? 0
      : Math.max(row?.cooldownUntil?.getTime() ?? 0, localCooldownUntil.get(vendor) ?? 0);

    resolved.push({
      vendor,
      key,
      ...(primaryDbKey ? { primaryDbKey } : {}),
      keySource,
      model,
      enabled,
      priority,
      isPaid,
      dailyRequestBudget,
      freePoolDailyBudget,
      premiumPoolDailyBudget,
      monthlySpendLimitUsd,
      cooldownUntil,
      personalDataApproved: approvals.has(approvalKey('PROVIDER', vendor)),
      personalDataTermsRef: approvals.get(approvalKey('PROVIDER', vendor)) ?? null,
      poolPersonalApproved:
        vendor === 'gemini' &&
        allGeminiPoolKeys.some(
          (k) =>
            k.enabled &&
            isPersonalEligible('gemini', {
              approved: approvals.has(approvalKey('GEMINI_KEY', k.id)),
              termsRef: approvals.get(approvalKey('GEMINI_KEY', k.id)),
            }),
        ),
    });
  }

  resolved.sort((a, b) => a.priority - b.priority);

  const result: RuntimeAiConfig = {
    providers: resolved,
    failoverEnabled,
    paidProvidersEnabled,
    emergencyDisableExternalAi,
    configVersion,
    loadedAt: now,
  };
  if (prisma) configCache = result;
  return result;
}

/** Provider rules shared by the routing preflight and the dispatch gate. */
export function isProviderConfigured(
  p: ResolvedProvider,
  config: RuntimeAiConfig,
  freeOnly?: boolean,
): boolean {
  if (!p.enabled || !p.key) return false;
  if (env.AI_PROVIDER !== 'auto' && env.AI_PROVIDER !== p.vendor) return false;
  if (p.isPaid && (freeOnly || !config.paidProvidersEnabled)) return false;
  if (p.vendor === 'openrouter' && !isApprovedFreeOpenRouterModel(p.model)) return false;
  return true;
}

export function isCoolingDown(p: ResolvedProvider, now = Date.now()): boolean {
  return (
    p.key !== '__GEMINI_POOL__' &&
    Math.max(p.cooldownUntil, localCooldownUntil.get(p.vendor) ?? 0) > now
  );
}

/** The stored credential's approval. Environment keys have no approval record. */
function rowPersonalEligible(p: ResolvedProvider): boolean {
  return isPersonalEligible(p.vendor, {
    approved: p.personalDataApproved,
    termsRef: p.personalDataTermsRef,
  });
}

export function isProviderPersonalEligible(
  p: ResolvedProvider,
  failoverEnabled: boolean,
): boolean {
  if (p.key === '__GEMINI_POOL__')
    return p.poolPersonalApproved || (!!p.primaryDbKey && failoverEnabled && rowPersonalEligible(p));
  return p.keySource === 'DATABASE' && rowPersonalEligible(p);
}

class PrivacyBlockedError extends Error {
  constructor() {
    super('Provider or key is not approved for personal data');
  }
}

function buildSyncCandidates(): { vendor: AiVendor; key: string; model: string }[] {
  const priorities = defaultPriorityMap();
  return ALL_AI_VENDORS.map((vendor) => ({
    vendor,
    key: envKeyForVendor(vendor) ?? '',
    model: normalizeModel(vendor, envModelForVendor(vendor)),
    priority: priorities.get(vendor) ?? VENDOR_SPECS[vendor].defaultPriority,
    isPaid: VENDOR_SPECS[vendor].isPaid,
  }))
    .filter((item) => {
      if (!item.key) return false;
      if (env.AI_PROVIDER === 'deterministic') return false;
      if (env.AI_PROVIDER !== 'auto') return false;
      if (item.isPaid && !env.ENABLE_PAID_AI_PROVIDERS) {
        return false;
      }
      if (item.vendor === 'openrouter' && !isApprovedFreeOpenRouterModel(item.model)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.priority - b.priority)
    .map(({ vendor, key, model }) => ({ vendor, key, model }));
}

export function selected(): { vendor: AiVendor; key: string; model: string } | undefined {
  if (env.AI_PROVIDER === 'deterministic') return undefined;
  return buildSyncCandidates()[0];
}

export async function selectedAsync(): Promise<
  { vendor: AiVendor; key: string; model: string } | undefined
> {
  if (env.AI_PROVIDER === 'deterministic') return undefined;
  const cfg = await loadRuntimeAiConfig();
  if (cfg.emergencyDisableExternalAi) return undefined;
  const now = Date.now();
  const match = cfg.providers.find((p) => {
    if (!p.enabled || !p.key) return false;
    if (env.AI_PROVIDER !== 'auto' && env.AI_PROVIDER !== p.vendor) return false;
    if (p.isPaid && !cfg.paidProvidersEnabled) return false;
    if (p.dailyRequestBudget <= 0) return false;
    if (
      p.key !== '__GEMINI_POOL__' &&
      Math.max(p.cooldownUntil, localCooldownUntil.get(p.vendor) ?? 0) > now
    ) {
      return false;
    }
    if (p.vendor === 'openrouter' && !isApprovedFreeOpenRouterModel(p.model)) {
      return false;
    }
    return true;
  });
  return match ? { vendor: match.vendor, key: match.key, model: match.model } : undefined;
}

export const freeDraft = () =>
  ['gemini', 'groq', 'openrouter', 'mistral'].includes(selected()?.vendor ?? '');

export type Messages = { role: 'system' | 'user'; content: string }[];

export interface StructuredFailureInfo {
  errorKind: string;
  reason?: AiPrivacyReason;
  httpStatus?: number;
  vendor?: AiVendor;
  message: string;
}

export async function activeFailureReasonAsync(): Promise<StructuredFailureInfo | null> {
  if (env.AI_PROVIDER === 'deterministic') return null;
  const cfg = await loadRuntimeAiConfig();
  if (cfg.emergencyDisableExternalAi) {
    return {
      errorKind: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
      message: 'External AI consumption is paused by administrator.',
    };
  }
  const now = Date.now();
  const configured = cfg.providers.filter((p) => {
    if (!p.enabled || !p.key) return false;
    if (env.AI_PROVIDER !== 'auto' && env.AI_PROVIDER !== p.vendor) return false;
    if (p.isPaid && !cfg.paidProvidersEnabled) return false;
    if (p.dailyRequestBudget <= 0) return false;
    if (p.vendor === 'openrouter' && !isApprovedFreeOpenRouterModel(p.model)) return false;
    return true;
  });
  if (!configured.length) return null;
  const ready = configured.some(
    (p) =>
      p.key === '__GEMINI_POOL__' ||
      Math.max(p.cooldownUntil, localCooldownUntil.get(p.vendor) ?? 0) <= now,
  );
  if (ready) return null;
  return {
    errorKind: 'CIRCUIT_OPEN',
    httpStatus: 503,
    vendor: configured[0]?.vendor,
    message: 'AI provider circuit breaker is open; wait or rotate API key.',
  };
}

export interface StructuredCallOptions {
  /** Required: what the payload contains. Unknown values are treated as PERSONAL. */
  dataClass: AiDataClass;
  freeOnly?: boolean;
  timeout?: number;
  maxDeadlineMs?: number;
  userId?: string;
  pool?: BudgetPool;
  operation?: string;
  validateJson?: (parsed: unknown) => boolean;
  onFailure?: (failure: StructuredFailureInfo) => void;
}

export interface StructuredCallResult {
  content: string;
  vendor: AiVendor;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  fallbackUsed: boolean;
}

class ProviderCallError extends Error {
  constructor(
    public readonly kind: AiErrorKind,
    public readonly status?: number,
    public readonly retryAfterMs?: number,
    message = 'Provider request failed',
  ) {
    super(message);
  }
}

function parseRetryAfterMs(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0)
    return Math.min(86_400_000, Math.ceil(seconds * 1000));
  const ts = Date.parse(header);
  if (!Number.isNaN(ts)) return Math.min(86_400_000, Math.max(0, ts - Date.now()));
  return undefined;
}

function classifyHttpError(
  status: number,
  bodyText: string,
  retryAfterHeader?: string | null,
): ProviderCallError {
  const lower = bodyText.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
  if (
    status === 401 ||
    status === 403 ||
    /invalid[_ ]api[_ ]key|unauthorized|permission_denied/.test(lower)
  ) {
    return new ProviderCallError('AUTH', status, undefined, 'Invalid provider credentials');
  }
  if (
    status === 402 ||
    /insufficient[_ ]quota|billing|exceeded your current quota|credit balance/.test(lower)
  ) {
    return new ProviderCallError('QUOTA', status, retryAfterMs, 'Provider quota exhausted');
  }
  if (status === 429) {
    return new ProviderCallError(
      'RATE_LIMIT',
      status,
      retryAfterMs,
      'Provider rate limit exceeded',
    );
  }
  if (status === 404 || status === 410 || /model.*not found|deprecated|shut down/.test(lower)) {
    return new ProviderCallError('MODEL_UNAVAILABLE', status, undefined, 'Model unavailable');
  }
  if (status >= 500) {
    return new ProviderCallError(
      'SERVER_ERROR',
      status,
      retryAfterMs,
      'Upstream provider server error',
    );
  }
  return new ProviderCallError('VALIDATION', status, undefined, 'Provider rejected request');
}

export async function invokeProviderOnce(params: {
  vendor: AiVendor;
  key: string;
  model: string;
  name: string;
  schema: Record<string, unknown>;
  messages: Messages;
  timeoutMs: number;
}): Promise<{ content: string; inputTokens?: number; outputTokens?: number }> {
  const { vendor, key, model, name, schema, messages, timeoutMs } = params;

  if (vendor === 'openai') {
    const client = new OpenAI({ apiKey: key, timeout: timeoutMs, maxRetries: 0 });
    try {
      const reply = await client.chat.completions.create({
        model,
        store: false,
        messages,max_completion_tokens:8192,
        response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      });
      const choice = reply.choices[0];
      const text =
        choice?.finish_reason === 'stop' && !choice.message.refusal ? choice.message.content : null;
      if (!text)
        throw new ProviderCallError(
          'VALIDATION',
          200,
          undefined,
          'Invalid or refused OpenAI response',
        );
      return {
        content: text,
        inputTokens: reply.usage?.prompt_tokens,
        outputTokens: reply.usage?.completion_tokens,
      };
    } catch (err) {
      if (err instanceof ProviderCallError) throw err;
      const status =
        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
          ? err.status
          : undefined;
      const msg = err instanceof Error ? err.message : 'OpenAI request failed';
      if (status) {
        const retryAfter =
          err instanceof OpenAI.APIError ? err.headers?.get('retry-after') : undefined;
        throw classifyHttpError(status, msg, retryAfter);
      }
      if (err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message))) {
        throw new ProviderCallError('TIMEOUT', undefined, undefined, 'OpenAI request timed out');
      }
      throw new ProviderCallError('NETWORK', undefined, undefined, 'OpenAI network error');
    }
  }

  const post = async (url: string, headers: Record<string, string>, body: unknown) => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new ProviderCallError('TIMEOUT', undefined, undefined, 'Provider request timed out');
      }
      throw new ProviderCallError('NETWORK', undefined, undefined, 'Provider network error');
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw classifyHttpError(response.status, text, response.headers.get('retry-after'));
    }
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ProviderCallError(
        'VALIDATION',
        200,
        undefined,
        'Malformed JSON envelope from provider',
      );
    }
  };

  if (vendor === 'gemini') {
    const generationConfig: Record<string, unknown> = {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    };
    if (
      !NO_SAMPLING_GEMINI_MODELS.has(model) &&
      !model.startsWith('gemini-3.') &&
      !model.startsWith('gemini-4')
    ) {
      generationConfig.temperature = 0;
    }
    const data = await post(
      'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(model) +
        ':generateContent',
      { 'x-goog-api-key': key },
      {
        systemInstruction: { parts: [{ text: messages[0]!.content }] },
        contents: [{ role: 'user', parts: [{ text: messages[1]!.content }] }],
        generationConfig,
      },
    );
    const candidates = Array.isArray(data.candidates)
      ? (data.candidates as {
          finishReason?: string;
          content?: { parts?: { text?: string; thought?: boolean }[] };
        }[])
      : [];
    const c = candidates[0];
    const parts = Array.isArray(c?.content?.parts) ? c.content.parts : [];
    const textPart = parts.find((p) => !p.thought && typeof p.text === 'string');
    const usage = data.usageMetadata as
      { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
    if (c?.finishReason !== 'STOP' || !textPart?.text) {
      throw new ProviderCallError('VALIDATION', 200, undefined, 'Gemini response incomplete');
    }
    return {
      content: textPart.text,
      inputTokens: usage?.promptTokenCount,
      outputTokens: usage?.candidatesTokenCount,
    };
  }

  if (vendor === 'ollama') {
    const data = await post(
      key.replace(/\/$/, '') + '/api/chat',
      {},
      { model, messages, stream: false, format: schema, options: { temperature: 0 } },
    );
    const msg = data.message as { content?: string } | undefined;
    if (data.done === false || data.done_reason === 'length' || !msg?.content) {
      throw new ProviderCallError('VALIDATION', 200, undefined, 'Ollama response incomplete');
    }
    return {
      content: msg.content,
      inputTokens: typeof data.prompt_eval_count === 'number' ? data.prompt_eval_count : undefined,
      outputTokens: typeof data.eval_count === 'number' ? data.eval_count : undefined,
    };
  }

  // OpenAI-compatible REST endpoints: groq, openrouter, mistral, deepseek, together
  const endpoints: Record<'groq' | 'openrouter' | 'mistral' | 'deepseek' | 'together', string> = {
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    mistral: 'https://api.mistral.ai/v1/chat/completions',
    deepseek: 'https://api.deepseek.com/chat/completions',
    together: 'https://api.together.xyz/v1/chat/completions',
  };

  const extraHeaders: Record<string, string> =
    vendor === 'openrouter' ? { 'HTTP-Referer': env.APP_BASE_URL, 'X-Title': 'AI JobPilot' } : {};

  const useJsonSchema = vendor === 'together';
  const payloadMessages: Messages = useJsonSchema
    ? messages
    : [
        {
          role: 'system',
          content:
            messages[0]!.content + ' Return valid JSON matching schema: ' + JSON.stringify(schema),
        },
        messages[1]!,
      ];

  const data = await post(
    endpoints[vendor],
    { Authorization: 'Bearer ' + key, ...extraHeaders },
    {
      model,
      messages: payloadMessages,
 ...(VENDOR_SPECS[vendor].isPaid?{max_tokens:8192}:{}),
      temperature: 0,
      response_format: useJsonSchema
        ? { type: 'json_schema', json_schema: { name, strict: true, schema } }
        : { type: 'json_object' },
    },
  );

  const choices = Array.isArray(data.choices)
    ? (data.choices as {
        finish_reason?: string;
        message?: { content?: string | null; refusal?: string | null };
      }[])
    : [];
  const c = choices[0];
  const content = c?.message?.content?.trim();
  if (c?.finish_reason !== 'stop' || c.message?.refusal || !content) {
    throw new ProviderCallError(
      'VALIDATION',
      200,
      undefined,
      'Incomplete or invalid JSON response',
    );
  }
  const usage = data.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
  return {
    content,
    inputTokens: usage?.prompt_tokens,
    outputTokens: usage?.completion_tokens,
  };
}

async function markProviderHealth(
  vendor: AiVendor,
  success: boolean,
  errorKind?: AiErrorKind,
  errorMessage?: string,
  cooldownMs?: number,
) {
  const now = Date.now();
  if (success) {
    consecutiveFailures.set(vendor, 0);
    localCooldownUntil.delete(vendor);
  } else {
    const fails = (consecutiveFailures.get(vendor) ?? 0) + 1;
    consecutiveFailures.set(vendor, fails);
    const derivedCooldown =
      cooldownMs ??
      (errorKind === 'AUTH' || errorKind === 'MODEL_UNAVAILABLE'
        ? 15 * 60_000
        : errorKind === 'QUOTA'
          ? 15 * 60_000
          : errorKind === 'RATE_LIMIT'
            ? 60_000
            : fails >= 3
              ? 2 * 60_000
              : 0);
    if (derivedCooldown > 0) {
      localCooldownUntil.set(vendor, now + derivedCooldown);
    }
  }

  const prisma = getPrismaClient();
  if (!prisma) return;
  const lastError = errorMessage ? safeErrorText(errorMessage, 240) : 'Provider call failed';
  try {
    const until = localCooldownUntil.get(vendor);
    const healthStatus = success
      ? 'HEALTHY'
      : errorKind === 'AUTH'
        ? 'INVALID_CREDENTIALS'
        : errorKind === 'QUOTA'
          ? 'QUOTA_EXHAUSTED'
          : until && until > now
            ? 'OPEN_CIRCUIT'
            : 'DEGRADED';

    await prisma.aiProviderConfig.upsert({
      where: { vendor },
      create: {
        vendor,
        selectedModel: envModelForVendor(vendor),
        isPaid: VENDOR_SPECS[vendor].isPaid,
        priority: VENDOR_SPECS[vendor].defaultPriority,
        dailyRequestBudget: envDailyBudgetForVendor(vendor),
        healthStatus,
        cooldownUntil: until ? new Date(until) : null,
        lastSuccessAt: success ? new Date(now) : null,
        lastFailureAt: success ? null : new Date(now),
        lastError: success ? null : (lastError),
        lastErrorKind: success ? null : (errorKind ?? 'SERVER_ERROR'),
      },
      update: {
        healthStatus,
        cooldownUntil: success ? null : until ? new Date(until) : undefined,
        ...(success
          ? { lastSuccessAt: new Date(now), lastError: null, lastErrorKind: null }
          : {
              lastFailureAt: new Date(now),
              lastError: lastError,
              lastErrorKind: errorKind ?? 'SERVER_ERROR',
            }),
      },
    });
  } catch {
    // Non-fatal telemetry failure
  }
}

/** Names to redact from personal payloads. */
export async function loadFullName(userId: string): Promise<string | undefined> {
  const user = await getPrismaClient()!.user.findUnique({
    where: { id: userId },
    select: { fullName: true, profile: { select: { fullName: true } } },
  });
  return [user?.profile?.fullName, user?.fullName].filter(Boolean).join('\n') || undefined;
}

export async function structuredWithMeta(
  name: string,
  schema: Record<string, unknown>,
  messages: Messages,
  options: StructuredCallOptions,
): Promise<StructuredCallResult | null> {
  const opts = (typeof options === 'object' && options ? options : {}) as StructuredCallOptions;
  const dataClass = normalizeDataClass(opts.dataClass);
  const personal = dataClass === 'PERSONAL';
  const blocked = (reason: AiPrivacyReason) => {
    opts.onFailure?.(privacyFailure(reason));
    return null;
  };

  if (env.AI_PROVIDER === 'deterministic') return null;
  // PERSONAL calls always re-read approvals so a revocation applies at once.
  const config = await loadRuntimeAiConfig(personal);
  if (personal && config.unavailable) return blocked('PRIVACY_CONFIG_UNAVAILABLE');
  if (config.emergencyDisableExternalAi) {
    opts.onFailure?.({
      errorKind: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
      message: 'External AI consumption is paused by administrator.',
    });
    return null;
  }

  const perRequestTimeout = opts.timeout ?? 20000;
  const maxDeadlineMs = opts.maxDeadlineMs ?? Math.max(perRequestTimeout * 2, 30000);
  const deadline = Date.now() + maxDeadlineMs;
  const pool: BudgetPool = opts.pool ?? 'FREE';
  const operation = opts.operation ?? name;
  const now = Date.now();

  // Privacy gate: decided before any budget reservation or network call.
  if (personal) {
    const reason = await consentBlock(opts.userId);
    if (reason) return blocked(reason);
  }

  const configured = config.providers.filter(
    (p) =>
      isProviderConfigured(p, config, opts.freeOnly) &&
      (!personal || isProviderPersonalEligible(p, config.failoverEnabled)),
  );
  if (personal && !configured.length) return blocked('NO_APPROVED_PROVIDER');

  // Redaction happens after the gate and never changes the class.
  let fullName: string | undefined;
  if (personal) {
    try {
      fullName = await loadFullName(opts.userId!);
    } catch {
      return blocked('PRIVACY_CONFIG_UNAVAILABLE');
    }
  }
  const outgoing = minimizeMessages(messages, { fullName });

  /** The only way out to a provider: personal data never leaves without an approval. */
  const dispatch = (
    params: Omit<Parameters<typeof invokeProviderOnce>[0], 'name' | 'schema' | 'messages'>,
    approved: boolean,
  ) => {
    if (personal && !approved) throw new PrivacyBlockedError();
    return invokeProviderOnce({ ...params, name, schema, messages: outgoing });
  };

  const candidates = configured.filter((p) => !isCoolingDown(p, now));

  if (!candidates.length) {
    if (configured.length > 0) {
      opts.onFailure?.({
        errorKind: 'CIRCUIT_OPEN',
        httpStatus: 503,
        vendor: configured[0]?.vendor,
        message: 'AI provider circuit breaker is open; wait or rotate API key.',
      });
    }
    return null;
  }

  const attemptList = config.failoverEnabled ? candidates : candidates.slice(0, 1);
  let attemptIndex = 0;
  let geminiQuotaExhausted = false;
  let lastFailure: StructuredFailureInfo | null = null;
  const pendingQuotaAlerts: Array<{
    keyId?: string;
    label: string;
    keyMask: string;
    reason: string;
    requestsToday?: number;
    dailyLimit?: number;
  }> = [];

  async function flushAdminAlerts(failoverOutcome: string) {
    for (const item of pendingQuotaAlerts) {
      await notifyAdminGeminiQuotaExhausted({ ...item, failoverOutcome }).catch(() => false);
    }
    pendingQuotaAlerts.length = 0;
  }

  for (const candidate of attemptList) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 500) break;

    const poolBudget =
      pool === 'FREE' ? candidate.freePoolDailyBudget : candidate.premiumPoolDailyBudget;

    if (candidate.vendor === 'gemini') {
      const poolOverview = await listGeminiPoolOverview();
      const enabledPoolRows = poolOverview.filter((k) => k.enabled);
      if (!enabledPoolRows.length && candidate.key === '__GEMINI_POOL__') {
        attemptIndex++;
        continue;
      }
      // For personal data only approved keys count. Skipped keys are left untouched:
      // no health change and no quota alert.
      const approvedKey = (k: {
        personalDataApproved?: boolean;
        personalDataTermsRef?: string | null;
      }) =>
        isPersonalEligible('gemini', {
          approved: k.personalDataApproved === true,
          termsRef: k.personalDataTermsRef,
        });
      const usableRows = personal ? enabledPoolRows.filter(approvedKey) : enabledPoolRows;
      if (usableRows.length > 0) {
        const activePoolKeys = (await listActiveGeminiPoolKeys()).filter(
          (k) => !personal || approvedKey(k),
        );
        if (activePoolKeys.length === 0) {
          geminiQuotaExhausted = true;
          for (const k of usableRows) {
            if (k.healthStatus === 'QUOTA_EXHAUSTED' || k.requestsToday >= k.dailyLimit) {
              pendingQuotaAlerts.push({
                keyId: k.id,
                label: k.label,
                keyMask: k.keyMask,
                reason: 'Daily quota exhausted',
                requestsToday: k.requestsToday,
                dailyLimit: k.dailyLimit,
              });
            }
          }
          attemptIndex++;
          continue;
        }

        for (const [keyIndex, pk] of activePoolKeys.entries()) {
          if (deadline - Date.now() < 500) break;
          const slot = await reserveGeminiPoolKeySlot(pk.id, pk.fingerprint, {
            vendor: 'gemini',
            pool,
            dailyBudget: candidate.dailyRequestBudget,
            poolBudget,
            monthlySpendLimitUsd: candidate.monthlySpendLimitUsd,
          }, personal);
          const reservation = slot.reservation;
          if (!slot.allowed || !reservation) {
            geminiQuotaExhausted = true;
            if (slot.dailyLimit)
              pendingQuotaAlerts.push({
                keyId: pk.id,
                label: pk.label,
                keyMask: pk.keyMask,
                reason: reservation?.reason ?? 'Daily request limit reached',
                requestsToday: slot.requestsToday,
                dailyLimit: slot.dailyLimit,
              });
            if (reservation) break;
            continue;
          }
          const start = performance.now();
          const attemptTimeout = Math.min(perRequestTimeout, deadline - Date.now());
          if (attemptTimeout <= 0) {
            await releaseUnusedReservation(
              'gemini',
              reservation,
              poolBudget === null ? null : pool,
              {
                id: pk.id,
                fingerprint: pk.fingerprint,
                dateKey: slot.dateKey,
                requestsToday: slot.requestsToday,
              },
            );
            break;
          }
          try {
            const res = await dispatch(
              { vendor: 'gemini', key: pk.key, model: candidate.model, timeoutMs: attemptTimeout },
              approvedKey(pk),
            );
            const latencyMs = Math.round(performance.now() - start);
            let parsed: unknown;
            try {
              parsed = JSON.parse(res.content);
            } catch {
              throw new ProviderCallError(
                'VALIDATION',
                200,
                undefined,
                'Model returned non-JSON content',
              );
            }
            if (opts.validateJson && !opts.validateJson(parsed)) {
              throw new ProviderCallError(
                'VALIDATION',
                200,
                undefined,
                'Model output failed validation',
              );
            }

            await Promise.allSettled([
              markGeminiPoolKeyOutcome({
                keyId: pk.id,
                fingerprint: pk.fingerprint,
                dateKey: slot.dateKey,
                success: true,
              }),
              markProviderHealth('gemini', true),
              recordProviderAttempt({
                userId: opts.userId,
                operation,
                vendor: 'gemini',
                model: candidate.model,
                pool,
                dateKey: reservation.dateKey,
                monthKey: reservation.monthKey, holdId:reservation.holdId,
                success: true,
                latencyMs,
                inputTokens: res.inputTokens,
                outputTokens: res.outputTokens,
                fallbackUsed: attemptIndex > 0 || keyIndex > 0 || pendingQuotaAlerts.length > 0,
              }),
            ]);

            const usedPoolFailover = keyIndex > 0 || pendingQuotaAlerts.length > 0;
            if (usedPoolFailover) {
              await flushAdminAlerts(
                `Failover succeeded using Gemini key "${pk.label}" (${pk.keyMask})`,
              );
            }

            return {
              content: res.content,
              vendor: 'gemini',
              model: candidate.model,
              inputTokens: res.inputTokens,
              outputTokens: res.outputTokens,
              latencyMs,
              fallbackUsed: attemptIndex > 0 || usedPoolFailover,
            };
          } catch (err) {
            if (err instanceof PrivacyBlockedError) {
              await releaseUnusedReservation(
                'gemini',
                reservation,
                poolBudget === null ? null : pool,
                {
                  id: pk.id,
                  fingerprint: pk.fingerprint,
                  dateKey: slot.dateKey,
                  requestsToday: slot.requestsToday,
                },
              );
              return blocked('NO_APPROVED_PROVIDER');
            }
            const latencyMs = Math.round(performance.now() - start);
            const pErr =
              err instanceof ProviderCallError
                ? err
                : new ProviderCallError('NETWORK', undefined, undefined, 'Provider call failed');

            await Promise.allSettled([
              markGeminiPoolKeyOutcome({
                keyId: pk.id,
                fingerprint: pk.fingerprint,
                dateKey: slot.dateKey,
                success: false,
                errorKind: pErr.kind,
                cooldownMs: pErr.retryAfterMs,
              }),
              recordProviderAttempt({
                userId: opts.userId,
                operation,
                vendor: 'gemini',
                model: candidate.model,
                pool,
                dateKey: reservation.dateKey,
                monthKey: reservation.monthKey, holdId:reservation.holdId,
                success: false,
                errorKind: pErr.kind,
                httpStatus: pErr.status,
                latencyMs,
                fallbackUsed: attemptIndex > 0,
              }),
            ]);

            if (pErr.kind === 'QUOTA' || pErr.kind === 'RATE_LIMIT') {
              geminiQuotaExhausted = true;
              pendingQuotaAlerts.push({
                keyId: pk.id,
                label: pk.label,
                keyMask: pk.keyMask,
                reason:
                  pErr.status === 429 ? 'HTTP 429 Rate Limit / Quota Exhausted' : 'Quota Exhausted',
                requestsToday: slot.requestsToday,
                dailyLimit: slot.dailyLimit,
              });
            }
            lastFailure = {
              errorKind: pErr.kind,
              httpStatus: pErr.status,
              vendor: 'gemini',
              message: pErr.message,
            };
            if (!config.failoverEnabled) break;
          }
        }

        await markProviderHealth(
          'gemini',
          false,
          geminiQuotaExhausted ? 'QUOTA' : 'SERVER_ERROR',
          geminiQuotaExhausted
            ? 'All configured Gemini keys exhausted'
            : 'Gemini pool request failed',
        ).catch(() => {});
        if (!candidate.primaryDbKey || !config.failoverEnabled) {
          attemptIndex++;
          continue;
        }
      }
      // A pool with no approved key is passed over; the stored primary key is its failover.
      else if (
        enabledPoolRows.length > 0 &&
        (!candidate.primaryDbKey || !config.failoverEnabled)
      ) {
        attemptIndex++;
        continue;
      }
    }

    const activeKey =
      candidate.key === '__GEMINI_POOL__' ? (candidate.primaryDbKey ?? '') : candidate.key;
    const directApproved =
      rowPersonalEligible(candidate) &&
      (candidate.key === '__GEMINI_POOL__'
        ? activeKey === candidate.primaryDbKey
        : candidate.keySource === 'DATABASE');
    if (!activeKey || (personal && !directApproved)) {
      attemptIndex++;
      continue;
    }

    const maxAttemptsForVendor = 2; // 1 initial + up to 1 bounded retry for transient errors
    let vendorSucceeded = false;

    for (let retry = 0; retry < maxAttemptsForVendor; retry++) {
      const timeLeft = deadline - Date.now();
      if (timeLeft < 500) break;

      const reservation = await reserveProviderBudget({
        vendor: candidate.vendor,
        pool,
        dailyBudget: candidate.dailyRequestBudget,
        poolBudget,
        monthlySpendLimitUsd: candidate.monthlySpendLimitUsd,estimatedMaxUsd:estimateCostUsd(candidate.vendor,Buffer.byteLength(JSON.stringify({messages:outgoing,schema}))*2+512,8192),
      }).catch(() => null);
      if (!reservation) {
        logger.warn('AI budget unavailable, skipping external requests');
        if (geminiQuotaExhausted) break;
        return null;
      }

      if (!reservation.allowed) {
        logger.warn(
          { vendor: candidate.vendor, reason: reservation.reason, pool },
          'AI provider skipped due to budget cap',
        );
        lastFailure = {
          errorKind: 'QUOTA',
          httpStatus: 429,
          vendor: candidate.vendor,
          message: reservation.reason ?? 'Daily budget reached',
        };
        if (candidate.vendor === 'gemini') {
          geminiQuotaExhausted = true;
          pendingQuotaAlerts.push({
            label: 'Primary Gemini key',
            keyMask: maskSecret(activeKey),
            reason: reservation.reason ?? 'Daily budget reached',
            requestsToday: reservation.reservedAll,
            dailyLimit: reservation.dailyBudget,
          });
        }
        break;
      }

      const start = performance.now();
      const attemptTimeout = Math.min(perRequestTimeout, deadline - Date.now());
      if (attemptTimeout <= 0) {
        await releaseUnusedReservation(
          candidate.vendor,
          reservation,
          poolBudget === null ? null : pool,
        );
        break;
      }
      try {
        const res = await dispatch(
          {
            vendor: candidate.vendor,
            key: activeKey,
            model: candidate.model,
            timeoutMs: attemptTimeout,
          },
          directApproved,
        );
        const latencyMs = Math.round(performance.now() - start);
        let parsed: unknown;
        try {
          parsed = JSON.parse(res.content);
        } catch {
          throw new ProviderCallError(
            'VALIDATION',
            200,
            undefined,
            'Model returned non-JSON content',
          );
        }
        if (opts.validateJson && !opts.validateJson(parsed)) {
          throw new ProviderCallError(
            'VALIDATION',
            200,
            undefined,
            'Model output failed validation',
          );
        }

        await Promise.allSettled([
          markProviderHealth(candidate.vendor, true),
          recordProviderAttempt({
            userId: opts.userId,
            operation,
            vendor: candidate.vendor,
            model: candidate.model,
            pool,
            dateKey: reservation.dateKey,
            monthKey: reservation.monthKey, holdId:reservation.holdId,
            success: true,
            latencyMs,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            fallbackUsed: attemptIndex > 0,
          }),
        ]).then((results) => {
          if (results.some((result) => result.status === 'rejected'))
            logger.warn({ vendor: candidate.vendor }, 'AI usage or health update failed');
        });

        if (pendingQuotaAlerts.length > 0) {
          await flushAdminAlerts(
            `Failover succeeded using ${candidate.vendor} (${candidate.model})`,
          );
        }
        vendorSucceeded = true;
        return {
          content: res.content,
          vendor: candidate.vendor,
          model: candidate.model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          latencyMs,
          fallbackUsed: attemptIndex > 0,
        };
      } catch (err) {
        if (err instanceof PrivacyBlockedError) {
          await releaseUnusedReservation(
            candidate.vendor,
            reservation,
            poolBudget === null ? null : pool,
          );
          return blocked('NO_APPROVED_PROVIDER');
        }
        const latencyMs = Math.round(performance.now() - start);
        const pErr =
          err instanceof ProviderCallError
            ? err
            : new ProviderCallError('NETWORK', undefined, undefined, 'Provider call failed');

        await Promise.allSettled([
          markProviderHealth(candidate.vendor, false, pErr.kind, pErr.message, pErr.retryAfterMs),
          recordProviderAttempt({
            userId: opts.userId,
            operation,
            vendor: candidate.vendor,
            model: candidate.model,
            pool,
            dateKey: reservation.dateKey,
            monthKey: reservation.monthKey, holdId:reservation.holdId,
            success: false,
            errorKind: pErr.kind,
            httpStatus: pErr.status,
            latencyMs,
            fallbackUsed: attemptIndex > 0,
          }),
        ]).then((results) => {
          if (results.some((result) => result.status === 'rejected'))
            logger.warn({ vendor: candidate.vendor }, 'AI usage or health update failed');
        });

        if (
          candidate.vendor === 'gemini' &&
          (pErr.kind === 'QUOTA' || pErr.kind === 'RATE_LIMIT')
        ) {
          geminiQuotaExhausted = true;
          pendingQuotaAlerts.push({
            label: 'Primary Gemini key',
            keyMask: maskSecret(candidate.key),
            reason:
              pErr.status === 429 ? 'HTTP 429 Rate Limit / Quota Exhausted' : 'Quota Exhausted',
            requestsToday: reservation.reservedAll,
            dailyLimit: reservation.dailyBudget,
          });
        }

        logger.warn(
          {
            vendor: candidate.vendor,
            model: candidate.model,
            errorKind: pErr.kind,
            status: pErr.status,
          },
          'AI provider attempt failed',
        );
        lastFailure = {
          errorKind: pErr.kind,
          httpStatus: pErr.status,
          vendor: candidate.vendor,
          message: pErr.message,
        };

        const retryable =
          retry === 0 && ['TIMEOUT', 'NETWORK', 'SERVER_ERROR', 'RATE_LIMIT'].includes(pErr.kind);
        if (!retryable) break;

        const jitter = Math.floor(Math.random() * 250);
        const waitMs = pErr.retryAfterMs ?? 500 + jitter;
        if (
          waitMs > deadline - Date.now() - 500 ||
          (pErr.retryAfterMs && pErr.retryAfterMs > 4000)
        ) {
          // Respect long Retry-After by failing over instead of stalling the user request
          break;
        }
        await delay(waitMs).catch(() => {});
      }
    }

    if (vendorSucceeded) break;
    attemptIndex++;
  }

  if (geminiQuotaExhausted) {
    await flushAdminAlerts('All Gemini keys and backup providers exhausted; request not served.');
    if (opts.userId) {
      await notifyUserGeminiQuotaReached(opts.userId).catch(() => false);
    }
    opts.onFailure?.(
      lastFailure ?? {
        errorKind: 'QUOTA',
        httpStatus: 503,
        vendor: 'gemini',
        message: 'All configured Gemini keys exhausted.',
      },
    );
    throw new GeminiPoolExhaustedError();
  }

  if (lastFailure) {
    opts.onFailure?.(lastFailure);
  }
  return null;
}

export async function structured(
  name: string,
  schema: Record<string, unknown>,
  messages: Messages,
  options: StructuredCallOptions,
): Promise<string | null> {
  const result = await structuredWithMeta(name, schema, messages, options);
  return result ? result.content : null;
}
