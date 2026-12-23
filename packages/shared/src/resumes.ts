import { privacyReasonField } from './privacy.js';
import { z } from 'zod';
export enum ResumeParseStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}
export enum ResumeFileType {
  PDF = 'PDF',
  DOCX = 'DOCX',
}
export const resumeMime = {
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;
const text = z.string().trim().min(1).max(5000);
const field = text.nullish();
const years = z.number().min(0).max(100).nullable();
const period = { startDate: field, endDate: field, current: z.boolean().nullish() };
export const ParsedResumeContentSchema = z
  .object({
    basics: z
      .object({
        fullName: field,
        email: field,
        phone: field,
        location: field,
        linkedinUrl: field,
        githubUrl: field,
        portfolioUrl: field,
        summary: field,
      })
      .strict(),
    skills: z
      .array(
        z
          .object({
            name: text,
            category: field,
            proficiency: field,
            yearsOfExperience: years.optional(),
          })
          .strict(),
      )
      .max(300),
    experience: z
      .array(
        z
          .object({
            company: text,
            title: text,
            location: field,
            ...period,
            bullets: z.array(text).max(100),
          })
          .strict(),
      )
      .max(100),
    education: z
      .array(
        z
          .object({
            institution: text,
            degree: field,
            fieldOfStudy: field,
            ...period,
            grade: field,
          })
          .strict(),
      )
      .max(100),
    projects: z
      .array(
        z
          .object({
            name: text,
            description: field,
            technologies: z.array(text).max(100),
            url: field,
          })
          .strict(),
      )
      .max(100),
    certifications: z
      .array(
        z.object({ name: text, issuer: field, issueDate: field, credentialId: field }).strict(),
      )
      .max(100),
    totalYearsExperience: years,
  })
  .strict();
export type ParsedResumeContent = z.infer<typeof ParsedResumeContentSchema>;
export const UpdateParsedResumeSchema = z
  .object({ structuredData: ParsedResumeContentSchema })
  .strict();
export const SetDefaultResumeSchema = z
  .object({ isDefault: z.literal(true).default(true) })
  .strict();
export const ApplyResumeToProfileSchema = z
  .object({
    sections: z
      .array(z.enum(['basics', 'skills', 'experience', 'education']))
      .min(1)
      .max(4),
    overwrite: z.boolean().default(false),
  })
  .strict();
export type ApplyResumeToProfileDto = z.infer<typeof ApplyResumeToProfileSchema>;
export type UpdateParsedResumeDto = z.infer<typeof UpdateParsedResumeSchema>;
export type SetDefaultResumeDto = z.infer<typeof SetDefaultResumeSchema>;
export const ResumeUploadSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    targetRole: z.string().trim().max(160).optional(),
    isDefault: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .strict();
const id = z.string().uuid();
const timestamp = z.string().datetime();
export const ResumeVersionMetaSchema = z
  .object({
    id,
    resumeId: id,
    versionNumber: z.number().int(),
    originalFileName: text,
    mimeType: text,
    fileType: z.enum(ResumeFileType),
    fileSizeBytes: z.number().int(),
    parseStatus: z.enum(ResumeParseStatus),
    parseError: text.nullable(),
    aiModel: text.nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();
export const ResumeVersionSchema = ResumeVersionMetaSchema.extend({
  extractedText: z.string(),
  parsedData: z
    .object({ structuredData: ParsedResumeContentSchema, userEdited: z.boolean() })
    .strict()
    .nullable(),
}).strict();
export const ResumeSchema = z
  .object({
    id,
    title: text,
    targetRole: text.nullable(),
    isDefault: z.boolean(),
    activeVersionId: id.nullable(),
    versionCount: z.number().int(),
    activeVersion: ResumeVersionMetaSchema.nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();
export const ResumeDetailSchema = ResumeSchema.extend({
  versions: z.array(ResumeVersionSchema),
  privacyReason: privacyReasonField,
}).strict();
export type ResumeDto = z.infer<typeof ResumeSchema>;
export type ResumeVersionDto = z.infer<typeof ResumeVersionSchema>;
export type ResumeDetailDto = z.infer<typeof ResumeDetailSchema>;
