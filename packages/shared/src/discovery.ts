import { z } from 'zod';
import { EmploymentType, ExperienceLevel } from './enums.js';
export enum JobSourceHealth {
  HEALTHY = 'HEALTHY',
  DEGRADED = 'DEGRADED',
  FAILING = 'FAILING',
  UNCHECKED = 'UNCHECKED',
}
export enum JobSortOption {
  RELEVANCE = 'RELEVANCE',
  NEWEST = 'NEWEST',
  SALARY_HIGH = 'SALARY_HIGH',
  TITLE_ASC = 'TITLE_ASC',
}
export const DiscoveryPlatform = z.enum([
  'GREENHOUSE',
  'LEVER',
  'ASHBY',
  'PUBLIC_FEED',
  'SMARTRECRUITERS',
  'WORKABLE',
  'RECRUITEE',
  'REMOTIVE',
  'ARBEITNOW',
  'ADZUNA_IN',
  'JOOBLE',
  'JSEARCH',
  'CAREERJET_IN',
  'THE_MUSE',
  'HIMALAYAS',
  'JOBICY',
  'REMOTEOK',
  'WEWORKREMOTELY',
  'HN_HIRING',
]);
export const JobPlatform = DiscoveryPlatform.or(z.literal('MANUAL_IMPORT'));
export const fixedFeeds = [
  'REMOTIVE',
  'ARBEITNOW',
  'ADZUNA_IN',
  'JOOBLE',
  'JSEARCH',
  'CAREERJET_IN',
  'THE_MUSE',
  'HIMALAYAS',
  'JOBICY',
  'REMOTEOK',
  'WEWORKREMOTELY',
  'HN_HIRING',
];
export type DiscoveryPlatform = z.infer<typeof DiscoveryPlatform>;
const text = z.string().trim().min(1).max(512);
const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const https = z
  .string()
  .trim()
  .max(4096)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Provide a public HTTPS URL');
const fields = z
  .object({
    name: z.string().trim().min(1).max(160),
    type: DiscoveryPlatform,
    boardIdentifier: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9][\w.-]{0,119}$/)
      .optional(),
    baseUrl: https.optional(),
    isActive: z.boolean(),
  })
  .strict();
export const CreateJobSourceSchema = fields
  .extend({ isActive: z.boolean().default(true) })
  .strict()
  .refine(
    (v) =>
      fixedFeeds.includes(v.type)
        ? !v.boardIdentifier && !v.baseUrl
        : v.type === 'PUBLIC_FEED'
          ? !!v.baseUrl && !v.boardIdentifier
          : !!v.boardIdentifier !== !!v.baseUrl,
    'Provide one board identifier or feed URL',
  );
export const UpdateJobSourceSchema = fields
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Choose a field to update');
export type CreateJobSourceDto = z.infer<typeof CreateJobSourceSchema>;
export type UpdateJobSourceDto = z.infer<typeof UpdateJobSourceSchema>;
const count = z.number().int().nonnegative();
export const JobSourceSchema = z
  .object({
    id,
    name: text,
    type: DiscoveryPlatform,
    baseUrl: https,
    isActive: z.boolean(),
    healthStatus: z.enum(JobSourceHealth),
    lastSyncedAt: timestamp.nullable(),
    lastSuccessAt: timestamp.nullable().optional(),
    lastError: z.string().nullable(),
    activeJobCount: count,
    successfulSyncCount: count.optional(),
    failedSyncCount: count.optional(),
    lastFetchedCount: count.optional(),
    lastInvalidCount: count.optional(),
    lastDuplicateCount: count.optional(),
    quotaUsedToday: count.optional(),
    missingCredentialState: z.string().nullable().optional(),
  })
  .strict();
export type JobSourceDto = z.infer<typeof JobSourceSchema>;
export const JobSyncSummarySchema = z
  .object({
    sourceId: id,
    fetchedCount: count,
    createdCount: count,
    updatedCount: count,
    deduplicatedCount: count,
    expiredCount: count,
    durationMs: count,
    errors: z.array(z.string()),
  })
  .strict();
export type JobSyncSummaryDto = z.infer<typeof JobSyncSummarySchema>;
const pay = count.max(2147483647).nullable();
const listing = z
  .object({
    externalId: text,
    title: text,
    companyName: text.nullable(),
    companySlug: text.nullable(),
    location: text.nullable(),
    salaryMin: pay,
    salaryMax: pay,
    salaryCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable(),
    employmentType: z.enum(EmploymentType).nullable(),
    experienceLevel: z.enum(ExperienceLevel).nullable(),
    description: z.string().max(500000),
    skills: z.array(text).max(300),
    requirements: z.array(z.string().max(5000)).max(300),
    postedAt: timestamp.nullable(),
    jobUrl: https,
    applyUrl: https,
    sourcePlatform: JobPlatform,
    atsIdentifier: text.nullable(),
    // Explicit closing date supplied by the source feed (optional; otherwise parsed from the text).
    applicationDeadline: timestamp.nullable().optional(),
  })
  .strict();
export const NormalizedJobInputSchema = listing.refine(
  (v) => v.salaryMin == null || v.salaryMax == null || v.salaryMin <= v.salaryMax,
);
export type NormalizedJobInput = z.infer<typeof NormalizedJobInputSchema>;
export const PublicFeedItemSchema = listing
  .pick({
    externalId: true,
    title: true,
    companyName: true,
    location: true,
    salaryMin: true,
    salaryMax: true,
    salaryCurrency: true,
    employmentType: true,
    experienceLevel: true,
    description: true,
    skills: true,
    requirements: true,
    postedAt: true,
    jobUrl: true,
    applyUrl: true,
  })
  .partial()
  .extend({
    externalId: text,
    title: text,
    companyName: text,
    jobUrl: https,
    applyUrl: https,
    description: z.string().trim().min(1).max(500000),
    remote: z.boolean().optional(),
  })
  .strict();
export const JobListingSchema = listing
  .extend({
    experienceLabel: z.string().optional(),
    id,
    isExpired: z.boolean(),
    isSaved: z.boolean(),
    companyWebsite: https.nullable(),
    deadlineSource: z.enum(['SOURCE', 'PARSED']).nullable().optional(),
    feedback: z.enum(['INTERESTED', 'NOT_INTERESTED']).optional(),
  })
  .strict();
export type JobListingDto = z.infer<typeof JobListingSchema>;
const flag = z
  .union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')])
  .default(false);
const term = z.string().trim().min(1).max(160).optional();
export const JobSearchQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(12),
    q: term,
    role: term,
    indiaOnly: flag.optional(),
    experienceBand: z.enum(['FRESHER', 'JUNIOR', 'MID', 'SENIOR']).optional(),
    location: term,
    employmentType: z.enum(EmploymentType).optional(),
    experienceLevel: z.enum(ExperienceLevel).optional(),
    sourcePlatform: JobPlatform.optional(),
    remoteOnly: flag,
    includeExpired: flag,
    savedOnly: flag,
    useMyPreferences: flag,
    sort: z.enum(JobSortOption).default(JobSortOption.RELEVANCE),
  })
  .strict();
export type JobSearchQuery = z.infer<typeof JobSearchQuerySchema>;
export const JobPageSchema = z
  .object({ items: z.array(JobListingSchema), total: count, page: count, limit: count })
  .strict();
export type JobPageDto = z.infer<typeof JobPageSchema>;
