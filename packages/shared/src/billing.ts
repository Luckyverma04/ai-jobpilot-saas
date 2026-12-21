import { z } from 'zod';
export enum PlanCode {
  FREE = 'FREE',
  PRO = 'PRO',
  SCALE = 'SCALE',
}
export enum SubscriptionStatus {
  ACTIVE = 'ACTIVE',
  TRIALING = 'TRIALING',
  PAST_DUE = 'PAST_DUE',
  CANCELED = 'CANCELED',
  INACTIVE = 'INACTIVE',
}
const count = z.number().int().nonnegative();
const date = z.string().datetime();
const planCode = z.enum(PlanCode);

export const PlanEntitlementsSchema = z.strictObject({
  quickSearchesPerDay: count.min(1).max(1000),
  matchRunsPerDay: count.min(1).max(1000),
  maxJobsPerMatchRun: count.min(1).max(1000),
  maxResumes: count.min(1).max(100),
  monthlyAiCredits: count.max(100000),
  maxSavedJobs: count.min(1).max(100000).nullable(),
  advancedAnalytics: z.boolean(),
  scheduledMatching: z.boolean(),
  maxDailyApplications: count.min(1).max(1000),
});
export type PlanEntitlementsDto = z.infer<typeof PlanEntitlementsSchema>;

export const EntitlementOverridesSchema = PlanEntitlementsSchema.partial();
export type EntitlementOverridesDto = z.infer<typeof EntitlementOverridesSchema>;

export const PlanTierSchema = z.strictObject({
  planCode,
  name: z.string(),
  tagline: z.string(),
  monthlyPriceUsd: count,
  draftMonthlyPriceInr: count.optional(),
  pricingStatus: z.enum(['ACTIVE', 'DRAFT_INACTIVE']).optional(),
  monthlyAiCredits: count,
  maxDailyApplications: count,
  quickSearchesPerDay: count.optional(),
  matchRunsPerDay: count.optional(),
  maxJobsPerMatchRun: count.optional(),
  maxResumes: count.optional(),
  maxSavedJobs: count.nullable().optional(),
  advancedAnalytics: z.boolean().optional(),
  scheduledMatching: z.boolean().optional(),
  features: z.array(z.string()),
});
export const ChangePlanSchema = z.strictObject({ planCode });
export const GrantCreditsSchema = z.strictObject({
  amount: z.number().int().positive().max(1000),
  reason: z.string().trim().min(1).max(160).optional(),
});
export const BillingEventSchema = z.strictObject({
  id: z.string().uuid(),
  kind: z.string(),
  description: z.string(),
  delta: z.number().int(),
  balance: count,
  createdAt: date,
});
export const PaymentProvider = z.enum(['RAZORPAY', 'STRIPE']);
export const CheckoutRequestSchema = z.strictObject({
  planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]),
  provider: PaymentProvider,
});
export const CheckoutSessionSchema = z.strictObject({
  provider: PaymentProvider,
  orderId: z.string().min(1),
  checkoutUrl: z.string().url().optional(),
  keyId: z.string().min(1).optional(),
  amount: count,
  currency: z.string().length(3),
  planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]),
});
export const VerifyRazorpayPaymentSchema = z.strictObject({
  orderId: z.string().min(1).max(160),
  paymentId: z.string().min(1).max(160),
  signature: z.string().min(16).max(256),
  planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]),
});
export const CancelSubscriptionResultSchema = z.strictObject({
  cancelAtPeriodEnd: z.literal(true),
  currentPeriodEnd: z.string().datetime().nullable(),
});
export const BillingOverviewSchema = z.strictObject({
  sandbox: z.boolean(),
  providers: z
    .strictObject({
      razorpayEnabled: z.boolean(),
      stripeEnabled: z.boolean(),
      livePaymentsEnabled: z.boolean().optional(),
      modeLabel: z.string().optional(),
    })
    .optional(),
  subscription: z.strictObject({
    complimentary: z.boolean().optional(),
    provider: z.string().nullable().optional(),
    planCode,
    status: z.enum(SubscriptionStatus),
    currentPeriodEnd: date,
    adminNote: z.string().nullable().optional(),
  }),
  usage: z.strictObject({
    aiCreditsRemaining: count,
    dailyApplicationsUsed: count,
    dailyResetAt: date,
    maxApplicationsPerDay: count,
    monthlyUsed: count,
    bonusRemaining: count,
    monthlyAllowance: count.optional(),
    dailySearchesUsed: count.optional(),
    maxSearchesPerDay: count.optional(),
    dailyMatchRunsUsed: count.optional(),
    maxMatchRunsPerDay: count.optional(),
    maxJobsPerMatchRun: count.optional(),
    resumesUsed: count.optional(),
    maxResumes: count.optional(),
    savedJobsUsed: count.optional(),
    maxSavedJobs: count.nullable().optional(),
    advancedAnalytics: z.boolean().optional(),
    scheduledMatching: z.boolean().optional(),
    resetTimezone: z.string().optional(),
    creditCosts: z.record(z.string(), count).optional(),
  }),
  availablePlans: z.array(PlanTierSchema),
  recentCreditEvents: z.array(BillingEventSchema),
});

