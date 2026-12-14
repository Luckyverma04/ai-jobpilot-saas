import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import type { Request } from 'express';
import type { Prisma, VerificationType } from '@prisma/client';
import type { SignupDto, LoginDto } from '@jobpilot/shared';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { deliver } from './mail.js';
import { db, hash, lock, active, issue, denied, cookie, rotate } from './session.js';

const txOptions = { timeout: 15000 };
async function makeToken(tx: Prisma.TransactionClient, userId: string, type: VerificationType) {
  const token = randomBytes(32).toString('hex');
  await tx.verificationToken.updateMany({
    where: { userId, type, usedAt: null },
    data: { usedAt: new Date() },
  });
  await tx.verificationToken.create({
    data: {
      userId,
      type,
      tokenHash: hash(token),
      expiresAt: new Date(Date.now() + (type === 'EMAIL_VERIFY' ? 86400 : 1800) * 1000),
    },
  });
  return token;
}
const mailFailure = () => logger.warn('Email delivery failed');
export async function signup(req: Request, { email, password, fullName }: SignupDto) {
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
  void deliver(email, 'verify-email', token).catch(mailFailure);
  return result;
}
export async function login(req: Request, { email, password }: LoginDto) {
  const user = await db().user.findUnique({ where: { email } });
  const valid = await bcrypt.compare(password, user?.passwordHash ?? '$2b$12$' + 'a'.repeat(53));
  if (!user || !valid || Buffer.byteLength(password) > 72) throw denied();
  if (req.cookies?.[cookie])
    await rotate(req, true).catch((e) => {
      if (!(e instanceof AppError && e.statusCode === 401)) throw e;
    });
  return db().$transaction(async (tx) => {
    const current = await lock(tx, user.id);
    if (current.passwordHash !== user.passwordHash) throw denied();
    return issue(tx, current, req);
  }, txOptions);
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
  const record = await db().verificationToken.findUnique({ where: { tokenHash: hash(token) } });
  if (!record || record.type !== type || record.usedAt || record.expiresAt <= new Date())
    throw invalid();
  const userId = record.userId;
  const passwordHash = password ? await bcrypt.hash(password, 12) : null;
  await db().$transaction(async (tx) => {
    const user = await lock(tx, userId);
    assertOwnership(user.id, record);
    const used = await tx.verificationToken.updateMany({
      where: { userId, id: record.id, type, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (!used.count) throw invalid();
    if (passwordHash) await setPassword(tx, userId, passwordHash);
    else
      await tx.user.update({
        where: { id: userId },
        data: { emailVerified: true, emailVerifiedAt: new Date() },
      });
  }, txOptions);
}
export function startRecovery(email: string) {
  void forgot(email).catch(mailFailure);
}
