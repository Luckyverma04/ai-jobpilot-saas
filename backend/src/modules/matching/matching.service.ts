import { AI_CREDIT_COSTS, debit } from '../billing/ledger.js';
import { consumeMatchRunQuota } from '../billing/entitlements.js';
import { notify } from '../notifications/notifications.service.js';
import { createHash, randomUUID } from 'node:crypto';
import { MatchSummarySchema, type ScoreBreakdownDto } from '@jobpilot/shared';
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
  candidateIds,
  priorityFields,
  rankJobs,
  contains,
  remote,
  keyword,
  company,
  location,
  include,
  present,
} from '../jobs/jobs.service.js';
import { ranking } from '../jobs/priority.js';
import { evaluateRoleRelevance, roleSearchWhere } from '../jobs/relevance.js';
import { preferences } from '../job-preferences/preferences.service.js';
import {
  markCheckpointCompleted,
  recordRecoverableCheckpoint,
} from '../ai/checkpoints.js';
import { activeFailureReasonAsync } from '../ai/provider.js';
import { GeminiPoolExhaustedError } from '../ai/geminiPool.js';
import { env } from '../../config/env.js';
import { snapshot, hasEvidence } from './candidate.js';
import { evaluate, recency, type Evaluation } from './engine.js';
import { providerAsync, reviewBatchWithMeta } from './review.js';

const activeJobs = (userId: string) => ({ ...catalog(userId), isExpired: false });
const join = (userId: string) => ({ job: { include: include(userId) } });

function parseDimScore(explanation: string, label: string, alignedBool?: boolean): number | null {
  const precise = explanation.match(
    new RegExp('(?:^|[.] )' + label + ': (?:aligned|not aligned|unknown) [(]([0-9]{1,3})%[)]', 'i'),
  );
  if (precise) return Number(precise[1]);
  if (alignedBool === true) return 100;
  const lower = explanation.toLowerCase();
  if (lower.includes(label + ': aligned')) return 100;
  if (lower.includes(label + ': unknown')) return null;
  if (lower.includes(label + ': not aligned')) return 0;
  return null;
}

function deriveInsights(row: Prisma.JobMatchGetPayload<{ include: ReturnType<typeof join> }>): {
  whyMatched: string[];
  scoreBreakdown: ScoreBreakdownDto;
} {
  const {
    matchedSkills,
    missingSkills,
    skillMatchPct,
    experienceMatch,
    locationMatch,
    salaryMatch,
    explanation,
    job,
  } = row;
  const totalSkills = matchedSkills.length + missingSkills.length;
  const whyMatched: string[] = [];
  if (matchedSkills.length > 0) {
    whyMatched.push(
      `Matched ${matchedSkills.length} of ${totalSkills} skills (${skillMatchPct}%): ${matchedSkills.slice(0, 5).join(', ')}${matchedSkills.length > 5 ? ` +${matchedSkills.length - 5} more` : ''}`,
    );
  }
  const roleScore = parseDimScore(explanation, 'role');
  if (roleScore === 100) whyMatched.push(`Role title aligns with your target profile`);
  if (roleScore != null && roleScore >= 65 && roleScore < 100)
    whyMatched.push('Related title · ' + roleScore + '% role fit');
  if (missingSkills.length)
    whyMatched.push('Check evidence for ' + missingSkills.slice(0, 3).join(', '));
  if (parseDimScore(explanation, 'experience') === 0)
    whyMatched.push('Required experience exceeds your recorded experience.');
  if (locationMatch) whyMatched.push(`Location & work mode aligned (${job.location || 'Remote'})`);
  if (experienceMatch) whyMatched.push('Experience level matches your background');
  if (salaryMatch) whyMatched.push('Compensation aligns with your salary target');
  let recencyScore: number | null = null;
  if (job.postedAt) {
    const ageDays = Math.max(0, (Date.now() - job.postedAt.getTime()) / 86400000);
    if (ageDays <= 7) {
      recencyScore = 100;
      whyMatched.push('Posted within the last 7 days');
    } else if (ageDays <= 21) {
      recencyScore = 80;
      whyMatched.push('Posted within the last 3 weeks');
    } else if (ageDays <= 45) {
      recencyScore = 55;
    } else {
      recencyScore = 25;
    }
  }
  const highlight = matchedSkills.find((skill) =>
    explanation.includes('Evidence to highlight: ' + skill + '.'),
  );
  if (highlight) whyMatched.push('AI highlight: ' + highlight);
  if (!whyMatched.length) {
    whyMatched.push(
      totalSkills > 0
        ? `${matchedSkills.length} of ${totalSkills} skills matched`
        : 'Evaluated from job metadata and preferences',
    );
  }
  return {
    whyMatched,
    scoreBreakdown: {
      skills: skillMatchPct,
      role: roleScore,
      experience: parseDimScore(explanation, 'experience', experienceMatch),
      location: parseDimScore(explanation, 'location', locationMatch),
      salary: parseDimScore(explanation, 'salary', salaryMatch),
      recency: parseDimScore(explanation, 'recency') ?? recencyScore,
    },
  };
}

