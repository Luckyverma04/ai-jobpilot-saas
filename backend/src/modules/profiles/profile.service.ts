import { afterCommit } from '../../services/storage/cleanup.js';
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
import { clearLoginFailures } from '../auth/loginThrottle.js';
import { setPassword } from '../auth/auth.service.js';
import { cancelStripeSubscriptionNow, stripeCancelable } from '../billing/stripe.js';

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
  const { id: _id, userId: _owner, createdAt: _created, updatedAt: _updated, ...profile } =
    user.profile;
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
      const { id: _id, userId: _owner, createdAt: _created, updatedAt: _updated, ...profile } = row;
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
  await clearLoginFailures(userId);
}
export async function remove(userId: string) {
  // Stop recurring billing first: if Stripe cannot be reached nothing is deleted.
  const subscription = await db().subscription.findUnique({ where: { userId } });
  const canceled = stripeCancelable(subscription) ? subscription.providerSubscriptionId : null;
  if (canceled) await cancelStripeSubscriptionNow(canceled);
  await db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const latest = await tx.subscription.findUnique({ where: { userId } });
      // A different live Stripe subscription appeared meanwhile: abort rather than leave it billing.
      if (stripeCancelable(latest) && latest.providerSubscriptionId !== canceled)
        throw new AppError(
          409,
          'SUBSCRIPTION_CHANGED',
          'Your subscription changed. Please try deleting your account again.',
        );
      const where = { userId };
      // The user is anonymized, not physically deleted. Account cascades do not run.
      // Remove evaluations before their referenced turns, sessions and question sets.
      await tx.matchSchedule.deleteMany({where});
      await tx.cohortMember.deleteMany({ where });
      await tx.interviewReadinessSnapshot.deleteMany({ where });
      await tx.interviewEvent.deleteMany({ where });
      await tx.interviewReviewItem.deleteMany({ where });
      await tx.interviewEvaluation.deleteMany({ where });
      await tx.interviewSession.deleteMany({ where }); // cascades to turns
      await tx.interviewQuestionSet.deleteMany({ where }); // cascades to questions
      await tx.interviewProjectGuide.deleteMany({ where });
      await tx.gitHubConnection.deleteMany({ where });
      await tx.gitHubAuthState.deleteMany({ where });
      await tx.gmailConnection.deleteMany({ where });
      await tx.gmailAuthState.deleteMany({ where });
      await tx.jobEmailReference.deleteMany({ where });
      await tx.emailMessage.deleteMany({ where });
      await tx.gmailSyncRun.deleteMany({ where });
      await tx.recruitmentSource.deleteMany({ where });
      await tx.jobAlertDelivery.deleteMany({ where });
      await tx.ingestionSettings.deleteMany({ where });
      await tx.resumeAnalysis.deleteMany({ where });
      await tx.resumeDerivedVersion.deleteMany({ where });
      await tx.projectRepository.deleteMany({ where });
      await tx.projectAnalysisRun.deleteMany({ where });
      await tx.interviewProfile.deleteMany({ where }); // cascades to learning plans
      await tx.interviewPracticeAttempt.deleteMany({ where });
      await tx.interviewFailure.deleteMany({ where });
      await tx.interviewOperation.deleteMany({ where });
      await tx.interviewResourceSave.deleteMany({ where });
      await tx.knowledgeDocument.deleteMany({ where }); // cascades to chunks and dependent saves
      await tx.aiTaskCheckpoint.deleteMany({ where });
      await tx.agentPendingAction.deleteMany({ where });
      await tx.agentMessage.deleteMany({ where });
      await tx.agentConversation.deleteMany({ where });
      await tx.agentMemory.deleteMany({ where });
      await tx.agentSettings.deleteMany({ where });
      await tx.aiOperationLedger.deleteMany({ where });
      await tx.aiRequestLog.updateMany({ where, data: { userId: null } });
      await tx.aiProviderUsage.deleteMany({
        where: {
          pool: 'JOB_API',
          vendor: {
            in: ['job_api:interview_ai_batch:' + userId, 'job_api:interview_ai_eval:' + userId],
          },
        },
      });
      await tx.geminiQuotaNoticeLog.deleteMany({ where });
      await tx.workspaceActivity.deleteMany({ where });
      await tx.curatedBoard.deleteMany({ where });
      await tx.jobPreference.deleteMany({ where });
      await tx.jobFeedback.deleteMany({ where });
      await tx.hiddenCompany.deleteMany({ where });
      await tx.companyWatch.deleteMany({ where });
      await tx.jobReport.deleteMany({ where });
      await tx.discoveryProfile.deleteMany({ where });
      await tx.savedSearch.deleteMany({ where });
      await tx.notificationPreference.deleteMany({ where });
      await tx.digestDelivery.deleteMany({ where });
      await tx.outcomeTapToken.deleteMany({ where });
      await tx.matchRunLease.deleteMany({ where });
      await tx.application.deleteMany({ where });
      await tx.jobMatch.deleteMany({ where });
      await tx.savedJob.deleteMany({ where });
      await tx.automationLog.deleteMany({ where });
      await tx.automationTask.deleteMany({ where });
      await tx.job.deleteMany({ where: { importedById: userId } });
      await tx.notification.deleteMany({ where });
      // Preserve billing receipts, invoices, credit notes, and immutable admin audit history anonymized.
      await tx.refundRequest.deleteMany({ where });
      await tx.invoice.updateMany({
        where,
        data: { userId: null, customerName: null, customerEmail: null },
      });
      await tx.creditNote.updateMany({ where, data: { userId: null } });
      await tx.couponRedemption.deleteMany({ where });
      await tx.referral.deleteMany({
        where: { OR: [{ referrerUserId: userId }, { refereeUserId: userId }] },
      });
      await tx.referralCode.deleteMany({ where });
      await tx.subscription.deleteMany({ where });
      await tx.usageCredit.deleteMany({ where });
      await eraseFiles(tx, userId);
      await tx.storageDeletionTask.create({ data: { userId, dueAt: new Date() } });
      await tx.refreshToken.deleteMany({ where });
      await tx.verificationToken.deleteMany({ where });
      await tx.adminRecoveryCode.deleteMany({ where });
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
          totpSecretEnc: null,
          totpEnabledAt: null,
          totpLastStep: null,
        },
      });
    },
    { timeout: 20000 },
  );
  // Outside the transaction: these tables may not exist yet while their migrations are pending.
  await db()
    .userAiConsent.deleteMany({ where: { userId } })
    .catch(() => {});
  await db()
    .loginThrottle.deleteMany({ where: { userId } })
    .catch(() => {});
  await db()
    .userTermsAcceptance.deleteMany({ where: { userId } })
    .catch(() => {});
  await db()
    .userOnboarding.deleteMany({ where: { userId } })
    .catch(() => {});
  await db()
    .trialCreditHold.deleteMany({ where: { userId } })
    .catch(() => {});
  await db()
    .trialCreditGrant.deleteMany({ where: { userId } })
    .catch(() => {});
  await afterCommit(db(), userId);
}
