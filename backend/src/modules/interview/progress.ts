import { Router } from 'express';
import { actor, db } from '../auth/session.js';
import { usage, settings } from './controls.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { studyTask } from '@jobpilot/shared';
import { z } from 'zod';

type Evidence = {
  id: string;
  score: number;
  role: string;
  dimension: string;
  topic: string;
  job: string | null;
  date: string;
  limited: boolean;
};
function mean(values: number[]) {
  return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
}
export function readiness(input: Evidence[]) {
  // Input newest first. Repeating one question cannot increase the evidence count.
  const rows = [...new Map([...input].reverse().map((r) => [r.id, r])).values()];
  const dimensions = [...new Set(rows.map((r) => r.dimension))].map((name) => {
    const group = rows.filter((r) => r.dimension === name);
    const weight =
      group.some((r) => /senior|lead|architect/i.test(r.role)) && name === 'SYSTEM_DESIGN'
        ? 2
        : group.some((r) => /engineer|developer|sde/i.test(r.role)) &&
            ['TECHNICAL', 'CODING'].includes(name)
          ? 2
          : 1;
    return { name, score: mean(group.map((r) => r.score))!, count: group.length, weight };
  });
  const score =
    rows.length >= 3 && dimensions.length >= 2
      ? mean(dimensions.flatMap((d) => Array<number>(d.weight).fill(d.score)))
      : null;
  return { score, dimensions, count: rows.length, limited: rows.filter((r) => r.limited).length };
}
export const progress = Router();
progress.get(
  '/prompts',
  limit(40),
  endpoint(async () =>
    settings().bank
      ? settings()
          .prompts.split('\n')
          .map((x) => x.trim())
          .filter(Boolean)
      : [],
  ),
);
progress.get(
  '/analytics',
  limit(60),
  endpoint(async (req) => {
    const userId = actor(req).id;
    const meter = await usage(userId);
    const [assessments, plan, completed, history, practice, answered, practiced] =
      await Promise.all([
        db().interviewEvaluation.findMany({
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
        }),
        db().interviewLearningPlan.findUnique({ where: { userId }, select: { tasks: true } }),
        db().interviewSession.count({ where: { userId, status: 'COMPLETED' } }),
        db().interviewSession.findMany({
          where: { userId },
          orderBy: { createdAt: 'desc' },
          take: meter.limits.history,
          select: { id: true, status: true, targetRole: true, createdAt: true },
        }),
        db().interviewPracticeAttempt.findMany({
          where: { userId },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { exerciseId: true, createdAt: true },
        }),
        db().interviewTurn.count({
          where: { userId, isSkipped: false, candidateAnswer: { not: null } },
        }),
        db().interviewQuestion.count({ where: { userId, practicedAt: { not: null } } }),
      ]);
    const rows: Evidence[] = assessments.flatMap((a) => {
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
    const groups = (field: 'topic' | 'date') =>
      [...new Set(rows.map((r) => r[field]))].map((name) => ({
        name,
        score: mean(rows.filter((r) => r[field] === name).map((r) => r.score))!,
      }));
    const parsedTasks = studyTask.array().safeParse(plan?.tasks ?? []);
    const tasks = parsedTasks.success ? parsedTasks.data : [];
    const jobs = [...new Set(rows.flatMap((r) => (r.job ? [r.job] : [])))].map((id) => ({
      id,
      ...readiness(rows.filter((r) => r.job === id)),
    }));
    const active = history.find((h) => ['IN_PROGRESS', 'PAUSED'].includes(h.status));
    return {
      version: 'practice-v1',
      meter,
      completed,
      answered,
      practiced,
      history,
      practice,
      active: active?.id ?? null,
      average: mean(rows.map((r) => r.score)),
      topics: groups('topic').sort((a, b) => a.score - b.score),
      trend: groups('date').slice(0, 14).reverse(),
      jobs,
      readiness: readiness(rows),
      learning: {
        total: tasks.length,
        done: tasks.filter((t) => t.done).length,
        next: tasks.filter((t) => !t.done).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null,
      },
    };
  }),
);
progress.delete(
  '/practice-history',
  limit(4),
  endpoint(async (req) => {
    const userId = actor(req).id;
    const { before } = z.strictObject({ before: z.iso.date() }).parse(req.query);
    return db().interviewPracticeAttempt.deleteMany({
      where: { userId, createdAt: { lt: new Date(before) } },
    });
  }),
);