function dto(userId: string, row: Prisma.JobMatchGetPayload<{ include: ReturnType<typeof join> }>) {
  assertOwnership(userId, row);
  const { job, createdAt, updatedAt, inputHash, ...rest } = row;
  const listing = present(userId, job);
  const { whyMatched, scoreBreakdown } = deriveInsights(row);
  return {
    ...rest,
    computedAt: updatedAt,
    job: listing,
    isSaved: listing.isSaved,
    whyMatched,
    scoreBreakdown,
  };
}

export async function feed(userId: string, q: MatchFeedQuery) {
  const pref = await preferences(userId);
  const minScore = q.minScore ?? 0;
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
  const pool = await db().jobMatch.findMany({
    where,
    orderBy,
    select: { score: true, job: { select: priorityFields } },
  });
  const ids = await rankJobs(
    userId,
    pool.map((m) => m.job),
    pref.jobTitles,
    { ...q, includeAllRanks: true },
    q.sort === 'RELEVANCE',
  );
  if (q.sort === 'RELEVANCE') {
    // Preserve role and India priority within each score tier.
    const tiers = new Map(pool.map((m) => [m.job.id, Math.floor(m.score / 10)]));
    ids.sort((a, b) => tiers.get(b)! - tiers.get(a)!);
  }
  const total = ids.length,
    slice = ids.slice((q.page - 1) * q.limit, q.page * q.limit);
  const rows = await db().jobMatch.findMany({
    where: { ...where, jobId: { in: slice } },
    include: join(userId),
  });
  rows.sort((a, b) => slice.indexOf(a.jobId) - slice.indexOf(b.jobId));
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
  const aiEnabled = !!(await providerAsync());
  return MatchSummarySchema.parse({
    totalMatched,
    strongMatchCount,
    goodMatchCount,
    averageScore: Math.max(0, Math.min(100, rawAvg)),
    lastComputedAt: stats._max?.updatedAt?.toISOString() ?? null,
    availableJobs,
    preferredMinimum: candidate.preference.minMatchScore,
    hasCandidateEvidence: hasEvidence(candidate),
    aiEnabled,
    creditsRemaining,
  });
}
const running = new Set<string>();
export async function score(
  userId: string,
  q: MatchCandidateJobsRequest,
  internalOptions?: {
    skipRunCount?: boolean;
    requireScheduled?: boolean;
    operationId?: string;
  },
) {
  if (running.has(userId)) throw new AppError(409, 'MATCH_BUSY', 'Scoring is already running.');
  running.add(userId);
  try {
    return await run(userId, q, internalOptions);
  } finally {
    running.delete(userId);
  }
}

function toPersistenceFields(result: Evaluation) {
  const { whyMatched: _why, scoreBreakdown: _breakdown, ...persisted } = result;
  return persisted;
}

