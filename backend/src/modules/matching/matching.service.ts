import { AI_CREDIT_COSTS, releaseCredits, reserveCredits, settleCredits } from '../billing/ledger.js';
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
import { db, lock, withReadFallback } from '../auth/session.js';
import {
  catalog,
  include,
  present,
  type PresentContext,
} from '../jobs/jobs.service.js';
import { ranking } from '../jobs/priority.js';
import {candidateIds,rankedPage} from '../jobs/search.js';
import { evaluateRoleRelevance } from '../jobs/relevance.js';
import { readPreferences } from '../job-preferences/preferences.service.js';
import {
  markCheckpointCompleted,
  recordRecoverableCheckpoint,
} from '../ai/checkpoints.js';
import { activeFailureReasonAsync } from '../ai/provider.js';
import { aiRoute, currentPrivacyReason, privacyReasonOf } from '../ai/privacy.js';
import { GeminiPoolExhaustedError } from '../ai/geminiPool.js';
import { env } from '../../config/env.js';
import { snapshot, hasEvidence } from './candidate.js';
import { evaluate, recency, type Evaluation } from './engine.js';
import { providerAsync, reviewBatchWithMeta } from './review.js';
import { GMAIL_SOURCE } from '../ingestion/saveJobs.js';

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

function dto(
  userId: string,
  row: Prisma.JobMatchGetPayload<{ include: ReturnType<typeof join> }>,
  context?: PresentContext,
) {
  assertOwnership(userId, row);
  const { job, createdAt: _created, updatedAt, inputHash: _hash, ...rest } = row;
  const listing = present(userId, job, context);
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
  const pref = await readPreferences(userId);
  const minScore = q.minScore ?? 0;
  const {ids:slice,total,related,context}=await rankedPage(userId,pref.jobTitles,{kind:'matches',query:q},{replica:true});
  const rows = await withReadFallback((client) =>
    client.jobMatch.findMany({
      where: {userId,job:activeJobs(userId),jobId:{in:slice}},
      include: { job: true },
    }),
  );
  rows.sort((a, b) => slice.indexOf(a.jobId) - slice.indexOf(b.jobId));
  return {
    items: rows.map((row) =>
      dto(userId, { ...row, job: { ...row.job, ...related.get(row.jobId)! } }, context),
    ),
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
  const aiEnabled = !!(await providerAsync(userId));
  const privacyReason = env.ENABLE_MATCH_AI ? await currentPrivacyReason(userId) : null;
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
    ...(privacyReason ? { privacyReason } : {}),
  });
}
const MATCH_LEASE_TTL_MS = 15 * 60 * 1000;
const MATCH_INSTANCE_PREFIX = (process.env.VERCEL_REGION || process.env.HOSTNAME || 'node').slice(0, 64);

export async function score(
  userId: string,
  q: MatchCandidateJobsRequest,
  internalOptions?: {
    skipRunCount?: boolean;
    quiet?: boolean;
    requireScheduled?: boolean;
    operationId?: string;
  },
) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + MATCH_LEASE_TTL_MS);
  const instanceId = `${MATCH_INSTANCE_PREFIX}:${randomUUID()}`.slice(0, 120);
  const acquired = await db().$queryRaw<{ userId: string }[]>`
    INSERT INTO "MatchRunLease" ("userId", "startedAt", "expiresAt", "instanceId")
    VALUES (${userId}::uuid, ${now}, ${expiresAt}, ${instanceId})
    ON CONFLICT ("userId") DO UPDATE
    SET "startedAt" = EXCLUDED."startedAt",
        "expiresAt" = EXCLUDED."expiresAt",
        "instanceId" = EXCLUDED."instanceId"
    WHERE "MatchRunLease"."expiresAt" <= ${now}
    RETURNING "userId"
  `;
  if (acquired.length === 0) throw new AppError(409, 'MATCH_BUSY', 'Scoring is already running.');
  try {
    await takeSlot();
    try {
      return await run(userId, q, internalOptions);
    } finally {
      releaseSlot();
    }
  } finally {
    await db()
      .$executeRaw`DELETE FROM "MatchRunLease" WHERE "userId" = ${userId}::uuid AND "instanceId" = ${instanceId}`
      .catch(() => {});
  }
}

