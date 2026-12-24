import { randomUUID } from 'node:crypto';
import {
  getConfiguredPlans,
  resolvePlanTier,
  refresh,
  upsertSubscriptionSafe,
} from '../billing/ledger.js';
import { isMissingSchema } from '../billing/trialCredits.js';
import { AppError } from '../../utils/AppError.js';
import type { JobPreference, Prisma } from '@prisma/client';
import { JobPreferenceSchema, type UpdateJobPreferenceDto } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { freshSnapshot } from '../billing/snapshot.js';
import { env } from '../../config/env.js';
import { autoApplyOff, effectiveMode } from '../automation/killSwitch.js';

const legacyPreferenceSelect = {
  id: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
  jobTitles: true,
  locations: true,
  preferredCountries: true,
  remotePreference: true,
  employmentTypes: true,
  experienceLevels: true,
  minMatchScore: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  includedCompanies: true,
  excludedCompanies: true,
  includedKeywords: true,
  excludedKeywords: true,
  maxApplicationsPerDay: true,
  searchSchedule: true,
  defaultResumeId: true,
  submissionMode: true,
  automationState: true,
} satisfies Prisma.JobPreferenceSelect;

type LegacyJobPreferenceRow = Prisma.JobPreferenceGetPayload<{
  select: typeof legacyPreferenceSelect;
}>;

function withIndiaDefaults(row: LegacyJobPreferenceRow): JobPreference {
  return {
    ...row,
    minCtcLpa: null,
    noticePeriodDays: null,
    fresherOnly: false,
  };
}

async function withPrefSchemaFallback<T>(
  tx: Prisma.TransactionClient,
  name: string,
  full: () => Promise<T>,
  legacy: () => Promise<T>,
): Promise<T> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${name}`);
  try {
    const result = await full();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
    return legacy();
  }
}

function stored(userId: string, row: JobPreference) {
  assertOwnership(userId, row);
  const { id, userId: owner, createdAt, updatedAt, ...values } = row;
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
  const existing = await withPrefSchemaFallback(
    tx,
    'pref_init_find',
    () => tx.jobPreference.findUnique({ where }),
    async () => {
      const row = await tx.jobPreference.findUnique({ where, select: legacyPreferenceSelect });
      return row ? withIndiaDefaults(row) : null;
    },
  );
  if (existing) {
    assertOwnership(userId, existing);
    if (existing.maxApplicationsPerDay <= cap) return existing;
    return withPrefSchemaFallback(
      tx,
      'pref_init_cap',
      () => tx.jobPreference.update({ where, data: { maxApplicationsPerDay: cap } }),
      async () =>
        withIndiaDefaults(
          await tx.jobPreference.update({
            where,
            data: { maxApplicationsPerDay: cap },
            select: legacyPreferenceSelect,
          }),
        ),
    );
  }
  // Carry over explicit profile choices once. Subsequent edits are independent.
  const profile = await tx.userProfile.findUnique({ where });
  const resume = await tx.resume.findFirst({
    where: { userId, isDefault: true, deletedAt: null },
    select: { id: true, userId: true },
  });
  if (profile) assertOwnership(userId, profile);
  if (resume) assertOwnership(userId, resume);
  const createData = {
    userId,
    maxApplicationsPerDay: cap,
    jobTitles: profile?.preferredJobTitles ?? [],
    preferredCountries: profile?.preferredCountries ?? [],
    employmentTypes: profile?.preferredEmploymentType ? [profile.preferredEmploymentType] : [],
    remotePreference: profile?.workMode ?? ('ANY' as const),
    salaryMin: profile?.salaryMin,
    salaryMax: profile?.salaryMax,
    salaryCurrency: profile?.currency,
    defaultResumeId: resume?.id,
  };
  return withPrefSchemaFallback(
    tx,
    'pref_init_create',
    () => tx.jobPreference.create({ data: createData }),
    async () => {
      const now = new Date();
      await tx.$executeRaw`
        INSERT INTO "JobPreference" (
          "id", "userId", "createdAt", "updatedAt", "maxApplicationsPerDay",
          "jobTitles", "preferredCountries", "employmentTypes", "remotePreference",
          "salaryMin", "salaryMax", "salaryCurrency", "defaultResumeId"
        ) VALUES (
          ${randomUUID()}::uuid,
          ${userId}::uuid,
          ${now},
          ${now},
          ${cap},
          ${createData.jobTitles}::text[],
          ${createData.preferredCountries}::text[],
          ${createData.employmentTypes}::"EmploymentType"[],
          ${createData.remotePreference}::"RemotePreference",
          ${createData.salaryMin ?? null},
          ${createData.salaryMax ?? null},
          ${createData.salaryCurrency ?? null},
          ${createData.defaultResumeId ? `${createData.defaultResumeId}` : null}::uuid
        )
      `;
      return withIndiaDefaults(
        await tx.jobPreference.findUniqueOrThrow({ where, select: legacyPreferenceSelect }),
      );
    },
  );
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
      const updated = await withPrefSchemaFallback(
        tx,
        'pref_update',
        () => tx.jobPreference.update({ where: { userId }, data: next }),
        async () => {
          if (
            patch.minCtcLpa !== undefined ||
            patch.noticePeriodDays !== undefined ||
            patch.fresherOnly !== undefined
          ) {
            throw new AppError(
              503,
              'MIGRATION_PENDING',
              'Database update pending for India preference fields.',
            );
          }
          const {
            minCtcLpa: _a,
            noticePeriodDays: _b,
            fresherOnly: _c,
            ...legacyData
          } = next;
          return withIndiaDefaults(
            await tx.jobPreference.update({
              where: { userId },
              data: legacyData,
              select: legacyPreferenceSelect,
            }),
          );
        },
      );
      return dto(userId, updated);
    },
    { timeout: 20000 },
  );
}
