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

export const BillingInterval = z.enum(['MONTHLY', 'QUARTERLY', 'YEARLY', 'SPRINT']);
export type BillingIntervalDto = z.infer<typeof BillingInterval>;

export const CreditPackCode = z.enum(['PACK_50', 'PACK_200']);
export type CreditPackCodeDto = z.infer<typeof CreditPackCode>;

export const PLAN_RANK: Record<PlanCode, number> = {
  [PlanCode.FREE]: 0,
  [PlanCode.PRO]: 1,
  [PlanCode.SCALE]: 2,
};

export const INR_AMOUNTS_PAISE: Record<'PRO' | 'SCALE', number> = {
  PRO: 49900,
  SCALE: 99900,
};

export const INR_QUARTERLY_PAISE: Record<'PRO' | 'SCALE', number> = {
  PRO: 129900,
  SCALE: 269900,
};

export const INR_YEARLY_PAISE: Record<'PRO' | 'SCALE', number> = {
  PRO: 449900,
  SCALE: 899900,
};

export const JOB_SPRINT_PAISE = 29900;
export const JOB_SPRINT_DAYS = 30;
export const GST_RATE_BPS = 1800;

export const CreditPackSchema = z.strictObject({
  code: CreditPackCode,
  credits: count.positive(),
  amountPaise: count.positive(),
  label: z.string(),
});
export type CreditPackDto = z.infer<typeof CreditPackSchema>;

export const DEFAULT_CREDIT_PACKS: Record<CreditPackCodeDto, CreditPackDto> = {
  PACK_50: {
    code: 'PACK_50',
    credits: 50,
    amountPaise: 9900,
    label: '50 AI credits',
  },
  PACK_200: {
    code: 'PACK_200',
    credits: 200,
    amountPaise: 29900,
    label: '200 AI credits',
  },
};

export const YEARLY_DISCOUNT_LABEL = 'save vs monthly';
export const TRIAL_CREDITS = { amount: 15, days: 7 } as const;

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
  monthlyPriceInrPaise: count.optional(),
  quarterlyPriceInrPaise: count.optional(),
  yearlyPriceInrPaise: count.optional(),
  sprintPriceInrPaise: count.optional(),
  gstRateBps: count.optional(),
  yearlyDiscountLabel: z.string().optional(),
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
export type PlanTierDto = z.infer<typeof PlanTierSchema>;

export const DEFAULT_PLAN_ENTITLEMENTS: Record<PlanCode, PlanEntitlementsDto> = {
  FREE: {
    quickSearchesPerDay: 3,
    matchRunsPerDay: 3,
    maxJobsPerMatchRun: 30,
    maxResumes: 1,
    monthlyAiCredits: 3,
    maxSavedJobs: 20,
    advancedAnalytics: false,
    scheduledMatching: false,
    maxDailyApplications: 10,
  },
  PRO: {
    quickSearchesPerDay: 20,
    matchRunsPerDay: 15,
    maxJobsPerMatchRun: 200,
    maxResumes: 5,
    monthlyAiCredits: 100,
    maxSavedJobs: 200,
    advancedAnalytics: true,
    scheduledMatching: true,
    maxDailyApplications: 30,
  },
  SCALE: {
    quickSearchesPerDay: 50,
    matchRunsPerDay: 30,
    maxJobsPerMatchRun: 500,
    maxResumes: 15,
    monthlyAiCredits: 300,
    maxSavedJobs: null,
    advancedAnalytics: true,
    scheduledMatching: true,
    maxDailyApplications: 75,
  },
};

export function buildPlanFeatures(entitlements: PlanEntitlementsDto): string[] {
  return [
    `${entitlements.monthlyAiCredits} AI credits per month`,
    `${entitlements.quickSearchesPerDay} quick searches per day`,
    `${entitlements.matchRunsPerDay} match runs per day (up to ${entitlements.maxJobsPerMatchRun} jobs each)`,
    `${entitlements.maxResumes} ${entitlements.maxResumes === 1 ? 'stored resume' : 'stored resumes'}`,
    entitlements.maxSavedJobs === null
      ? 'Unlimited saved jobs'
      : `Up to ${entitlements.maxSavedJobs} saved jobs`,
    entitlements.scheduledMatching ? 'Scheduled job matching' : 'Manual job matching',
    entitlements.advancedAnalytics
      ? 'Advanced match & interview analytics'
      : 'Basic progress tracking',
  ];
}

