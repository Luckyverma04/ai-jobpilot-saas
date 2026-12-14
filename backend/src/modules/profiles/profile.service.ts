import { discardAll } from '../automation/screenshots.js';
import { eraseFiles } from '../../services/storage/index.js';
import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import {
  UserProfileSchema,
  CompleteProfileSchema,
  type UpdateUserProfileDto,
  type ChangePasswordDto,
} from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { db, active, lock, denied } from '../auth/session.js';
import { setPassword } from '../auth/auth.service.js';

export const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
export function serialize<T extends { startDate: Date; endDate: Date | null }>(row: T) {
  return {
    ...row,
    startDate: dateOnly(row.startDate),
    endDate: row.endDate ? dateOnly(row.endDate) : null,
  };
}
export async function complete(userId: string) {
  const user = await db().user.findFirst({
    where: { id: userId, ...active },
    select: {
      email: true,
      profile: true,
      skills: { where: { userId }, orderBy: { name: 'asc' } },
      education: { where: { userId }, orderBy: { startDate: 'desc' } },
      experience: { where: { userId }, orderBy: { startDate: 'desc' } },
    },
  });
  if (!user) throw denied();
  assertOwnership(userId, user.profile);
  const { id, userId: owner, createdAt, updatedAt, ...profile } = user.profile;
  return CompleteProfileSchema.parse({
    profile: { ...profile, email: user.email },
    skills: user.skills,
    education: user.education.map(serialize),
    experience: user.experience.map(serialize),
  });
}
export async function update(userId: string, data: UpdateUserProfileDto) {
  return db().$transaction(
    async (tx) => {
      const user = await lock(tx, userId);
      const row = await tx.userProfile.findUnique({ where: { userId } });
      assertOwnership(userId, row);
      const { id, userId: owner, createdAt, updatedAt, ...profile } = row;
      const result = UserProfileSchema.parse({ ...profile, ...data, email: user.email });
      if (data.fullName)
        await tx.user.update({ where: { id: userId }, data: { fullName: data.fullName } });
      await tx.userProfile.update({ where: { userId }, data });
      return result;
    },
    { timeout: 15000 },
  );
}
export async function change(userId: string, data: ChangePasswordDto) {
  const user = await db().user.findFirst({ where: { id: userId, ...active } });
  if (
    !user ||
    Buffer.byteLength(data.currentPassword) > 72 ||
    !(await bcrypt.compare(data.currentPassword, user.passwordHash))
  )
    throw new AppError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
  const next = await bcrypt.hash(data.newPassword, 12);
  await db().$transaction(
    async (tx) => {
      if ((await lock(tx, userId)).passwordHash !== user.passwordHash) throw denied();
      await setPassword(tx, userId, next);
    },
    { timeout: 15000 },
  );
}
export async function remove(userId: string) {
  await db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const where = { userId };
      await tx.jobPreference.deleteMany({ where });
      await tx.application.deleteMany({ where });
      await tx.jobMatch.deleteMany({ where });
      await tx.savedJob.deleteMany({ where });
      await tx.automationLog.deleteMany({ where });
      await tx.automationTask.deleteMany({ where });
      await tx.notification.deleteMany({ where });
      await tx.subscription.deleteMany({ where });
      await tx.usageCredit.deleteMany({ where });
      await eraseFiles(tx, userId);
      await tx.refreshToken.deleteMany({ where });
      await tx.verificationToken.deleteMany({ where });
      await tx.userSkill.deleteMany({ where });
      await tx.education.deleteMany({ where });
      await tx.experience.deleteMany({ where });
      await tx.userProfile.deleteMany({ where });
      await tx.user.update({
        where: { id: userId },
        data: {
          deletedAt: new Date(),
          email: randomUUID() + '@deleted.invalid',
          passwordHash: '!',
          fullName: null,
          emailVerified: false,
          emailVerifiedAt: null,
          accountStatus: 'SUSPENDED',
        },
      });
    },
    { timeout: 20000 },
  );
  await discardAll(userId);
}
