import OpenAI from 'openai';
import { setTimeout as delay } from 'node:timers/promises';
import type { AiVendor } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getPrismaClient } from '../../config/prisma.js';
import {
  ALL_AI_VENDORS,
  VENDOR_SPECS,
  envDailyBudgetForVendor,
  envKeyForVendor,
  envModelForVendor,
  isApprovedFreeOpenRouterModel,
} from './catalog.js';
import { decryptSecret } from './crypto.js';
import {
  readRedisConfigVersion,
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
}

export interface RuntimeAiConfig {
  providers: ResolvedProvider[];
  failoverEnabled: boolean;
  paidProvidersEnabled: boolean;
  emergencyDisableExternalAi: boolean;
  configVersion: number;
  loadedAt: number;
}

const localCooldownUntil = new Map<string, number>();
const consecutiveFailures = new Map<string, number>();

let configCache: RuntimeAiConfig | null = null;
const CACHE_TTL_MS = 10_000;

export function invalidateAiConfigCache() {
  configCache = null;
}

export function clearAiProviderCooldownsForTests() {
  localCooldownUntil.clear();
  consecutiveFailures.clear();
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
  if (!force && env.NODE_ENV !== 'test' && configCache && now - configCache.loadedAt < CACHE_TTL_MS) {
    const redisVersion = await readRedisConfigVersion();
    if (redisVersion === null || redisVersion === configCache.configVersion) {
      return configCache;
    }
  }

  const priorities = defaultPriorityMap();
  const prisma = getPrismaClient();
  let dbProviders: Awaited<ReturnType<NonNullable<typeof prisma>['aiProviderConfig']['findMany']>> =
    [];
  let globalRow: Awaited<
    ReturnType<NonNullable<typeof prisma>['aiGlobalSettings']['findUnique']>
  > | null = null;

  if (prisma) {
    try {
      [dbProviders, globalRow] = await Promise.all([
        prisma.aiProviderConfig.findMany(),
        prisma.aiGlobalSettings.findUnique({ where: { id: 'default' } }),
      ]);
    } catch {
      logger.warn('AI controls unavailable, using local fallback');
      return { providers: [], paidProvidersEnabled: false, emergencyDisableExternalAi: true, failoverEnabled: false, configVersion: 0, loadedAt: now };
    }
  }

  const dbByVendor = new Map(dbProviders.map((r) => [r.vendor, r]));
  const paidProvidersEnabled = env.ENABLE_PAID_AI_PROVIDERS && (globalRow?.paidProvidersEnabled ?? true);
  const failoverEnabled = globalRow?.failoverEnabled ?? env.ENABLE_AI_FAILOVER;
  const emergencyDisableExternalAi = globalRow?.emergencyDisableExternalAi ?? false;
  const configVersion = globalRow?.configVersion ?? 1;

  const resolved: ResolvedProvider[] = [];
  for (const vendor of ALL_AI_VENDORS) {
    const spec = VENDOR_SPECS[vendor];
    const row = dbByVendor.get(vendor);
    let key = '';
    let keySource: 'DATABASE' | 'ENV' = 'ENV';

    if (vendor === 'ollama') {
      key = row?.baseUrl?.trim() || env.OLLAMA_BASE_URL || '';
      keySource = row?.baseUrl ? 'DATABASE' : 'ENV';
    } else if (row?.encryptedApiKey) {
      try {
        key = decryptSecret(row.encryptedApiKey);
        keySource = 'DATABASE';
      } catch {
        key = '';
        keySource = 'DATABASE';
        logger.warn({ vendor }, 'Stored credential unavailable, skipping provider');
      }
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
    const dailyRequestBudget = row ? row.dailyRequestBudget : envBudget;
    const freePoolDailyBudget = row?.freePoolDailyBudget ?? null;
    const premiumPoolDailyBudget = row?.premiumPoolDailyBudget ?? null;
    const monthlySpendLimitUsd = row?.monthlySpendLimitUsd ?? 0;
    const cooldownUntil = Math.max(
      row?.cooldownUntil?.getTime() ?? 0,
      localCooldownUntil.get(vendor) ?? 0,
    );

    resolved.push({
      vendor,
      key,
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
      if (
        item.vendor === 'openrouter' &&
        !isApprovedFreeOpenRouterModel(item.model)
      ) {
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
    if (Math.max(p.cooldownUntil, localCooldownUntil.get(p.vendor) ?? 0) > now) return false;
    if (
      p.vendor === 'openrouter' &&
      !isApprovedFreeOpenRouterModel(p.model)
    ) {
      return false;
    }
    return true;
  });
  return match ? { vendor: match.vendor, key: match.key, model: match.model } : undefined;
}

export const freeDraft = () => ['gemini', 'groq', 'openrouter', 'mistral'].includes(selected()?.vendor ?? '');

export type Messages = { role: 'system' | 'user'; content: string }[];

export interface StructuredCallOptions {
  timeout?: number;
  maxDeadlineMs?: number;
  userId?: string;
  pool?: BudgetPool;
  operation?: string;
  validateJson?: (parsed: unknown) => boolean;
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
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(86_400_000, Math.ceil(seconds * 1000));
  const ts = Date.parse(header);
  if (!Number.isNaN(ts)) return Math.min(86_400_000, Math.max(0, ts - Date.now()));
  return undefined;
}

function classifyHttpError(status: number, bodyText: string, retryAfterHeader?: string | null): ProviderCallError {
  const lower = bodyText.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
  if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized|permission_denied/.test(lower)) {
    return new ProviderCallError('AUTH', status, undefined, 'Invalid provider credentials');
  }
  if (
    status === 402 ||
    /insufficient[_ ]quota|billing|exceeded your current quota|credit balance/.test(lower)
  ) {
    return new ProviderCallError('QUOTA', status, retryAfterMs, 'Provider quota exhausted');
  }
  if (status === 429) {
    return new ProviderCallError('RATE_LIMIT', status, retryAfterMs, 'Provider rate limit exceeded');
  }
  if (status === 404 || status === 410 || /model.*not found|deprecated|shut down/.test(lower)) {
    return new ProviderCallError('MODEL_UNAVAILABLE', status, undefined, 'Model unavailable');
  }
  if (status >= 500) {
    return new ProviderCallError('SERVER_ERROR', status, retryAfterMs, 'Upstream provider server error');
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
        messages,
        response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      });
      const choice = reply.choices[0];
      const text = choice?.finish_reason === 'stop' && !choice.message.refusal ? choice.message.content : null;
      if (!text) throw new ProviderCallError('VALIDATION', 200, undefined, 'Invalid or refused OpenAI response');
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
        const retryAfter = err instanceof OpenAI.APIError ? err.headers?.get('retry-after') : undefined;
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
      throw new ProviderCallError('VALIDATION', 200, undefined, 'Malformed JSON envelope from provider');
    }
  };

  if (vendor === 'gemini') {
    const generationConfig: Record<string, unknown> = {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    };
    if (!NO_SAMPLING_GEMINI_MODELS.has(model) && !model.startsWith('gemini-3.') && !model.startsWith('gemini-4')) {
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
      ? (data.candidates as { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[])
      : [];
    const c = candidates[0];
    const parts = Array.isArray(c?.content?.parts) ? c.content.parts : [];
    const textPart = parts.find((p) => !p.thought && typeof p.text === 'string');
    const usage = data.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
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
    vendor === 'openrouter'
      ? { 'HTTP-Referer': env.APP_BASE_URL, 'X-Title': 'AI JobPilot' }
      : {};

  const useJsonSchema = vendor === 'together';
  const payloadMessages: Messages = useJsonSchema
    ? messages
    : [
        {
          role: 'system',
          content: messages[0]!.content + ' Return valid JSON matching schema: ' + JSON.stringify(schema),
        },
        messages[1]!,
      ];

  const data = await post(
    endpoints[vendor],
    { Authorization: 'Bearer ' + key, ...extraHeaders },
    {
      model,
      messages: payloadMessages,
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
    throw new ProviderCallError('VALIDATION', 200, undefined, 'Incomplete or invalid JSON response');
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
        lastError: success ? null : (errorMessage?.slice(0, 240) ?? 'Provider call failed'),
        lastErrorKind: success ? null : (errorKind ?? 'SERVER_ERROR'),
      },
      update: {
        healthStatus,
        cooldownUntil: success ? null : until ? new Date(until) : undefined,
        ...(success
          ? { lastSuccessAt: new Date(now), lastError: null, lastErrorKind: null }
          : {
              lastFailureAt: new Date(now),
              lastError: errorMessage?.slice(0, 240) ?? 'Provider call failed',
              lastErrorKind: errorKind ?? 'SERVER_ERROR',
            }),
      },
    });
  } catch {
    // Non-fatal telemetry failure
  }
}

