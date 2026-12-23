import { z } from 'zod';

/** Shown wherever built-in rules were used because AI is off for personal data. */
export const PRIVACY_FALLBACK_MESSAGE =
  "AI is off for your personal data, so we used JobPilot's built-in rules.";

export const AiPrivacyReasonSchema = z.enum([
  'CONSENT_REQUIRED',
  'NO_APPROVED_PROVIDER',
  'NO_USER',
  'PRIVACY_CONFIG_UNAVAILABLE',
]);
export type AiPrivacyReason = z.infer<typeof AiPrivacyReasonSchema>;

/** Optional field on responses that fell back to built-in rules for privacy. */
export const privacyReasonField = AiPrivacyReasonSchema.nullable().optional();

export const AiPrivacyStatusSchema = z.strictObject({
  consented: z.boolean(),
  consentVersion: z.string().nullable(),
  currentVersion: z.string(),
  personalAiAvailable: z.boolean(),
});
export type AiPrivacyStatusDto = z.infer<typeof AiPrivacyStatusSchema>;

export const UpdateAiPrivacySchema = z.strictObject({ consent: z.boolean() });
export type UpdateAiPrivacyDto = z.infer<typeof UpdateAiPrivacySchema>;