export const BASE_PLAN_CATALOG: Record<PlanCode, PlanTierDto> = {
  FREE: {
    planCode: PlanCode.FREE,
    name: 'Free',
    tagline: 'Start your search',
    monthlyPriceUsd: 0,
    draftMonthlyPriceInr: 0,
    monthlyPriceInrPaise: 0,
    quarterlyPriceInrPaise: 0,
    yearlyPriceInrPaise: 0,
    gstRateBps: GST_RATE_BPS,
    pricingStatus: 'DRAFT_INACTIVE',
    ...DEFAULT_PLAN_ENTITLEMENTS.FREE,
    features: buildPlanFeatures(DEFAULT_PLAN_ENTITLEMENTS.FREE),
  },
  PRO: {
    planCode: PlanCode.PRO,
    name: 'Pro',
    tagline: 'For an active job search',
    monthlyPriceUsd: 6,
    draftMonthlyPriceInr: 499,
    monthlyPriceInrPaise: INR_AMOUNTS_PAISE.PRO,
    quarterlyPriceInrPaise: INR_QUARTERLY_PAISE.PRO,
    yearlyPriceInrPaise: INR_YEARLY_PAISE.PRO,
    sprintPriceInrPaise: JOB_SPRINT_PAISE,
    gstRateBps: GST_RATE_BPS,
    yearlyDiscountLabel: YEARLY_DISCOUNT_LABEL,
    pricingStatus: 'DRAFT_INACTIVE',
    ...DEFAULT_PLAN_ENTITLEMENTS.PRO,
    features: buildPlanFeatures(DEFAULT_PLAN_ENTITLEMENTS.PRO),
  },
  SCALE: {
    planCode: PlanCode.SCALE,
    name: 'Pro+',
    tagline: 'For higher volume searches',
    monthlyPriceUsd: 12,
    draftMonthlyPriceInr: 999,
    monthlyPriceInrPaise: INR_AMOUNTS_PAISE.SCALE,
    quarterlyPriceInrPaise: INR_QUARTERLY_PAISE.SCALE,
    yearlyPriceInrPaise: INR_YEARLY_PAISE.SCALE,
    gstRateBps: GST_RATE_BPS,
    yearlyDiscountLabel: YEARLY_DISCOUNT_LABEL,
    pricingStatus: 'DRAFT_INACTIVE',
    ...DEFAULT_PLAN_ENTITLEMENTS.SCALE,
    features: buildPlanFeatures(DEFAULT_PLAN_ENTITLEMENTS.SCALE),
  },
};

export function getPlanBasePaise(
  code: PlanCode,
  interval: BillingIntervalDto = 'MONTHLY',
  tierOverride?: Partial<PlanTierDto>,
): number {
  if (code === PlanCode.FREE) return 0;
  if (interval === 'SPRINT') {
    return code === PlanCode.PRO ? (tierOverride?.sprintPriceInrPaise ?? JOB_SPRINT_PAISE) : 0;
  }
  if (interval === 'QUARTERLY') {
    return tierOverride?.quarterlyPriceInrPaise ?? INR_QUARTERLY_PAISE[code];
  }
  if (interval === 'YEARLY') {
    return tierOverride?.yearlyPriceInrPaise ?? INR_YEARLY_PAISE[code];
  }
  return tierOverride?.monthlyPriceInrPaise ?? INR_AMOUNTS_PAISE[code];
}

