import type { Prisma } from '@prisma/client';
import { ranking, experienceInfo, indiaBased, fitsRole } from './priority.js';
import type { JobSearchQuery, JobPreferenceDto } from '@jobpilot/shared';
import { DiscoveryPlatform } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { assertSavedJobQuota } from '../billing/entitlements.js';
import { db, lock } from '../auth/session.js';
import { preferences } from '../job-preferences/preferences.service.js';
import { slug } from '../job-sources/connectors.js';
import { locationAliases, parseRoleQuery } from './relevance.js';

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
export async function matchingLocationIds(userId: string, terms: string[]): Promise<string[]> {
  const clean = [
    ...new Set(
      terms
        .flatMap((t) => locationAliases(t))
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
  if (!clean.length) return [];
  const patterns = clean.map(
    (t) => '(^|[^[:alnum:]])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^[:alnum:]])',
  );
  const rows = await db().$queryRaw<{ id: string }[]>`
    SELECT id FROM "Job"
    WHERE ("importedById" IS NULL OR "importedById" = ${userId}::uuid) AND "location" IS NOT NULL AND "location" ~* ANY(${patterns}::text[])
  `;
  return rows.map((r) => r.id);
}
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
export async function filters(userId: string, p: JobPreferenceDto) {
  const result: Filter[] = [];
  function group(terms: string[], fn: (term: string) => Filter, exclude = false) {
    if (!terms.length) return;
    const filter = { OR: terms.map(fn) };
    result.push(exclude ? { NOT: filter } : filter);
  }
  group(p.jobTitles, title);
  if (p.locations.length)
    result.push({ id: { in: await matchingLocationIds(userId, p.locations) } });
  if (p.preferredCountries.length)
    result.push({ id: { in: await matchingLocationIds(userId, p.preferredCountries) } });
  group(p.includedCompanies, company);
  group(p.excludedCompanies, company, true);
  group(p.includedKeywords, keyword);
  group(p.excludedKeywords, keyword, true);
  if (p.remotePreference === 'REMOTE') result.push(remote);
  if (p.remotePreference === 'HYBRID') result.push(location('hybrid'));
  if (p.remotePreference === 'ONSITE')
    result.push({ OR: [location('onsite'), location('on-site'), location('on site')] });
  if (p.employmentTypes.length) result.push({ employmentType: { in: p.employmentTypes } });
  if (p.experienceLevels.length) result.push({ experienceLevel: { in: p.experienceLevels } });
  if (p.salaryCurrency) result.push({ salaryCurrency: p.salaryCurrency });
  if (p.salaryMin != null)
    result.push({
      OR: [
        { salaryMax: { gte: p.salaryMin } },
        { salaryMax: null, salaryMin: { gte: p.salaryMin } },
      ],
    });
  if (p.salaryMax != null)
    result.push({
      OR: [
        { salaryMin: { lte: p.salaryMax } },
        { salaryMin: null, salaryMax: { lte: p.salaryMax } },
      ],
    });
  return result;
}
export const include = (userId: string) => ({
  company: { select: { name: true, website: true } },
  saves: { where: { userId }, select: { userId: true } },
});
export function present(
  userId: string,
  row: Prisma.JobGetPayload<{ include: ReturnType<typeof include> }>,
) {
  const {
    company,
    saves,
    sourceId,
    companyId,
    fingerprint,
    importedById,
    importedCompany,
    createdAt,
    updatedAt,
    expiresAt,
    ...item
  } = row;
  if (importedById) assertOwnership(userId, { userId: importedById });
  for (const save of saves) assertOwnership(userId, save);
  return {
    ...item,
    experienceLabel: experienceInfo(item)?.label,
    postedAt: item.postedAt?.toISOString() ?? null,
    companyName: importedCompany ?? company?.name ?? null,
    companySlug: company ? slug(company.name) : null,
    companyWebsite: company?.website ?? null,
    isSaved: saves.length > 0,
  };
}
type QuickFilters = {
  includeAllRanks?: boolean;
  role?: string;
  experienceBand?: string;
  indiaOnly?: boolean;
  savedOnly?: boolean;
};
export const priorityFields = { id: true, title: true, location: true } as const;
export async function rankJobs<T extends { title: string; location: string | null; id: string }>(
  userId: string,
  rows: T[],
  roles: string[],
  query: QuickFilters,
  prioritize: boolean,
) {
  const rank = ranking(query.role ? [query.role] : roles);
  const ids = rows
    .map((row) => ({ row, priority: rank(row) }))
    .filter(
      ({ row, priority }) =>
        (query.includeAllRanks || query.savedOnly || priority >= 0) &&
        (!query.indiaOnly || indiaBased(row.location)) &&
        (!query.role || fitsRole(row.title, query.role)),
    )
    .sort((a, b) => (prioritize ? b.priority - a.priority : 0))
    .map((e) => e.row.id);
  if (!query.experienceBand) return ids;
  // Bound description memory even when a catalog contains large postings.
  const accepted = new Set<string>();
  for (let start = 0; start < ids.length; start += 100) {
    const batch = await db().job.findMany({
      where: { ...catalog(userId), id: { in: ids.slice(start, start + 100) } },
      select: {
        id: true,
        title: true,
        experienceLevel: true,
        requirements: true,
        description: true,
      },
    });
    for (const job of batch)
      if (experienceInfo(job)?.band === query.experienceBand) accepted.add(job.id);
  }
  return ids.filter((id) => accepted.has(id));
}
export async function candidateIds(userId: string, where: Filter, roles: string[]) {
  const rows = await db().job.findMany({
    where,
    select: priorityFields,
    orderBy: [{ postedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }],
  });
  return (await rankJobs(userId, rows, roles, {}, true)).slice(0, 500);
}
export async function search(userId: string, query: JobSearchQuery) {
  const { page, limit, q, sort } = query;
  const AND: Filter[] = [catalog(userId)];
  if (!query.includeExpired) AND.push({ isExpired: false });
  if (query.savedOnly) AND.push({ saves: { some: { userId } } });
  if (query.remoteOnly) AND.push(remote);
  if (query.location) AND.push({ id: { in: await matchingLocationIds(userId, [query.location]) } });
  if (query.employmentType) AND.push({ employmentType: query.employmentType });
  if (query.experienceLevel) AND.push({ experienceLevel: query.experienceLevel });
  if (query.sourcePlatform) AND.push({ sourcePlatform: query.sourcePlatform });
  if (q) {
    const plan = parseRoleQuery(q);
    const locIds = await matchingLocationIds(userId, [q]);
    AND.push({
      OR: [
        keyword(q),
        company(q),
        ...(locIds.length ? [{ id: { in: locIds } }] : []),
        ...plan.titleTerms.map((t) => title(t)),
        ...plan.compounds.map((c) => keyword(c)),
        ...plan.specificTokens.map((t) => keyword(t)),
      ],
    });
    if (plan.isTech) {
      AND.push({
        NOT: {
          AND: [
            {
              NOT: {
                OR: [
                  title('engineer'),
                  title('developer'),
                  title('architect'),
                  title('scientist'),
                  title('sde'),
                  title('swe'),
                ],
              },
            },
            {
              OR: [
                title('sales'),
                title('marketing'),
                title('social media'),
                title('communications'),
                title('sap '),
                title('maintenance'),
                title('technicien'),
                title('mitarbeiter'),
                title('werkstudent'),
                title('m&a'),
                title('accountant'),
                title('recruiter'),
                title('human resources'),
              ],
            },
          ],
        },
      });
    }
  }
  if (query.useMyPreferences) AND.push(...(await filters(userId, await preferences(userId))));
  const orderBy: Prisma.JobOrderByWithRelationInput[] = [];
  if (sort === 'TITLE_ASC') orderBy.push({ title: 'asc' });
  if (sort === 'SALARY_HIGH')
    orderBy.push(
      { salaryMax: { sort: 'desc', nulls: 'last' } },
      { salaryMin: { sort: 'desc', nulls: 'last' } },
    );
  orderBy.push({ postedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' });
  const where = { AND };
  const client = db();
  const roles = query.role
    ? [query.role]
    : q && parseRoleQuery(q).isTech
      ? [q]
      : (await preferences(userId)).jobTitles;
  const pool = await client.job.findMany({ where, orderBy, select: priorityFields });
  const ids = await rankJobs(userId, pool, roles, query, sort === 'RELEVANCE');
  const slice = ids.slice((page - 1) * limit, page * limit);
  const rows = await client.job.findMany({
    where: { ...where, id: { in: slice } },
    include: include(userId),
  });
  rows.sort((a, b) => slice.indexOf(a.id) - slice.indexOf(b.id));
  return { total: ids.length, page, limit, items: rows.map((row) => present(userId, row)) };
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
