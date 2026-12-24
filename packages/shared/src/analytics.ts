import { z } from 'zod';
import { ApplicationStatus, AutomationState, SubmissionMode } from './enums.js';
const count = z.number().int().nonnegative();
const pct = z.number().min(0).max(100);
const id = z.string().uuid(),
  time = z.string().datetime(),
  status = z.enum(ApplicationStatus);
export const AnalyticsQuerySchema = z.strictObject({
  rangeDays: z
    .union([
      z.literal(7),
      z.literal(30),
      z.literal(90),
      z.enum(['7', '30', '90']).transform((v) => Number(v) as 7 | 30 | 90),
    ])
    .default(30),
});
export const DashboardAnalyticsSchema = z.strictObject({
  kpis: z.strictObject({
    totalDiscoveredJobs: count,
    matchedJobsCount: count,
    strongMatchesCount: count,
    savedJobsCount: count,
    totalApplications: count,
    submittedApplications: count,
    needsManualActionCount: count,
    interviewCount: count,
    offerCount: count,
    rejectedCount: count,
    interviewRatePct: pct,
    averageMatchScore: pct,
    dailyApplicationsUsed: count,
    maxApplicationsPerDay: count,
    aiCreditsRemaining: count,
    automationState: z.enum(AutomationState),
    submissionMode: z.enum(SubmissionMode),
  }),
  hasResume: z.boolean(),
  statusBreakdown: z.array(z.strictObject({ status, count })),
  dailyActivity: z.array(
    z.strictObject({
      date: z.iso.date(),
      matchedCount: count,
      applicationsCreated: count,
      applicationsSubmitted: count,
    }),
  ),
  topMissingSkills: z.array(z.strictObject({ skill: z.string(), demandCount: count })),
  recentApplications: z
    .array(
      z.strictObject({
        id,
        title: z.string(),
        companyName: z.string().nullable(),
        status,
        updatedAt: time,
      }),
    )
    .max(5),
  recentAutomationEvents: z
    .array(z.strictObject({ id, level: z.string(), message: z.string(), createdAt: time }))
    .max(8),
});
export const NotificationSchema = z.strictObject({
  id,
  title: z.string(),
  body: z.string(),
  isRead: z.boolean(),
  createdAt: time,
});
export const NotificationListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  unreadOnly: z
    .union([
      z.boolean(),
      z.enum(['true', 'false', '1', '0', '']).transform((s) => s === 'true' || s === '1'),
    ])
    .default(false),
});
export const NotificationListResponseSchema = z.strictObject({
  items: z.array(NotificationSchema),
  total: count,
  unreadCount: count,
  page: count,
  limit: count,
});
export const FreeLimitStatusSchema = z.enum(['ok', 'warning', 'full', 'unknown', 'disabled']);
export const FreeLimitMeterSchema = z.strictObject({
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  unit: z.string().min(1).max(24),
  used: z.number().nonnegative().nullable(),
  limit: z.number().positive().nullable(),
  percent: z.number().min(0).max(100).nullable(),
  status: FreeLimitStatusSchema,
});
export const FreeLimitsResponseSchema = z.strictObject({
  checkedAt: time,
  meters: z.array(FreeLimitMeterSchema),
});
export const AdminRetentionCohortSchema = z.strictObject({
  weekKey: z.string(),
  weekStart: z.iso.date(),
  signups: count,
  d1Eligible: count,
  d1Count: count,
  d1Pct: pct.nullable(),
  d7Eligible: count,
  d7Count: count,
  d7Pct: pct.nullable(),
  d30Eligible: count,
  d30Count: count,
  d30Pct: pct.nullable(),
});
export const AdminRetentionReportSchema = z.strictObject({
  windowDays: z.number().int().positive(),
  cohorts: z.array(AdminRetentionCohortSchema),
  totals: z.strictObject({
    outcomeUpdates: count,
    dailyEmailsSent: count,
    weeklyEmailsSent: count,
    unsubscribes: count,
  }),
});
export type AdminRetentionCohortDto = z.infer<typeof AdminRetentionCohortSchema>;
export type AdminRetentionReportDto = z.infer<typeof AdminRetentionReportSchema>;

export type AnalyticsQuery = z.infer<typeof AnalyticsQuerySchema>;
export type DashboardAnalyticsDto = z.infer<typeof DashboardAnalyticsSchema>;
export type NotificationDto = z.infer<typeof NotificationSchema>;
export type NotificationListQuery = z.infer<typeof NotificationListQuerySchema>;
export type NotificationListResponseDto = z.infer<typeof NotificationListResponseSchema>;
export type FreeLimitStatus = z.infer<typeof FreeLimitStatusSchema>;
export type FreeLimitMeterDto = z.infer<typeof FreeLimitMeterSchema>;
export type FreeLimitsResponseDto = z.infer<typeof FreeLimitsResponseSchema>;
