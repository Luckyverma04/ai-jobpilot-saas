import { env } from '../../config/env.js';
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import type { Request } from 'express';
import type { Prisma, VerificationType } from '@prisma/client';
import type { SignupDto, LoginDto } from '@jobpilot/shared';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { isDisposableEmail } from '../../utils/disposableEmail.js';
import { deliver } from './mail.js';
import { clearLoginFailures, isLoginLocked, recordLoginFailure } from './loginThrottle.js';
import { recordTerms } from '../profiles/terms.js';
import { setAiConsent } from '../ai/privacy.js';
import { grantTrialCreditsIfEligible } from '../billing/ledger.js';
import { db, hash, lock, active, issue, denied, cookie, rotate } from './session.js';

const txOptions = { timeout: 15000 };
const NO_USER = '00000000-0000-0000-0000-000000000000';
async function makeToken(tx: Prisma.TransactionClient, userId: string, type: VerificationType) {
  const token = randomBytes(32).toString('hex');
  await tx.verificationToken.updateMany({
    where: { userId, type, usedAt: null },
    data: { usedAt: new Date() },
  });
  await tx.verificationToken.create({
    select: { id: true },
    data: {
      userId,
      type,
      tokenHash: type === 'EMAIL_VERIFY' ? challenge(hash(token), 0) : hash(token),
      expiresAt: new Date(Date.now() + (type === 'EMAIL_VERIFY' ? 86400 : 1800) * 1000),
    },
  });
  return token;
}
const mailFailure = () => logger.warn('Email delivery failed');
export async function signup(req: Request, input: SignupDto) {
  const { email, password, fullName, termsVersion, aiConsent } = input;
  if (isDisposableEmail(email))
    throw new AppError(400, 'EMAIL_NOT_ALLOWED', 'Please use a permanent email address.');
  const passwordHash = await bcrypt.hash(password, 12);
  const { token, result } = await db().$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email, fullName, passwordHash, profile: { create: { fullName } } },
    });
    return {
      token: await makeToken(tx, user.id, 'EMAIL_VERIFY'),
      result: await issue(tx, user, req),
    };
  }, txOptions);
  // After the commit: a pending migration must not undo the account. A missed terms record is
  // asked for again in the app, and a missed AI consent leaves AI off.
  await recordTerms(result.session.user.id, termsVersion).catch(() =>
    logger.warn('Terms acceptance was not recorded at signup'),
  );
  if (aiConsent)
    await setAiConsent(result.session.user.id, true).catch(() =>
      logger.warn('AI consent was not recorded at signup'),
    );
  await sendVerification(result.session.user.id, email, token);
  return result;
}
export async function login(req: Request, { email, password }: LoginDto) {
  const user = await db().user.findUnique({ where: { email } });
  const valid = await bcrypt.compare(password, user?.passwordHash ?? '$2b$12$' + 'a'.repeat(53));
  // Also read for unknown addresses, so that both kinds of attempt do the same work.
  const locked = await isLoginLocked(user?.id ?? NO_USER);
  // A locked account answers exactly like a wrong password, even when the password is right.
  if (!user || locked) throw denied();
  if (!valid || Buffer.byteLength(password) > 72) {
    await recordLoginFailure(user.id);
    throw denied();
  }
  if (req.cookies?.[cookie])
    await rotate(req, true).catch((e) => {
      if (!(e instanceof AppError && e.statusCode === 401)) throw e;
    });
  const result = await db().$transaction(async (tx) => {
    const current = await lock(tx, user.id);
    if (current.passwordHash !== user.passwordHash) throw denied();
    return issue(tx, current, req);
  }, txOptions);
  await clearLoginFailures(user.id);
  // Only successful password login may request a replacement. Refresh never sends mail.
  if (!result.session.user.emailVerified) {
    try {
      await resendVerification(user.id, true);
    } catch (error) {
      // Keep the pending session so the user can retry from the verification screen.
      if (!(error instanceof AppError && [409, 429, 503].includes(error.statusCode))) throw error;
    }
  }
  return result;
}
export async function forgot(email: string) {
  const user = await db().user.findFirst({ where: { email, ...active } });
  if (!user) return;
  const token = await db().$transaction(async (tx) => {
    await lock(tx, user.id);
    return makeToken(tx, user.id, 'PASSWORD_RESET');
  }, txOptions);
  await deliver(email, 'reset-password', token);
}
export async function setPassword(
  tx: Prisma.TransactionClient,
  userId: string,
  passwordHash: string,
) {
  await tx.user.update({ where: { id: userId }, data: { passwordHash } });
  await tx.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await tx.verificationToken.updateMany({
    where: { userId, type: 'PASSWORD_RESET', usedAt: null },
    data: { usedAt: new Date() },
  });
}
export async function consume(token: string, password?: string) {
  const type = password ? 'PASSWORD_RESET' : 'EMAIL_VERIFY';
  const invalid = () => new AppError(400, 'INVALID_LINK', 'This link is invalid or expired');
  const digest = hash(token);
  const record = await db().verificationToken.findFirst({
    where: {
      type,
      tokenHash: {
        in: password
          ? [digest]
          : [digest, ...Array.from({ length: maxAttempts + 1 }, (_, n) => challenge(digest, n))],
      },
    },
  });
  if (!record || record.type !== type || record.usedAt || record.expiresAt <= new Date())
    throw invalid();
  const userId = record.userId;
  const passwordHash = password ? await bcrypt.hash(password, 12) : null;
  let newlyVerified = false;
  await db().$transaction(async (tx) => {
    const user = await lock(tx, userId);
    assertOwnership(user.id, record);
    const used = await tx.verificationToken.updateMany({
      where: { userId, id: record.id, type, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (!used.count) throw invalid();
    if (passwordHash) await setPassword(tx, userId, passwordHash);
    else {
      newlyVerified = !user.emailVerified;
      await tx.user.update({
        where: { id: userId },
        data: { emailVerified: true, emailVerifiedAt: new Date() },
      });
    }
  }, txOptions);
  // After the commit: a pending migration must not undo the new password or verification.
  if (passwordHash) await clearLoginFailures(userId);
  else if (newlyVerified) {
    await grantTrialCreditsIfEligible(userId).catch((err) =>
      logger.warn({ err, userId }, 'Welcome trial credits were not granted on link verification'),
    );
  }
}
export function startRecovery(email: string) {
  return forgot(email).catch(mailFailure);
}

// Keep legacy links valid. The versioned digest stores a bounded failure count,
// never the code. Both paths consume the same row under the user lock.
const maxAttempts = 5,
  lifetime = 600000,
  resendDelay = 60000;
function challenge(digest: string, attempts: number) {
  return 'otp1:' + attempts + ':' + digest;
}
function verificationCode(id: string, digest: string) {
  const bytes = createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update('jobpilot:email:' + id + ':' + digest)
    .digest();
  return String(bytes.readUInt32BE(0) % 1000000).padStart(6, '0');
}
async function sendVerification(id: string, email: string, token: string, resend = false) {
  try {
    await deliver(email, 'verify-email', token, verificationCode(id, hash(token)), resend);
  } catch {
    mailFailure();
    await db().verificationToken.updateMany({
      where: { userId: id, tokenHash: challenge(hash(token), 0), usedAt: null },
      data: { usedAt: new Date(), delivery: 'FAILED' },
    });
    return false;
  }
  await db()
    .verificationToken.updateMany({
      where: { userId: id, tokenHash: challenge(hash(token), 0), usedAt: null },
      data: { delivery: 'ACCEPTED' },
    })
    .catch(() => mailFailure());
  return true;
}
const latest = (tx: Prisma.TransactionClient, id: string) =>
  tx.verificationToken.findFirst({
    where: { userId: id, type: 'EMAIL_VERIFY' },
    orderBy: { createdAt: 'desc' },
  });
function hasActiveCode(row: Awaited<ReturnType<typeof latest>>) {
  return (
    !!row &&
    !row.usedAt &&
    row.expiresAt.getTime() > Date.now() &&
    row.tokenHash.startsWith('otp1:') &&
    row.createdAt.getTime() + lifetime > Date.now() &&
    !row.tokenHash.startsWith('otp1:' + maxAttempts + ':')
  );
}
export async function verificationStatus(id: string) {
  const row = await latest(db(), id);
  return {
    available: hasActiveCode(row),
    delivery: row?.delivery ?? 'UNKNOWN',
    retryAfter: Math.max(
      0,
      Math.ceil(((row?.createdAt.getTime() ?? 0) + resendDelay - Date.now()) / 1000),
    ),
  };
}
export async function resendVerification(id: string, onlyIfMissing = false) {
  const pending = await db().$transaction(async (tx) => {
    const user = await lock(tx, id);
    if (user.emailVerified)
      throw new AppError(409, 'ALREADY_VERIFIED', 'Email already verified. Check your status.');
    const last = await latest(tx, id);
    if (onlyIfMissing && hasActiveCode(last)) return null;
    if (last && last.createdAt.getTime() + resendDelay > Date.now())
      throw new AppError(429, 'WAIT', 'Please wait a minute before requesting another code.');
    if (
      (await tx.verificationToken.count({
        where: {
          userId: id,
          type: 'EMAIL_VERIFY',
          createdAt: { gt: new Date(Date.now() - 3600000) },
        },
      })) >= 6
    )
      throw new AppError(429, 'WAIT', 'Too many requests. Please try again in an hour.');
    return { email: user.email, token: await makeToken(tx, id, 'EMAIL_VERIFY') };
  }, txOptions);
  if (!pending) return { ok: true };
  if (!(await sendVerification(id, pending.email, pending.token, !onlyIfMissing)))
    throw new AppError(
      503,
      'MAIL_UNAVAILABLE',
      'Email could not be sent. Please try again in a minute.',
    );
  return { ok: true };
}
export async function verifyCode(id: string, code: string) {
  const ok = await db().$transaction(async (tx) => {
    const user = await lock(tx, id);
    const row = await latest(tx, id);
    if (
      user.emailVerified ||
      !row ||
      row.usedAt ||
      row.expiresAt <= new Date() ||
      row.createdAt.getTime() + lifetime <= Date.now()
    )
      return false;
    const [version, count, digest] = row.tokenHash.split(':');
    if (version !== 'otp1' || !digest || !(Number(count) < maxAttempts)) return false;
    if (!timingSafeEqual(Buffer.from(code), Buffer.from(verificationCode(id, digest)))) {
      await tx.verificationToken.update({
        where: { id: row.id },
        data: { tokenHash: challenge(digest, Number(count) + 1) },
      });
      return false;
    }
    const now = new Date();
    await tx.verificationToken.update({ where: { id: row.id }, data: { usedAt: now } });
    await tx.user.update({ where: { id }, data: { emailVerified: true, emailVerifiedAt: now } });
    return true;
  }, txOptions);
  if (!ok)
    throw new AppError(
      400,
      'INVALID_CODE',
      'Incorrect or expired code. Use the latest email link or request a fresh code after five attempts.',
    );
  await grantTrialCreditsIfEligible(id).catch((err) =>
    logger.warn({ err, userId: id }, 'Welcome trial credits were not granted on code verification'),
  );
}
