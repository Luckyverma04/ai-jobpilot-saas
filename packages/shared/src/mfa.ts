import { z } from 'zod';
import { AdminMfaStateSchema } from './phase2.js';

/** Admin two-factor login. */
const totpCode = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code');
export const MfaCodeSchema = z.strictObject({ code: totpCode });
export const MfaVerifySchema = z.union([
  z.strictObject({ code: totpCode }),
  z.strictObject({ recoveryCode: z.string().trim().min(1).max(64) }),
]);
export const MfaStatusSchema = AdminMfaStateSchema.extend({
  recoveryCodesLeft: z.number().int().min(0),
});
export const MfaSetupSchema = z.object({ secret: z.string(), otpauthUri: z.string() });
export const MfaRecoveryCodesSchema = z.object({ recoveryCodes: z.array(z.string()) });
export type MfaVerifyDto = z.infer<typeof MfaVerifySchema>;
export type MfaStatusDto = z.infer<typeof MfaStatusSchema>;
export type MfaSetupDto = z.infer<typeof MfaSetupSchema>;
