import { z } from 'zod';
import { EntitlementOverridesSchema, PlanCode } from './billing.js';
import { JobListingSchema } from './discovery.js';
import { AccountStatus } from './enums.js';
const id = z.string().uuid(),
  count = z.number().int().nonnegative(),
  planCode = z.enum(PlanCode);
export const AdminQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  search: z.string().trim().max(160).optional(),
  planCode: planCode.optional(),
});
export const AccessSchema = z
  .strictObject({
    planCode: planCode.optional(),
    addCredits: count.min(1).max(10000).optional(),
    aiCreditsRemaining: count.max(1000000).optional(),
    maxApplicationsPerDay: count.min(1).max(1000).nullable().optional(),
    accountStatus: z.enum(AccountStatus).optional(),
    complimentary: z.boolean().optional(),
    currentPeriodEnd: z.string().datetime().nullable().optional(),
    durationDays: z.number().int().min(1).max(3650).optional(),
    adminNote: z.string().trim().max(240).nullable().optional(),
    entitlementOverrides: EntitlementOverridesSchema.nullable().optional(),
  })
  .refine(
    (x) =>
      Object.keys(x).length > 0 &&
      !(x.addCredits !== undefined && x.aiCreditsRemaining !== undefined),
    'Choose one credit operation',
  );
export const AdminOverviewSchema = z.strictObject({
  totalUsers: count,
  proUsers: count,
  scaleUsers: count,
  complimentaryUsers: count,
  totalApplications: count,
});
export const AdminUserSchema = z.strictObject({
  id,
  email: z.string(),
  fullName: z.string().nullable(),
  accountStatus: z.enum(AccountStatus),
  planCode,
  complimentary: z.boolean(),
  aiCreditsRemaining: count,
  dailyApplicationsUsed: count,
  maxApplicationsPerDay: count,
  applicationCount: count,
  currentPeriodEnd: z.string().datetime().nullable().optional(),
  dailySearchesUsed: count.optional(),
  dailyMatchRunsUsed: count.optional(),
  adminNote: z.string().nullable().optional(),
  entitlementOverrides: EntitlementOverridesSchema.nullable().optional(),
});
export const AdminPageSchema = z.strictObject({
  items: z.array(AdminUserSchema),
  total: count,
  page: count,
  limit: count,
});
export const GuideSchema = z.strictObject({
  profile: z.boolean(),
  resume: z.boolean(),
  jobs: z.boolean(),
  matched: z.boolean(),
  draft: z.boolean(),
  review: z.boolean(),
});
export const ImportJobSchema = z.strictObject({
  title: z.string().trim().min(1).max(240),
  companyName: z.string().trim().min(1).max(160),
  location: z.string().trim().max(240).optional(),
  applyUrl: z.string().trim().url().max(4096),
  description: z.string().trim().min(1).max(150000),
  bookmark: z.boolean().default(true),
  match: z.boolean().default(false),
});
export const ImportResultSchema = z.strictObject({
  jobId: id,
  saved: z.boolean(),
  matched: z.boolean(),
  warning: z.string().nullable(),
});
export const CuratedResultSchema = z.strictObject({
  boards: z.array(z.strictObject({ id, name: z.string(), active: z.boolean() })),
});
export const ImportPreviewRequestSchema = z.strictObject({
  url: z.string().trim().url().max(4096),
});
export const ImportPreviewResultSchema = z.strictObject({
  title: z.string(),
  companyName: z.string(),
  location: z.string().nullable(),
  description: z.string(),
  applyUrl: z.string().url(),
});
export const QuickSearchJobsSchema = z.strictObject({
  role: z.string().trim().min(1).max(160),
  location: z.string().trim().max(160).optional(),
  autoMatch: z.boolean().default(true),
  resumeId: id.optional(),
});
export const QuickSearchResultSchema = z.strictObject({
  syncedSources: count,
  discoveredCount: count,
  matchedJobsCount: count,
  topJobs: z.array(JobListingSchema),
  matchedIds: z.array(id),
  syncWarnings: z.array(z.string()),
});
export type AdminQuery = z.infer<typeof AdminQuerySchema>;
export type AccessDto = z.infer<typeof AccessSchema>;
export type AdminUserDto = z.infer<typeof AdminUserSchema>;
export type ImportJobDto = z.infer<typeof ImportJobSchema>;
export type QuickSearchJobsDto = z.infer<typeof QuickSearchJobsSchema>;
export type QuickSearchResultDto = z.infer<typeof QuickSearchResultSchema>;
