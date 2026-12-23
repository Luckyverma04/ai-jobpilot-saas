import { effective } from './controls.js';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  ParsedResumeContentSchema,
  planRequest,
  planUpdate,
  studyTask,
  studyPlan,
  planWorkspace,
  reviewRequest,
  practiceAttempt,
  practiceReview,
  reminderTitle,
  exercises,
  type StudyTask,
} from '@jobpilot/shared';
import { actor, db, lock } from '../auth/session.js';
import { catalog } from '../jobs/jobs.service.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { AppError } from '../../utils/AppError.js';
import { buildDeterministicEvaluation } from './answer-evaluator.js';

export const learning = Router();
const fail = (message: string) => new AppError(400, 'INVALID_PLAN', message);
const stale = () => new AppError(409, 'PLAN_CHANGED', 'Your plan changed. Refresh and try again.');
const day = (timezone: string) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date());
const add = (start: string, n: number) =>
  new Date(Date.parse(start) + n * 86400000).toISOString().slice(0, 10);
const planSelect = {
  profileId: true,
  version: true,
  timezone: true,
  reminders: true,
  targetDate: true,
  tasks: true,
} as const;
const jobSelect = {
  id: true,
  title: true,
  company: { select: { name: true } },
  skills: true,
} as const;
learning.get(
  '/roadmap',
  limit(60),
  endpoint(async (req) => {
    const userId = actor(req).id;
    const [plan, matches] = await Promise.all([
      db().interviewLearningPlan.findUnique({ where: { userId }, select: planSelect }),
      db().jobMatch.findMany({
        where: { userId, job: { ...catalog(userId), isExpired: false } },
        select: { job: { select: jobSelect } },
        orderBy: { score: 'desc' },
        take: 50,
      }),
    ]);
    return planWorkspace.parse({
      plan,
      jobs: matches.map(({ job }) => ({
        id: job.id,
        title: job.title,
        company: job.company?.name ?? '',
      })),
    });
  }),
);

