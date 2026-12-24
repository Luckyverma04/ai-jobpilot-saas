import { privacyReasonField } from './privacy.js';
import { z } from 'zod';
const id = z.string().uuid();
export const AnalysisInput = z.strictObject({ jobId: id.optional() });
export const TailorInput = z.strictObject({ jobId: id, useAi: z.boolean().default(false) });
export const ImproveInput = z.strictObject({
  versionId: id,
  text: z.string().trim().min(1).max(2000),
  useAi: z.boolean().default(false),
});
export const SourceSchema = z.strictObject({
  sourceType: z.enum(['RESUME', 'PROFILE', 'REPOSITORY']),
  sourceId: id,
  quote: z.string().min(1),
  factId: z.string().optional(),
  citation: z.string().optional(),
});
export type ResumeSource = z.infer<typeof SourceSchema>;
export const StudioLineSchema = z.strictObject({
  id: z.string(),
  section: z.string(),
  text: z.string().min(1),
  provenance: SourceSchema,
});
export type StudioLine = z.infer<typeof StudioLineSchema>;
export const DraftSchema = z.object({
  original: z.array(StudioLineSchema),
  lines: z.array(StudioLineSchema),
  aiUsed: z.boolean(),
});
export type StudioDraft = z.infer<typeof DraftSchema>;
export const DerivedPatch = z.strictObject({
  label: z.string().trim().min(1).max(100),
  templateId: z.enum(['classic', 'compact']),
});
export const DerivedInput = DerivedPatch.extend({
  baseVersionId: id,
  jobId: id.optional(),
  acceptedLines: z.array(StudioLineSchema).min(1).max(10000),
});
export const DerivedSchema = DerivedPatch.strip().extend({
  id,
  resumeVersionId: id,
  jobId: id.nullable(),
  atsScore: z.number(),
  content: z.array(StudioLineSchema),
});
export type StudioVersion = z.infer<typeof DerivedSchema>;
export const CompareInput = z.strictObject({
  a: z.string(),
  b: z.string(),
  jobId: id.optional(),
});
export const CompareDraftInput = z.strictObject({
  jobId: id.optional(),
  // Bounded by the CV upload limit (100,000 characters); the 1 MB body limit caps the total.
  acceptedLines: z
    .array(StudioLineSchema.extend({ text: z.string().min(1).max(100_000) }))
    .min(1)
    .max(5000),
});
export const LinkDerivedInput = z.strictObject({ applicationId: id });
export const AtsSchema = z.object({
  score: z.number().min(0).max(100),
  subScores: z.object({
    parseability: z.number(),
    structure: z.number(),
    keywords: z.number().nullable(),
    impact: z.number(),
    hygiene: z.number(),
  }),
  issues: z.array(
    z.object({
      id: z.string(),
      category: z.string(),
      severity: z.enum(['high', 'medium', 'low']),
      message: z.string(),
      suggestion: z.string(),
      location: z.string().optional(),
      points: z.number(),
    }),
  ),
  keywords: z.array(
    z.object({
      skill: z.string(),
      priority: z.enum(['required', 'preferred']),
      status: z.enum(['present', 'weak', 'missing']),
      evidence: SourceSchema.optional(),
    }),
  ),
});
export type AtsReport = z.infer<typeof AtsSchema>;
export type MovedKeyword = {
  skill: string;
  priority: 'required' | 'preferred';
  from: 'missing' | 'weak';
  to: 'present' | 'weak';
};
export type StudioDiff = {
  delta: number;
  before: number;
  after: number;
  beforeSubScores?: AtsReport['subScores'];
  afterSubScores?: AtsReport['subScores'];
  movedKeywords?: MovedKeyword[];
  reasons?: string[];
  jobTitle?: string | null;
  companyName?: string | null;
  matchedSkillsTop3?: string[];
  sections: { name: string; change: string; lines: { text: string; change: string }[] }[];
};
export const StudioListSchema = z.object({
  versions: DerivedSchema.omit({ content: true }).array(),
  limit: z.number().nullable(),
  used: z.number(),
  aiAvailable: z.boolean(),
  cost: z.number(),
  privacyReason: privacyReasonField,
});
export type StudioList = z.infer<typeof StudioListSchema>;
export type BulletResult = { issues: string[]; suggestion: string; aiUsed: boolean };