export const ChangePlanSchema = z.strictObject({
  planCode,
  billingInterval: BillingInterval.optional(),
  schedule: z.boolean().optional(),
});
export const GrantCreditsSchema = z
  .strictObject({
    amount: z.number().int().positive().max(1000).optional(),
    packCode: CreditPackCode.optional(),
    reason: z.string().trim().min(1).max(160).optional(),
  })
  .refine((v) => v.amount !== undefined || v.packCode !== undefined, {
    message: 'Specify amount or packCode.',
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
export const CheckoutRequestSchema = z
  .strictObject({
    planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]).optional(),
    creditPackCode: CreditPackCode.optional(),
    provider: PaymentProvider,
    billingInterval: BillingInterval.optional(),
    couponCode: z.string().trim().min(2).max(40).optional(),
  })
  .refine((v) => Boolean(v.planCode) !== Boolean(v.creditPackCode), {
    message: 'Choose either a plan or a credit pack.',
  })
  .refine((v) => !(v.billingInterval === 'SPRINT' && v.planCode === PlanCode.SCALE), {
    message: 'Job Sprint applies to Pro.',
  });
export const CheckoutSessionSchema = z.strictObject({
  provider: PaymentProvider,
  orderId: z.string().min(1),
  checkoutUrl: z.string().url().optional(),
  keyId: z.string().min(1).optional(),
  amount: count,
  currency: z.string().length(3),
  planCode: planCode,
  creditPackCode: CreditPackCode.optional(),
  billingInterval: BillingInterval.optional(),
  subtotalPaise: count.optional(),
  prorationCreditPaise: count.optional(),
  discountPaise: count.optional(),
  taxPaise: count.optional(),
  couponCode: z.string().nullable().optional(),
});
export const VerifyRazorpayPaymentSchema = z
  .strictObject({
    orderId: z.string().min(1).max(160),
    paymentId: z.string().min(1).max(160),
    signature: z.string().min(16).max(256),
    planCode: planCode.optional(),
    creditPackCode: CreditPackCode.optional(),
    billingInterval: BillingInterval.optional(),
    couponCode: z.string().trim().min(2).max(40).optional(),
  })
  .refine((v) => Boolean(v.planCode && v.planCode !== PlanCode.FREE) !== Boolean(v.creditPackCode), {
    message: 'Specify a paid plan or a credit pack.',
  });
export const CancelSubscriptionResultSchema = z.strictObject({
  cancelAtPeriodEnd: z.literal(true),
  currentPeriodEnd: z.string().datetime().nullable(),
});
export const TrialCreditsSummarySchema = z.strictObject({
  granted: count,
  remaining: count,
  expiresAt: date,
  daysLeft: count,
});
export type TrialCreditsSummaryDto = z.infer<typeof TrialCreditsSummarySchema>;

export const OverLimitWarningSchema = z.strictObject({
  resource: z.enum(['RESUMES', 'SAVED_JOBS']),
  current: count,
  limit: count,
  message: z.string(),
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
    billingInterval: BillingInterval.optional(),
    pendingPlanCode: planCode.nullable().optional(),
    pendingBillingInterval: BillingInterval.nullable().optional(),
    pendingPlanEffectiveAt: date.nullable().optional(),
    gracePeriodEndsAt: date.nullable().optional(),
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
    trialCredits: TrialCreditsSummarySchema.nullable().optional(),
  }),
  availablePlans: z.array(PlanTierSchema),
  creditPacks: z.array(CreditPackSchema).optional(),
  recentCreditEvents: z.array(BillingEventSchema),
  overLimitWarnings: z.array(OverLimitWarningSchema).optional(),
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
  trialCredits: TrialCreditsSummarySchema.nullable().optional(),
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

export const ProrationPreviewRequestSchema = z.strictObject({
  targetPlanCode: planCode,
  targetInterval: BillingInterval.optional(),
});

export const ProrationPreviewSchema = z.strictObject({
  currentPlanCode: planCode,
  targetPlanCode: planCode,
  currentInterval: BillingInterval,
  targetInterval: BillingInterval,
  direction: z.enum(['UPGRADE', 'DOWNGRADE', 'INTERVAL_CHANGE', 'EXTEND', 'SAME']),
  immediate: z.boolean(),
  remainingDays: count,
  totalPeriodDays: z.number().int().positive(),
  unusedCreditPaise: count,
  targetBasePaise: count,
  proratedChargePaise: count,
  taxRateBps: count,
  taxPaise: count,
  totalDuePaise: count,
  effectiveAt: date,
});

