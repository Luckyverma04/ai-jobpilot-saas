import { z } from 'zod';
import { PlanCode, PlanEntitlementsSchema } from './billing.js';

export const AiVendorSchema = z.enum([
  'gemini',
  'groq',
  'openrouter',
  'mistral',
  'deepseek',
  'together',
  'openai',
  'ollama',
]);
export type AiVendor = z.infer<typeof AiVendorSchema>;

const count = z.number().int().nonnegative();
const iso = z.string().datetime();

export const AiProviderCardSchema = z.strictObject({
  vendor: AiVendorSchema,
  name: z.string(),
  enabled: z.boolean(),
  role: z.enum(['PRIMARY', 'BACKUP', 'DISABLED']),
  priority: z.number().int().min(1).max(999),
  selectedModel: z.string(),
  availableModels: z.array(z.string()),
  hasApiKey: z.boolean(),
  keySource: z.enum(['DATABASE', 'ENV', 'NONE']),
  keyMask: z.string().nullable(),
  baseUrl: z.string().nullable().optional(),
  healthStatus: z.enum([
    'HEALTHY',
    'DEGRADED',
    'OPEN_CIRCUIT',
    'INVALID_CREDENTIALS',
    'QUOTA_EXHAUSTED',
    'UNCONFIGURED',
    'DISABLED',
  ]),
  isPaid: z.boolean(),
  observedRequestsToday: count,
  dailyRequestBudget: count,
  remainingAppBudget: count,
  freePoolDailyBudget: count.nullable(),
  premiumPoolDailyBudget: count.nullable(),
  monthlySpendLimitUsd: z.number().nonnegative(),
  estimatedCostTodayUsd: z.number().nonnegative(),
  estimatedCostMonthUsd: z.number().nonnegative(),
  successfulCallsToday: count,
  failedCallsToday: count,
  inputTokensToday: count,
  outputTokensToday: count,
  avgLatencyMs: count,
  lastSuccessAt: iso.nullable(),
  lastFailureAt: iso.nullable(),
  lastError: z.string().nullable(),
  lastErrorKind: z.string().nullable(),
  cooldownUntil: iso.nullable(),
  quotaWindowNote: z.string(),
});
export type AiProviderCardDto = z.infer<typeof AiProviderCardSchema>;

export const AiFailureLogSchema = z.strictObject({
  id: z.string().uuid(),
  operation: z.string(),
  vendor: z.string(),
  model: z.string(),
  pool: z.string(),
  errorKind: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  latencyMs: count,
  fallbackUsed: z.boolean(),
  createdAt: iso,
});

export const AdminAuditEventSchema = z.strictObject({
  id: z.string().uuid(),
  adminUserId: z.string().uuid(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  summary: z.string(),
  createdAt: iso,
});

export const PlanAllowancesMapSchema = z.strictObject({
  FREE: PlanEntitlementsSchema,
  PRO: PlanEntitlementsSchema,
  SCALE: PlanEntitlementsSchema,
});
export type PlanAllowancesMapDto = z.infer<typeof PlanAllowancesMapSchema>;

export const AiGlobalSettingsSchema = z.strictObject({
  failoverEnabled: z.boolean(),
  paidProvidersEnabled: z.boolean(),
  emergencyDisableExternalAi: z.boolean(),
  configVersion: z.number().int().positive(),
  updatedAt: iso.nullable(),
});

export const AiControlCenterOverviewSchema = z.strictObject({
  settings: AiGlobalSettingsSchema,
  encryptionConfigured: z.boolean(),
  redisAvailable: z.boolean(),
  overallDailyRequests: count,
  overallMonthlyEstimatedCostUsd: z.number().nonnegative(),
  providers: z.array(AiProviderCardSchema),
  recentFailures: z.array(AiFailureLogSchema),
  auditEvents: z.array(AdminAuditEventSchema),
  planAllowances: PlanAllowancesMapSchema,
});
export type AiControlCenterOverviewDto = z.infer<typeof AiControlCenterOverviewSchema>;

export const SetAiProviderKeySchema = z.strictObject({
  apiKey: z.string().trim().min(8).max(512),
  baseUrl: z.string().trim().url().max(512).optional(),
  confirmPassword: z.string().min(1).max(72).optional(),
});
export type SetAiProviderKeyDto = z.infer<typeof SetAiProviderKeySchema>;

export const UpdateAiProviderSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    priority: z.number().int().min(1).max(999).optional(),
    selectedModel: z.string().trim().min(1).max(200).optional(),
    dailyRequestBudget: count.max(100000).optional(),
    freePoolDailyBudget: count.max(100000).nullable().optional(),
    premiumPoolDailyBudget: count.max(100000).nullable().optional(),
    monthlySpendLimitUsd: z.number().min(0).max(100000).optional(),
    baseUrl: z.string().trim().url().max(512).nullable().optional(),
    confirmPassword: z.string().min(1).max(72).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'confirmPassword'), 'Provide a setting to update');
export type UpdateAiProviderDto = z.infer<typeof UpdateAiProviderSchema>;

export const UpdateAiGlobalSettingsSchema = z
  .strictObject({
    failoverEnabled: z.boolean().optional(),
    paidProvidersEnabled: z.boolean().optional(),
    emergencyDisableExternalAi: z.boolean().optional(),
    confirmPassword: z.string().min(1).max(72).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'confirmPassword'), 'Provide a global setting');
export type UpdateAiGlobalSettingsDto = z.infer<typeof UpdateAiGlobalSettingsSchema>;

export const UpdatePlanAllowancesSchema = z.strictObject({
  planCode: z.enum(PlanCode),
  entitlements: PlanEntitlementsSchema.partial(),
});
export type UpdatePlanAllowancesDto = z.infer<typeof UpdatePlanAllowancesSchema>;

export const TestAiProviderResultSchema = z.strictObject({
  vendor: AiVendorSchema,
  model: z.string(),
  ok: z.boolean(),
  latencyMs: count,
  healthStatus: z.string(),
  message: z.string(),
});
export type TestAiProviderResultDto = z.infer<typeof TestAiProviderResultSchema>;
