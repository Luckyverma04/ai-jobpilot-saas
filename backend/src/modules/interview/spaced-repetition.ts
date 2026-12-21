import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type {
  DueReviewsResponseDto,
  GradeReviewRequestDto,
  GradeReviewResponseDto,
  InterviewReviewItemDto,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { canonicalSkillKey } from '../jobs/relevance.js';

export type Sm2State = {
  ease: number;
  intervalDays: number;
  repetitions: number;
  lapses: number;
};

export function computeSm2Next(
  prev: Sm2State,
  score: number,
  now = new Date(),
): Sm2State & { dueAt: Date } {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const q =
    clamped >= 90 ? 5 : clamped >= 75 ? 4 : clamped >= 60 ? 3 : clamped >= 40 ? 2 : clamped >= 20 ? 1 : 0;

  const ease = Math.max(
    1.3,
    Math.min(5, +(prev.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))).toFixed(2)),
  );

  let repetitions = prev.repetitions;
  let lapses = prev.lapses;
  let intervalDays = prev.intervalDays;
  let dueAt: Date;

  if (q < 3) {
    repetitions = 0;
    lapses += 1;
    intervalDays = 1;
    // Very weak answers (<40) surface earlier than borderline weak answers (40-59).
    const delayMs = clamped < 40 ? 12 * 3_600_000 : 24 * 3_600_000;
    dueAt = new Date(now.getTime() + delayMs);
  } else {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.round(prev.intervalDays * ease));
    repetitions += 1;
    dueAt = new Date(now.getTime() + intervalDays * 86_400_000);
  }

  return { ease, intervalDays, repetitions, lapses, dueAt };
}

function mapReviewItem(
  row: {
    id: string;
    userId: string;
    questionId: string | null;
    conceptKey: string;
    promptText: string;
    topic: string;
    expectedConcepts: string[];
    ease: number;
    intervalDays: number;
    repetitions: number;
    lapses: number;
    lastScore: number | null;
    dueAt: Date;
    lastReviewedAt: Date | null;
  },
  userId: string,
  now = new Date(),
): InterviewReviewItemDto {
  assertOwnership(userId, row);
  return {
    id: row.id,
    questionId: row.questionId,
    conceptKey: row.conceptKey,
    promptText: row.promptText,
    topic: row.topic,
    expectedConcepts: row.expectedConcepts,
    ease: row.ease,
    intervalDays: row.intervalDays,
    repetitions: row.repetitions,
    lapses: row.lapses,
    lastScore: row.lastScore,
    dueAt: row.dueAt.toISOString(),
    lastReviewedAt: row.lastReviewedAt ? row.lastReviewedAt.toISOString() : null,
    isDue: row.dueAt.getTime() <= now.getTime(),
  };
}

export async function recordEvaluationIntoReviewQueue(
  tx: Prisma.TransactionClient,
  userId: string,
  params: {
    questionId: string | null;
    promptText: string;
    topic: string;
    expectedConcepts: string[];
    score: number;
    now?: Date;
  },
): Promise<void> {
  const now = params.now ?? new Date();
  const rawConcept = params.questionId
    ? `q:${params.questionId}`
    : `c:${canonicalSkillKey(params.topic || params.promptText.slice(0, 60))}`;
  const conceptKey = rawConcept.slice(0, 160);

  const existing = await tx.interviewReviewItem.findUnique({
    where: { userId_conceptKey: { userId, conceptKey } },
  });

  if (existing) {
    assertOwnership(userId, existing);
    const next = computeSm2Next(
      {
        ease: existing.ease,
        intervalDays: existing.intervalDays,
        repetitions: existing.repetitions,
        lapses: existing.lapses,
      },
      params.score,
      now,
    );
    await tx.interviewReviewItem.update({
      where: { id: existing.id, userId },
      data: {
        ease: next.ease,
        intervalDays: next.intervalDays,
        repetitions: next.repetitions,
        lapses: next.lapses,
        lastScore: params.score,
        dueAt: next.dueAt,
        lastReviewedAt: now,
        ...(params.questionId && !existing.questionId ? { questionId: params.questionId } : {}),
      },
    });
    return;
  }

  const next = computeSm2Next(
    { ease: 2.5, intervalDays: 1, repetitions: 0, lapses: 0 },
    params.score,
    now,
  );
  await tx.interviewReviewItem.create({
    data: {
      id: randomUUID(),
      userId,
      questionId: params.questionId,
      conceptKey,
      promptText: params.promptText.slice(0, 2000),
      topic: (params.topic || 'General').slice(0, 120),
      expectedConcepts: params.expectedConcepts.slice(0, 20),
      ease: next.ease,
      intervalDays: next.intervalDays,
      repetitions: next.repetitions,
      lapses: next.lapses,
      lastScore: params.score,
      dueAt: next.dueAt,
      lastReviewedAt: now,
    },
  });
}

export async function listDueReviews(userId: string, limit = 10): Promise<DueReviewsResponseDto> {
  const safeLimit = Math.max(1, Math.min(20, limit));
  const now = new Date();
  const [dueRows, dueCount, totalCount] = await Promise.all([
    db().interviewReviewItem.findMany({
      where: { userId, dueAt: { lte: now } },
      orderBy: [{ dueAt: 'asc' }, { lastScore: 'asc' }],
      take: safeLimit,
    }),
    db().interviewReviewItem.count({ where: { userId, dueAt: { lte: now } } }),
    db().interviewReviewItem.count({ where: { userId } }),
  ]);

  return {
    items: dueRows.map((row) => mapReviewItem(row, userId, now)),
    dueCount,
    totalCount,
  };
}

export async function gradeReviewItem(
  userId: string,
  reviewId: string,
  input: GradeReviewRequestDto,
): Promise<GradeReviewResponseDto> {
  const now = new Date();
  const row = await db().interviewReviewItem.findFirst({
    where: { id: reviewId, userId },
  });
  if (!row) {
    throw new AppError(404, 'REVIEW_ITEM_NOT_FOUND', 'Review item was not found.');
  }
  assertOwnership(userId, row);

  const next = computeSm2Next(
    {
      ease: row.ease,
      intervalDays: row.intervalDays,
      repetitions: row.repetitions,
      lapses: row.lapses,
    },
    input.score,
    now,
  );

  const updated = await db().interviewReviewItem.update({
    where: { id: row.id, userId },
    data: {
      ease: next.ease,
      intervalDays: next.intervalDays,
      repetitions: next.repetitions,
      lapses: next.lapses,
      lastScore: input.score,
      dueAt: next.dueAt,
      lastReviewedAt: now,
    },
  });

  return {
    item: mapReviewItem(updated, userId, now),
    nextDueInDays: updated.intervalDays,
  };
}
