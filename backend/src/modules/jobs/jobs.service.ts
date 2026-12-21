import type { Prisma } from '@prisma/client';
import { experienceInfo } from './priority.js';
import type { JobSearchQuery } from '@jobpilot/shared';
import { DiscoveryPlatform } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { assertSavedJobQuota } from '../billing/entitlements.js';
import { db, lock } from '../auth/session.js';
import { preferences } from '../job-preferences/preferences.service.js';
import { slug } from '../job-sources/connectors.js';
import { rankedPage } from './search.js';
import { parseRoleQuery } from './relevance.js';

type Filter = Prisma.JobWhereInput;
export const catalog = (userId: string): Filter => ({
  AND: [
    {
      OR: [
        { importedById: null, sourcePlatform: { in: DiscoveryPlatform.options } },
        { importedById: userId, sourcePlatform: 'MANUAL_IMPORT' },
      ],
    },
  ],
});
export const contains = (term: string) => ({
  contains: term.replace(/[\\%_]/g, (c) => '\\' + c),
  mode: 'insensitive' as const,
});
export const company = (term: string): Filter => ({
  OR: [{ company: { name: contains(term) } }, { importedCompany: contains(term) }],
});
export const location = (term: string): Filter => ({ location: contains(term) });
const title = (term: string): Filter => ({ title: contains(term) });
export const keyword = (term: string): Filter => ({
  OR: [
    title(term),
    { description: contains(term) },
    { skills: { has: term } },
    { requirements: { has: term } },
  ],
});
export const remote: Filter = {
  AND: [
    location('remote'),
    { NOT: location('hybrid') },
    { NOT: location('onsite') },
    { NOT: location('on-site') },
    { NOT: location('not remote') },
    { NOT: location('non-remote') },
  ],
};
export const include = (userId: string) => ({
  company: { select: { name: true, website: true } },
  saves: { where: { userId }, select: { userId: true } },
  feedback: { where: { userId }, select: { userId: true, kind: true } },
});
export function present(
  userId: string,
  row: Prisma.JobGetPayload<{ include: ReturnType<typeof include> }>,
) {
  const {
    company,
    saves,
    feedback,
    sourceId,
    companyId,
    fingerprint,
    importedById,
    importedCompany,
    createdAt,
    updatedAt,
    expiresAt,
    searchRank,
    searchTags,
    searchIndia,
    searchBand,
    ...item
  } = row;
  if (importedById) assertOwnership(userId, { userId: importedById });
  for (const save of saves) assertOwnership(userId, save);
  for (const item of feedback) assertOwnership(userId, item);
  return {
    ...item,
    experienceLabel: experienceInfo(item)?.label,
    postedAt: item.postedAt?.toISOString() ?? null,
    companyName: importedCompany ?? company?.name ?? null,
    companySlug: company ? slug(company.name) : null,
    companyWebsite: company?.website ?? null,
    isSaved: saves.length > 0,
    applicationDeadline: item.applicationDeadline?.toISOString() ?? null,
    deadlineSource: item.deadlineSource as 'SOURCE' | 'PARSED' | null,
    ...(feedback[0] ? { feedback: feedback[0].kind } : {}),
  };
}
export async function search(userId: string, query: JobSearchQuery, options: { since?: Date; until?: Date } = {}) {
  const { page, limit, q } = query;
  const pref = await preferences(userId);
  const roles = q && parseRoleQuery(q).isTech ? [q] : pref.jobTitles;
  const { ids, total } = await rankedPage(userId, roles, {
    kind: 'jobs',
    query,
    preferences: query.useMyPreferences ? pref : undefined,
    since: options.since,
    until: options.until,
  });
  const rows = await db().job.findMany({
    where: {
      ...catalog(userId),
      id: { in: ids },
      ...(!query.includeExpired ? { isExpired: false } : {}),
    },
    include: include(userId),
  });
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return { total, page, limit, items: rows.map((row) => present(userId, row)) };
}
const missing = () => new AppError(404, 'JOB_NOT_FOUND', 'Job not found');
export async function detail(userId: string, id: string) {
  const row = await db().job.findFirst({
    where: { id, ...catalog(userId) },
    include: include(userId),
  });
  if (!row) throw missing();
  return present(userId, row);
}
export async function bookmark(userId: string, jobId: string, save: boolean) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      if (
        !(await tx.job.findFirst({
          where: { id: jobId, ...catalog(userId) },
          select: { id: true },
        }))
      )
        throw missing();
      const key = { userId, jobId };
      const where = { userId_jobId: key };
      if (save) {
        await assertSavedJobQuota(tx, userId, jobId);
        assertOwnership(userId, await tx.savedJob.upsert({ where, create: key, update: {} }));
      } else {
        const current = await tx.savedJob.findUnique({ where });
        if (current) {
          assertOwnership(userId, current);
          await tx.savedJob.deleteMany({ where: key });
        }
      }
      return { isSaved: save };
    },
    { timeout: 15000 },
  );
}
