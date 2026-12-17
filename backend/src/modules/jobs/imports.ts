import {
  type ImportJobDto,
  type QuickSearchJobsDto,
  ImportPreviewResultSchema,
  ImportResultSchema,
  CuratedResultSchema,
  QuickSearchResultSchema,
  GuideSchema,
} from '@jobpilot/shared';
import { convert } from 'html-to-text';
import { db, hash } from '../auth/session.js';
import { serial } from '../applications/applications.service.js';
import { registry, normalize } from '../job-sources/connectors.js';
import { publicUrl, readText } from '../job-sources/http.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { syncOne } from '../job-sources/sources.service.js';
import {
  catalog,
  candidateIds,
  contains,
  include,
  keyword,
  matchingLocationIds,
  present,
} from './jobs.service.js';
import { ranking } from './priority.js';
import { score } from '../matching/matching.service.js';
import { consumeQuickSearchQuota } from '../billing/entitlements.js';
import {
  evaluateRoleRelevance,
  isNonEnglishPosting,
  isOffDomainTitle,
  isTechTitle,
  parseRoleQuery,
  roleSearchWhere,
} from './relevance.js';
import { owned } from '../resumes/resume.service.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
const boards = [
  // Verified India-focused & India-hiring technology employers
  ['Razorpay', 'GREENHOUSE', 'razorpaysoftwareprivatelimited'],
  ['Groww', 'GREENHOUSE', 'groww'],
  ['Druva', 'GREENHOUSE', 'druva'],
  ['CRED', 'LEVER', 'cred'],
  ['Meesho', 'LEVER', 'meesho'],
  ['Paytm', 'LEVER', 'paytm'],
  ['Hevo Data', 'LEVER', 'hevodata'],
  ['Zeta', 'LEVER', 'zeta'],
  ['Freshworks', 'SMARTRECRUITERS', 'Freshworks'],
  ['Swiggy', 'SMARTRECRUITERS', 'Swiggy'],
  ['Bosch', 'SMARTRECRUITERS', 'BoschGroup'],
  ['NielsenIQ', 'SMARTRECRUITERS', 'NielsenIQ'],
  ['ServiceNow', 'SMARTRECRUITERS', 'ServiceNow'],
  ['Zifo', 'WORKABLE', 'zifo'],
  // Verified global & remote-friendly tech employers
  ['Vercel', 'GREENHOUSE', 'vercel'],
  ['GitLab', 'GREENHOUSE', 'gitlab'],
  ['Stripe', 'GREENHOUSE', 'stripe'],
  ['Cloudflare', 'GREENHOUSE', 'cloudflare'],
  ['Datadog', 'GREENHOUSE', 'datadog'],
  ['Figma', 'GREENHOUSE', 'figma'],
  ['Airbnb', 'GREENHOUSE', 'airbnb'],
  ['Databricks', 'GREENHOUSE', 'databricks'],
  ['Coinbase', 'GREENHOUSE', 'coinbase'],
  ['MongoDB', 'GREENHOUSE', 'mongodb'],
  ['Elastic', 'GREENHOUSE', 'elastic'],
  ['Grafana Labs', 'GREENHOUSE', 'grafanalabs'],
  ['Rubrik', 'GREENHOUSE', 'rubrik'],
  ['Twilio', 'GREENHOUSE', 'twilio'],
  ['Dropbox', 'GREENHOUSE', 'dropbox'],
  ['Coursera', 'GREENHOUSE', 'coursera'],
  ['Deliveroo', 'GREENHOUSE', 'deliveroo'],
  ['JumpCloud', 'LEVER', 'jumpcloud'],
  ['Linear', 'ASHBY', 'linear'],
  ['Supabase', 'ASHBY', 'supabase'],
  ['Notion', 'ASHBY', 'notion'],
  ['PostHog', 'ASHBY', 'posthog'],
  ['Ramp', 'ASHBY', 'ramp'],
  ['Sentry', 'ASHBY', 'sentry'],
  // Public & optional-key job discovery feeds
  ['Arbeitnow Tech Board', 'ARBEITNOW', ''],
  ['Himalayas Remote Tech', 'HIMALAYAS', ''],
  ['Jobicy Remote Dev', 'JOBICY', ''],
  ['RemoteOK Tech', 'REMOTEOK', ''],
  ['We Work Remotely', 'WEWORKREMOTELY', ''],
  ['HN Who Is Hiring', 'HN_HIRING', ''],
  ['The Muse Engineering', 'THE_MUSE', ''],
  ['Adzuna India (API Key)', 'ADZUNA_IN', ''],
  ['Jooble India (API Key)', 'JOOBLE', ''],
  ['JSearch India & Remote (API Key)', 'JSEARCH', ''],
  ['Careerjet India (API Key)', 'CAREERJET_IN', ''],
  ['Remotive Remote Tech (Gated)', 'REMOTIVE', ''],
] as const;
const curatedTypes = [
  'GREENHOUSE',
  'LEVER',
  'ASHBY',
  'SMARTRECRUITERS',
  'WORKABLE',
  'RECRUITEE',
  'ARBEITNOW',
  'REMOTIVE',
  'HIMALAYAS',
  'JOBICY',
  'REMOTEOK',
  'WEWORKREMOTELY',
  'HN_HIRING',
  'THE_MUSE',
  'ADZUNA_IN',
  'JOOBLE',
  'JSEARCH',
  'CAREERJET_IN',
  'PUBLIC_FEED',
] as const;
export function seed(userId: string) {
  return serial(userId, async (tx) => {
    const data = boards.map(([name, type, token]) => ({
      name,
      type,
      baseUrl: registry[type].url(token),
    }));
    await tx.jobSource.createMany({ data, skipDuplicates: true });
    const sources = await tx.jobSource.findMany({
      where: { OR: data.map(({ type, baseUrl }) => ({ type, baseUrl })) },
      select: { id: true, type: true, baseUrl: true, isActive: true },
    });
    const items = data.map(({ name, type, baseUrl }) => {
      const source = sources.find((s) => s.type === type && s.baseUrl === baseUrl);
      if (!source) throw new AppError(409, 'BOARD_CHANGED', 'Job boards changed. Please retry.');
      return { id: source.id, name, active: source.isActive };
    });
    await tx.curatedBoard.createMany({
      data: items.map(({ id }) => ({ userId, sourceId: id })),
      skipDuplicates: true,
    });
    return CuratedResultSchema.parse({ boards: items });
  });
}
export async function manual(userId: string, input: ImportJobDto) {
  const url = new URL(input.applyUrl);
  url.hash = '';
  const jobUrl = publicUrl(url.href).href;
  if (
    [...url.searchParams.keys()].some((k) =>
      /^(key|api_key|token|secret|password|signature|auth|access_token)$/i.test(k),
    )
  )
    throw new AppError(400, 'PRIVATE_URL', 'Paste a public link without access tokens');
  const fingerprint = hash(
    JSON.stringify([
      userId,
      jobUrl,
      input.companyName,
      input.title,
      input.description,
      input.location ?? '',
    ]),
  );
  const { companyName, companySlug, sourcePlatform, ...fields } = normalize(
    { type: 'PUBLIC_FEED', baseUrl: jobUrl, name: input.companyName },
    {
      title: input.title,
      location: input.location,
      description: input.description,
      jobUrl,
      externalId: fingerprint,
      postedAt: new Date().toISOString(),
    },
  );
  const jobId = await serial(userId, async (tx) => {
    const key = { type: 'MANUAL_IMPORT' as const, baseUrl: 'https://manual.invalid/' };
    const source = await tx.jobSource.upsert({
      where: { type_baseUrl: key },
      create: { ...key, name: 'Private imports', isActive: false },
      update: {},
    });
    const job = await tx.job.upsert({
      where: { fingerprint, importedById: userId },
      create: {
        ...fields,
        sourceId: source.id,
        sourcePlatform: key.type,
        fingerprint,
        importedCompany: companyName,
        importedById: userId,
      },
      update: {},
    });
    assertOwnership(userId, { userId: job.importedById! });
    const save = { userId, jobId: job.id };
    if (input.bookmark)
      assertOwnership(
        userId,
        await tx.savedJob.upsert({ where: { userId_jobId: save }, create: save, update: {} }),
      );
    return job.id;
  });
  let warning = null;
  if (input.match)
    try {
      await score(userId, { jobIds: [jobId], forceRecalculate: false });
    } catch {
      warning = 'Job imported. Check your profile and resume, then retry on Matches.';
    }
  const where = { userId, jobId };
  return ImportResultSchema.parse({
    jobId,
    saved: !!(await db().savedJob.findFirst({ where })),
    matched: !!(await db().jobMatch.findFirst({ where })),
    warning,
  });
}
export async function workflow(userId: string) {
  const c = db(),
    where = { userId },
    select = { id: true };
  const [skill, exp, resumeVersion, resume, jobs, matched, draft, review] = await Promise.all([
    c.userSkill.findFirst({ where, select }),
    c.experience.findFirst({ where, select }),
    c.resumeVersion.findFirst({
      where: { userId, resume: { deletedAt: null }, extractedText: { not: '' } },
      select,
    }),
    c.resume.findFirst({ where: { userId, deletedAt: null }, select }),
    c.job.findFirst({
      where: {
        isExpired: false,
        OR: [
          { importedById: userId },
          { saves: { some: where } },
          { source: { curatedBy: { some: where } } },
        ],
      },
      select,
    }),
    c.jobMatch.findFirst({ where, select }),
    c.application.findFirst({ where, select }),
    c.application.findFirst({
      where: {
        userId,
        status: {
          in: ['SUBMITTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'IN_PROGRESS', 'NEEDS_MANUAL_ACTION'],
        },
      },
      select,
    }),
  ]);
  return GuideSchema.parse({
    profile: !!(skill || exp || resumeVersion || resume),
    resume: !!resume,
    jobs: !!jobs || !!matched,
    matched: !!matched,
    draft: !!draft,
    review: !!review,
  });
}
let bgSyncInFlight = false;
function syncCuratedInBackground(sourceIds: string[]) {
  if (env.NODE_ENV === 'test' || bgSyncInFlight || !sourceIds.length) return;
  bgSyncInFlight = true;
  void Promise.allSettled(sourceIds.map((id) => syncOne(id)))
    .catch(() => logger.warn('Background quick-search sync failed'))
    .finally(() => {
      bgSyncInFlight = false;
    });
}
export async function quickSearch(userId: string, input: QuickSearchJobsDto) {
  if (input.resumeId) await owned(db(), userId, input.resumeId);
  const quota = await consumeQuickSearchQuota(userId);
  const activeFilter = { ...catalog(userId), isExpired: false };
  const activeCount = await db().job.count({ where: activeFilter });
  let syncedSources = 0;
  const syncWarnings: string[] = [];
  await seed(userId);
  const unsynced = await db().jobSource.findMany({
    where: {
      isActive: true,
      type: { in: [...curatedTypes] },
      curatedBy: { some: { userId } },
      lastSyncedAt: null,
    },
    orderBy: { createdAt: 'asc' },
    take: 6,
  });
  if (activeCount === 0) {
    const targets = unsynced.length
      ? unsynced
      : await db().jobSource.findMany({
          where: {
            isActive: true,
            type: { in: [...curatedTypes] },
            curatedBy: { some: { userId } },
          },
          orderBy: [{ lastSyncedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
          take: 4,
        });
    const pending = Promise.allSettled(targets.map((src) => syncOne(src.id)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 4500);
      }),
    ]).finally(() => clearTimeout(timer));
    if (!settled) syncWarnings.push('Boards are still syncing. Refresh shortly.');
    if (settled)
      for (let i = 0; i < settled.length; i++) {
        const outcome = settled[i]!;
        const src = targets[i]!;
        if (outcome.status === 'fulfilled') {
          if (outcome.value.errors.length)
            syncWarnings.push(src.name + ': ' + outcome.value.errors[0]);
          else syncedSources++;
        } else {
          const err = outcome.reason;
          syncWarnings.push(
            src.name + ': ' + (err instanceof AppError ? err.message : 'Source unavailable'),
          );
        }
      }
  } else if (unsynced.length) {
    syncCuratedInBackground(unsynced.map((s) => s.id));
  }
  const plan = parseRoleQuery(input.role);
  const loc = input.location?.trim();
  const locIds = loc ? await matchingLocationIds(userId, [loc]) : null;
  const rows =
    locIds && locIds.length === 0
      ? []
      : await db().job.findMany({
          where: {
            ...activeFilter,
            id: {
              in: await candidateIds(
                userId,
                {
                  ...activeFilter,
                  ...(locIds ? { id: { in: locIds } } : {}),
                  OR: roleSearchWhere(input.role, (t) => ({ title: contains(t) }), keyword),
                },
                [input.role],
              ),
            },
          },
          include: include(userId),
          orderBy: [
            { postedAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'asc' },
          ],
          take: 500,
        });
  const rank = ranking([input.role]);
  const scored = rows
    .filter((row) => rank(row) >= 0)
    .map((row) => ({ row, rel: evaluateRoleRelevance(row, input.role) }));
  const relevant = scored
    .filter(({ rel }) => rel.relevant)
    .sort((a, b) => rank(b.row) - rank(a.row) || b.rel.score - a.rel.score)
    .slice(0, 15)
    .map(({ row }) => row);

  let topRows = relevant;
  let matchedIds: string[] = [];
  if (input.autoMatch && relevant.length) {
    await score(
      userId,
      {
        jobIds: relevant.map((r) => r.id).slice(0, quota.entitlements.maxJobsPerMatchRun),
        resumeId: input.resumeId,
        roleQuery: input.role,
        minScore: 0,
        forceRecalculate: false,
      },
      { skipRunCount: true },
    );
    const matched = await db().jobMatch.findMany({
      where: { userId, jobId: { in: relevant.map((r) => r.id) } },
      select: { userId: true, jobId: true },
    });
    for (const m of matched) assertOwnership(userId, m);
    matchedIds = matched.map((m) => m.jobId);
  } else if (!relevant.length) {
    // Only fall back when literally zero jobs match the role query, and never auto-match them as matches.
    const broaderPool = rows.length
      ? rows
      : locIds && locIds.length === 0
        ? []
        : await db().job.findMany({
            where: { ...activeFilter, ...(locIds ? { id: { in: locIds } } : {}) },
            include: include(userId),
            orderBy: [
              { postedAt: { sort: 'desc', nulls: 'last' } },
              { createdAt: 'desc' },
              { id: 'asc' },
            ],
            take: 25,
          });
    topRows = broaderPool
      .filter(
        (r) =>
          rank(r) >= 0 &&
          !isOffDomainTitle(r.title, input.role) &&
          (!plan.isEnglish || !isNonEnglishPosting(r.title, r.description)) &&
          (!plan.isTech || isTechTitle(r.title)),
      )
      .slice(0, 5);
    syncWarnings.push(
      topRows.length
        ? 'No exact "' +
            input.role +
            '" roles matched yet — showing broader openings (not auto-matched).'
        : 'No matching "' +
            input.role +
            '" roles found yet. Sync more boards or import a job description.',
    );
  }
  return QuickSearchResultSchema.parse({
    syncedSources,
    discoveredCount: topRows.length,
    matchedJobsCount: matchedIds.length,
    topJobs: topRows.map((r) => present(userId, r)),
    matchedIds,
    syncWarnings,
  });
}
const LOGIN_WALLED_HOSTS =
  /(?:^|\.)(?:linkedin\.com|naukri\.com|wellfound\.com|angel\.co|instahyre\.com|foundit\.in|monsterindia\.com|glassdoor\.com|indeed\.com)$/i;
