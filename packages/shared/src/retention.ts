import { z } from 'zod';
import { JobSearchQueryFields, ctcRangeError, validCtcRange } from './discovery.js';

const id = z.string().uuid();
const time = z.string().datetime();

// Phase 22A: discovery feedback.
export const JobFeedbackKinds = ['INTERESTED', 'NOT_INTERESTED'] as const;
export const JobFeedbackSchema = z.strictObject({
  kind: z.enum(JobFeedbackKinds),
  reason: z.string().trim().max(200).nullable().optional(),
});
export type JobFeedbackInput = z.infer<typeof JobFeedbackSchema>;
export const HiddenCompanyInputSchema = z.strictObject({
  company: z.string().trim().min(1).max(160),
});
export const HiddenCompanySchema = z.strictObject({
  id,
  company: z.string(),
  createdAt: time,
});
export type HiddenCompanyDto = z.infer<typeof HiddenCompanySchema>;
export const maxHiddenCompanies = 200;

// Saved searches reuse the job search filters; pagination is never persisted.
export const SavedSearchQuerySchema = JobSearchQueryFields.omit({ page: true, limit: true }).refine(
  validCtcRange,
  ctcRangeError,
);
export type SavedSearchQuery = z.infer<typeof SavedSearchQuerySchema>;
export const SavedSearchFrequencies = ['NONE', 'DAILY', 'WEEKLY'] as const;
export const maxSavedSearches = 10;
const searchName = z.string().trim().min(1).max(60);
export const CreateSavedSearchSchema = z.strictObject({
  name: searchName,
  query: SavedSearchQuerySchema,
  frequency: z.enum(SavedSearchFrequencies).default('NONE'),
});
export const UpdateSavedSearchSchema = z
  .strictObject({
    name: searchName.optional(),
    query: SavedSearchQuerySchema.optional(),
    frequency: z.enum(SavedSearchFrequencies).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export const SavedSearchSchema = z.strictObject({
  id,
  name: z.string(),
  query: SavedSearchQuerySchema,
  frequency: z.enum(SavedSearchFrequencies),
  lastRunAt: time.nullable(),
  lastNotifiedAt: time.nullable(),
  createdAt: time,
});
export type SavedSearchDto = z.infer<typeof SavedSearchSchema>;

// Notification preferences.
export const NotificationPreferenceSchema = z.strictObject({
  digestEmail: z.boolean(),
  followUpEmail: z.boolean(),
  weeklyEmail: z.boolean().default(true),
});
export type NotificationPreferenceDto = z.infer<typeof NotificationPreferenceSchema>;
export const UpdateNotificationPreferenceSchema = z
  .strictObject({
    digestEmail: z.boolean(),
    followUpEmail: z.boolean(),
    weeklyEmail: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

// Phase 22B + 33A: onboarding checklist & guided wizard state.
export const OnboardingStepKeys = [
  'profile',
  'resume',
  'preferences',
  'firstMatch',
  'savedSearch',
] as const;
export const OnboardingWizardStepSchema = z.number().int().min(1).max(3);
export const OnboardingWizardSchema = z.strictObject({
  step: OnboardingWizardStepSchema,
  completedAt: z.string().datetime().nullable(),
  skippedAt: z.string().datetime().nullable(),
  updatedAt: z.string().datetime().nullable(),
  needsOnboarding: z.boolean(),
});
export const SaveOnboardingStepSchema = z.strictObject({
  step: OnboardingWizardStepSchema,
});
export const OnboardingSchema = z.strictObject({
  steps: z.array(z.strictObject({ key: z.enum(OnboardingStepKeys), done: z.boolean() })),
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  wizard: OnboardingWizardSchema.optional(),
});
export type OnboardingWizardDto = z.infer<typeof OnboardingWizardSchema>;
export type SaveOnboardingStepDto = z.infer<typeof SaveOnboardingStepSchema>;
export type OnboardingDto = z.infer<typeof OnboardingSchema>;