export const PlanPriceItemSchema = z.strictObject({
  planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]),
  billingInterval: BillingInterval,
  label: z.string(),
  amountPaise: count,
  defaultAmountPaise: count,
  active: z.boolean(),
  isCustom: z.boolean(),
  updatedAt: date.nullable(),
});
export type PlanPriceItemDto = z.infer<typeof PlanPriceItemSchema>;

export const AdminUpdatePlanPriceSchema = z
  .strictObject({
    planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]),
    billingInterval: BillingInterval,
    amountPaise: z.number().int().min(100).max(10_000_000),
    active: z.boolean().optional(),
  })
  .refine((v) => !(v.billingInterval === 'SPRINT' && v.planCode === PlanCode.SCALE), {
    message: 'Job Sprint applies only to Pro.',
  });
export type AdminUpdatePlanPriceDto = z.infer<typeof AdminUpdatePlanPriceSchema>;

export const InvoiceLineItemSchema = z.strictObject({
  description: z.string(),
  quantity: z.number().int().positive(),
  unitAmountPaise: z.number().int(),
  amountPaise: z.number().int(),
});

export const CreditNoteSummarySchema = z.strictObject({
  id: z.string().uuid(),
  creditNoteNumber: z.string(),
  reason: z.string(),
  subtotalPaise: count,
  taxPaise: count,
  totalPaise: count,
  createdAt: date,
});

export const InvoiceDtoSchema = z.strictObject({
  id: z.string().uuid(),
  invoiceNumber: z.string(),
  kind: z.enum(['SUBSCRIPTION', 'UPGRADE_PRORATION', 'RENEWAL', 'CREDIT_PACK']),
  status: z.enum(['ISSUED', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOID']),
  planCode,
  billingInterval: BillingInterval,
  currency: z.string().length(3),
  subtotalPaise: count,
  prorationCreditPaise: count,
  discountPaise: count,
  taxRateBps: count,
  taxPaise: count,
  totalPaise: count,
  couponCode: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  periodStart: date,
  periodEnd: date,
  customerName: z.string().nullable().optional(),
  customerEmail: z.string().nullable().optional(),
  lines: z.array(InvoiceLineItemSchema),
  creditNotes: z.array(CreditNoteSummarySchema),
  createdAt: date,
  /** Seller details, present only when configured on the server. */
  businessLegalName: z.string().optional(),
  businessGstin: z.string().optional(),
});

export const ReferralStatus = z.enum([
  'PENDING',
  'QUALIFIED',
  'REWARDED',
  'REVERSED',
  'BLOCKED',
]);

export const ReferralItemSchema = z.strictObject({
  id: z.string().uuid(),
  status: ReferralStatus,
  maskedRefereeEmail: z.string().nullable(),
  blockReason: z.string().nullable(),
  bonusCredits: count,
  matureAt: date.nullable(),
  rewardedAt: date.nullable(),
  createdAt: date,
});

export const ReferralOverviewSchema = z.strictObject({
  code: z.string(),
  referralLink: z.string(),
  bonusCreditsPerReferral: count,
  monthlyRewardCap: count,
  rewardsThisMonth: count,
  totalReferred: count,
  pendingCount: count,
  rewardedCount: count,
  reversedCount: count,
  blockedCount: count,
  totalCreditsEarned: count,
  appliedByUser: z
    .strictObject({
      code: z.string(),
      status: ReferralStatus,
      matureAt: date.nullable(),
    })
    .nullable(),
  recentReferrals: z.array(ReferralItemSchema),
});

export const ApplyReferralSchema = z.strictObject({
  code: z.string().trim().min(4).max(32),
  deviceId: z.string().trim().min(4).max(128).optional(),
});

export const CouponDiscountType = z.enum(['PERCENT', 'FIXED_PAISE']);

export const CouponValidateRequestSchema = z.strictObject({
  code: z.string().trim().min(2).max(40),
  planCode: z.enum([PlanCode.PRO, PlanCode.SCALE]),
  billingInterval: BillingInterval.optional(),
});

export const CouponValidateResponseSchema = z.strictObject({
  valid: z.boolean(),
  code: z.string(),
  discountType: CouponDiscountType.optional(),
  discountValue: count.optional(),
  discountPaise: count,
  finalSubtotalPaise: count,
  reason: z.string().optional(),
});

export const AdminCreateCouponSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .transform((v) => v.toUpperCase()),
  discountType: CouponDiscountType,
  discountValue: z.number().int().positive().max(10000000),
  expiresAt: date.nullable().optional(),
  maxRedemptions: z.number().int().positive().max(1000000).nullable().optional(),
  active: z.boolean().optional(),
});

