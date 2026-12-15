import { debit } from '../billing/ledger.js';
import { notify } from '../notifications/notifications.service.js';
import { createHash } from 'node:crypto';
import { MatchSummarySchema } from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import type {
  MatchCandidateJobsRequest,
  MatchFeedQuery,
  MatchRunDto,
  MatchSummaryDto,
} from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { db, lock } from '../auth/session.js';
import {
  catalog,
  contains,
  remote,
  keyword,
  company,
  location,
  include,
  present,
} from '../jobs/jobs.service.js';
import { evaluateRoleRelevance, roleSearchWhere } from '../jobs/relevance.js';
import { preferences } from '../job-preferences/preferences.service.js';
import { snapshot, hasEvidence } from './candidate.js';
import { evaluate } from './engine.js';
import { provider, reviewBatch } from './review.js';

const activeJobs = (userId: string) => ({ ...catalog(userId), isExpired: false });
const join = (userId: string) => ({ job: { include: include(userId) } });
function dto(userId: string, row: Prisma.JobMatchGetPayload<{ include: ReturnType<typeof join> }>) {
  assertOwnership(userId, row);
  const { job, createdAt, updatedAt, inputHash, ...rest } = row;
  const listing = present(userId, job);
  return { ...rest, computedAt: updatedAt, job: listing, isSaved: listing.isSaved };
}
export async function feed(userId: string, q: MatchFeedQuery) {
  const minScore = q.minScore ?? (await preferences(userId)).minMatchScore;
  const filters: Prisma.JobWhereInput[] = [activeJobs(userId)];
  if (q.remoteOnly) filters.push(remote);
  if (q.savedOnly) filters.push({ saves: { some: { userId } } });
  if (q.search) filters.push({ OR: [keyword(q.search), company(q.search), location(q.search)] });
  const where: Prisma.JobMatchWhereInput = {
    userId,
    job: { AND: filters },
    score: { gte: minScore },
    ...(q.recommendation ? { recommendation: q.recommendation } : {}),
  };
  const desc = { sort: 'desc', nulls: 'last' } as const;
  const orderBy: Prisma.JobMatchOrderByWithRelationInput[] = [];
  if (q.sort === 'NEWEST') orderBy.push({ job: { postedAt: desc } });
  if (q.sort === 'SALARY_DESC')
    orderBy.push({ job: { salaryMax: desc } }, { job: { salaryMin: desc } });
  orderBy.push({ score: 'desc' }, { id: 'asc' });
  const [total, rows] = await Promise.all([
    db().jobMatch.count({ where }),
    db().jobMatch.findMany({
      where,
      include: join(userId),
      orderBy,
      take: q.limit,
      skip: (q.page - 1) * q.limit,
    }),
  ]);
  return {
    items: rows.map((row) => dto(userId, row)),
    total,
    page: q.page,
    limit: q.limit,
    minScore,
  };
}
export async function detail(userId: string, jobId: string) {
  const row = await db().jobMatch.findFirst({
    where: { userId, jobId, job: activeJobs(userId) },
    include: join(userId),
  });
  assertOwnership(userId, row);
  return dto(userId, row);
}
export async function remove(userId: string, jobId: string) {
  return db().$transaction(async (tx) => {
    await lock(tx, userId);
    const where = { userId, jobId };
    assertOwnership(userId, await tx.jobMatch.findFirst({ where }));
    await tx.jobMatch.deleteMany({ where });
    return { deleted: true };
  });
}
async function balance(userId: string) {
  const row = await db().usageCredit.findUnique({ where: { userId } });
  if (!row) return 0;
  assertOwnership(userId, row);
  return Math.max(0, row.aiCreditsRemaining);
}
export async function summary(userId: string): Promise<MatchSummaryDto> {
  const candidate = await snapshot(userId);
  const activeJobFilter = activeJobs(userId);
  const where: Prisma.JobMatchWhereInput = { userId, job: activeJobFilter };
  const [stats, strongMatchCount, goodMatchCount, availableJobs, creditsRemaining] =
    await Promise.all([
      db().jobMatch.aggregate({
        where,
        _count: true,
        _avg: { score: true },
        _max: { updatedAt: true },
      }),
      db().jobMatch.count({ where: { ...where, recommendation: 'STRONG_MATCH' } }),
      db().jobMatch.count({ where: { ...where, recommendation: 'GOOD_MATCH' } }),
      db().job.count({ where: activeJobFilter }),
      balance(userId),
    ]);
  const totalMatched = typeof stats._count === 'number' ? stats._count : 0;
  const rawAvg =
    typeof stats._avg?.score === 'number' && Number.isFinite(stats._avg.score)
      ? Math.round(stats._avg.score)
      : 0;
  return MatchSummarySchema.parse({
    totalMatched,
    strongMatchCount,
    goodMatchCount,
    averageScore: Math.max(0, Math.min(100, rawAvg)),
    lastComputedAt: stats._max?.updatedAt?.toISOString() ?? null,
    availableJobs,
    preferredMinimum: candidate.preference.minMatchScore,
    hasCandidateEvidence: hasEvidence(candidate),
    aiEnabled: !!provider(),
    creditsRemaining,
  });
}
const running = new Set<string>();
export async function score(userId: string, q: MatchCandidateJobsRequest) {
  if (running.has(userId)) throw new AppError(409, 'MATCH_BUSY', 'Scoring is already running.');
  running.add(userId);
  try {
    return await run(userId, q);
  } finally {
    running.delete(userId);
  }
}
async function run(userId: string, q: MatchCandidateJobsRequest): Promise<MatchRunDto> {
  const candidate = await snapshot(userId, q.resumeId, q.roleQuery);
  const min = q.minScore ?? candidate.preference.minMatchScore;
  const take = q.limit ?? q.jobIds?.length ?? 10;
  let jobs = [];
  const activeRole = q.roleQuery?.trim() || candidate.titles[0]?.trim() || '';
  if (q.roleQuery && !q.jobIds) {
    const candidates = await db().job.findMany({
      where: {
        ...activeJobs(userId),
        OR: roleSearchWhere(q.roleQuery, (t) => ({ title: contains(t) }), keyword),
      },
      take: 500,
      orderBy: [
        { postedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
        { id: 'asc' },
      ],
    });
    jobs = candidates
      .map((row) => ({ row, rel: evaluateRoleRelevance(row, q.roleQuery!) }))
      .filter(({ rel }) => rel.relevant)
      .sort((a, b) => b.rel.score - a.rel.score)
      .slice(0, take)
      .map(({ row }) => row);
  } else if (!q.jobIds && activeRole) {
    const pool = await db().job.findMany({
      where: activeJobs(userId),
      take: 500,
      orderBy: [
        { postedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
        { id: 'asc' },
      ],
    });
    const ranked = pool
      .map((row) => ({ row, rel: evaluateRoleRelevance(row, activeRole) }))
      .filter(({ rel }) => !rel.offDomain)
      .sort((a, b) => b.rel.score - a.rel.score);
    const relevant = ranked.filter(({ rel }) => rel.relevant);
    jobs = (relevant.length ? relevant : ranked).slice(0, take).map(({ row }) => row);
  } else {
    jobs = await db().job.findMany({
      where: { ...activeJobs(userId), ...(q.jobIds ? { id: { in: q.jobIds } } : {}) },
      take,
      orderBy: [
        { postedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
        { id: 'asc' },
      ],
    });
  }
  const model = candidate.emailVerified === false ? null : provider();
  const paid = !!model?.startsWith('openai:') && candidate.emailVerified !== false;
  const quota = !model ? 0 : paid ? await balance(userId) : jobs.length;
  const existing = await db().jobMatch.findMany({
    where: { userId, jobId: { in: jobs.map((j) => j.id) } },
  });
  for (const row of existing) assertOwnership(userId, row);
  const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const base = digest(['v1', candidate, model]);
  let aboveMinimum = 0;
  const changes = jobs.flatMap((job) => {
    const {
      id,
      title,
      description,
      skills,
      requirements,
      location,
      salaryMin,
      salaryMax,
      salaryCurrency,
    } = job;
    const inputHash = digest([
      base,
      id,
      title,
      description,
      skills,
      requirements,
      location,
      salaryMin,
      salaryMax,
      salaryCurrency,
    ]);
    const previous = existing.find((row) => row.jobId === id);
    if (!q.forceRecalculate && previous?.inputHash === inputHash) {
      if (previous.score >= min) aboveMinimum++;
      return [];
    }
    const result = evaluate(candidate, job);
    if (result.score >= min) aboveMinimum++;
    return [{ jobId: id, title, result, inputHash }];
  });
  const eligible = changes
    .filter(
      ({ result: r }) =>
        hasEvidence(candidate) &&
        r.matchedSkills.length + r.missingSkills.length > 0 &&
        JSON.stringify(r).length < 4000,
    )
    .slice(0, quota);
  const reviews = await reviewBatch(eligible);
  if (changes.length)
    await db().$transaction(
      async (tx) => {
        await lock(tx, userId);
        if (paid && reviews.size) {
          if (!(await debit(tx, userId, reviews.size, 'Verified match reviews'))) reviews.clear();
        }
        for (const change of changes) {
          const { jobId, inputHash } = change;
          const data = { inputHash, ...(reviews.get(eligible.indexOf(change)) ?? change.result) };
          await tx.jobMatch.upsert({
            where: { userId_jobId: { userId, jobId } },
            create: { userId, jobId, ...data },
            update: data,
          });
        }
      },
      { timeout: 60000 },
    );
  const strong = changes.filter(
    (c) => c.result.score >= 80 && (existing.find((r) => r.jobId === c.jobId)?.score ?? 0) < 80,
  );
  if (strong.length)
    notify(
      userId,
      'Strong matches found',
      strong.length === 1
        ? strong[0]!.title + ' scored ' + strong[0]!.result.score + '%.'
        : strong.length + ' jobs scored at least 80%.',
    );
  return {
    evaluated: jobs.length,
    computed: changes.length,
    reused: jobs.length - changes.length,
    aboveMinimum,
    creditsUsed: paid ? reviews.size : 0,
    aiEvaluated: reviews.size,
    guidance: !jobs.length
      ? q.roleQuery
        ? 'No active jobs matched "' + q.roleQuery + '". Try Quick Search or another keyword.'
        : 'No active jobs found. Sync a job source first.'
      : !hasEvidence(candidate)
        ? 'Add skills or a resume for more accurate results.'
        : null,
  };
}
