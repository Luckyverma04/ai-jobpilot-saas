import {
  getConfiguredPlans,
  resolvePlanTier,
  refresh,
  upsertSubscriptionSafe,
} from '../billing/ledger.js';
import { AppError } from '../../utils/AppError.js';
import type { JobPreference, Prisma } from '@prisma/client';
import { JobPreferenceSchema, type UpdateJobPreferenceDto } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { freshSnapshot } from '../billing/snapshot.js';
import { env } from '../../config/env.js';
import { autoApplyOff, effectiveMode } from '../automation/killSwitch.js';

function stored(userId: string, row: JobPreference) {
  assertOwnership(userId, row);
  const { id: _id, userId: _owner, createdAt: _created, updatedAt: _updated, ...values } = row;
  return JobPreferenceSchema.parse(values);
}
// Reads report what the app will actually do; writes start from the stored values.
function dto(userId: string, row: JobPreference) {
  const values = stored(userId, row);
  return { ...values, submissionMode: effectiveMode(values.submissionMode) };
}

export async function initialize(tx: Prisma.TransactionClient, userId: string): Promise<JobPreference> {
  const where = { userId };
  const tomorrow = new Date();
  tomorrow.setUTCHours(24, 0, 0, 0);
  const plan = await upsertSubscriptionSafe(tx, userId);
  const credits = await tx.usageCredit.upsert({
    where,
    create: { userId, dailyResetAt: tomorrow },
    update: {},
  });
  assertOwnership(userId, plan);
  assertOwnership(userId, credits);
  const catalog = await getConfiguredPlans(tx);
  await refresh(tx, userId, plan, credits, catalog);
  const cap = resolvePlanTier(plan, catalog).maxDailyApplications;
  const existing = await tx.jobPreference.findUnique({ where });
  if (existing) {
    assertOwnership(userId, existing);
    return existing.maxApplicationsPerDay > cap
      ? tx.jobPreference.update({ where, data: { maxApplicationsPerDay: cap } })
      : existing;
  }
  // Carry over explicit profile choices once. Subsequent edits are independent.
  const profile = await tx.userProfile.findUnique({ where });
  const resume = await tx.resume.findFirst({
    where: { userId, isDefault: true, deletedAt: null },
    select: { id: true, userId: true },
  });
  if (profile) assertOwnership(userId, profile);
  if (resume) assertOwnership(userId, resume);
  return tx.jobPreference.create({
    data: {
      userId,
      maxApplicationsPerDay: cap,
      jobTitles: profile?.preferredJobTitles ?? [],
      preferredCountries: profile?.preferredCountries ?? [],
      employmentTypes: profile?.preferredEmploymentType ? [profile.preferredEmploymentType] : [],
      remotePreference: profile?.workMode ?? 'ANY',
      salaryMin: profile?.salaryMin,
      salaryMax: profile?.salaryMax,
      salaryCurrency: profile?.currency,
      defaultResumeId: resume?.id,
    },
  });
}

/**
 * One query, for list requests that only filter and rank by the saved choices. It skips the plan and
 * credit housekeeping in preferences(), so don't use it for the daily application cap.
 */
export async function readPreferences(userId: string) {
  const row = await db().jobPreference.findUnique({ where: { userId } });
  return row ? dto(userId, row) : preferences(userId);
}

export async function preferences(userId: string, patch?: UpdateJobPreferenceDto) {
  // automationState stays writable: it also gates matching and drafting, which keep running.
  if (
    !env.ENABLE_AUTO_APPLY &&
    patch?.submissionMode &&
    !['SEARCH_ONLY', 'FILL_ONLY'].includes(patch.submissionMode)
  )
    throw autoApplyOff();
  if (!patch) {
    // Reading needs the lock only when initialize() still has work to do.
    const snapshot = await freshSnapshot(userId);
    if (snapshot) return dto(userId, snapshot.pref);
  }
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const row = await initialize(tx, userId);
      if (!patch) return dto(userId, row);
      const current = stored(userId, row);
      // Validate the entire prospective range even when just one bound changes.
      const next = JobPreferenceSchema.parse({ ...current, ...patch });
      if (patch.maxApplicationsPerDay !== undefined) {
        const plan = await tx.subscription.findUniqueOrThrow({ where: { userId } });
        assertOwnership(userId, plan);
        const cap = resolvePlanTier(plan, await getConfiguredPlans(tx)).maxDailyApplications;
        if (patch.maxApplicationsPerDay > cap)
          throw new AppError(400, 'PLAN_LIMIT', 'Daily limit exceeds your plan ceiling of ' + cap);
      }
      if (next.defaultResumeId) {
        const resume = await tx.resume.findFirst({
          where: { userId, id: next.defaultResumeId, deletedAt: null },
          select: { userId: true },
        });
        assertOwnership(userId, resume);
      }
      return dto(userId, await tx.jobPreference.update({ where: { userId }, data: next }));
    },
    { timeout: 20000 },
  );
}
