import type { AiVendor } from '@jobpilot/shared';
import { env } from '../../config/env.js';

export interface AiVendorSpec {
  vendor: AiVendor;
  name: string;
  defaultPriority: number;
  isPaid: boolean;
  defaultModel: string;
  availableModels: string[];
  approvedFreeModels?: string[];
  supportsJsonSchema: boolean;
  quotaWindowNote: string;
  quotaTimezone: string;
  costPer1MInputUsd: number;
  costPer1MOutputUsd: number;
}

export const OPENROUTER_APPROVED_FREE_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-3-27b-it:free',
  'mistralai/mistral-small-3.1-24b-instruct:free',
  'deepseek/deepseek-r1-0528:free',
] as const;

export const VENDOR_SPECS: Record<AiVendor, AiVendorSpec> = {
  gemini: {
    vendor: 'gemini',
    name: 'Google Gemini',
    defaultPriority: 1,
    isPaid: false,
    defaultModel: env.GEMINI_MODEL,
    availableModels: ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash'],
    supportsJsonSchema: true,
    quotaWindowNote: 'Daily free-tier RPD resets at midnight Pacific Time (America/Los_Angeles).',
    quotaTimezone: 'America/Los_Angeles',
    costPer1MInputUsd: 0,
    costPer1MOutputUsd: 0,
  },
  groq: {
    vendor: 'groq',
    name: 'Groq',
    defaultPriority: 2,
    isPaid: false,
    defaultModel: env.GROQ_MODEL,
    availableModels: [
      'llama-3.3-70b-versatile',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'llama-3.1-8b-instant',
    ],
    supportsJsonSchema: false,
    quotaWindowNote: 'Organization RPM/TPM and daily RPD caps apply; Llama 3.3 70B may require Developer plan.',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0,
    costPer1MOutputUsd: 0,
  },
  openrouter: {
    vendor: 'openrouter',
    name: 'OpenRouter',
    defaultPriority: 3,
    isPaid: false,
    defaultModel: env.OPENROUTER_MODEL,
    availableModels: [...OPENROUTER_APPROVED_FREE_MODELS],
    approvedFreeModels: [...OPENROUTER_APPROVED_FREE_MODELS],
    supportsJsonSchema: false,
    quotaWindowNote: 'Approved :free models capped at 20 RPM and 50 RPD (1,000 RPD with >= $10 lifetime credits).',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0,
    costPer1MOutputUsd: 0,
  },
  mistral: {
    vendor: 'mistral',
    name: 'Mistral AI',
    defaultPriority: 4,
    isPaid: false,
    defaultModel: env.MISTRAL_MODEL,
    availableModels: ['mistral-small-latest', 'open-mistral-nemo', 'mistral-medium-latest', 'mistral-large-latest'],
    supportsJsonSchema: false,
    quotaWindowNote: 'Experiment/free tier subject to strict RPM/monthly limits; verify commercial eligibility.',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0,
    costPer1MOutputUsd: 0,
  },
  deepseek: {
    vendor: 'deepseek',
    name: 'DeepSeek',
    defaultPriority: 5,
    isPaid: true,
    defaultModel: env.DEEPSEEK_MODEL,
    availableModels: ['deepseek-chat', 'deepseek-reasoner'],
    supportsJsonSchema: false,
    quotaWindowNote: 'Paid per-token API; requires paid-provider opt-in and budget allocation.',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0.27,
    costPer1MOutputUsd: 1.1,
  },
  together: {
    vendor: 'together',
    name: 'Together AI',
    defaultPriority: 6,
    isPaid: true,
    defaultModel: env.TOGETHER_MODEL,
    availableModels: [
      'meta-llama/Llama-3.3-70B-Instruct-Turbo',
      'Qwen/Qwen2.5-72B-Instruct-Turbo',
      'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo',
    ],
    supportsJsonSchema: true,
    quotaWindowNote: 'Paid serverless API; requires paid-provider opt-in and budget allocation.',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0.88,
    costPer1MOutputUsd: 0.88,
  },
  openai: {
    vendor: 'openai',
    name: 'OpenAI',
    defaultPriority: 7,
    isPaid: true,
    defaultModel: env.OPENAI_MODEL,
    availableModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    supportsJsonSchema: true,
    quotaWindowNote: 'Paid API; requires paid-provider opt-in and explicit daily/monthly budget.',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0.15,
    costPer1MOutputUsd: 0.6,
  },
  ollama: {
    vendor: 'ollama',
    name: 'Ollama (Local)',
    defaultPriority: 8,
    isPaid: false,
    defaultModel: env.OLLAMA_MODEL,
    availableModels: ['llama3.2', 'llama3.1', 'qwen2.5:7b', 'mistral'],
    supportsJsonSchema: true,
    quotaWindowNote: 'Local loopback inference only; no external API quota.',
    quotaTimezone: 'UTC',
    costPer1MInputUsd: 0,
    costPer1MOutputUsd: 0,
  },
};

