import type { Prisma } from '@prisma/client';
import { experienceInfo, indiaBased } from './priority.js';
import { freshness, salaryNormalized } from './quality.js';
import { bonusFor, loadWeights, recordSignal, whyRecommended, type Weights } from './discoveryProfile.js';
import type { JobSearchQuery } from '@jobpilot/shared';
import { DiscoveryPlatform } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { assertSavedJobQuota } from '../billing/entitlements.js';
import { db, lock, withReadFallback } from '../auth/session.js';
import { readPreferences } from '../job-preferences/preferences.service.js';
import { normalizeKey, slug } from '../job-sources/connectors.js';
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
/** Per-request data shared by every row of a page, so presenting a job never costs a query. */
export type PresentContext = {
  weights?: Weights;
  indiaProfile?: boolean;
  alsoListedOn?: { sourcePlatform: string; jobUrl: string }[];
  now?: Date;
};
export async function presentContext(userId: string): Promise<PresentContext> {
  const [weights, profile] = await Promise.all([
    loadWeights(userId),
    db().userProfile.findUnique({ where: { userId }, select: { userId: true, location: true } }),
  ]);
  if (profile) assertOwnership(userId, profile);
  return { weights, indiaProfile: indiaBased(profile?.location) };
}
const eligibilityTag =
  /^(?:fresher|internship|batch:\d{4}|remote-india|remote-us-only|remote-eu-only|visa-sponsorship|degree-required)$/;
export function present(
  userId: string,
  row: Prisma.JobGetPayload<{ include: ReturnType<typeof include> }>,
  context: PresentContext = {},
) {
  const {
    company,
    saves,
    feedback,
    sourceId: _sourceId,
    companyId: _companyId,
    fingerprint: _fingerprint,
    importedById,
    importedCompany,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    expiresAt: _expiresAt,
    searchRank: _searchRank,
    searchTags,
    searchIndia: _searchIndia,
    searchBand: _searchBand,
    dedupeKey: _dedupeKey,
    duplicateOfId: _duplicateOfId,
    riskEscalated: _riskEscalated,
    salaryPeriod: _salaryPeriod,
    salaryMinInrYearly,
    salaryMaxInrYearly,
    lastSeenAt,
    searchVersion: _searchVersion,
    riskLevel,
    riskReasons,
    ...item
  } = row;
  const level = riskLevel === 'LOW' || riskLevel === 'MEDIUM' || riskLevel === 'HIGH' ? riskLevel : null;
  const eligibility = searchTags.filter((tag) => eligibilityTag.test(tag));
  const name = importedCompany ?? company?.name ?? null;
  const note = !context.indiaProfile
    ? null
    : eligibility.includes('remote-us-only')
      ? 'Remote, but limited to US residents. It may not be open from India.'
      : eligibility.includes('remote-eu-only')
        ? 'Remote, but limited to EU/UK residents. It may not be open from India.'
        : null;
  const why = context.weights && bonusFor(context.weights, searchTags) > 0 ? whyRecommended(context.weights, searchTags) : [];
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
    riskLevel: level,
    riskReasons: level === 'MEDIUM' || level === 'HIGH' ? riskReasons : [],
    salaryNormalized: salaryNormalized({ salaryMinInrYearly, salaryMaxInrYearly }),
    freshness: freshness(
      {
        postedAt: row.postedAt,
        lastSeenAt,
        applicationDeadline: row.applicationDeadline,
        isExpired: row.isExpired,
      },
      context.now,
    ),
    eligibility,
    eligibilityNote: note,
    companyKey: name ? normalizeKey(name) : null,
    ...(why.length ? { whyRecommended: why } : {}),
    ...(context.alsoListedOn ? { alsoListedOn: context.alsoListedOn } : {}),
  };
}
export async function search(userId: string, query: JobSearchQuery, options: { since?: Date; until?: Date } = {}) {
  const { page, limit, q } = query;
  const pref = await readPreferences(userId);
  const roles = q && parseRoleQuery(q).isTech ? [q] : pref.jobTitles;
  // The saved view is read right after saving, and digests (since/until) record what they sent.
  const replica = !query.savedOnly && !options.since && !options.until;
  const { ids, total, related, context } = await rankedPage(
    userId,
    roles,
    {
      kind: 'jobs',
      query,
      preferences: query.useMyPreferences ? pref : undefined,
      since: options.since,
      until: options.until,
    },
    { replica },
  );
  const list = (client: ReturnType<typeof db>) =>
    client.job.findMany({
      where: {
        ...catalog(userId),
        id: { in: ids },
        ...(!query.includeExpired ? { isExpired: false } : {}),
      },
    });
  const rows = await (replica ? withReadFallback(list) : list(db()));
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return {
    total,
    page,
    limit,
    items: rows.map((row) => present(userId, { ...row, ...related.get(row.id)! }, context)),
  };
}
const missing = () => new AppError(404, 'JOB_NOT_FOUND', 'Job not found');
export async function detail(userId: string, id: string) {
  const row = await db().job.findFirst({
    where: { id, ...catalog(userId) },
    include: include(userId),
  });
  if (!row) throw missing();
  const canonical = row.duplicateOfId ?? row.id;
  const others = row.importedById
    ? []
    : await db().job.findMany({
        where: {
          importedById: null,
          isExpired: false,
          id: { not: row.id },
          OR: [{ id: canonical }, { duplicateOfId: canonical }],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 10,
        select: { sourcePlatform: true, jobUrl: true },
      });
  return present(userId, row, { ...(await presentContext(userId)), alsoListedOn: others });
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
      const current = await tx.savedJob.findUnique({ where });
      if (current) assertOwnership(userId, current);
      if (save) {
        await assertSavedJobQuota(tx, userId, jobId);
        assertOwnership(userId, await tx.savedJob.upsert({ where, create: key, update: {} }));
        if (!current) await recordSignal(tx, userId, jobId, 'SAVE');
      } else if (current) {
        await tx.savedJob.deleteMany({ where: key });
        await recordSignal(tx, userId, jobId, 'SAVE', true);
      }
      return { isSaved: save };
    },
    { timeout: 15000 },
  );
}
