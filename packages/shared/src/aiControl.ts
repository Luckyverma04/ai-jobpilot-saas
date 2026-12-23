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
  personalDataAllowed: z.boolean().optional(),
  personalDataApproved: z.boolean().optional(),
  personalDataTermsRef: z.string().nullable().optional(),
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

export const GeminiPoolKeyCardSchema = z.strictObject({
  id: z.string().uuid(),
  label: z.string(),
  keyMask: z.string(),
  enabled: z.boolean(),
  priority: z.number().int().min(1).max(999),
  dailyLimit: count.min(1).max(100000),
  requestsToday: count,
  healthStatus: z.enum([
    'HEALTHY',
    'QUOTA_EXHAUSTED',
    'RATE_LIMIT',
    'INVALID_CREDENTIALS',
    'DISABLED',
  ]),
  cooldownUntil: iso.nullable(),
  lastUsedAt: iso.nullable(),
  lastErrorKind: z.string().nullable(),
  lastAdminAlertAt: iso.nullable(),
  personalDataApproved: z.boolean().optional(),
  personalDataTermsRef: z.string().nullable().optional(),
});
export type GeminiPoolKeyCardDto = z.infer<typeof GeminiPoolKeyCardSchema>;

export const AiGlobalSettingsSchema = z.strictObject({
  failoverEnabled: z.boolean(),
  paidProvidersEnabled: z.boolean(),
  emergencyDisableExternalAi: z.boolean(),
  geminiDailyReminderEnabled: z.boolean().optional(),
  geminiDailyReminderHourUtc: z.number().int().min(0).max(23).optional(),
  geminiAdminAlertEmail: z.string().email().nullable().optional(),
  lastGeminiReminderDateKey: z.string().nullable().optional(),
  configVersion: z.number().int().positive(),
  updatedAt: iso.nullable(),
});

export const AiCheckpointOperationSchema = z.enum([
  'RESUME_PARSE',
  'MATCH_REVIEW',
  'APPLICATION_DRAFT',
  'INTERVIEW_PREP',
]);
export type AiCheckpointOperation = z.infer<typeof AiCheckpointOperationSchema>;

