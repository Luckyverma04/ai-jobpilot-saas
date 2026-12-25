import { Prisma, type JobFeedbackKind } from '@prisma/client';
import { logger } from '../../config/logger.js';
import {
  DiscoveryPlatform,
  type JobPreferenceDto,
  type JobSearchQuery,
  type MatchFeedQuery,
} from '@jobpilot/shared';
import { db, withReadFallback } from '../auth/session.js';
import { locationAliases, parseRoleQuery, roleSearchWhere, expandRoleTokens } from './relevance.js';
import { familyTag, indexedFields, indiaBased } from './priority.js';
import { deadlineFields } from './deadline.js';
import { pickFreshestCanonical, resolveDuplicates } from './dedupe.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { REPORTED_REASON, SEARCH_VERSION, fxToInr } from './quality.js';
import { weightsFrom, weightsSql } from './discoveryProfile.js';
import { isMissingSchema } from '../billing/trialCredits.js';

type SearchFtsMode = 'full' | 'fts_only' | 'ilike';
const FTS_RECHECK_MS = 5 * 60_000;
let trgmMissingUntil = 0;
let ftsMissingUntil = 0;

export function resetSearchFtsCache() {
  trgmMissingUntil = 0;
  ftsMissingUntil = 0;
}

function currentFtsMode(): SearchFtsMode {
  const now = Date.now();
  if (now < ftsMissingUntil) return 'ilike';
  if (now < trgmMissingUntil) return 'fts_only';
  return 'full';
}

function pgErrorCode(error: unknown): { code?: string; metaCode?: string; msg: string } {
  if (!error || typeof error !== 'object') return { msg: '' };
  const e = error as { code?: string; meta?: { code?: string; message?: string }; message?: string };
  const msg = [e.message ?? '', e.meta?.message ?? ''].join(' ');
  return { code: e.code, metaCode: e.meta?.code, msg };
}

function isMissingTrigramError(error: unknown): boolean {
  const { code, metaCode, msg } = pgErrorCode(error);
  const effective = code === 'P2010' ? metaCode : code;
  if (effective === '42883' || effective === '42704') {
    return /similarity|word_similarity|<%|%>|pg_trgm|gin_trgm_ops/i.test(msg);
  }
  return /(?:function|operator)\s+(?:word_)?similarity|operator does not exist.*<%/i.test(msg);
}

function isMissingFtsColumnError(error: unknown): boolean {
  if (isMissingSchema(error)) return true;
  const { code, metaCode, msg } = pgErrorCode(error);
  const effective = code === 'P2010' ? metaCode : code;
  if (effective === '42883' && /jobpilot_join_text/i.test(msg)) return true;
  return /column\s+.*searchDocument.*\s+does not exist/i.test(msg);
}

