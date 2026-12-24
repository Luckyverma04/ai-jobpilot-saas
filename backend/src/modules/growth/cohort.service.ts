import {
  COHORT_MEMBER_ROUNDING,
  COHORT_MIN_GROUP_SIZE,
  COHORT_TOTAL_ROUNDING,
  type CohortMembershipView,
  type CreateCohortInput,
  type JoinCohortInput,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { db } from '../auth/session.js';

const roundDown = (n: number, step: number) => Math.floor(n / step) * step;

/** Exact totals would reveal one person's counts when compared before and after they join or leave. */
async function aggregateTotalsForCohort(cohortId: string, memberCount: number) {
  if (memberCount < COHORT_MIN_GROUP_SIZE) return null;
  const members = await db().cohortMember.findMany({
    where: { cohortId },
    select: { userId: true },
  });
  const userIds = members.map((m) => m.userId);
  if (userIds.length < COHORT_MIN_GROUP_SIZE) return null;

  const [totalResumesUploaded, totalApplicationsSubmitted, totalInterviewSessions] =
    await Promise.all([
      db().resume.count({ where: { userId: { in: userIds }, deletedAt: null } }),
      db().application.count({ where: { userId: { in: userIds } } }),
      db().interviewSession.count({ where: { userId: { in: userIds } } }),
    ]);

  return {
    totalResumesUploaded: roundDown(totalResumesUploaded, COHORT_TOTAL_ROUNDING),
    totalApplicationsSubmitted: roundDown(totalApplicationsSubmitted, COHORT_TOTAL_ROUNDING),
    totalInterviewSessions: roundDown(totalInterviewSessions, COHORT_TOTAL_ROUNDING),
  };
}

export async function getMyCohort(userId: string): Promise<CohortMembershipView | null> {
  const membership = await db().cohortMember.findUnique({
    where: { userId },
    include: {
      cohort: {
        select: { id: true, code: true, name: true, institution: true },
      },
    },
  });
  if (!membership) return null;

  const memberCount = await db().cohortMember.count({
    where: { cohortId: membership.cohortId },
  });
  const totals = await aggregateTotalsForCohort(membership.cohortId, memberCount);

  return {
    cohort: membership.cohort,
    joinedAt: membership.createdAt.toISOString(),
    consentGivenAt: membership.consentGivenAt.toISOString(),
    memberCount:
      memberCount >= COHORT_MIN_GROUP_SIZE
        ? roundDown(memberCount, COHORT_MEMBER_ROUNDING)
        : memberCount,
    privacyThreshold: COHORT_MIN_GROUP_SIZE,
    meetsThreshold: totals !== null,
    totals,
    totalsRounded: true,
  };
}

export async function joinCohort(
  userId: string,
  input: JoinCohortInput,
): Promise<CohortMembershipView | null> {
  const code = input.code.trim().toUpperCase();
  const cohort = await db().cohort.findUnique({
    where: { code },
    select: { id: true },
  });
  if (!cohort) {
    throw new AppError(404, 'COHORT_NOT_FOUND', 'Cohort code was not found.');
  }

  const now = new Date();
  await db().cohortMember.upsert({
    where: { userId },
    create: {
      cohortId: cohort.id,
      userId,
      consentGivenAt: now,
    },
    update: {
      cohortId: cohort.id,
      consentGivenAt: now,
    },
  });

  return getMyCohort(userId);
}

export async function leaveCohort(userId: string) {
  const deleted = await db().cohortMember.deleteMany({ where: { userId } });
  return { removed: deleted.count > 0 };
}

export async function createCohort(input: CreateCohortInput) {
  const existing = await db().cohort.findUnique({
    where: { code: input.code },
    select: { id: true },
  });
  if (existing) {
    throw new AppError(409, 'COHORT_EXISTS', 'A cohort with this code already exists.');
  }
  return db().cohort.create({
    data: {
      code: input.code,
      name: input.name,
      institution: input.institution,
    },
    select: {
      id: true,
      code: true,
      name: true,
      institution: true,
      createdAt: true,
    },
  });
}

export async function listAdminCohorts() {
  const cohorts = await db().cohort.findMany({
    orderBy: [{ createdAt: 'desc' }],
    include: {
      _count: { select: { members: true } },
    },
  });

  return Promise.all(
    cohorts.map(async (c) => {
      const memberCount = c._count.members;
      const totals = await aggregateTotalsForCohort(c.id, memberCount);
      return {
        id: c.id,
        code: c.code,
        name: c.name,
        institution: c.institution,
        memberCount,
        privacyThreshold: COHORT_MIN_GROUP_SIZE,
        meetsThreshold: totals !== null,
        totals,
        totalsRounded: true,
        createdAt: c.createdAt.toISOString(),
      };
    }),
  );
}