export const AdminCouponSchema = z.strictObject({
  id: z.string().uuid(),
  code: z.string(),
  discountType: CouponDiscountType,
  discountValue: count,
  expiresAt: date.nullable(),
  maxRedemptions: count.nullable(),
  redemptionCount: count,
  active: z.boolean(),
  createdAt: date,
});

export const ReconciliationMismatchSchema = z.strictObject({
  kind: z.enum(['MISSING_INVOICE', 'AMOUNT_MISMATCH', 'ORPHAN_REFUND']),
  referenceId: z.string(),
  userId: z.string().nullable(),
  expectedPaise: z.number().int().nullable(),
  actualPaise: z.number().int().nullable(),
  details: z.string(),
  createdAt: date,
});

export const RazorpayReconcileRowSchema = z.strictObject({
  category: z.enum(['captured_without_invoice', 'invoice_without_capture', 'amount_mismatch']),
  paymentId: z.string(),
  invoiceNumber: z.string().nullable(),
  invoiceAmountPaise: z.number().int().nullable(),
  razorpayAmountPaise: z.number().int().nullable(),
  status: z.string(),
});

export const RazorpayReconcileStoredSchema = z.union([
  z.strictObject({
    generatedAt: date,
    from: date,
    to: date,
    matched: count,
    capturedWithoutInvoice: count,
    invoiceWithoutCapture: count,
    amountMismatch: count,
    truncated: z.boolean(),
    rows: z.array(RazorpayReconcileRowSchema),
  }),
  z.strictObject({ generatedAt: date, failed: z.literal(true) }),
]);

const PaymentProviderModeSchema = z.strictObject({
  configured: z.boolean(),
  keyPrefix: z.string().nullable(),
  mode: z.enum(['TEST', 'LIVE', 'UNKNOWN']).nullable(),
  webhookSecretConfigured: z.boolean(),
});

export const PaymentsModeSchema = z.strictObject({
  livePaymentsEnabled: z.boolean(),
  razorpay: PaymentProviderModeSchema,
  stripe: PaymentProviderModeSchema,
  warnings: z.array(z.string()),
});

export const AdminReconciliationReportSchema = z.strictObject({
  generatedAt: date,
  summary: z.strictObject({
    totalPaymentsRecorded: count,
    totalInvoicesIssued: count,
    totalCreditNotesIssued: count,
    grossBilledPaise: count,
    refundedPaise: count,
    netBilledPaise: z.number().int(),
    mismatchCount: count,
  }),
  mismatches: z.array(ReconciliationMismatchSchema),
  /** Latest stored Razorpay comparison, null when it has never run. */
  razorpay: RazorpayReconcileStoredSchema.nullable().optional(),
});

export const AdminPlanMarginSchema = z.strictObject({
  planCode,
  activeUsers: count,
  grossRevenuePaise: count,
  refundedPaise: count,
  netRevenuePaise: z.number().int(),
  aiRequests30d: count,
  aiCostUsd30d: z.number().nonnegative(),
  aiCostPaiseApprox: count,
  estimatedMarginPaise: z.number().int(),
});

export const RefundRequestStatus = z.enum([
  'REQUESTED',
  'PROCESSING',
  'APPROVED',
  'REJECTED',
  'REFUNDED',
  'FAILED',
]);

export const CreateRefundRequestSchema = z.strictObject({
  invoiceId: z.string().uuid(),
  reason: z.string().trim().min(5).max(1000),
});

export const AdminDecideRefundRequestSchema = z.strictObject({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().min(2).max(1000),
});