export function buildSchedule(
  start: string,
  days: number,
  role: string,
  minutes: number,
  weak: string[],
  skills: string[],
  done: Set<string>,
  coding: boolean,
  rag: boolean,
) {
  const review = [...new Set(weak.map((s) => s.trim()).filter(Boolean))].slice(0, 12);
  const topics = [
    ...new Set([
      ...review,
      ...skills,
      role + ' fundamentals',
      'Project decisions',
      'Behavioral examples',
      'System design',
      'Debugging',
      'Performance',
      'Security',
    ]),
  ].filter(Boolean);
  const ordered = [
    ...topics.filter((t) => !done.has(t) || review.includes(t)),
    ...topics.filter((t) => done.has(t) && !review.includes(t)),
  ];
  return Array.from({ length: days }, (_, i): StudyTask => {
    const final = i === days - 1 && days > 1;
    const topic = final ? 'Mock interview' : ordered[i % ordered.length]!;
    const priority = review.includes(topic) || final ? 'High' : 'Normal';
    const revision = done.has(topic) || i >= ordered.length;
    const resource = final
      ? '/interview/mock?role=' + encodeURIComponent(role)
      : topic === 'Project decisions'
        ? '/interview/projects'
        : coding && topic === 'System design'
          ? '/interview/system-design'
          : rag && review.includes(topic)
            ? '/interview/library'
            : '/interview/questions';
    return {
      id: randomUUID(),
      date: add(start, i),
      minutes,
      topic,
      priority,
      resource,
      done: false,
      objective: final
        ? 'Complete a timed mock and note one improvement.'
        : (revision
            ? 'Recall without notes and correct your previous gaps.'
            : priority === 'High'
              ? 'Close a gap using a worked example.'
              : 'Explain one example and its trade-offs.') +
          ' Target: ' +
          role,
      question: final
        ? 'Which answer would you improve and why?'
        : [
            'How would you apply ' + topic + ' in a ' + role + ' role?',
            'What can go wrong with ' + topic + ' and how would you diagnose it?',
            'Which alternative to your approach for ' + topic + ' would you consider?',
          ][i % 3]!,
    };
  });
}
learning.post(
  '/roadmap',
  limit(20),
  endpoint(async (req) => {
    const userId = actor(req).id;
    const input = planRequest.parse(req.body);
    const start = day(input.timezone);
    const days = input.days ?? (Date.parse(input.targetDate!) - Date.parse(start)) / 86400000;
    if (days < 1 || days > 90) throw fail('Select an interview date 1–90 days ahead.');
    const profile = await db().interviewProfile.findFirst({
      where: { userId, id: input.profileId },
    });
    if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Profile not found.');
    const resume = await db().resume.findFirst({
      where: {
        userId,
        deletedAt: null,
        ...(profile.resumeId ? { id: profile.resumeId } : { isDefault: true }),
      },
      select: { activeVersion: { select: { parsedData: { select: { structuredData: true } } } } },
    });
    const parsed = ParsedResumeContentSchema.safeParse(
      resume?.activeVersion?.parsedData?.structuredData,
    ).data;
    const skills = parsed?.skills.length
      ? parsed.skills
      : await db().userSkill.findMany({
          where: { userId },
          select: { name: true },
          orderBy: { name: 'asc' },
          take: 8,
        });
    const match = input.jobId
      ? await db().jobMatch.findFirst({
          where: { userId, jobId: input.jobId, job: { ...catalog(userId), isExpired: false } },
          select: { missingSkills: true, job: { select: jobSelect } },
        })
      : null;
    if (input.jobId && !match)
      throw new AppError(404, 'MATCH_NOT_FOUND', 'Active match not found.');
    const reviews = await db().interviewEvaluation.findMany({
      where: {
        userId,
        OR: [
          { session: { interviewProfileId: profile.id } },
          { question: { questionSet: { interviewProfileId: profile.id } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        score: true,
        missingConcepts: true,
        turn: { select: { topic: true } },
        question: { select: { topic: true } },
      },
    });
    const weak = reviews.flatMap((r) => [
      ...(r.score < 70 ? [r.turn?.topic ?? r.question?.topic ?? ''] : []),
      ...r.missingConcepts.slice(0, 2),
    ]);
    const where = { userId };
    return db().$transaction(async (tx) => {
      await lock(tx, userId);
      const prior = await tx.interviewLearningPlan.findUnique({ where });
      if ((prior?.version ?? 0) !== input.version) throw stale();
      const done = new Set(
        prior?.profileId === profile.id
          ? studyTask
              .array()
              .parse(prior.tasks)
              .filter((t) => t.done)
              .map((t) => t.topic)
          : [],
      );
      const tasks = buildSchedule(
        start,
        days,
        match?.job.title ?? profile.targetRole,
        input.minutes,
        [...(match?.missingSkills ?? []), ...weak],
        [...(match?.job.skills ?? []).slice(0, 6), ...skills.slice(0, 4).map((s) => s.name.trim())],
        done,
        effective().ENABLE_INTERVIEW_CODING,
        effective().ENABLE_INTERVIEW_RAG,
      );
      const data = {
        profileId: profile.id,
        version: input.version + 1,
        timezone: input.timezone,
        targetDate: add(start, days),
        reminders: input.reminders,
        tasks,
      };
      return studyPlan.parse(
        await tx.interviewLearningPlan.upsert({
          where,
          create: { userId, ...data },
          update: data,
          select: planSelect,
        }),
      );
    });
  }),
);
learning.patch(
  '/roadmap',
  limit(90),
  endpoint(async (req) => {
    const userId = actor(req).id;
    const input = planUpdate.parse(req.body);
    const plan = await db().interviewLearningPlan.findUnique({
      where: { userId },
      select: planSelect,
    });
    if (!plan || plan.version !== input.version) throw stale();
    const tasks = studyTask.array().parse(plan.tasks);
    if ('taskId' in input) {
      const task = tasks.find((t) => t.id === input.taskId);
      if (!task) throw fail('Unknown task.');
      if ('done' in input) task.done = input.done;
      else {
        if (input.date < day(plan.timezone) || input.date >= plan.targetDate)
          throw fail('Reschedule between today and the day before the interview.');
        task.date = input.date;
        tasks.sort((a, b) => a.date.localeCompare(b.date));
      }
    }
    const data = {
      tasks,
      reminders: 'reminders' in input ? input.reminders : plan.reminders,
      version: plan.version + 1,
    };
    const result = await db().interviewLearningPlan.updateMany({
      where: { userId, version: plan.version, profileId: plan.profileId },
      data,
    });
    if (!result.count) throw stale();
    return studyPlan.parse({ ...plan, ...data });
  }),
);
learning.post(
  '/roadmap/remind',
  limit(30, false, { keyGenerator: (req) => actor(req).id }),
  endpoint(async (req) => {
    const userId = actor(req).id;
    return db().$transaction(async (tx) => {
      const plan = await tx.interviewLearningPlan.findUnique({ where: { userId } });
      if (!plan?.reminders) return { sent: false };
      const today = day(plan.timezone);
      if (
        today >= plan.targetDate ||
        !studyTask
          .array()
          .parse(plan.tasks)
          .some((t) => !t.done && t.date <= today)
      )
        return { sent: false };
      const claim = await tx.interviewLearningPlan.updateMany({
        where: {
          userId,
          version: plan.version,
          reminders: true,
          OR: [{ lastReminder: null }, { lastReminder: { lt: today } }],
        },
        data: { lastReminder: today },
      });
      if (!claim.count) return { sent: false };
      await tx.notification.create({
        data: {
          userId,
          title: reminderTitle,
          body: 'You have study tasks ready. Open your roadmap to continue.',
        },
      });
      return { sent: true };
    });
  }),
);

function exercise(id: unknown) {
  if (!effective().ENABLE_INTERVIEW_CODING)
    throw new AppError(403, 'PRACTICE_DISABLED', 'Coding and design practice are disabled.');
  const item = exercises.find((x) => x.id === z.string().parse(id));
  if (!item) throw new AppError(404, 'EXERCISE_MISSING', 'Exercise not found.');
  return item;
}
const attemptSelect = {
  requestId: true,
  exerciseId: true,
  answer: true,
  review: true,
  createdAt: true,
} as const;
const dto = (row: { createdAt: Date }) =>
  practiceAttempt.parse({ ...row, createdAt: row.createdAt.toISOString() });
learning.get(
  '/practice/:id',
  limit(60),
  endpoint(async (req) => {
    const item = exercise(req.params.id);
    return (
      await db().interviewPracticeAttempt.findMany({
        where: { userId: actor(req).id, exerciseId: item.id },
        select: attemptSelect,
        orderBy: { createdAt: 'desc' },
        take: 10,
      })
    ).map(dto);
  }),
);
learning.post(
  '/practice/:id',
  limit(30),
  endpoint(async (req) => {
    const item = exercise(req.params.id);
    const userId = actor(req).id;
    const { requestId, exerciseId, answer } = reviewRequest.parse(req.body);
    if (exerciseId !== item.id || answer.length > effective().INTERVIEW_MAX_ANSWER_LENGTH)
      throw new AppError(400, 'INVALID_ATTEMPT', 'Check the exercise and answer length.');
    const result = buildDeterministicEvaluation({
      questionText: item.prompt,
      questionCategory: item.kind,
      topic: item.topic,
      expectedConcepts: item.concepts,
      answer,
      difficulty: 'INTERMEDIATE',
      language: 'ENGLISH',
      targetRole: 'Software engineer',
      groundedResumeFacts: [],
      ragResources: [],
    });
    const dimensions = item.criteria.map(([name, pattern]) => ({
      name,
      covered: pattern.test(answer),
    }));
    const review = practiceReview.parse({ ...result, dimensions });
    const row = await db().$transaction(async (tx) => {
      await lock(tx, userId);
      return tx.interviewPracticeAttempt.upsert({
        where: { userId_requestId: { userId, requestId } },
        create: { userId, requestId, exerciseId, answer, review },
        update: {},
        select: attemptSelect,
      });
    });
    if (row.exerciseId !== exerciseId || row.answer !== answer)
      throw new AppError(409, 'ATTEMPT_CONFLICT', 'Request already used for another answer.');
    return dto(row);
  }),
);
