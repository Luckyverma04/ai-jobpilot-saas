import { z } from 'zod';

export const COHORT_MIN_GROUP_SIZE = 5;
/** Cohort totals are rounded down to this step so one person's counts cannot be differenced out. */
export const COHORT_TOTAL_ROUNDING = 10;
/** Member-facing head counts are rounded down to this step once the group meets the threshold. */
export const COHORT_MEMBER_ROUNDING = 5;
export const ANALYTICS_RETENTION_DAYS = 90;

export const CreateCohortSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .min(6)
    .max(24)
    .transform((v) => v.toUpperCase())
    .refine((v) => /^[A-Z0-9-]+$/.test(v), 'Cohort code may only contain A-Z, 0-9, and -'),
  name: z.string().trim().min(2).max(120),
  institution: z.string().trim().min(2).max(120),
});
export type CreateCohortInput = z.infer<typeof CreateCohortSchema>;

export const JoinCohortSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .min(3)
    .max(24)
    .transform((v) => v.toUpperCase()),
  consentAccepted: z.literal(true, {
    message: 'You must explicitly agree before joining a campus cohort.',
  }),
});
export type JoinCohortInput = z.infer<typeof JoinCohortSchema>;

export const CohortAggregateTotalsSchema = z.strictObject({
  totalResumesUploaded: z.number().int().min(0),
  totalApplicationsSubmitted: z.number().int().min(0),
  totalInterviewSessions: z.number().int().min(0),
});

export const CohortMembershipViewSchema = z.strictObject({
  cohort: z.strictObject({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    institution: z.string(),
  }),
  joinedAt: z.string(),
  consentGivenAt: z.string(),
  memberCount: z.number().int().min(0),
  privacyThreshold: z.number().int().min(1),
  meetsThreshold: z.boolean(),
  totals: CohortAggregateTotalsSchema.nullable(),
  /** Totals are lower bounds (rounded down), as is memberCount once meetsThreshold is true. */
  totalsRounded: z.literal(true),
});
export type CohortMembershipView = z.infer<typeof CohortMembershipViewSchema>;

export const AnalyticsEventTypeSchema = z.enum([
  'PAGE_VIEW',
  'SIGNUP_START',
  'SIGNUP_COMPLETE',
  'FIRST_MATCH',
  'FIRST_APPLICATION',
]);
export type AnalyticsEventType = z.infer<typeof AnalyticsEventTypeSchema>;

export const IngestAnalyticsEventSchema = z.strictObject({
  eventType: AnalyticsEventTypeSchema,
  path: z.string().trim().min(1).max(200),
});
export type IngestAnalyticsEvent = z.infer<typeof IngestAnalyticsEventSchema>;

export const AdminAnalyticsFunnelSchema = z.strictObject({
  retentionDays: z.number().int().positive(),
  windowDays: z.number().int().positive(),
  totalEvents: z.number().int().min(0),
  topPaths: z.array(
    z.strictObject({
      path: z.string(),
      views: z.number().int().min(0),
    }),
  ),
  funnel: z.strictObject({
    signupStart: z.number().int().min(0),
    signupComplete: z.number().int().min(0),
    firstMatch: z.number().int().min(0),
    firstApplication: z.number().int().min(0),
  }),
});
export type AdminAnalyticsFunnel = z.infer<typeof AdminAnalyticsFunnelSchema>;
