import { z } from 'zod';
import { AccountStatus, UserRole, WorkMode, EmploymentType } from './enums.js';

const email = z.string().trim().email().max(254).toLowerCase();
const text = z.string().trim().min(1).max(160);
const optional = text.nullish();
const password = z
  .string()
  .min(10)
  .refine((v) => new TextEncoder().encode(v).length <= 72, 'Use at most 72 UTF-8 bytes');
const token = z.string().regex(/^[a-f0-9]{64}$/, 'Invalid link');
export const ForgotPasswordSchema = z.object({ email }).strict();
export const LoginSchema = ForgotPasswordSchema.extend({ password: z.string().min(1).max(72) });
export const SignupSchema = LoginSchema.extend({
  fullName: text,
  password,
  acceptedTerms: z.literal(true, { message: 'Accept the Terms and Privacy Policy to continue' }),
  termsVersion: z.string().max(32),
  /** Optional, off by default: the same consent as Settings, "AI and your personal data". */
  aiConsent: z.boolean().optional(),
});
export const AcceptTermsSchema = z.strictObject({ termsVersion: z.string().max(32) });
export const VerifyEmailSchema = z.object({ token }).strict();
export const ResetPasswordSchema = VerifyEmailSchema.extend({ password });
export const ChangePasswordSchema = z
  .object({ currentPassword: z.string().min(1).max(72), newPassword: password })
  .strict();

export const AdminMfaStateSchema = z.object({
  enrolled: z.boolean(),
  required: z.boolean(),
  verifiedForSession: z.boolean(),
});
export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  email,
  fullName: text.nullable(),
  role: z.nativeEnum(UserRole),
  accountStatus: z.nativeEnum(AccountStatus),
  emailVerified: z.boolean(),
  isAdmin: z.boolean().optional(),
  /** Sent by GET /auth/me only: the current policy version has been accepted. */
  termsAccepted: z.boolean().optional(),
  /** Sent by GET /auth/me only, and only to administrators. */
  mfa: AdminMfaStateSchema.optional(),
});
export const AuthSessionSchema = z.object({ user: AuthUserSchema, accessToken: z.string().min(1) });
export type AuthUserDto = z.infer<typeof AuthUserSchema>;
export type AuthSessionResponse = z.infer<typeof AuthSessionSchema>;

const link = z
  .string()
  .trim()
  .max(2048)
  .url()
  .regex(/^https?:\/\//i)
  .nullish();
const amount = z.number().int().min(0).max(2147483647).nullish();
const list = z.array(text).max(50);
const core = z
  .object({
    fullName: text,
    phone: z
      .string()
      .trim()
      .regex(/^[+\d(). -]{5,32}$/)
      .nullish(),
    location: optional,
    linkedinUrl: link,
    githubUrl: link,
    portfolioUrl: link,
    yearsOfExperience: z.number().int().min(0).max(100).nullish(),
    preferredJobTitles: list,
    preferredEmploymentType: z.nativeEnum(EmploymentType).nullish(),
    salaryMin: amount,
    salaryMax: amount,
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/)
      .nullish(),
    preferredCountries: list,
    workMode: z.nativeEnum(WorkMode).nullish(),
    workAuthorization: optional,
    visaSponsorshipRequired: z.boolean().nullish(),
    summary: z.string().trim().max(5000).nullish(),
  })
  .strict();
function validRange(v: Partial<z.infer<typeof core>>) {
  return v.salaryMin == null || v.salaryMax == null || v.salaryMax >= v.salaryMin;
}
const range = { path: ['salaryMax'], message: 'Maximum salary must be at least the minimum' };
export const UpdateUserProfileSchema = core.partial().refine(validRange, range);
export const UserProfileSchema = core.extend({ email }).refine(validRange, range);
export const UserSkillSchema = z
  .object({
    name: text,
    proficiency: optional,
    years: z.number().min(0).max(100).nullish(),
  })
  .strict();
const dates = z
  .object({
    startDate: z.string().date(),
    endDate: z.string().date().nullish(),
    current: z.boolean(),
  })
  .strict();
function validDates(v: z.infer<typeof dates>) {
  return !v.endDate || (!v.current && v.endDate >= v.startDate);
}
const period = {
  path: ['endDate'],
  message: 'Clear end date for current entries or use a date on or after start',
};
export const EducationSchema = dates
  .extend({ institution: text, degree: optional, fieldOfStudy: optional })
  .refine(validDates, period);
export const ExperienceSchema = dates
  .extend({
    company: text,
    title: text,
    location: optional,
    description: z.string().trim().max(5000).nullish(),
  })
  .refine(validDates, period);
export const CompleteProfileSchema = z.object({
  profile: UserProfileSchema,
  skills: z.array(UserSkillSchema.extend({ id: z.string().uuid() }).strip()),
  education: z.array(EducationSchema.safeExtend({ id: z.string().uuid() }).strip()),
  experience: z.array(ExperienceSchema.safeExtend({ id: z.string().uuid() }).strip()),
});
export type SignupDto = z.infer<typeof SignupSchema>;
export type LoginDto = z.infer<typeof LoginSchema>;
export type ForgotPasswordDto = z.infer<typeof ForgotPasswordSchema>;
export type VerifyEmailDto = z.infer<typeof VerifyEmailSchema>;
export type ResetPasswordDto = z.infer<typeof ResetPasswordSchema>;
export type ChangePasswordDto = z.infer<typeof ChangePasswordSchema>;
export type UserProfileDto = z.infer<typeof UserProfileSchema>;
export type UpdateUserProfileDto = z.infer<typeof UpdateUserProfileSchema>;
export type UserSkillDto = z.infer<typeof UserSkillSchema>;
export type EducationDto = z.infer<typeof EducationSchema>;
export type ExperienceDto = z.infer<typeof ExperienceSchema>;
export type CompleteProfileDto = z.infer<typeof CompleteProfileSchema>;
