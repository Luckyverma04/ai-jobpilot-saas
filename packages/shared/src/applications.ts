import { privacyReasonField } from './privacy.js';
import { z } from 'zod';
import { ApplicationStatus, SubmissionMode, AutomationState } from './enums.js';
import { MatchEngineMode } from './matching.js';
export enum CoverLetterTone {
  PROFESSIONAL = 'PROFESSIONAL',
  CONCISE = 'CONCISE',
  ENTHUSIASTIC = 'ENTHUSIASTIC',
}
export enum ApplicationRunAction {
  PREPARE_DRAFT = 'PREPARE_DRAFT',
  FILL_ONLY = 'FILL_ONLY',
  REVIEW_BEFORE_SUBMIT = 'REVIEW_BEFORE_SUBMIT',
  AUTO_SUBMIT = 'AUTO_SUBMIT',
  APPROVE_AND_SUBMIT = 'APPROVE_AND_SUBMIT',
}
export enum AtsPlatformHandler {
  GREENHOUSE = 'GREENHOUSE',
  LEVER = 'LEVER',
  ASHBY = 'ASHBY',
  GENERIC_EXTERNAL = 'GENERIC_EXTERNAL',
}
const id = z.string().uuid(),
  str = z.string(),
  maybe = str.nullable(),
  time = str.datetime(),
  count = z.number().int().nonnegative();
export const applicationDefaults = [
  'Work authorization',
  'Do you require visa sponsorship?',
  'Years of experience',
  'Notice period',
  'Salary expectation',
  'Willing to relocate?',
  'Preferred work mode',
] as const;
export const maxCustomQuestions = 25;
export const applicationPageSize = 15;
const question = str.trim().min(1).max(500);
export const GenerateApplicationPackageSchema = z.strictObject({
  jobId: id,
  resumeId: id.optional(),
  tone: z.enum(CoverLetterTone).optional(),
  customQuestions: z.array(question).max(maxCustomQuestions).optional(),
  regenerate: z.boolean().optional(),
});
export const UpdateApplicationDraftSchema = z.strictObject({
  coverLetter: str.max(16000).optional(),
  tailoredSummary: str.max(8000).optional(),
  resumeId: id.optional(),
  answers: z
    .array(z.strictObject({ id: id.optional(), question, answer: str.max(4000) }))
    .max(60)
    .optional(),
});
export const TriggerBrowserApplySchema = z.strictObject({
  applicationId: id,
  modeOverride: z.enum(['FILL_ONLY', 'REVIEW_BEFORE_SUBMIT', 'AUTO_SUBMIT']).optional(),
});
export const ManualStatusSchema = z.strictObject({
  status: z.enum(['SAVED', 'SUBMITTED', 'INTERVIEW', 'REJECTED', 'OFFER']),
});
export const ApplicationTrackingSchema = z
  .strictObject({
    notes: str.max(5000).nullable().optional(),
    nextFollowUpAt: time.nullable().optional(),
    interviewAt: time.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type ApplicationTracking = z.infer<typeof ApplicationTrackingSchema>;
export const LogQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(applicationPageSize),
});
export const ApplicationListQuerySchema = LogQuerySchema.extend({
  status: z.enum(ApplicationStatus).optional(),
  search: str.trim().max(160).optional(),
  sort: z.enum(['NEWEST', 'OLDEST', 'UPDATED']).default('UPDATED'),
});
export const ApplicationAnswerSchema = z.strictObject({
  id,
  question: str,
  answer: str,
  editedByUser: z.boolean(),
});
export const AutomationLogSchema = z.strictObject({
  id,
  taskId: id.nullable(),
  level: str,
  message: str,
  createdAt: time,
});
export const AutomationTaskSchema = z.strictObject({
  id,
  taskType: str,
  status: str,
  createdAt: time,
  errorMessage: maybe,
  logs: z.array(AutomationLogSchema),
});
export const AutomationFeedSchema = z.strictObject({
  items: z.array(AutomationTaskSchema),
  total: count,
  dailyApplicationsUsed: count,
  maxApplicationsPerDay: count,
  submissionMode: z.enum(SubmissionMode),
  automationState: z.enum(AutomationState),
});
export const ApplicationCheckpointSchema = z.strictObject({
  id,
  operation: str,
  failedStep: str,
  errorKind: str,
  completedSteps: z.array(str),
  updatedAt: time,
});
export type ApplicationCheckpointDto = z.infer<typeof ApplicationCheckpointSchema>;

export const ApplicationSchema = z.strictObject({
  id,
  userId: id,
  jobId: id,
  status: z.enum(ApplicationStatus),
  submissionMode: z.enum(SubmissionMode),
  engineMode: z.enum(MatchEngineMode),
  createdAt: time,
  updatedAt: time,
  appliedAt: time.nullable(),
  confirmationCode: maybe,
  errorMessage: maybe,
  coverLetter: maybe,
  tailoredSummary: maybe,
  screenshotUrl: maybe,
  awaitingApproval: z.boolean(),
  canResumeFromCheckpoint: z.boolean().optional(),
  resumableCheckpoint: ApplicationCheckpointSchema.nullable().optional(),
  job: z.strictObject({ title: str, companyName: maybe, applyUrl: str }),
  resume: z.strictObject({ id, title: str }).nullable(),
  answers: z.array(ApplicationAnswerSchema),
  automationLogs: z.array(AutomationLogSchema),
  notes: maybe.optional(),
  nextFollowUpAt: time.nullable().optional(),
  interviewAt: time.nullable().optional(),
  stageUpdatedAt: time.nullable().optional(),
  outcomeAskedAt: time.nullable().optional(),
  outcomeSource: z.enum(['USER_TAP', 'MANUAL']).nullable().optional(),
  outcomeUpdatedAt: time.nullable().optional(),
  applicationDeadline: time.nullable().optional(),
  deadlineSource: z.enum(['SOURCE', 'PARSED']).nullable().optional(),
  privacyReason: privacyReasonField,
});
export const ApplicationDetailSchema = ApplicationSchema;
export const ApplicationPageSchema = z.strictObject({
  items: z.array(ApplicationSchema),
  total: count,
  counts: z.record(str, count),
});
export type ApplicationDto = z.infer<typeof ApplicationSchema>;
export type ApplicationDetailDto = z.infer<typeof ApplicationDetailSchema>;
export type ApplicationAnswerDto = z.infer<typeof ApplicationAnswerSchema>;
export type AutomationLogDto = z.infer<typeof AutomationLogSchema>;
export type AutomationTaskDto = z.infer<typeof AutomationTaskSchema>;
export type ApplicationListQuery = z.infer<typeof ApplicationListQuerySchema>;
export type GenerateApplicationPackage = z.infer<typeof GenerateApplicationPackageSchema>;
export type UpdateApplicationDraft = z.infer<typeof UpdateApplicationDraftSchema>;
export type TriggerBrowserApply = z.infer<typeof TriggerBrowserApplySchema>;
