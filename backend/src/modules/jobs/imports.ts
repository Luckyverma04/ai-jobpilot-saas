import {
  type ImportJobDto,
  type QuickSearchJobsDto,
  ImportResultSchema,
  CuratedResultSchema,
  QuickSearchResultSchema,
  GuideSchema,
} from '@jobpilot/shared';
import { db, hash } from '../auth/session.js';
import { serial } from '../applications/applications.service.js';
import { registry, normalize } from '../job-sources/connectors.js';
import { publicUrl } from '../job-sources/http.js';
import { syncOne } from '../job-sources/sources.service.js';
import { catalog, include, keyword, location as byLocation, present } from './jobs.service.js';
import { roleTerms, score } from '../matching/matching.service.js';
import { roleAligned } from '../matching/engine.js';
import { owned } from '../resumes/resume.service.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
const boards = [
  ['GitLab', 'GREENHOUSE', 'gitlab'],
  ['JumpCloud', 'LEVER', 'jumpcloud'],
  ['Linear', 'ASHBY', 'linear'],
  ['Freshworks', 'SMARTRECRUITERS', 'Freshworks'],
] as const;
export function seed(userId: string) {
  return serial(userId, async (tx) => {
    const items = [];
    for (const [name, type, token] of boards) {
      const baseUrl = registry[type].url(token);
      const source = await tx.jobSource.upsert({
        where: { type_baseUrl: { type, baseUrl } },
        create: { type, baseUrl, name },
        update: {},
      });
      const key = { userId, sourceId: source.id };
      assertOwnership(
        userId,
        await tx.curatedBoard.upsert({ where: { userId_sourceId: key }, create: key, update: {} }),
      );
      items.push({ id: source.id, name, active: source.isActive });
    }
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
  const [profile, resume, jobs, matched, draft, review] = await Promise.all([
    c.userSkill.findFirst({ where, select }),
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
    profile: !!profile,
    resume: !!resume,
    jobs: !!jobs || !!matched,
    matched: !!matched,
    draft: !!draft,
    review: !!review,
  });
}
const globalFeeds = [
  ['Remotive Software Dev', 'REMOTIVE'],
  ['Arbeitnow Job Board', 'ARBEITNOW'],
] as const;
export async function quickSearch(userId: string, input: QuickSearchJobsDto) {
  if (input.resumeId) await owned(db(), userId, input.resumeId);
  const activeFilter = { ...catalog(userId), isExpired: false };
  const activeCount = await db().job.count({ where: activeFilter });
  let syncedSources = 0;
  const syncWarnings: string[] = [];
  const hasSyncedSource = await db().jobSource.count({
    where: { isActive: true, lastSyncedAt: { not: null } },
  });
  if (activeCount < 5 || !hasSyncedSource) {
    await seed(userId);
    for (const [name, type] of globalFeeds) {
      const baseUrl = registry[type].url('');
      await db().jobSource.upsert({
        where: { type_baseUrl: { type, baseUrl } },
        create: { type, baseUrl, name },
        update: {},
      });
    }
    const candidates = await db().jobSource.findMany({
      where: {
        isActive: true,
        type: { in: ['GREENHOUSE', 'LEVER', 'ASHBY', 'SMARTRECRUITERS', 'ARBEITNOW', 'REMOTIVE'] },
        ...(activeCount === 0 ? {} : { lastSyncedAt: null }),
      },
      orderBy: [{ lastSyncedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      take: 6,
    });
    for (const src of candidates) {
      try {
        const res = await syncOne(src.id);
        if (res.errors.length) syncWarnings.push(src.name + ': ' + res.errors[0]);
        else syncedSources++;
      } catch (err) {
        syncWarnings.push(
          src.name + ': ' + (err instanceof AppError ? err.message : 'Source unavailable'),
        );
      }
    }
  }
  const terms = roleTerms(input.role);
  const loc = input.location?.trim();
  const rows = await db().job.findMany({
    where: {
      ...activeFilter,
      ...(loc ? byLocation(loc) : {}),
      OR: terms.map((t) => keyword(t)),
    },
    include: include(userId),
    orderBy: [{ postedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }],
    take: 60,
  });
  const rank = (row: (typeof rows)[number]) => {
    let points = 0;
    if (row.title.toLowerCase().includes(input.role.trim().toLowerCase())) points += 50;
    if (roleAligned(row.title, input.role)) points += 30;
    const text = (row.title + ' ' + row.skills.join(' ') + ' ' + row.description).toLowerCase();
    for (const t of terms) if (text.includes(t.toLowerCase())) points += 5;
    return points;
  };
  const topRows = [...rows].sort((a, b) => rank(b) - rank(a)).slice(0, 15);
  let matchedIds: string[] = [];
  if (input.autoMatch && topRows.length) {
    await score(userId, {
      jobIds: topRows.map((r) => r.id),
      resumeId: input.resumeId,
      roleQuery: input.role,
      minScore: 0,
      forceRecalculate: false,
    });
    const matched = await db().jobMatch.findMany({
      where: { userId, jobId: { in: topRows.map((r) => r.id) } },
      select: { userId: true, jobId: true },
    });
    for (const m of matched) assertOwnership(userId, m);
    matchedIds = matched.map((m) => m.jobId);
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