// Rows that still need (re-)indexing: never indexed, or indexed by an older SEARCH_VERSION.
const needsIndex = {
  OR: [{ searchRank: null }, { searchVersion: null }, { searchVersion: { lt: SEARCH_VERSION } }],
};
// One bounded repair batch for legacy rows. Run the backfill before promoting a release.
// Request-path callers pass a userId and only repair never-indexed rows: rows indexed by an
// older SEARCH_VERSION stay searchable with their previous facts until `jobs:index` refreshes
// them, so a version bump never turns search into INDEX_PENDING for the whole catalog.
export async function backfillBatch(userId?: string) {
  const rows = await db().job.findMany({
    where: {
      AND: [
        userId ? { searchRank: null } : needsIndex,
        userId ? { OR: [{ importedById: null }, { importedById: userId }] } : {},
      ],
    },
    take: 200,
    orderBy: { id: 'asc' },
    select: {
      id: true,
      title: true,
      location: true,
      description: true,
      experienceLevel: true,
      requirements: true,
      updatedAt: true,
      applyUrl: true,
      salaryMin: true,
      salaryMax: true,
      salaryCurrency: true,
      employmentType: true,
      skills: true,
      importedById: true,
      importedCompany: true,
      company: { select: { name: true } },
    },
  });
  if (!rows.length) return 0;
  const now = new Date();
  const facts = rows.map((row) => ({
    id: row.id,
    updatedAt: row.updatedAt,
    ...indexedFields({ ...row, companyName: row.importedCompany ?? row.company?.name }),
    ...(row.importedById ? { dedupeKey: null } : {}),
    ...deadlineFields(row, now),
  }));
  await db()
    .$executeRaw`UPDATE "Job" j SET "searchRank"=r."searchRank","searchIndia"=r."searchIndia","searchBand"=r."searchBand","searchTags"=r."searchTags",
 "riskLevel"=CASE WHEN j."riskEscalated" THEN 'HIGH' ELSE r."riskLevel" END,
 "riskReasons"=CASE WHEN j."riskEscalated" THEN array_append(array_remove(r."riskReasons",${REPORTED_REASON}::text),${REPORTED_REASON}::text) ELSE r."riskReasons" END,
 "salaryPeriod"=r."salaryPeriod","salaryMinInrYearly"=r."salaryMinInrYearly","salaryMaxInrYearly"=r."salaryMaxInrYearly",
 "noticePeriodDays"=r."noticePeriodDays","fresherFriendly"=r."fresherFriendly","campusDrive"=r."campusDrive",
 "dedupeKey"=r."dedupeKey","searchVersion"=r."searchVersion",
 "applicationDeadline"=coalesce(j."applicationDeadline",r."applicationDeadline"::timestamp),
 "deadlineSource"=CASE WHEN j."applicationDeadline" IS NULL THEN r."deadlineSource" ELSE j."deadlineSource" END
 FROM jsonb_to_recordset(${JSON.stringify(facts)}::jsonb) AS r(id uuid, "updatedAt" timestamp, "searchRank" integer,"searchIndia" boolean,"searchBand" text,"searchTags" text[],
 "riskLevel" text,"riskReasons" text[],"salaryPeriod" text,"salaryMinInrYearly" integer,"salaryMaxInrYearly" integer,"noticePeriodDays" integer,"fresherFriendly" boolean,"campusDrive" boolean,"dedupeKey" text,"searchVersion" integer,
 "applicationDeadline" text,"deadlineSource" text)
 WHERE j.id=r.id AND (j."searchRank" IS NULL OR j."searchVersion" IS NULL OR j."searchVersion"<${SEARCH_VERSION}) AND j."updatedAt"=r."updatedAt"`;
  await resolveDuplicates(
    db(),
    facts.map((f) => f.dedupeKey),
  );
  return rows.length;
}
// Cursor pass for rows indexed before deadlines existed. Only rows mentioning a cue word are read.
export async function backfillDeadlineBatch(after: string | null) {
  const rows = await db().$queryRaw<{ id: string; description: string }[]>`SELECT id, description FROM "Job"
 WHERE "applicationDeadline" IS NULL AND (${after}::uuid IS NULL OR id>${after}::uuid)
 AND description ~* '(last date|apply (by|before)|deadline|closing date|applications? close)'
 ORDER BY id LIMIT 200`;
  const now = new Date();
  for (const row of rows) {
    const found = deadlineFields(row, now);
    if (!found.applicationDeadline) continue;
    await db().job.updateMany({
      where: { id: row.id, applicationDeadline: null },
      data: found,
    });
  }
  return { count: rows.length, last: rows.at(-1)?.id ?? null };
}
const sql = Prisma.sql;
const any = (clauses: Prisma.Sql[]) =>
  clauses.length ? sql`(${Prisma.join(clauses, ' OR ')})` : sql`false`;
const pattern = (s: string) => '%' + s.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
const title = (s: string) => sql`j.title ILIKE ${pattern(s)}`;
const keyword = (s: string) =>
  sql`(${title(s)} OR j.description ILIKE ${pattern(s)} OR ${s}=ANY(j.skills) OR ${s}=ANY(j.requirements))`;
// Full-text modes match description words through "searchDocument", so they skip the description ILIKE.
const keywordNoDescription = (s: string) =>
  sql`(${title(s)} OR ${s}=ANY(j.skills) OR ${s}=ANY(j.requirements))`;
const company = (s: string) =>
  sql`(coalesce(j."importedCompany",'') ILIKE ${pattern(s)} OR EXISTS (SELECT FROM "Company" c WHERE c.id=j."companyId" AND c.name ILIKE ${pattern(s)}))`;