export const ALL_AI_VENDORS: AiVendor[] = [
  'gemini',
  'groq',
  'openrouter',
  'mistral',
  'deepseek',
  'together',
  'openai',
  'ollama',
];

export function isApprovedFreeOpenRouterModel(model: string): boolean {
  return (
    OPENROUTER_APPROVED_FREE_MODELS.includes(model as (typeof OPENROUTER_APPROVED_FREE_MODELS)[number])
  );
}

export function estimateCostUsd(
  vendor: AiVendor,
  inputTokens?: number | null,
  outputTokens?: number | null,
): number {
  const spec = VENDOR_SPECS[vendor];
  if (!spec || (!inputTokens && !outputTokens)) return 0;
  const inCost = ((inputTokens ?? 0) / 1_000_000) * spec.costPer1MInputUsd;
  const outCost = ((outputTokens ?? 0) / 1_000_000) * spec.costPer1MOutputUsd;
  return Number((inCost + outCost).toFixed(6));
}

export function envKeyForVendor(vendor: AiVendor): string | undefined {
  switch (vendor) {
    case 'gemini':
      return env.GEMINI_API_KEY;
    case 'groq':
      return env.GROQ_API_KEY;
    case 'openrouter':
      return env.OPENROUTER_API_KEY;
    case 'mistral':
      return env.MISTRAL_API_KEY;
    case 'deepseek':
      return env.DEEPSEEK_API_KEY;
    case 'together':
      return env.TOGETHER_API_KEY;
    case 'openai':
      return env.OPENAI_API_KEY;
    case 'ollama':
      return env.OLLAMA_BASE_URL;
  }
}

export function envModelForVendor(vendor: AiVendor): string {
  switch (vendor) {
    case 'gemini':
      return env.GEMINI_MODEL;
    case 'groq':
      return env.GROQ_MODEL;
    case 'openrouter':
      return env.OPENROUTER_MODEL;
    case 'mistral':
      return env.MISTRAL_MODEL;
    case 'deepseek':
      return env.DEEPSEEK_MODEL;
    case 'together':
      return env.TOGETHER_MODEL;
    case 'openai':
      return env.OPENAI_MODEL;
    case 'ollama':
      return env.OLLAMA_MODEL;
  }
}

export function envDailyBudgetForVendor(vendor: AiVendor): number {
  switch (vendor) {
    case 'gemini':
      return env.GEMINI_DAILY_BUDGET;
    case 'groq':
      return env.GROQ_DAILY_BUDGET;
    case 'openrouter':
      return env.OPENROUTER_DAILY_BUDGET;
    case 'mistral':
      return env.MISTRAL_DAILY_BUDGET;
    case 'deepseek':
      return env.DEEPSEEK_DAILY_BUDGET;
    case 'together':
      return env.TOGETHER_DAILY_BUDGET;
    case 'openai':
      return env.OPENAI_DAILY_BUDGET;
    case 'ollama':
      return 10000;
  }
}