export const AiTaskCheckpointSchema = z.strictObject({
  id: z.string().uuid(),
  operation: AiCheckpointOperationSchema,
  targetId: z.string(),
  status: z.string(),
  completedSteps: z.array(z.string()),
  failedStep: z.string(),
  errorKind: z.string(),
  httpStatus: z.number().int().nullable(),
  vendor: z.string().nullable(),
  errorMessage: z.string().nullable(),
  configVersion: z.number().int().nullable(),
  retriedAt: iso.nullable(),
  completedAt: iso.nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type AiTaskCheckpointDto = z.infer<typeof AiTaskCheckpointSchema>;

export const AiResumableSummarySchema = z.strictObject({
  total: count,
  byOperation: z.record(z.string(), count),
});

export const AiControlCenterOverviewSchema = z.strictObject({
  settings: AiGlobalSettingsSchema,
  encryptionConfigured: z.boolean(),
  redisAvailable: z.boolean(),
  overallDailyRequests: count,
  overallMonthlyEstimatedCostUsd: z.number().nonnegative(),
  providers: z.array(AiProviderCardSchema),
  geminiKeyPool: z.array(GeminiPoolKeyCardSchema).optional(),
  resumableSummary: AiResumableSummarySchema.optional(),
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

const personalDataFields = {
  personalDataApproved: z.boolean().optional(),
  personalDataTermsRef: z.string().trim().min(3).max(300).optional(),
};
type PersonalDataInput = { personalDataApproved?: boolean; personalDataTermsRef?: string };
const termsMatchApproval = (v: PersonalDataInput) =>
  v.personalDataApproved === true
    ? v.personalDataTermsRef !== undefined
    : v.personalDataTermsRef === undefined;
const TERMS_MESSAGE =
  'Approving for personal data needs a terms reference, and a terms reference is only saved with an approval';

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
    ...personalDataFields,
    confirmPassword: z.string().min(1).max(72).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'confirmPassword'), 'Provide a setting to update')
  .refine(termsMatchApproval, TERMS_MESSAGE);
export type UpdateAiProviderDto = z.infer<typeof UpdateAiProviderSchema>;

export const UpdateAiGlobalSettingsSchema = z
  .strictObject({
    failoverEnabled: z.boolean().optional(),
    paidProvidersEnabled: z.boolean().optional(),
    emergencyDisableExternalAi: z.boolean().optional(),
    geminiDailyReminderEnabled: z.boolean().optional(),
    geminiDailyReminderHourUtc: z.number().int().min(0).max(23).optional(),
    geminiAdminAlertEmail: z.string().trim().email().max(254).nullable().optional(),
    confirmPassword: z.string().min(1).max(72).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'confirmPassword'), 'Provide a global setting');
export type UpdateAiGlobalSettingsDto = z.infer<typeof UpdateAiGlobalSettingsSchema>;

export const CreateGeminiKeySchema = z.strictObject({
  label: z.string().trim().min(1).max(80),
  apiKey: z.string().trim().min(12).max(512),
  dailyLimit: count.min(1).max(100000).default(20),
  priority: z.number().int().min(1).max(999).default(1),
  confirmPassword: z.string().min(1).max(72).optional(),
});
export type CreateGeminiKeyDto = z.infer<typeof CreateGeminiKeySchema>;

export const UpdateGeminiKeySchema = z
  .strictObject({
    label: z.string().trim().min(1).max(80).optional(),
    apiKey: z.string().trim().min(12).max(512).optional(),
    enabled: z.boolean().optional(),
    dailyLimit: count.min(1).max(100000).optional(),
    priority: z.number().int().min(1).max(999).optional(),
    ...personalDataFields,
    confirmPassword: z.string().min(1).max(72).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'confirmPassword'), 'Provide a field to update')
  .refine(termsMatchApproval, TERMS_MESSAGE);
export type UpdateGeminiKeyDto = z.infer<typeof UpdateGeminiKeySchema>;

export const TestGeminiAlertSchema = z.strictObject({
  kind: z.enum(['DAILY_REMINDER', 'QUOTA_ALERT']).default('DAILY_REMINDER'),
});
export type TestGeminiAlertDto = z.infer<typeof TestGeminiAlertSchema>;

export const UpdatePlanAllowancesSchema = z.strictObject({
  planCode: z.enum(PlanCode),
  entitlements: PlanEntitlementsSchema.partial(),
});
export type UpdatePlanAllowancesDto = z.infer<typeof UpdatePlanAllowancesSchema>;

export const AdminRetryCheckpointsSchema = z.strictObject({
  hours: z.number().int().min(1).max(168).default(24),
  limit: z.number().int().min(1).max(50).default(10),
  dryRun: z.boolean().default(false),
  operations: z.array(AiCheckpointOperationSchema).min(1).max(4).optional(),
});
export type AdminRetryCheckpointsDto = z.infer<typeof AdminRetryCheckpointsSchema>;

export const AdminRetryCheckpointsResultSchema = z.strictObject({
  dryRun: z.boolean(),
  hours: count,
  eligibleCount: count,
  processedCount: count,
  succeededCount: count,
  failedCount: count,
  items: z.array(
    z.strictObject({
      id: z.string().uuid(),
      operation: AiCheckpointOperationSchema,
      targetId: z.string(),
      failedStep: z.string(),
      errorKind: z.string(),
      outcome: z.enum(['ELIGIBLE', 'RESUMED', 'FAILED', 'SKIPPED']),
      message: z.string().nullable().optional(),
    }),
  ),
});
export type AdminRetryCheckpointsResultDto = z.infer<typeof AdminRetryCheckpointsResultSchema>;

export const TestAiProviderResultSchema = z.strictObject({
  vendor: AiVendorSchema,
  model: z.string(),
  ok: z.boolean(),
  latencyMs: count,
  healthStatus: z.string(),
  message: z.string(),
});
export type TestAiProviderResultDto = z.infer<typeof TestAiProviderResultSchema>;
