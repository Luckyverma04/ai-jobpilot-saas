/**
 * Admin two-factor login. The authenticator secret is stored encrypted, recovery codes only as
 * peppered digests, and nothing here logs or audits either.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { Prisma, User } from '@prisma/client';
import type { MfaStatusDto, MfaVerifyDto } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { decryptSecret, encryptSecret, isEncryptionConfigured } from '../ai/crypto.js';
import { notify } from '../notifications/notifications.service.js';
import { actor, db, denied, lock, mfaState } from './session.js';
import { base32Decode, base32Encode, matchTotp } from './totp.js';

const txOptions = { timeout: 15000 };
const ISSUER = 'AI JobPilot';
const RECOVERY_CODE_COUNT = 10;

const invalidCode = () =>
  new AppError(
    400,
    'INVALID_MFA_CODE',
    'That code is wrong or was already used. Wait for the next code and try again.',
  );
const notEnabled = () =>
  new AppError(409, 'MFA_NOT_ENABLED', 'Two-factor login is not set up for this account.');
const alreadyEnabled = () =>
  new AppError(409, 'MFA_ALREADY_ENABLED', 'Two-factor login is already on.');

/** 12 base32 characters are 60 random bits, shown as xxxx-xxxx-xxxx. */
function newRecoveryCode() {
  const text = base32Encode(randomBytes(8)).slice(0, 12).toLowerCase();
  return text.match(/.{4}/g)!.join('-');
}
/** Keyed with a pepper that is not in the database, so a leaked table cannot be searched. */
export function recoveryCodeHash(userId: string, code: string) {
  const pepper = createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update('jobpilot:admin-recovery-code')
    .digest();
  const normalized = code.toLowerCase().replace(/[^a-z0-9]/g, '');
  return createHmac('sha256', pepper).update(userId + ':' + normalized).digest('hex');
}

type Action = 'SETUP' | 'ENABLE' | 'VERIFY' | 'RECOVERY_CODES' | 'DISABLE';
async function audit(userId: string, action: Action, ok: boolean, method?: 'totp' | 'recovery') {
  await db().adminAuditEvent.create({
    data: {
      id: randomUUID(),
      adminUserId: userId,
      action: 'MFA_' + action + (ok ? '' : '_FAILED'),
      targetType: 'USER',
      targetId: userId,
      summary: 'Two-factor login: ' + action.toLowerCase().replace('_', ' ') + (ok ? '' : ' refused'),
      ...(method ? { metadata: { method } } : {}),
    },
  });
}

/** Accepts the code once: the step is recorded in the same locked transaction. */
async function useTotp(tx: Prisma.TransactionClient, user: User, code: string) {
  if (!user.totpSecretEnc) return false;
  const secret = base32Decode(decryptSecret(user.totpSecretEnc));
  const step = matchTotp(secret, code, user.totpLastStep);
  if (step === null) return false;
  await tx.user.update({ where: { id: user.id }, data: { totpLastStep: step } });
  return true;
}
async function markSession(
  tx: Prisma.TransactionClient,
  userId: string,
  family: string | undefined,
) {
  if (!family) throw denied();
  const { count } = await tx.refreshToken.updateMany({
    where: { userId, familyId: family, revokedAt: null },
    data: { mfaVerifiedAt: new Date() },
  });
  if (!count) throw denied();
}
const clearProofs = (tx: Prisma.TransactionClient, userId: string) =>
  tx.refreshToken.updateMany({ where: { userId }, data: { mfaVerifiedAt: null } });
async function replaceRecoveryCodes(tx: Prisma.TransactionClient, userId: string) {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(newRecoveryCode());
  await tx.adminRecoveryCode.deleteMany({ where: { userId } });
  await tx.adminRecoveryCode.createMany({
    data: [...codes].map((code) => ({ userId, codeHash: recoveryCodeHash(userId, code) })),
  });
  return [...codes];
}

export async function status(req: Request): Promise<MfaStatusDto> {
  const { id } = actor(req);
  const state = await mfaState(id, req.sessionFamily);
  const recoveryCodesLeft = state.enrolled
    ? await db().adminRecoveryCode.count({ where: { userId: id, usedAt: null } })
    : 0;
  return { ...state, recoveryCodesLeft };
}

