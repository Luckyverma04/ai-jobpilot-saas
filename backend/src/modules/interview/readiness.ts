import type { ReadinessTrendResponseDto } from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { readiness } from './progress.js';

function mean(values: number[]): number | null {
  return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
}

export async function computeUserReadinessSummary(userId: string) {
  const assessments = await db().interviewEvaluation.findMany({
    where: {
      userId,
      OR: [
        { session: { status: 'COMPLETED', userId } },
        { interviewSessionId: null, question: { userId } },
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 300,
    select: {
      score: true,
      createdAt: true,
      rubricType: true,
      isUncertain: true,
      interviewTurnId: true,
      questionId: true,
      turn: { select: { topic: true } },
      session: { select: { targetRole: true, jobId: true } },
      question: {
        select: {
          topic: true,
          questionSet: {
            select: { jobId: true, interviewProfile: { select: { targetRole: true } } },
          },
        },
      },
    },
  });

  const rows = assessments.flatMap((a) => {
    const id = a.questionId ?? a.interviewTurnId;
    return id
      ? [
          {
            id,
            dimension: a.rubricType,
            score: a.score,
            topic: a.turn?.topic ?? a.question?.topic ?? a.rubricType,
            role:
              a.session?.targetRole ??
              a.question?.questionSet?.interviewProfile?.targetRole ??
              '',
            job: a.session?.jobId ?? a.question?.questionSet?.jobId ?? null,
            date: a.createdAt.toISOString().slice(0, 10),
            limited: a.isUncertain,
          },
        ]
      : [];
  });

  const summary = readiness(rows);
  const byCategory: Record<string, number> = {};
  for (const dim of summary.dimensions) {
    byCategory[dim.name] = dim.score;
  }

  const byTopic = new Map<string, number[]>();
  for (const r of rows) {
    const list = byTopic.get(r.topic) ?? [];
    list.push(r.score);
    byTopic.set(r.topic, list);
  }
  const weakestAreas = [...byTopic.entries()]
    .map(([topic, scores]) => ({
      topic: topic.slice(0, 120),
      score: mean(scores) ?? 0,
      attempts: scores.length,
    }))
    .sort((a, b) => a.score - b.score || b.attempts - a.attempts)
    .slice(0, 3);

  const overall = summary.score ?? mean(rows.map((r) => r.score));

  return {
    overall,
    byCategory,
    assessmentCount: rows.length,
    weakestAreas,
  };
}

export async function refreshDailyReadinessSnapshot(userId: string): Promise<void> {
  const computed = await computeUserReadinessSummary(userId);
  if (computed.overall === null || computed.assessmentCount === 0) return;
  const date = new Date().toISOString().slice(0, 10);

  await db().interviewReadinessSnapshot.upsert({
    where: { userId_date: { userId, date } },
    create: {
      userId,
      date,
      overall: computed.overall,
      byCategory: computed.byCategory,
      assessmentCount: computed.assessmentCount,
    },
    update: {
      overall: computed.overall,
      byCategory: computed.byCategory,
      assessmentCount: computed.assessmentCount,
    },
  });
}

export async function getReadinessTrend(
  userId: string,
  days = 30,
): Promise<ReadinessTrendResponseDto> {
  const safeDays = Math.max(7, Math.min(90, days));
  await refreshDailyReadinessSnapshot(userId);

  const startDate = new Date(Date.now() - safeDays * 86_400_000).toISOString().slice(0, 10);
  const [snapshots, computed] = await Promise.all([
    db().interviewReadinessSnapshot.findMany({
      where: { userId, date: { gte: startDate } },
      orderBy: [{ date: 'asc' }],
      take: 90,
    }),
    computeUserReadinessSummary(userId),
  ]);

  const points = snapshots.map((s) => {
    const rawCat =
      s.byCategory && typeof s.byCategory === 'object' && !Array.isArray(s.byCategory)
        ? (s.byCategory as Record<string, unknown>)
        : {};
    const byCategory: Record<string, number> = {};
    for (const [k, v] of Object.entries(rawCat)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        byCategory[k] = Math.max(0, Math.min(100, Math.round(v)));
      }
    }
    return {
      date: s.date,
      overall: Math.max(0, Math.min(100, s.overall)),
      byCategory,
      assessmentCount: s.assessmentCount,
    };
  });

  const currentOverall =
    points.length > 0 ? points[points.length - 1]!.overall : computed.overall;
  const delta =
    points.length >= 2 ? points[points.length - 1]!.overall - points[0]!.overall : null;

  return {
    days: safeDays,
    currentOverall,
    delta,
    points,
    weakestAreas: computed.weakestAreas,
  };
}
