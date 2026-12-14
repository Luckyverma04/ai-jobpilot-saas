import { z } from 'zod';
import {
  EmploymentType,
  RemotePreference,
  ExperienceLevel,
  SubmissionMode,
  AutomationState,
  SearchSchedule,
} from './enums.js';

const list = z.array(z.string().trim().min(1).max(160)).max(100);
const amount = z.number().int().nonnegative().max(2147483647).nullable();
const fields = z
  .object({
    jobTitles: list,
    locations: list,
    preferredCountries: list,
    remotePreference: z.enum(RemotePreference),
    employmentTypes: z.array(z.enum(EmploymentType)).max(5),
    experienceLevels: z.array(z.enum(ExperienceLevel)).max(5),
    minMatchScore: z.number().int().min(0).max(100),
    salaryMin: amount,
    salaryMax: amount,
    salaryCurrency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'Use a three-letter currency code')
      .nullable(),
    includedCompanies: list,
    excludedCompanies: list,
    includedKeywords: list,
    excludedKeywords: list,
    maxApplicationsPerDay: z.number().int().min(1).max(2147483647),
    searchSchedule: z.enum(SearchSchedule),
    defaultResumeId: z.string().uuid().nullable(),
    submissionMode: z.enum(SubmissionMode),
    automationState: z.enum(AutomationState),
  })
  .strict();
function validSalary({ salaryMin: min, salaryMax: max }: Partial<z.infer<typeof fields>>) {
  return min == null || max == null || min <= max;
}
const range = { path: ['salaryMax'], message: 'Maximum salary must be at least the minimum' };
export const JobPreferenceSchema = fields.refine(validSalary, range);
export const UpdateJobPreferenceSchema = fields.partial().refine(validSalary, range);
export const AutomationSettingsSchema = fields
  .pick({ automationState: true, submissionMode: true })
  .partial()
  .refine(
    (v) => v.automationState !== undefined || v.submissionMode !== undefined,
    'Choose a state or submission mode',
  );
export type JobPreferenceDto = z.infer<typeof JobPreferenceSchema>;
export type UpdateJobPreferenceDto = z.infer<typeof UpdateJobPreferenceSchema>;
export type AutomationSettingsDto = z.infer<typeof AutomationSettingsSchema>;