export const RefundRequestItemSchema = z.strictObject({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  userEmail: z.string().optional(),
  invoiceId: z.string().uuid(),
  invoiceNumber: z.string(),
  invoiceTotalPaise: count,
  invoicePlanCode: z.string(),
  invoiceBillingInterval: z.string(),
  invoiceStatus: z.string(),
  invoiceCreatedAt: date,
  provider: z.string().nullable(),
  providerPaymentId: z.string().nullable(),
  reason: z.string(),
  status: RefundRequestStatus,
  amountPaise: count,
  providerRefundId: z.string().nullable(),
  adminNote: z.string().nullable(),
  decidedAt: date.nullable(),
  createdAt: date,
  updatedAt: date,
  /** Admin only: a full refund could not cancel the recurring subscription at Razorpay. */
  subscriptionCancelFailed: z.boolean().optional(),
});

/** A refund request left in PROCESSING this long may be approved again. */
export const REFUND_PROCESSING_STALE_MS = 10 * 60_000;

export const AdminUserCostRowSchema = z.strictObject({
  userId: z.string().uuid(),
  email: z.string(),
  planCode,
  netRevenue30dPaise: z.number().int(),
  aiRequests30d: count,
  aiCostUsd30d: z.number().nonnegative(),
  creditsUsed30d: count,
  marginPaiseApprox: z.number().int(),
});

export const AdminCostPerUserResponseSchema = z.strictObject({
  windowDays: z.number().int().positive(),
  usdToInrPaiseRate: z.number().int().positive(),
  byPlan: z.array(AdminPlanMarginSchema),
  items: z.array(AdminUserCostRowSchema),
  total: count,
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
});

export type BillingOverviewDto = z.infer<typeof BillingOverviewSchema>;
export type DeploymentReadinessDto = z.infer<typeof DeploymentReadinessSchema>;
export type ChangePlanDto = z.infer<typeof ChangePlanSchema>;
export type GrantCreditsDto = z.infer<typeof GrantCreditsSchema>;
export type BillingEventDto = z.infer<typeof BillingEventSchema>;
export type CheckoutRequestDto = z.infer<typeof CheckoutRequestSchema>;
export type CheckoutSessionDto = z.infer<typeof CheckoutSessionSchema>;
export type CancelSubscriptionResultDto = z.infer<typeof CancelSubscriptionResultSchema>;
export type VerifyRazorpayPaymentDto = z.infer<typeof VerifyRazorpayPaymentSchema>;
export type OverLimitWarningDto = z.infer<typeof OverLimitWarningSchema>;
export type ProrationPreviewDto = z.infer<typeof ProrationPreviewSchema>;
export type InvoiceLineItemDto = z.infer<typeof InvoiceLineItemSchema>;
export type CreditNoteSummaryDto = z.infer<typeof CreditNoteSummarySchema>;
export type InvoiceDto = z.infer<typeof InvoiceDtoSchema>;
export type ReferralOverviewDto = z.infer<typeof ReferralOverviewSchema>;
export type ApplyReferralDto = z.infer<typeof ApplyReferralSchema>;
export type CouponValidateRequestDto = z.infer<typeof CouponValidateRequestSchema>;
export type CouponValidateResponseDto = z.infer<typeof CouponValidateResponseSchema>;
export type AdminCreateCouponDto = z.infer<typeof AdminCreateCouponSchema>;
export type AdminCouponDto = z.infer<typeof AdminCouponSchema>;
export type ReconciliationMismatchDto = z.infer<typeof ReconciliationMismatchSchema>;
export type AdminReconciliationReportDto = z.infer<typeof AdminReconciliationReportSchema>;
export type RazorpayReconcileRowDto = z.infer<typeof RazorpayReconcileRowSchema>;
export type RazorpayReconcileStoredDto = z.infer<typeof RazorpayReconcileStoredSchema>;
export type PaymentsModeDto = z.infer<typeof PaymentsModeSchema>;
export type AdminCostPerUserResponseDto = z.infer<typeof AdminCostPerUserResponseSchema>;
export type RefundRequestStatusDto = z.infer<typeof RefundRequestStatus>;
export type CreateRefundRequestDto = z.infer<typeof CreateRefundRequestSchema>;
export type AdminDecideRefundRequestDto = z.infer<typeof AdminDecideRefundRequestSchema>;
export type RefundRequestItemDto = z.infer<typeof RefundRequestItemSchema>;