async function run(
  userId: string,
  q: MatchCandidateJobsRequest,
  internalOptions?: {
    skipRunCount?: boolean;
    requireScheduled?: boolean;
    operationId?: string;
  },
): Promise<MatchRunDto> {
  const quota = await consumeMatchRunQuota(userId, {
    skipRunCount: internalOptions?.skipRunCount,
    requireScheduled: internalOptions?.requireScheduled,
  });
  const candidate = await snapshot(userId, q.resumeId, q.roleQuery);
  const min = q.minScore ?? candidate.preference.minMatchScore;
  const maxAllowedJobs = quota.entitlements.maxJobsPerMatchRun;
  const take = Math.min(q.limit ?? q.jobIds?.length ?? maxAllowedJobs, maxAllowedJobs);
  let jobs = [];
  const targetTitles = q.roleQuery?.trim()
    ? [q.roleQuery.trim()]
    : candidate.titles.filter((t) => t.trim());
  const rank = ranking(targetTitles);
  if (q.roleQuery && !q.jobIds) {
    const scope = {
      ...activeJobs(userId),
      OR: roleSearchWhere(q.roleQuery, (t) => ({ title: contains(t) }), keyword),
    };
    const candidates = await db().job.findMany({
      where: { ...activeJobs(userId), id: { in: await candidateIds(userId, scope, targetTitles) } },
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
      .sort((a, b) => rank(b.row) - rank(a.row) || b.rel.score - a.rel.score)
      .slice(0, take)
      .map(({ row }) => row);
  } else if (!q.jobIds) {
    const pool = await db().job.findMany({
      where: {
        ...activeJobs(userId),
        id: { in: await candidateIds(userId, activeJobs(userId), targetTitles) },
      },
      take: 500,
      orderBy: [
        { postedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
        { id: 'asc' },
      ],
    });
    const ranked = pool
      .map((row) => {
        if (!targetTitles.length) return { row, score: 0, relevant: true, offDomain: false };
        const evals = targetTitles.map((t) => evaluateRoleRelevance(row, t));
        const best = evals.reduce((acc, cur) => (cur.score > acc.score ? cur : acc));
        const anyRelevant = evals.some((e) => e.relevant);
        const allOffDomain = evals.every((e) => e.offDomain);
        return { row, score: best.score, relevant: anyRelevant, offDomain: allOffDomain };
      })
      .filter((entry) => !entry.offDomain)
      .sort((a, b) => rank(b.row) - rank(a.row) || b.score - a.score);
    const relevant = ranked.filter((entry) => entry.relevant);
    jobs = (relevant.length ? relevant : ranked).slice(0, take).map((entry) => entry.row);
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
  const model = candidate.emailVerified === false ? null : await providerAsync();
  const aiUnavailableFailure =
    candidate.emailVerified !== false && env.ENABLE_MATCH_AI && !model
      ? await activeFailureReasonAsync()
      : null;
  const creditsAvailable = model ? await balance(userId) : 0;
  const canChargeAiBatch = !!model && creditsAvailable >= AI_CREDIT_COSTS.AI_MATCH_REVIEW_BATCH;
  const existing = await db().jobMatch.findMany({
    where: { userId, jobId: { in: jobs.map((j) => j.id) } },
  });
  for (const row of existing) assertOwnership(userId, row);
  const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const base = digest(['v7', candidate, model]);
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
      employmentType,
      experienceLevel,
      postedAt,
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
      employmentType,
      experienceLevel,
      postedAt?.toISOString() ?? null,
      recency(job).score,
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
  const aiCap = canChargeAiBatch ? 20 : 0;
  const eligible = changes
    .filter(
      ({ result: r }) =>
        hasEvidence(candidate) &&
        r.matchedSkills.length + r.missingSkills.length > 0 &&
        JSON.stringify(toPersistenceFields(r)).length < 4000,
    )
    .sort((a, b) => b.result.score - a.result.score)
    .slice(0, aiCap);
  const idempotencyKey = 'match-batch:' + (internalOptions?.operationId ?? randomUUID());
  const replay = internalOptions?.operationId && await db().aiOperationLedger.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
  });
  if (replay) throw new AppError(409, 'MATCH_ALREADY_COMPLETED', 'This batch was already charged. Refresh matches.');
  const checkpointTargetId = q.resumeId ?? 'default';
  let reviewOutcome: Awaited<ReturnType<typeof reviewBatchWithMeta>> = {
    accepted: new Map<number, Evaluation>(),
    vendor: null,
    model: null,
    aiFailure: null,
  };
  let thrownPoolError: unknown = null;
  if (eligible.length) {
    try {
      reviewOutcome = await reviewBatchWithMeta(eligible, { userId, pool: quota.pool });
    } catch (err) {
      if (err instanceof GeminiPoolExhaustedError) {
        thrownPoolError = err;
        reviewOutcome = {
          accepted: new Map<number, Evaluation>(),
          vendor: null,
          model: null,
          aiFailure: {
            errorKind: 'QUOTA',
            httpStatus: 503,
            vendor: 'gemini',
            message: err.message,
          },
        };
      } else {
        throw err;
      }
    }
  }
  const reviewByJobId = new Map<string, Evaluation>();
  for (const [idx, reviewed] of reviewOutcome.accepted.entries()) {
    const target = eligible[idx];
    if (target) reviewByJobId.set(target.jobId, reviewed);
  }
  let creditsUsed = 0;
  if (changes.length)
    await db().$transaction(
      async (tx) => {
        await lock(tx, userId);
        if (reviewByJobId.size) {
          const ok = await debit(
            tx,
            userId,
            AI_CREDIT_COSTS.AI_MATCH_REVIEW_BATCH,
            'AI match review batch',
            {
              idempotencyKey,
              operation: 'MATCH_REVIEW',
              vendor: reviewOutcome.vendor ?? 'ai',
              model: reviewOutcome.model ?? model ?? 'unknown',
            },
          );
          if (ok) creditsUsed = AI_CREDIT_COSTS.AI_MATCH_REVIEW_BATCH;
          else reviewByJobId.clear();
        }
        // One parameterized write keeps large match runs within the transaction deadline.
        const now = new Date();
        const batch = JSON.stringify(
          changes.map(({ jobId, inputHash, result }) => ({
            ...toPersistenceFields(reviewByJobId.get(jobId) ?? result),
            id: randomUUID(),
            userId,
            jobId,
            inputHash,
            createdAt: now,
            updatedAt: now,
          })),
        );
        await tx.$executeRaw`INSERT INTO "JobMatch"
SELECT * FROM jsonb_populate_recordset(NULL::"JobMatch",${batch}::jsonb)
ON CONFLICT ("userId","jobId") DO UPDATE SET
"inputHash"=EXCLUDED."inputHash","score"=EXCLUDED."score","skillMatchPct"=EXCLUDED."skillMatchPct",
"matchedSkills"=EXCLUDED."matchedSkills","missingSkills"=EXCLUDED."missingSkills",
"experienceMatch"=EXCLUDED."experienceMatch","locationMatch"=EXCLUDED."locationMatch",
"salaryMatch"=EXCLUDED."salaryMatch","explanation"=EXCLUDED."explanation",
"engineMode"=EXCLUDED."engineMode","recommendation"=EXCLUDED."recommendation","updatedAt"=EXCLUDED."updatedAt"`;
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
  if (eligible.length) {
    if (reviewOutcome.vendor && reviewByJobId.size > 0) {
      await markCheckpointCompleted(userId, 'MATCH_REVIEW', checkpointTargetId);
    } else if (reviewOutcome.aiFailure) {
      await recordRecoverableCheckpoint({
        userId,
        operation: 'MATCH_REVIEW',
        targetId: checkpointTargetId,
        completedSteps: ['DETERMINISTIC_SCORE'],
        failedStep: 'AI_MATCH_REVIEW',
        errorKind: reviewOutcome.aiFailure.errorKind,
        httpStatus: reviewOutcome.aiFailure.httpStatus,
        vendor: reviewOutcome.aiFailure.vendor,
        errorMessage: reviewOutcome.aiFailure.message,
        context: {
          ...(q.resumeId ? { resumeId: q.resumeId } : {}),
          ...(q.roleQuery ? { roleQuery: q.roleQuery } : {}),
          minScore: min,
          jobIds: eligible.map((e) => e.jobId),
        },
      });
    }
  } else if (aiUnavailableFailure && changes.length && hasEvidence(candidate)) {
    const recoverableIds = changes
      .filter(({ result: r }) => r.matchedSkills.length + r.missingSkills.length > 0)
      .slice(0, 20)
      .map(({ jobId }) => jobId);
    if (recoverableIds.length) {
      await recordRecoverableCheckpoint({
        userId,
        operation: 'MATCH_REVIEW',
        targetId: checkpointTargetId,
        completedSteps: ['DETERMINISTIC_SCORE'],
        failedStep: 'AI_MATCH_REVIEW',
        errorKind: aiUnavailableFailure.errorKind,
        httpStatus: aiUnavailableFailure.httpStatus,
        vendor: aiUnavailableFailure.vendor,
        errorMessage: aiUnavailableFailure.message,
        context: {
          ...(q.resumeId ? { resumeId: q.resumeId } : {}),
          ...(q.roleQuery ? { roleQuery: q.roleQuery } : {}),
          minScore: min,
          jobIds: recoverableIds,
        },
      });
    }
  }
  if (thrownPoolError) throw thrownPoolError;
  return {
    evaluated: jobs.length,
    computed: changes.length,
    reused: jobs.length - changes.length,
    aboveMinimum,
    creditsUsed,
    aiEvaluated: reviewByJobId.size,
    guidance: !jobs.length
      ? q.roleQuery
        ? 'No active jobs matched "' + q.roleQuery + '". Try Quick Search or another keyword.'
        : 'No active jobs found. Sync a job source first.'
      : !hasEvidence(candidate)
        ? 'Add skills or a resume for more accurate results.'
        : null,
  };
}