export const UsageMeterSchema = z.strictObject({
  planCode,
  complimentary: z.boolean(),
  status: z.enum(SubscriptionStatus),
  aiCreditsRemaining: count,
  monthlyAllowance: count,
  monthlyUsed: count,
  bonusRemaining: count,
  dailySearchesUsed: count,
  maxSearchesPerDay: count,
  dailyMatchRunsUsed: count,
  maxMatchRunsPerDay: count,
  maxJobsPerMatchRun: count,
  resumesUsed: count,
  maxResumes: count,
  savedJobsUsed: count,
  maxSavedJobs: count.nullable(),
  dailyApplicationsUsed: count,
  maxApplicationsPerDay: count,
  advancedAnalytics: z.boolean(),
  scheduledMatching: z.boolean(),
  dailyResetAt: date,
  currentPeriodEnd: date,
  resetTimezone: z.string(),
});
export type UsageMeterDto = z.infer<typeof UsageMeterSchema>;

export const DeploymentReadinessSchema = z.strictObject({
  environment: z.enum(['development', 'test', 'production']),
  databaseConfigured: z.boolean(),
  redisConfigured: z.boolean(),
  openaiConfigured: z.boolean(),
  ollamaConfigured: z.boolean(),
  s3Configured: z.boolean(),
  playwrightAvailable: z.boolean(),
  checks: z.array(
    z.strictObject({
      name: z.string(),
      status: z.enum(['ready', 'unavailable', 'unconfigured']),
      required: z.boolean(),
    }),
  ),
});
export type PlanTierDto = z.infer<typeof PlanTierSchema>;
export type BillingOverviewDto = z.infer<typeof BillingOverviewSchema>;
export type DeploymentReadinessDto = z.infer<typeof DeploymentReadinessSchema>;
export type ChangePlanDto = z.infer<typeof ChangePlanSchema>;
export type GrantCreditsDto = z.infer<typeof GrantCreditsSchema>;
export type BillingEventDto = z.infer<typeof BillingEventSchema>;
export type CheckoutRequestDto = z.infer<typeof CheckoutRequestSchema>;
export type CheckoutSessionDto = z.infer<typeof CheckoutSessionSchema>;
export type CancelSubscriptionResultDto = z.infer<typeof CancelSubscriptionResultSchema>;
export type VerifyRazorpayPaymentDto = z.infer<typeof VerifyRazorpayPaymentSchema>;

export const INR_AMOUNTS_PAISE: Record<'PRO' | 'SCALE', number> = {
  PRO: 149900,
  SCALE: 399900,
};
