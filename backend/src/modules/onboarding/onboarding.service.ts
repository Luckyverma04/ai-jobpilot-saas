import { OnboardingStepKeys, type OnboardingDto } from '@jobpilot/shared';
import { db } from '../auth/session.js';

/** Derived from existing data with cheap existence checks; nothing is stored. */
export async function onboarding(userId: string): Promise<OnboardingDto> {
  const client = db();
  const [profile, resume, preference, match, search] = await Promise.all([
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
  return { steps, completed: steps.filter((s) => s.done).length, total: steps.length };
}