export async function previewImportUrl(rawUrl: string) {
  const url = publicUrl(rawUrl);
  url.hash = '';
  if (LOGIN_WALLED_HOSTS.test(url.hostname.replace(/\.+$/, ''))) {
    throw new AppError(
      400,
      'MANUAL_PASTE_REQUIRED',
      'Paste the job description directly — login-walled boards cannot be fetched automatically.',
    );
  }
  const html = await readText(url.href, AbortSignal.timeout(12000), 1500000, false).catch(() => {
    throw new AppError(
      400,
      'MANUAL_PASTE_REQUIRED',
      'Page unavailable or redirected. Paste the job description instead.',
    );
  });
  const titleTag =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
    html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ??
    '';
  const siteName =
    html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
    url.hostname.replace(/^www\./, '');
  let ldTitle = '';
  let ldCompany = '';
  let ldLocation: string | null = null;
  let ldDesc = '';
  for (const script of html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      const parsed = JSON.parse(script[1]!) as Record<string, unknown>;
      const items = Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed];
      const posting = items.find(
        (item) =>
          item &&
          typeof item === 'object' &&
          (item as Record<string, unknown>)['@type'] === 'JobPosting',
      ) as Record<string, unknown> | undefined;
      if (posting) {
        if (typeof posting.title === 'string') ldTitle = posting.title;
        if (typeof posting.description === 'string') ldDesc = posting.description;
        const org = posting.hiringOrganization as Record<string, unknown> | undefined;
        if (org && typeof org.name === 'string') ldCompany = org.name;
        const loc = posting.jobLocation as Record<string, unknown> | undefined;
        const addr = loc?.address as Record<string, unknown> | undefined;
        if (addr) {
          const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(
            (v): v is string => typeof v === 'string' && v.trim().length > 0,
          );
          if (parts.length) ldLocation = parts.join(', ');
        }
        break;
      }
    } catch {
      continue;
    }
  }
  const clean = (s: string) => convert(s, { wordwrap: false }).trim();
  const description = clean(ldDesc || html).slice(0, 140000);
  return ImportPreviewResultSchema.parse({
    title: clean(ldTitle || titleTag).slice(0, 240) || 'Imported Role',
    companyName: clean(ldCompany || siteName).slice(0, 160) || 'Company',
    location: ldLocation ? ldLocation.slice(0, 240) : null,
    description: description || clean(titleTag) || 'See application URL for details.',
    applyUrl: url.href,
  });
}