// Scoring is CPU-bound, so running more at once in one server only makes every run wait longer
// for a database connection until they time out. Runs past the limit wait their turn instead,
// and give a clear "busy" answer if the line does not clear well inside the request deadline.
const MAX_PARALLEL_RUNS = 4;
const MAX_QUEUE_WAIT_MS = 40_000;
let activeRuns = 0;
const waitingRuns: Array<() => void> = [];
function takeSlot(): Promise<void> {
  if (activeRuns < MAX_PARALLEL_RUNS) {
    activeRuns++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const start = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const at = waitingRuns.indexOf(start);
      if (at >= 0) waitingRuns.splice(at, 1);
      reject(
        new AppError(503, 'MATCH_QUEUE_FULL', 'Many people are matching right now. Try again in a minute.'),
      );
    }, MAX_QUEUE_WAIT_MS);
    waitingRuns.push(start);
  });
}
function releaseSlot() {
  const next = waitingRuns.shift();
  if (next) next(); // the slot passes straight to the next run
  else activeRuns--;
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
    quiet?: boolean;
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
    const candidates = await db().job.findMany({
      where: { ...activeJobs(userId), id: { in: await candidateIds(userId,targetTitles,q.roleQuery) } },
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
        id: { in: await candidateIds(userId,targetTitles) },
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
  const model = candidate.emailVerified === false ? null : await providerAsync(userId);
  // A privacy block is not a provider failure: it is reported to the user and never queued for retry.
  let privacyReason =
    candidate.emailVerified !== false && env.ENABLE_MATCH_AI && !model
      ? privacyReasonOf(await aiRoute(userId, 'PERSONAL'))
      : null;
  const aiUnavailableFailure =
    candidate.emailVerified !== false && env.ENABLE_MATCH_AI && !model && !privacyReason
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
  // Jobs found in a mailbox are private, so they are scored by rules and never sent to an AI provider.
  const mailbox = await db().jobSource.findUnique({
    where: { type_baseUrl: GMAIL_SOURCE },
    select: { id: true },
  });
  const rulesOnly = new Set(
    jobs.filter((job) => mailbox && job.sourceId === mailbox.id).map((job) => job.id),
  );
  const eligible = changes
    .filter(
      ({ jobId, result: r }) =>
        !rulesOnly.has(jobId) &&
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
  if (replay && replay.status !== 'RELEASED') throw new AppError(409, 'MATCH_ALREADY_COMPLETED', 'This batch was already charged. Refresh matches.');
  const checkpointTargetId = q.resumeId ?? 'default';
  let reviewOutcome: Awaited<ReturnType<typeof reviewBatchWithMeta>> = {
    accepted: new Map<number, Evaluation>(),
    vendor: null,
    model: null,
    aiFailure: null,
  };
  let thrownPoolError: unknown = null;
  // Reserve the batch credit before the provider call so parallel runs cannot overspend.
  let reserved = false;
  if (eligible.length) {
    const reservation = await reserveCredits(userId, AI_CREDIT_COSTS.AI_MATCH_REVIEW_BATCH, {
      idempotencyKey,
      operation: 'MATCH_REVIEW',
      description: 'AI match review batch',
    });
    if (reservation.reserved && reservation.existing)
      throw new AppError(409, 'MATCH_ALREADY_COMPLETED', 'This batch was already charged. Refresh matches.');
    reserved = reservation.reserved;
  }
  if (eligible.length && reserved) {
    try {
      reviewOutcome = await reviewBatchWithMeta(eligible, { userId, pool: quota.pool });
    } catch (err) {
      if (!(err instanceof GeminiPoolExhaustedError))
        await releaseCredits(userId, idempotencyKey).catch(() => {});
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
  privacyReason ??= reviewOutcome.aiFailure?.reason ?? null;
  const reviewByJobId = new Map<string, Evaluation>();
  for (const [idx, reviewed] of reviewOutcome.accepted.entries()) {
    const target = eligible[idx];
    if (target) reviewByJobId.set(target.jobId, reviewed);
  }
  let creditsUsed = 0;
  // Keep the reservation only when an AI review is actually persisted.
  const chargeAi = reserved && reviewByJobId.size > 0 && changes.length > 0;
  if (reserved && !chargeAi) await releaseCredits(userId, idempotencyKey).catch(() => {});
  if (changes.length)
    try {
      await db().$transaction(
      async (tx) => {
        await lock(tx, userId);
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
    } catch (err) {
      if (chargeAi) await releaseCredits(userId, idempotencyKey).catch(() => {});
      throw err;
    }
  if (chargeAi) {
    await settleCredits(userId, idempotencyKey, {
      vendor: reviewOutcome.vendor ?? 'ai',
      model: reviewOutcome.model ?? model ?? 'unknown',
    });
    creditsUsed = AI_CREDIT_COSTS.AI_MATCH_REVIEW_BATCH;
  }
  const strong = changes.filter(
    (c) => c.result.score >= 80 && (existing.find((r) => r.jobId === c.jobId)?.score ?? 0) < 80,
  );
  if (strong.length && !internalOptions?.quiet)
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
      .filter(({ jobId, result: r }) => !rulesOnly.has(jobId) && r.matchedSkills.length + r.missingSkills.length > 0)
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
    ...(privacyReason ? { privacyReason } : {}),
    guidance: !jobs.length
      ? q.roleQuery
        ? 'No active jobs matched "' + q.roleQuery + '". Try Quick Search or another keyword.'
        : 'No active jobs found. Sync a job source first.'
      : !hasEvidence(candidate)
        ? 'Add skills or a resume for more accurate results.'
        : null,
  };
}
