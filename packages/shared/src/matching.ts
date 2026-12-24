import { privacyReasonField } from './privacy.js';
import { z } from 'zod';
import { JobListingSchema, ctcRangeError, validCtcRange } from './discovery.js';

export enum MatchRecommendation {
  STRONG_MATCH = 'STRONG_MATCH',
  GOOD_MATCH = 'GOOD_MATCH',
  PARTIAL_MATCH = 'PARTIAL_MATCH',
  LOW_MATCH = 'LOW_MATCH',
}
export enum MatchEngineMode {
  AI_STRUCTURED = 'AI_STRUCTURED',
  DETERMINISTIC_FALLBACK = 'DETERMINISTIC_FALLBACK',
}
export enum MatchSortOption {
  RELEVANCE = 'RELEVANCE',
  SCORE_DESC = 'SCORE_DESC',
  NEWEST = 'NEWEST',
  SALARY_DESC = 'SALARY_DESC',
}
const id = z.string().uuid();
const count = z.number().int().nonnegative();
const percent = z.number().min(0).max(100);
const time = z.string().datetime();
const flag = z
  .union([z.boolean(), z.enum(['true', 'false']).transform((s) => s === 'true')])
  .default(false);
export const MatchCandidateJobsRequestSchema = z
  .object({
    jobIds: z.array(id).min(1).max(100).optional(),
    resumeId: id.optional(),
    roleQuery: z.string().trim().min(1).max(160).optional(),
    minScore: percent.optional(),
    limit: z.number().int().min(1).max(500).optional(),
    forceRecalculate: z.boolean().default(false),
  })
  .strict();
export type MatchCandidateJobsRequest = z.infer<typeof MatchCandidateJobsRequestSchema>;
export const MatchFeedQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(12),
    minScore: z.coerce.number().min(0).max(100).optional(),
    recommendation: z.enum(MatchRecommendation).optional(),
    remoteOnly: flag,
    role: z.string().trim().min(1).max(160).optional(),
    indiaOnly: flag.optional(),
    experienceBand: z.enum(['FRESHER', 'JUNIOR', 'MID', 'SENIOR']).optional(),
    savedOnly: flag,
    search: z.string().trim().min(1).max(160).optional(),
    postedWithinDays: z.coerce.number().int().min(1).max(365).optional(),
    ctcMinLpa: z.coerce.number().int().min(0).max(500).optional(),
    ctcMaxLpa: z.coerce.number().int().min(0).max(500).optional(),
    noticeMaxDays: z.coerce.number().int().min(0).max(180).optional(),
    fresherOnly: flag.optional(),
    hideUnknown: flag.optional(),
    sort: z.enum(MatchSortOption).default(MatchSortOption.RELEVANCE),
  })
  .strict()
  .refine(validCtcRange, ctcRangeError);
export type MatchFeedQuery = z.infer<typeof MatchFeedQuerySchema>;
export const ScoreBreakdownSchema = z
  .object({
    skills: percent,
    role: percent.nullable(),
    experience: percent.nullable(),
    location: percent.nullable(),
    salary: percent.nullable(),
    recency: percent.nullable(),
  })
  .strict();
export type ScoreBreakdownDto = z.infer<typeof ScoreBreakdownSchema>;
export const JobMatchSchema = z
  .object({
    id,
    jobId: id,
    userId: id,
    score: percent.int(),
    skillMatchPct: percent,
    matchedSkills: z.array(z.string()),
    missingSkills: z.array(z.string()),
    experienceMatch: z.boolean(),
    locationMatch: z.boolean(),
    salaryMatch: z.boolean(),
    explanation: z.string(),
    recommendation: z.enum(MatchRecommendation),
    engineMode: z.enum(MatchEngineMode),
    computedAt: time,
    isSaved: z.boolean(),
    job: JobListingSchema,
    whyMatched: z.array(z.string()).optional(),
    scoreBreakdown: ScoreBreakdownSchema.optional(),
  })
  .strict();
export type JobMatchDto = z.infer<typeof JobMatchSchema>;
export const MatchSummarySchema = z
  .object({
    totalMatched: count,
    strongMatchCount: count,
    goodMatchCount: count,
    averageScore: percent,
    lastComputedAt: time.nullable(),
    availableJobs: count,
    preferredMinimum: percent,
    hasCandidateEvidence: z.boolean(),
    aiEnabled: z.boolean(),
    creditsRemaining: count,
    privacyReason: privacyReasonField,
  })
  .strict();
export type MatchSummaryDto = z.infer<typeof MatchSummarySchema>;
export const MatchPageSchema = z
  .object({
    items: z.array(JobMatchSchema),
    total: count,
    page: count,
    limit: count,
    minScore: percent,
  })
  .strict();
export type MatchPageDto = z.infer<typeof MatchPageSchema>;
export const MatchRunSchema = z
  .object({
    evaluated: count,
    computed: count,
    reused: count,
    aboveMinimum: count,
    creditsUsed: count,
    aiEvaluated: count,
    guidance: z.string().nullable(),
    privacyReason: privacyReasonField,
  })
  .strict();
export type MatchRunDto = z.infer<typeof MatchRunSchema>;
