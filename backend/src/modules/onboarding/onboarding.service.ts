import {
  OnboardingSchema,
  OnboardingStepKeys,
  type OnboardingDto,
  type OnboardingWizardDto,
} from '@jobpilot/shared';
import { logger } from '../../config/logger.js';
import { db } from '../auth/session.js';
import { isMissingSchema } from '../billing/trialCredits.js';

async function readWizardRowSafe(userId: string) {
  try {
    return await db().userOnboarding.findUnique({ where: { userId } });
  } catch (error) {
    if (isMissingSchema(error)) {
      logger.warn({ userId }, 'UserOnboarding table unavailable; falling back to default wizard state');
      return null;
    }
    throw error;
  }
}

function buildWizardState(
  row: { step: number; completedAt: Date | null; skippedAt: Date | null; updatedAt: Date } | null,
  done: Record<(typeof OnboardingStepKeys)[number], boolean>,
): OnboardingWizardDto {
  const clampedStep = row ? Math.max(1, Math.min(3, row.step)) : 1;
  const completedAt = row?.completedAt ? row.completedAt.toISOString() : null;
  const skippedAt = row?.skippedAt ? row.skippedAt.toISOString() : null;
  const updatedAt = row?.updatedAt ? row.updatedAt.toISOString() : null;
  const hasCoreSetup = done.resume && done.preferences;
  // Existing users who already uploaded a CV and saved preferences are never forced into the wizard.
  // Users who started the wizard (row exists) and haven't finished/skipped resume until done or first match runs.
  const needsOnboarding =
    !completedAt &&
    !skippedAt &&
    (row ? !(hasCoreSetup && done.firstMatch) : !hasCoreSetup);
  return {
    step: clampedStep,
    completedAt,
    skippedAt,
    updatedAt,
    needsOnboarding,
  };
}

/** Derived checklist + persisted 3-step wizard state, schema-lag safe when table is unmigrated. */
export async function onboarding(userId: string): Promise<OnboardingDto> {
  const client = db();
  const [profile, resume, preference, match, search, wizardRow] = await Promise.all([
    client.userProfile.findUnique({
      where: { userId },
      select: {
        location: true,
        summary: true,
        phone: true,
        yearsOfExperience: true,
        preferredJobTitles: true,
      },
    }),
    client.resume.findFirst({ where: { userId, deletedAt: null }, select: { id: true } }),
    client.jobPreference.findUnique({ where: { userId }, select: { jobTitles: true } }),
    client.jobMatch.findFirst({ where: { userId }, select: { id: true } }),
    client.savedSearch.findFirst({ where: { userId }, select: { id: true } }),
    readWizardRowSafe(userId),
  ]);
  const done: Record<(typeof OnboardingStepKeys)[number], boolean> = {
    profile:
      !!profile &&
      !!(
        profile.location ||
        profile.summary ||
        profile.phone ||
        profile.yearsOfExperience != null ||
        profile.preferredJobTitles.length
      ),
    resume: !!resume,
    preferences: !!preference && preference.jobTitles.length > 0,
    firstMatch: !!match,
    savedSearch: !!search,
  };
  const steps = OnboardingStepKeys.map((key) => ({ key, done: done[key] }));
  return OnboardingSchema.parse({
    steps,
    completed: steps.filter((s) => s.done).length,
    total: steps.length,
    wizard: buildWizardState(wizardRow, done),
  });
}

export async function saveOnboardingStep(userId: string, step: number): Promise<OnboardingDto> {
  const clamped = Math.max(1, Math.min(3, Math.trunc(step)));
  try {
    await db().userOnboarding.upsert({
      where: { userId },
      create: { userId, step: clamped },
      update: { step: clamped },
    });
  } catch (error) {
    if (isMissingSchema(error)) {
      logger.warn({ userId, step: clamped }, 'UserOnboarding table unavailable; skipping step save');
    } else {
      throw error;
    }
  }
  return onboarding(userId);
}

export async function completeOnboarding(userId: string): Promise<OnboardingDto> {
  const now = new Date();
  try {
    await db().userOnboarding.upsert({
      where: { userId },
      create: { userId, step: 3, completedAt: now, skippedAt: null },
      update: { step: 3, completedAt: now, skippedAt: null },
    });
  } catch (error) {
    if (isMissingSchema(error)) {
      logger.warn({ userId }, 'UserOnboarding table unavailable; skipping completion persist');
    } else {
      throw error;
    }
  }
  return onboarding(userId);
}

export async function skipOnboarding(userId: string): Promise<OnboardingDto> {
  const now = new Date();
  try {
    await db().userOnboarding.upsert({
      where: { userId },
      create: { userId, step: 1, skippedAt: now },
      update: { skippedAt: now },
    });
  } catch (error) {
    if (isMissingSchema(error)) {
      logger.warn({ userId }, 'UserOnboarding table unavailable; skipping skip persist');
    } else {
      throw error;
    }
  }
  return onboarding(userId);
}