/** A new pending secret, replacing any earlier one that was never confirmed. */
export async function setup(req: Request) {
  const { id, email } = actor(req);
  if (!isEncryptionConfigured())
    throw new AppError(
      503,
      'ENCRYPTION_UNCONFIGURED',
      'Two-factor login needs AI_CONFIG_ENCRYPTION_KEY on the server.',
    );
  const secret = base32Encode(randomBytes(20));
  const { count } = await db().user.updateMany({
    where: { id, totpEnabledAt: null },
    data: { totpSecretEnc: encryptSecret(secret), totpLastStep: null },
  });
  await audit(id, 'SETUP', count > 0);
  if (!count) throw alreadyEnabled();
  const issuer = encodeURIComponent(ISSUER);
  return {
    secret,
    otpauthUri:
      `otpauth://totp/${issuer}:${encodeURIComponent(email)}` +
      `?secret=${secret}&issuer=${issuer}&digits=6&period=30`,
  };
}

export async function enable(req: Request, code: string) {
  const { id } = actor(req);
  const recoveryCodes = await db().$transaction(async (tx) => {
    const user = await lock(tx, id);
    if (user.totpEnabledAt) throw alreadyEnabled();
    if (!(await useTotp(tx, user, code))) return null;
    await tx.user.update({ where: { id }, data: { totpEnabledAt: new Date() } });
    // Proofs from an earlier enrolment do not carry over to this secret.
    await clearProofs(tx, id);
    await markSession(tx, id, req.sessionFamily);
    return replaceRecoveryCodes(tx, id);
  }, txOptions);
  await audit(id, 'ENABLE', !!recoveryCodes);
  if (!recoveryCodes) throw invalidCode();
  return { recoveryCodes };
}

export async function verify(req: Request, input: MfaVerifyDto) {
  const { id } = actor(req);
  const method = 'code' in input ? 'totp' : 'recovery';
  const ok = await db().$transaction(async (tx) => {
    const user = await lock(tx, id);
    if (!user.totpEnabledAt) throw notEnabled();
    if ('code' in input) {
      if (!(await useTotp(tx, user, input.code))) return false;
    } else {
      const { count } = await tx.adminRecoveryCode.updateMany({
        where: {
          userId: id,
          codeHash: recoveryCodeHash(id, input.recoveryCode),
          usedAt: null,
        },
        data: { usedAt: new Date() },
      });
      if (!count) return false;
    }
    await markSession(tx, id, req.sessionFamily);
    return true;
  }, txOptions);
  await audit(id, 'VERIFY', ok, method);
  if (!ok) throw invalidCode();
  if (method === 'recovery')
    notify(
      id,
      'A recovery code was used',
      'A two-factor recovery code was used to open admin access. If this was not you, change your ' +
        'password and create new recovery codes in Settings.',
    );
  return { ok: true };
}

export async function regenerate(req: Request, code: string) {
  const { id } = actor(req);
  const recoveryCodes = await db().$transaction(async (tx) => {
    const user = await lock(tx, id);
    if (!user.totpEnabledAt) throw notEnabled();
    return (await useTotp(tx, user, code)) ? replaceRecoveryCodes(tx, id) : null;
  }, txOptions);
  await audit(id, 'RECOVERY_CODES', !!recoveryCodes);
  if (!recoveryCodes) throw invalidCode();
  return { recoveryCodes };
}

export async function disable(req: Request, code: string) {
  const { id } = actor(req);
  if (env.ADMIN_TOTP_REQUIRED) {
    await audit(id, 'DISABLE', false);
    throw new AppError(
      409,
      'MFA_REQUIRED_BY_SERVER',
      'Two-factor login is required for administrators and cannot be turned off.',
    );
  }
  const ok = await db().$transaction(async (tx) => {
    const user = await lock(tx, id);
    if (!user.totpEnabledAt) throw notEnabled();
    if (!(await useTotp(tx, user, code))) return false;
    await tx.user.update({
      where: { id },
      data: { totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null },
    });
    await tx.adminRecoveryCode.deleteMany({ where: { userId: id } });
    await clearProofs(tx, id);
    return true;
  }, txOptions);
  await audit(id, 'DISABLE', ok);
  if (!ok) throw invalidCode();
  return { ok: true };
}