export async function structuredWithMeta(
  name: string,
  schema: Record<string, unknown>,
  messages: Messages,
  timeoutOrOptions: number | StructuredCallOptions = 20000,
): Promise<StructuredCallResult | null> {
  const opts: StructuredCallOptions =
    typeof timeoutOrOptions === 'number' ? { timeout: timeoutOrOptions } : timeoutOrOptions;

  if (env.AI_PROVIDER === 'deterministic') return null;
  const config = await loadRuntimeAiConfig();
  if (config.emergencyDisableExternalAi) return null;

  const perRequestTimeout = opts.timeout ?? 20000;
  const maxDeadlineMs = opts.maxDeadlineMs ?? Math.max(perRequestTimeout * 2, 30000);
  const deadline = Date.now() + maxDeadlineMs;
  const pool: BudgetPool = opts.pool ?? 'FREE';
  const operation = opts.operation ?? name;
  const now = Date.now();

  const candidates = config.providers.filter((p) => {
    if (!p.enabled || !p.key) return false;
    if (env.AI_PROVIDER !== 'auto' && env.AI_PROVIDER !== p.vendor) return false;
    if (p.isPaid && !config.paidProvidersEnabled) return false;
    if (Math.max(p.cooldownUntil, localCooldownUntil.get(p.vendor) ?? 0) > now) return false;
    if (
      p.vendor === 'openrouter' &&
      !isApprovedFreeOpenRouterModel(p.model)
    ) {
      return false;
    }
    return true;
  });

  if (!candidates.length) return null;

  const attemptList = config.failoverEnabled ? candidates : candidates.slice(0, 1);
  let attemptIndex = 0;

  for (const candidate of attemptList) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 500) break;

    const poolBudget =
      pool === 'FREE' ? candidate.freePoolDailyBudget : candidate.premiumPoolDailyBudget;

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
        monthlySpendLimitUsd: candidate.monthlySpendLimitUsd,
      }).catch(() => null);
      if (!reservation) {
        logger.warn('AI budget unavailable, skipping external requests');
        return null;
      }

      if (!reservation.allowed) {
        logger.warn(
          { vendor: candidate.vendor, reason: reservation.reason, pool },
          'AI provider skipped due to budget cap',
        );
        break;
      }

      const start = performance.now();
      const attemptTimeout = Math.min(perRequestTimeout, deadline - Date.now());
      if (attemptTimeout <= 0) return null;
      try {
        const res = await invokeProviderOnce({
          vendor: candidate.vendor,
          key: candidate.key,
          model: candidate.model,
          name,
          schema,
          messages,
          timeoutMs: attemptTimeout,
        });
        const latencyMs = Math.round(performance.now() - start);
        let parsed: unknown;
        try {
          parsed = JSON.parse(res.content);
        } catch {
          throw new ProviderCallError('VALIDATION', 200, undefined, 'Model returned non-JSON content');
        }
        if (opts.validateJson && !opts.validateJson(parsed)) {
          throw new ProviderCallError('VALIDATION', 200, undefined, 'Model output failed validation');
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
            monthKey: reservation.monthKey,
            success: true,
            latencyMs,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            fallbackUsed: attemptIndex > 0,
          }),
        ]).then(results => {
          if (results.some(result => result.status === 'rejected'))
            logger.warn({ vendor: candidate.vendor }, 'AI usage or health update failed');
        });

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
        const latencyMs = Math.round(performance.now() - start);
        const pErr =
          err instanceof ProviderCallError
            ? err
            : new ProviderCallError('NETWORK', undefined, undefined, 'Provider call failed');

        await Promise.allSettled([
          markProviderHealth(
            candidate.vendor,
            false,
            pErr.kind,
            pErr.message,
            pErr.retryAfterMs,
          ),
          recordProviderAttempt({
            userId: opts.userId,
            operation,
            vendor: candidate.vendor,
            model: candidate.model,
            pool,
            dateKey: reservation.dateKey,
            monthKey: reservation.monthKey,
            success: false,
            errorKind: pErr.kind,
            httpStatus: pErr.status,
            latencyMs,
            fallbackUsed: attemptIndex > 0,
          }),
        ]).then(results => {
          if (results.some(result => result.status === 'rejected'))
            logger.warn({ vendor: candidate.vendor }, 'AI usage or health update failed');
        });

        logger.warn(
          {
            vendor: candidate.vendor,
            model: candidate.model,
            errorKind: pErr.kind,
            status: pErr.status,
          },
          'AI provider attempt failed',
        );

        const retryable =
          retry === 0 &&
          ['TIMEOUT', 'NETWORK', 'SERVER_ERROR', 'RATE_LIMIT'].includes(pErr.kind);
        if (!retryable) break;

        const jitter = Math.floor(Math.random() * 250);
        const waitMs = pErr.retryAfterMs ?? 500 + jitter;
        if (waitMs > deadline - Date.now() - 500 || (pErr.retryAfterMs && pErr.retryAfterMs > 4000)) {
          // Respect long Retry-After by failing over instead of stalling the user request
          break;
        }
        await delay(waitMs).catch(() => {});
      }
    }

    if (vendorSucceeded) break;
    attemptIndex++;
  }

  return null;
}

export async function structured(
  name: string,
  schema: Record<string, unknown>,
  messages: Messages,
  timeoutOrOptions: number | StructuredCallOptions = 20000,
): Promise<string | null> {
  const result = await structuredWithMeta(name, schema, messages, timeoutOrOptions);
  return result ? result.content : null;
}