function location(terms: string[]) {
  const patterns = [
    ...new Set(
      terms
        .flatMap(locationAliases)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ].map((t) => '(^|[^[:alnum:]])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^[:alnum:]])');
  return sql`j.location ~* ANY(${patterns}::text[])`;
}
// Mirrors normalizeKey() for the displayed company: manual imports first, then the catalog company.
/** A job posted longer ago than this is hidden from feeds unless a source listed it recently. */
export const STALE_HIDE_DAYS = 60;
export const STALE_SEEN_DAYS = 7;
// `co` is the catalog company joined in the ranked query below.
const companyKeySql = sql`coalesce(nullif(lower(regexp_replace(btrim(j."importedCompany"),'\\s+',' ','g')),''),co."normalizedName",'')`;
const remote = sql`(j.location ILIKE '%remote%' AND j.location !~* 'hybrid|on-?site|not remote|non-remote')`;
function roleFit(roles: string[]) {
  const tags = [...new Set(roles.map(familyTag).filter((x): x is string => !!x))];
  const parts = tags.length ? [sql`j."searchTags" && ${tags}::text[]`] : [];
  for (const role of roles.filter((r) => !familyTag(r))) {
    const words = expandRoleTokens(role);
    const hits = Math.max(Math.min(2, words.length), Math.ceil(words.length / 2));
    const phrase = role.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    parts.push(sql`j.title ~* ${'(^|[^[:alnum:]+#])' + phrase + '($|[^[:alnum:]+#])'}`);
    if (hits)
      parts.push(
        sql`(SELECT count(*) FROM unnest(${words}::text[]) w WHERE w=ANY(j."searchTags"))>=${hits}`,
      );
  }
  return any(parts);
}
function preferenceFilters(p: JobPreferenceDto) {
  const conditions: Prisma.Sql[] = [];
  const group = (terms: string[], filter: (s: string) => Prisma.Sql, exclude = false) => {
    if (terms.length) {
      const part = any(terms.map(filter));
      conditions.push(exclude ? sql`NOT ${part}` : part);
    }
  };
  group(p.jobTitles, title);
  for (const terms of [p.locations, p.preferredCountries])
    if (terms.length) conditions.push(location(terms));
  group(p.includedCompanies, company);
  group(p.excludedCompanies, company, true);
  group(p.includedKeywords, keyword);
  group(p.excludedKeywords, keyword, true);
  if (p.remotePreference === 'REMOTE') conditions.push(remote);
  if (p.remotePreference === 'HYBRID') conditions.push(sql`j.location ILIKE '%hybrid%'`);
  if (p.remotePreference === 'ONSITE') conditions.push(sql`j.location ~* 'on[- ]?site'`);
  if (p.employmentTypes.length)
    conditions.push(sql`j."employmentType"::text=ANY(${p.employmentTypes}::text[])`);
  if (p.experienceLevels.length)
    conditions.push(sql`j."experienceLevel"::text=ANY(${p.experienceLevels}::text[])`);
  // Normalized yearly INR columns are used when the row has them; otherwise the raw comparison applies.
  const currency = p.salaryCurrency ? sql`j."salaryCurrency"=${p.salaryCurrency}` : null;
  const fx = fxToInr(p.salaryCurrency ?? 'INR') ?? 1;
  const hasNormalized = sql`(j."salaryMinInrYearly" IS NOT NULL OR j."salaryMaxInrYearly" IS NOT NULL)`;
  if (p.salaryMin == null && p.salaryMax == null) {
    if (currency) conditions.push(currency);
  } else {
    const both = (raw: Prisma.Sql) => (currency ? sql`(${currency} AND ${raw})` : raw);
    if (p.salaryMin != null)
      conditions.push(
        sql`CASE WHEN ${hasNormalized} THEN coalesce(j."salaryMaxInrYearly",j."salaryMinInrYearly")>=${Math.round(p.salaryMin * fx)}
 ELSE ${both(sql`coalesce(j."salaryMax",j."salaryMin")>=${p.salaryMin}`)} END`,
      );
    if (p.salaryMax != null)
      conditions.push(
        sql`CASE WHEN ${hasNormalized} THEN coalesce(j."salaryMinInrYearly",j."salaryMaxInrYearly")<=${Math.round(p.salaryMax * fx)}
 ELSE ${both(sql`coalesce(j."salaryMin",j."salaryMax")<=${p.salaryMax}`)} END`,
      );
  }
  if (p.minCtcLpa != null) {
    conditions.push(
      sql`((j."salaryMinInrYearly" IS NULL AND j."salaryMaxInrYearly" IS NULL) OR coalesce(j."salaryMaxInrYearly",j."salaryMinInrYearly")>=${p.minCtcLpa * 100_000})`,
    );
  }
  if (p.noticePeriodDays != null) {
    conditions.push(sql`(j."noticePeriodDays" IS NULL OR j."noticePeriodDays"<=${p.noticePeriodDays})`);
  }
  if (p.fresherOnly) {
    conditions.push(sql`(j."fresherFriendly" IS NULL OR j."fresherFriendly" IS TRUE)`);
  }
  return conditions;
}
const FEED_OVERFETCH_CAP = 150;
type RankedRow = {
  id: string;
  total: bigint;
  duplicateOfId: string | null;
  dedupeKey: string | null;
  importedCompany: string | null;
  companyName: string | null;
  companyWebsite: string | null;
  title: string;
  location: string | null;
  postedAt: Date | null;
  createdAt: Date;
  savedBy: string | null;
  feedbackBy: string | null;
  feedbackKind: JobFeedbackKind | null;
};
/** Drops later copies of the same posting from ranked rows, keeping feed order. */
const collapseRows = (rows: RankedRow[]) =>
  pickFreshestCanonical(rows, (row) => ({
    ...row,
    company: row.companyName === null ? null : { name: row.companyName },
  }));
/** What the ranked query already read about one job, in the shape of the Prisma relations. */
export type ListRelations = {
  company: { name: string; website: string | null } | null;
  saves: { userId: string }[];
  feedback: { userId: string; kind: JobFeedbackKind }[];
};
const relations = (row: RankedRow): ListRelations => ({
  company:
    row.companyName === null ? null : { name: row.companyName, website: row.companyWebsite },
  saves: row.savedBy ? [{ userId: row.savedBy }] : [],
  feedback:
    row.feedbackBy && row.feedbackKind ? [{ userId: row.feedbackBy, kind: row.feedbackKind }] : [],
});
// Everything a list needs about the user, plus whether any listing still needs indexing, in one
// round trip: each extra query is expensive between the functions and the database.
async function listContext(userId: string) {
  const [row] = await db().$queryRaw<
    {
      weightsUserId: string | null;
      likedTags: unknown;
      dislikedTags: unknown;
      profileUserId: string | null;
      profileLocation: string | null;
      pending: boolean;
    }[]
  >`SELECT d."userId" AS "weightsUserId", d."likedTags", d."dislikedTags",
 p."userId" AS "profileUserId", p.location AS "profileLocation",
 EXISTS(SELECT 1 FROM "Job" WHERE "searchRank" IS NULL AND ("importedById" IS NULL OR "importedById"=${userId}::uuid)) AS pending
 FROM (SELECT 1) one LEFT JOIN "DiscoveryProfile" d ON d."userId"=${userId}::uuid
 LEFT JOIN "UserProfile" p ON p."userId"=${userId}::uuid`;
  if (row?.weightsUserId) assertOwnership(userId, { userId: row.weightsUserId });
  if (row?.profileUserId) assertOwnership(userId, { userId: row.profileUserId });
  return {
    weights: weightsFrom(row?.weightsUserId ? row : null),
    indiaProfile: indiaBased(row?.profileLocation),
    pending: !!row?.pending,
  };
}
type Mode =
  | { kind: 'jobs'; query: JobSearchQuery; preferences?: JobPreferenceDto; since?: Date; until?: Date }
  | { kind: 'matches'; query: MatchFeedQuery }
  | { kind: 'candidates'; roleQuery?: string; place?: string };
// `replica` is only for staleness-tolerant list requests: it moves the ranked SELECT (and its count)
// to the read database. Indexing writes and every other lookup stay on the primary.
export async function rankedPage(
  userId: string,
  roles: string[],
  mode: Mode,
  { replica = false } = {},
) {
  // Index one batch of new listings, then answer with what is ready. Unindexed rows are left out
  // by the searchRank filter below and appear once a later request or daily maintenance indexes
  // them, so a large backlog never turns the job list into an error.
  const { pending, ...context } = await listContext(userId);
  if (pending)
    await backfillBatch(userId).catch((error: unknown) =>
      logger.warn({ code: (error as { code?: string })?.code }, 'Search indexing batch failed; serving indexed jobs'),
    );
  const q = mode.kind === 'candidates' ? undefined : mode.query;
  if (q?.role) roles = [q.role];
  const tech = !roles.length || roles.some((r) => parseRoleQuery(r).isTech);
  const filters = [
    sql`((j."importedById" IS NULL AND j."sourcePlatform"::text=ANY(${DiscoveryPlatform.options}::text[])) OR (j."importedById"=${userId}::uuid AND j."sourcePlatform"='MANUAL_IMPORT'))`,
  ];
  if (mode.kind !== 'jobs' || !mode.query.includeExpired) {
    filters.push(sql`NOT j."isExpired"`);
    // Jobs are only marked expired when their source syncs again, so postings from a source that
    // stopped (or from an email or channel import) would stay forever. Hide those once they are old
    // and no source has listed them recently; the saved view still shows what was saved.
    if (!q?.savedOnly) {
      const postedBefore = new Date(Date.now() - STALE_HIDE_DAYS * 86_400_000);
      const seenBefore = new Date(Date.now() - STALE_SEEN_DAYS * 86_400_000);
      filters.push(
        sql`(coalesce(j."postedAt", j."createdAt")>=${postedBefore} OR j."lastSeenAt">=${seenBefore})`,
      );
    }
  }
  // Per-user feedback: both lookups are single index probes (JobFeedback userId/jobId, HiddenCompany userId/companyKey).
  filters.push(
    sql`NOT EXISTS (SELECT 1 FROM "JobFeedback" f WHERE f."userId"=${userId}::uuid AND f."jobId"=j.id AND f.kind='NOT_INTERESTED')`,
    sql`NOT EXISTS (SELECT 1 FROM "HiddenCompany" h WHERE h."userId"=${userId}::uuid AND h."companyKey"=${companyKeySql})`,
    // A job the user reported disappears for them immediately.
    sql`NOT EXISTS (SELECT 1 FROM "JobReport" rp WHERE rp."userId"=${userId}::uuid AND rp."jobId"=j.id)`,
  );
  // Duplicates and high-risk postings stay out of discovery; the saved view keeps showing what was saved.
  if (!q?.savedOnly) {
    filters.push(sql`j."duplicateOfId" IS NULL`);
    if (!(mode.kind === 'jobs' && mode.query.includeRisky))
      filters.push(
        sql`(j."riskLevel" IS NULL OR j."riskLevel"<>'HIGH' OR j."importedById" IS NOT NULL)`,
      );
  }
  if (mode.kind !== 'matches' && !q?.savedOnly) filters.push(sql`j."searchRank">=${tech ? 0 : -1}`);
  if (q?.savedOnly)
    filters.push(
      sql`EXISTS(SELECT FROM "SavedJob" s WHERE s."userId"=${userId}::uuid AND s."jobId"=j.id)`,
    );
  if (q?.experienceBand) filters.push(sql`j."searchBand"=${q.experienceBand}`);
  if (q?.indiaOnly) filters.push(sql`j."searchIndia"`);
  if (q?.remoteOnly) filters.push(remote);
  const hideUnknown = Boolean(q?.hideUnknown);
  if (q?.ctcMinLpa != null || q?.ctcMaxLpa != null) {
    const salaryKnown = sql`(j."salaryMinInrYearly" IS NOT NULL OR j."salaryMaxInrYearly" IS NOT NULL)`;
    const bounds: Prisma.Sql[] = [];
    if (q.ctcMinLpa != null) {
      bounds.push(sql`coalesce(j."salaryMaxInrYearly",j."salaryMinInrYearly")>=${q.ctcMinLpa * 100_000}`);
    }
    if (q.ctcMaxLpa != null) {
      bounds.push(sql`coalesce(j."salaryMinInrYearly",j."salaryMaxInrYearly")<=${q.ctcMaxLpa * 100_000}`);
    }
    const check = bounds.length === 2 ? sql`(${bounds[0]} AND ${bounds[1]})` : bounds[0]!;
    filters.push(hideUnknown ? sql`(${salaryKnown} AND ${check})` : sql`(NOT ${salaryKnown} OR ${check})`);
  }
  if (q?.noticeMaxDays != null) {
    filters.push(
      hideUnknown
        ? sql`(j."noticePeriodDays" IS NOT NULL AND j."noticePeriodDays"<=${q.noticeMaxDays})`
        : sql`(j."noticePeriodDays" IS NULL OR j."noticePeriodDays"<=${q.noticeMaxDays})`,
    );
  }
  if (q?.fresherOnly) {
    filters.push(
      hideUnknown
        ? sql`j."fresherFriendly" IS TRUE`
        : sql`(j."fresherFriendly" IS NULL OR j."fresherFriendly" IS TRUE)`,
    );
  }
  if ((mode.kind === 'jobs' || mode.kind === 'matches') && mode.query.postedWithinDays) {
    const since = new Date(Date.now() - mode.query.postedWithinDays * 86_400_000);
    filters.push(
      sql`(j."postedAt">=${since} OR (j."postedAt" IS NULL AND j."createdAt">=${since}))`,
    );
  }
  const fit = roleFit(roles);
  if (q?.role) filters.push(fit);
  let join = Prisma.empty;
  let searchText: string | undefined;
  let ftsFilter: { term: string; plan: ReturnType<typeof parseRoleQuery> | null; includeLocation: boolean } | undefined;
  if (mode.kind === 'jobs') {
    const f = mode.query;
    if (f.location) filters.push(location([f.location]));
    if (f.employmentType) filters.push(sql`j."employmentType"::text=${f.employmentType}`);
    if (f.experienceLevel) filters.push(sql`j."experienceLevel"::text=${f.experienceLevel}`);
    if (f.sourcePlatform) filters.push(sql`j."sourcePlatform"::text=${f.sourcePlatform}`);
    if (f.q?.trim()) {
      const term = f.q.trim();
      const plan = parseRoleQuery(term);
      searchText = term;
      ftsFilter = { term, plan, includeLocation: true };
      if (plan.isTech)
        filters.push(
          sql`(j.title ~* 'engineer|developer|architect|scientist|sde|swe' OR j.title !~* 'sales|marketing|social media|communications|sap |maintenance|technicien|mitarbeiter|werkstudent|m&a|accountant|recruiter|human resources')`,
        );
    }
    if (f.watchedOnly)
      filters.push(
        sql`EXISTS (SELECT 1 FROM "CompanyWatch" w WHERE w."userId"=${userId}::uuid AND w."companyKey"=${companyKeySql})`,
      );
    if (f.eligibility?.length) filters.push(sql`j."searchTags" && ${f.eligibility}::text[]`);
    if (mode.preferences) filters.push(...preferenceFilters(mode.preferences));
    if (mode.since) filters.push(sql`j."createdAt">${mode.since}`);
    if (mode.until) filters.push(sql`j."createdAt"<=${mode.until}`);
  } else if (mode.kind === 'matches') {
    const f = mode.query;
    join = sql`JOIN "JobMatch" m ON m."jobId"=j.id AND m."userId"=${userId}::uuid`;
    filters.push(sql`m.score>=${f.minScore ?? 0}`);
    if (f.recommendation) filters.push(sql`m.recommendation::text=${f.recommendation}`);
    if (f.search?.trim()) {
      const term = f.search.trim();
      searchText = term;
      ftsFilter = { term, plan: null, includeLocation: false };
    }
  } else {
    if (mode.place) filters.push(location([mode.place]));
    if (mode.roleQuery) filters.push(any(roleSearchWhere(mode.roleQuery, title, keyword)));
  }

  const bonus = weightsSql(context.weights);
  const limit = q?.limit ?? 500;
  const offset = ((q?.page ?? 1) - 1) * limit;
  const runWithMode = async (ftsMode: SearchFtsMode, client: ReturnType<typeof db>) => {
    const modeFilters = [...filters];
    if (ftsFilter) {
      const { term, plan, includeLocation } = ftsFilter;
      if (ftsMode === 'ilike') {
        const parts: Prisma.Sql[] = [
          keyword(term),
          company(term),
          includeLocation ? location([term]) : sql`j.location ILIKE ${pattern(term)}`,
        ];
        if (plan) {
          parts.push(
            ...plan.titleTerms.map(title),
            ...plan.compounds.map(keyword),
            ...plan.specificTokens.map(keyword),
          );
        }
        modeFilters.push(any(parts));
      } else {
        const hasWebSyntax = /(?:^|\s)-\S|"[^"]+"|\bOR\b/.test(term);
        const ftsClauses: Prisma.Sql[] = [
          sql`j."searchDocument" @@ websearch_to_tsquery('simple', ${term})`,
          ftsMode === 'full' && !hasWebSyntax
            ? sql`EXISTS (SELECT 1 FROM "Company" c WHERE c.id=j."companyId" AND (to_tsvector('simple', c.name) @@ websearch_to_tsquery('simple', ${term}) OR c.name ILIKE ${pattern(term)} OR ${term} <% c.name))`
            : sql`EXISTS (SELECT 1 FROM "Company" c WHERE c.id=j."companyId" AND (to_tsvector('simple', c.name) @@ websearch_to_tsquery('simple', ${term}) OR c.name ILIKE ${pattern(term)}))`,
        ];
        if (!hasWebSyntax) {
          ftsClauses.push(
            includeLocation ? location([term]) : sql`j.location ILIKE ${pattern(term)}`,
          );
          // The 'simple' parser splits terms such as "c++" or "node.js", so match them literally.
          if (/[^\p{L}\p{N}\s]/u.test(term)) {
            ftsClauses.push(keyword(term), sql`coalesce(j."importedCompany",'') ILIKE ${pattern(term)}`);
          }
          if (plan) {
            ftsClauses.push(
              ...plan.titleTerms.map(title),
              ...plan.compounds.map(keywordNoDescription),
              ...plan.specificTokens.map(keywordNoDescription),
            );
          }
          const tokens = term.split(/\s+/).filter(Boolean).slice(0, 4);
          const fuzzyTokens = tokens.filter((t) => t.replace(/[^\p{L}\p{N}]/gu, '').length >= 3);
          if (ftsMode === 'full' && fuzzyTokens.length > 0 && fuzzyTokens.length === tokens.length) {
            ftsClauses.push(
              sql`(${Prisma.join(
                tokens.map(
                  (tok) =>
                    sql`(j."searchDocument" @@ websearch_to_tsquery('simple', ${tok}) OR ${tok} <% j.title OR coalesce(j."importedCompany",'') ILIKE ${pattern(tok)})`,
                ),
                ' AND ',
              )})`,
            );
          }
        }
        modeFilters.push(any(ftsClauses));
      }
    }

    const order: Prisma.Sql[] = [];
    // Within one 10-point score band, recent postings come before older ones that companies still
    // list (an evergreen 2024 opening should not lead the list over this month's equally good fit).
    const posted = sql`coalesce(j."postedAt",j."createdAt")`;
    const ageBand = sql`CASE WHEN ${posted}>=${new Date(Date.now() - 30 * 86_400_000)} THEN 0 WHEN ${posted}>=${new Date(Date.now() - 90 * 86_400_000)} THEN 1 ELSE 2 END ASC`;
    if (!q || q.sort === 'RELEVANCE') {
      if (mode.kind === 'matches') order.push(sql`floor(m.score/10.0) DESC`, ageBand);
      const textBoost =
        searchText && ftsMode !== 'ilike'
          ? sql`+ least(12.0::float8, coalesce(ts_rank(j."searchDocument", websearch_to_tsquery('simple', ${searchText}))::float8, 0.0::float8) * 10.0::float8)
 + (CASE WHEN EXISTS (SELECT 1 FROM "Company" c WHERE c.id=j."companyId" AND to_tsvector('simple', c.name) @@ websearch_to_tsquery('simple', ${searchText})) THEN 2.5::float8 ELSE 0.0::float8 END)
 ${ftsMode === 'full' ? sql`+ coalesce(word_similarity(${searchText}, j.title)::float8, 0.0::float8) * 4.0::float8` : Prisma.empty}`
          : Prisma.empty;
      order.push(sql`CASE WHEN j."searchRank"<${tech ? 0 : -1} THEN -1.0::float8 ELSE
 ((CASE WHEN ${fit} THEN 8 ELSE greatest(0,j."searchRank") END)+ (CASE WHEN j."searchIndia" THEN 2 ELSE 0 END)+${bonus}
 +(CASE WHEN EXISTS (SELECT 1 FROM "JobFeedback" i WHERE i."userId"=${userId}::uuid AND i."jobId"=j.id AND i.kind='INTERESTED') THEN 2 ELSE 0 END))::float8${textBoost} END DESC`);
    }
    if (q?.sort === 'TITLE_ASC') order.push(sql`j.title ASC`);
    if (q?.sort === 'SALARY_HIGH' || q?.sort === 'SALARY_DESC')
      order.push(
        sql`coalesce(j."salaryMaxInrYearly",j."salaryMax") DESC NULLS LAST,coalesce(j."salaryMinInrYearly",j."salaryMin") DESC NULLS LAST`,
      );
    if (mode.kind === 'matches') {
      if (q?.sort === 'NEWEST') order.push(sql`j."postedAt" DESC NULLS LAST`);
      if (q?.sort === 'SCORE_DESC') order.push(sql`floor(m.score/10.0) DESC`, ageBand);
      order.push(sql`m.score DESC,m.id ASC`);
    } else order.push(sql`j."postedAt" DESC NULLS LAST,j."createdAt" DESC,j.id ASC`);

    const source = sql`FROM "Job" j ${join} LEFT JOIN "Company" co ON co.id=j."companyId"`;
    const where = sql`WHERE ${Prisma.join(modeFilters, ' AND ')}`;
    // Duplicates are collapsed in code on an over-fetched page: window functions over the whole
    // filtered set cost hundreds of ms on every list request. `total` still counts uncollapsed
    // rows, so it is approximate when copies the importer did not group are present.
    // A saved list shows every saved copy, so each one can still be unsaved.
    const collapse = !q?.savedOnly;
    const take = collapse ? Math.max(limit, Math.min(limit * 3, FEED_OVERFETCH_CAP)) : limit;
    // The page's company, saved flag and feedback come back with the ids (all at most one row per
    // job), so neither the duplicate collapse nor the caller has to query for them again.
    const rows = await client.$queryRaw<RankedRow[]>`SELECT j.id, ${q ? sql`count(*) OVER()` : sql`0`} AS total,
 j."duplicateOfId", j."dedupeKey", j."importedCompany", co.name AS "companyName", co.website AS "companyWebsite",
 j.title, j.location, j."postedAt", j."createdAt",
 sv."userId" AS "savedBy", fb."userId" AS "feedbackBy", fb.kind::text AS "feedbackKind"
 ${source}
 LEFT JOIN "SavedJob" sv ON sv."userId"=${userId}::uuid AND sv."jobId"=j.id
 LEFT JOIN "JobFeedback" fb ON fb."userId"=${userId}::uuid AND fb."jobId"=j.id
 ${where}
 ORDER BY ${Prisma.join(order)} LIMIT ${take} OFFSET ${offset}`;
    const total =
      rows[0]?.total ??
      (offset
        ? (await client.$queryRaw<{ n: bigint }[]>`SELECT count(*) n ${source} ${where}`)[0]?.n
        : 0);
    const page = (collapse ? collapseRows(rows) : rows).slice(0, limit);
    return {
      ids: page.map((row) => row.id),
      total: Number(total ?? 0),
      related: new Map(page.map((row) => [row.id, relations(row)])),
      context,
    };
  };

  // Reads can go to the replica (Phase 38B); withReadFallback only retries connection errors,
  // so missing-schema errors still reach the search-mode fallback below.
  const run = (ftsMode: SearchFtsMode) =>
    replica
      ? withReadFallback((client) => runWithMode(ftsMode, client))
      : runWithMode(ftsMode, db());

  let activeMode = currentFtsMode();
  try {
    return await run(activeMode);
  } catch (error) {
    if (activeMode === 'full' && isMissingTrigramError(error)) {
      trgmMissingUntil = Date.now() + FTS_RECHECK_MS;
      logger.warn({ code: pgErrorCode(error).code }, 'pg_trgm extension unavailable; falling back to tsvector search');
      activeMode = 'fts_only';
      try {
        return await run('fts_only');
      } catch (ftsError) {
        if (!isMissingFtsColumnError(ftsError)) throw ftsError;
      }
    } else if (activeMode === 'ilike' || (!isMissingFtsColumnError(error) && !isMissingTrigramError(error))) {
      throw error;
    }
    ftsMissingUntil = Date.now() + FTS_RECHECK_MS;
    logger.warn({ code: pgErrorCode(error).code }, 'Job searchDocument column unavailable; falling back to ILIKE search');
    return await run('ilike');
  }
}
export async function candidateIds(
  userId: string,
  roles: string[],
  roleQuery?: string,
  place?: string,
) {
  return (await rankedPage(userId, roles, { kind: 'candidates', roleQuery, place })).ids;
}
