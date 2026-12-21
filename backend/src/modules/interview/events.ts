import type {
  CompanyPrepResponseDto,
  CreateInterviewEventDto,
  InterviewEventDayPlanDto,
  InterviewEventDto,
  InterviewEventPlanResponseDto,
  InterviewEventsListResponseDto,
  RevisionScheduleResponseDto,
  UpdateInterviewEventDto,
} from '@jobpilot/shared';
import { ProjectFactSchema } from '@jobpilot/shared';
import { z } from 'zod';

const RepoFactsContainerSchema = z.object({
  facts: z.array(ProjectFactSchema).catch([]),
});
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { catalog } from '../jobs/jobs.service.js';
import { canonicalSkillKey } from '../jobs/relevance.js';
import { snapshot } from '../matching/candidate.js';
import { evaluate } from '../matching/engine.js';
import { computeUserReadinessSummary } from './readiness.js';
import { listDueReviews } from './spaced-repetition.js';

function daysBetweenUtc(target: Date, now: Date): number {
  const startTarget = Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate());
  const startNow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((startTarget - startNow) / 86_400_000);
}

function mapEventRow(
  row: {
    id: string;
    userId: string;
    applicationId: string | null;
    jobId: string | null;
    companyName: string;
    role: string;
    scheduledAt: Date;
    type: InterviewEventDto['type'];
    notes: string | null;
    createdAt: Date;
    updatedAt: Date;
  },
  source: 'EVENT' | 'APPLICATION_LINKED',
  now = new Date(),
): InterviewEventDto {
  const daysUntil = daysBetweenUtc(row.scheduledAt, now);
  return {
    id: row.id,
    applicationId: row.applicationId,
    jobId: row.jobId,
    companyName: row.companyName,
    role: row.role,
    scheduledAt: row.scheduledAt.toISOString(),
    type: row.type,
    notes: row.notes,
    daysUntil,
    isTomorrowChecklist: daysUntil >= 0 && daysUntil <= 1,
    source,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listInterviewEvents(userId: string): Promise<InterviewEventsListResponseDto> {
  const now = new Date();
  const [explicitEvents, linkedApps] = await Promise.all([
    db().interviewEvent.findMany({
      where: { userId },
      orderBy: [{ scheduledAt: 'asc' }],
      take: 50,
    }),
    db().application.findMany({
      where: { userId, interviewAt: { not: null } },
      orderBy: [{ interviewAt: 'asc' }],
      take: 30,
      include: {
        job: {
          select: {
            id: true,
            title: true,
            importedCompany: true,
            company: { select: { name: true } },
          },
        },
      },
    }),
  ]);

  const linkedAppIds = new Set(
    explicitEvents.map((e) => e.applicationId).filter((id): id is string => Boolean(id)),
  );

  const combined: InterviewEventDto[] = explicitEvents.map((e) => {
    assertOwnership(userId, e);
    return mapEventRow(e, 'EVENT', now);
  });

  for (const app of linkedApps) {
    assertOwnership(userId, app);
    if (!app.interviewAt || linkedAppIds.has(app.id)) continue;
    combined.push(
      mapEventRow(
        {
          id: app.id,
          userId,
          applicationId: app.id,
          jobId: app.jobId,
          companyName: app.job.company?.name ?? app.job.importedCompany ?? 'Target Company',
          role: app.job.title,
          scheduledAt: app.interviewAt,
          type: 'TECHNICAL',
          notes: app.notes,
          createdAt: app.createdAt,
          updatedAt: app.updatedAt,
        },
        'APPLICATION_LINKED',
        now,
      ),
    );
  }

  combined.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  return { events: combined };
}

export async function createInterviewEvent(
  userId: string,
  input: CreateInterviewEventDto,
): Promise<InterviewEventDto> {
  if (input.applicationId) {
    const app = await db().application.findFirst({
      where: { id: input.applicationId, userId },
      select: { id: true, userId: true },
    });
    assertOwnership(userId, app);
  }
  if (input.jobId) {
    const job = await db().job.findFirst({
      where: { id: input.jobId, ...catalog(userId) },
      select: { id: true },
    });
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Selected job listing is unavailable.');
  }

  const created = await db().interviewEvent.create({
    data: {
      userId,
      applicationId: input.applicationId ?? null,
      jobId: input.jobId ?? null,
      companyName: input.companyName,
      role: input.role,
      scheduledAt: new Date(input.scheduledAt),
      type: input.type,
      notes: input.notes ?? null,
    },
  });
  return mapEventRow(created, 'EVENT');
}

export async function updateInterviewEvent(
  userId: string,
  eventId: string,
  input: UpdateInterviewEventDto,
): Promise<InterviewEventDto> {
  const existing = await db().interviewEvent.findFirst({
    where: { id: eventId, userId },
  });
  assertOwnership(userId, existing);

  const updated = await db().interviewEvent.update({
    where: { id: eventId, userId },
    data: {
      ...(input.companyName !== undefined ? { companyName: input.companyName } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.scheduledAt !== undefined ? { scheduledAt: new Date(input.scheduledAt) } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    },
  });
  return mapEventRow(updated, 'EVENT');
}

export async function deleteInterviewEvent(
  userId: string,
  eventId: string,
): Promise<{ deletedId: string }> {
  const existing = await db().interviewEvent.findFirst({
    where: { id: eventId, userId },
  });
  assertOwnership(userId, existing);
  await db().interviewEvent.delete({ where: { id: eventId, userId } });
  return { deletedId: eventId };
}

async function resolveEventOrLinkedApp(userId: string, eventId: string): Promise<InterviewEventDto> {
  const now = new Date();
  const row = await db().interviewEvent.findFirst({ where: { id: eventId, userId } });
  if (row) {
    assertOwnership(userId, row);
    return mapEventRow(row, 'EVENT', now);
  }
  const app = await db().application.findFirst({
    where: { id: eventId, userId, interviewAt: { not: null } },
    include: {
      job: {
        select: {
          id: true,
          title: true,
          importedCompany: true,
          company: { select: { name: true } },
        },
      },
    },
  });
  assertOwnership(userId, app);
  if (!app.interviewAt) {
    throw new AppError(404, 'INTERVIEW_EVENT_NOT_FOUND', 'Interview event was not found.');
  }
  return mapEventRow(
    {
      id: app.id,
      userId,
      applicationId: app.id,
      jobId: app.jobId,
      companyName: app.job.company?.name ?? app.job.importedCompany ?? 'Target Company',
      role: app.job.title,
      scheduledAt: app.interviewAt,
      type: 'TECHNICAL',
      notes: app.notes,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    },
    'APPLICATION_LINKED',
    now,
  );
}

export async function buildInterviewEventPlan(
  userId: string,
  eventId: string,
): Promise<InterviewEventPlanResponseDto> {
  const event = await resolveEventOrLinkedApp(userId, eventId);
  const [dueReviews, readinessSummary, guides, jobRow] = await Promise.all([
    listDueReviews(userId, 6),
    computeUserReadinessSummary(userId),
    db().interviewProjectGuide.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }],
      take: 2,
      select: { projectTitle: true },
    }),
    event.jobId
      ? db().job.findFirst({
          where: { id: event.jobId, ...catalog(userId) },
          select: { id: true, title: true, skills: true, requirements: true },
        })
      : Promise.resolve(null),
  ]);

  const compressedMode = event.daysUntil <= 1;
  const projectLabel = guides[0]?.projectTitle ?? 'your flagship project';
  const weakTopics = readinessSummary.weakestAreas.map((w) => w.topic);
  const jobTopics = jobRow?.skills?.slice(0, 4) ?? [];

  const checklist: string[] = [
    `Run one focused ${event.type.toLowerCase().replace('_', ' ')} mock round for ${event.role} @ ${event.companyName}.`,
    dueReviews.dueCount > 0
      ? `Clear ${dueReviews.dueCount} due spaced-repetition review card(s): ${dueReviews.items
          .slice(0, 3)
          .map((i) => i.topic)
          .join(', ')}.`
      : 'Keep your review queue warm by grading one saved topic.',
    `Rehearse 2 STAR stories with clear personal "I" ownership and concrete [add result] outcomes.`,
    `Walk through ${projectLabel}: architecture, bottlenecks, and trade-offs in 2 minutes.`,
    ...(jobTopics.length > 0
      ? [`Revise job requirements: ${jobTopics.join(', ')}.`]
      : weakTopics.length > 0
        ? [`Tighten weakest topic(s): ${weakTopics.join(', ')}.`]
        : []),
    ...(event.notes ? [`Review your saved prep notes before joining.`] : []),
  ].slice(0, 8);

  const dayCount = compressedMode ? 1 : Math.min(10, Math.max(2, event.daysUntil));
  const now = new Date();
  const days: InterviewEventDayPlanDto[] = [];

  for (let i = 0; i < dayCount; i++) {
    const dateObj = new Date(now.getTime() + i * 86_400_000);
    const date = dateObj.toISOString().slice(0, 10);
    const isFinalDay = i === dayCount - 1;
    const dueItem = dueReviews.items[i % Math.max(1, dueReviews.items.length)];
    const weakTopic = weakTopics[i % Math.max(1, weakTopics.length)];
    const jobTopic = jobTopics[i % Math.max(1, jobTopics.length)];

    const tasks: InterviewEventDayPlanDto['tasks'] = [];
    if (compressedMode || isFinalDay) {
      tasks.push({
        kind: 'MOCK_SESSION',
        title: `Final timed mock round (${event.role})`,
        detail: `Practice a concise ${event.type.toLowerCase()} check-in tailored to ${event.companyName}.`,
        route: event.jobId ? `/interview/mock?jobId=${event.jobId}` : '/interview/mock',
      });
    } else if (i % 2 === 0) {
      tasks.push({
        kind: 'MOCK_SESSION',
        title: `Mock practice: ${event.type.replace('_', ' ')} (${event.role})`,
        detail: 'Focus on answering within 90-120 seconds with trade-offs and fallback handling.',
        route: event.jobId ? `/interview/mock?jobId=${event.jobId}` : '/interview/mock',
      });
    }

    if (dueItem) {
      tasks.push({
        kind: 'DUE_REVIEW',
        title: `Spaced review: ${dueItem.topic}`,
        detail: dueItem.promptText.slice(0, 220),
        route: '/interview',
      });
    }

    if (event.type === 'BEHAVIORAL' || event.type === 'HR' || i % 3 === 1 || compressedMode) {
      tasks.push({
        kind: 'STAR_STORY',
        title: 'STAR story polish',
        detail: 'Verify Situation, Task, personal Action, and non-vague Result.',
        route: '/interview/mock',
      });
    }

    if (i % 2 === 1 || compressedMode) {
      tasks.push({
        kind: 'PROJECT_EXPLANATION',
        title: `Explain ${projectLabel}`,
        detail: 'Cover system architecture, failure modes, and one production debugging lesson.',
        route: '/interview/projects',
      });
    }

    if (jobTopic || weakTopic) {
      tasks.push({
        kind: 'JOB_TOPIC',
        title: `Revise ${jobTopic ?? weakTopic}`,
        detail: jobTopic
          ? `Listed on the ${event.companyName} job description.`
          : 'Ranked among your lowest average evaluation scores.',
        route: event.jobId ? `/interview/jobs/${event.jobId}` : '/interview/questions',
      });
    }

    days.push({
      dayNumber: i + 1,
      date,
      label: compressedMode
        ? 'Interview Tomorrow — Final Checklist'
        : isFinalDay
          ? `Day ${i + 1} · Final Dress Rehearsal`
          : `Day ${i + 1} · Countdown`,
      focus: compressedMode
        ? 'High-yield checklist without cramming'
        : isFinalDay
          ? 'Light consolidation, STAR stories & logistics check'
          : (jobTopic ?? weakTopic ?? `${event.type.replace('_', ' ')} fundamentals`),
      tasks,
    });
  }

  return {
    event,
    compressedMode,
    checklist,
    days,
  };
}

export async function getWeeklyRevisionSchedule(
  userId: string,
): Promise<RevisionScheduleResponseDto> {
  const now = new Date();
  const [reviewItems, readinessSummary, eventsList] = await Promise.all([
    db().interviewReviewItem.findMany({
      where: { userId },
      orderBy: [{ dueAt: 'asc' }],
      take: 100,
    }),
    computeUserReadinessSummary(userId),
    listInterviewEvents(userId),
  ]);

  const dueNowCount = reviewItems.filter((r) => r.dueAt.getTime() <= now.getTime()).length;
  const weakestTopics = readinessSummary.weakestAreas.map((w) => w.topic);
  const upcomingEvents = eventsList.events.filter((e) => e.daysUntil >= 0 && e.daysUntil <= 14);

  const days: RevisionScheduleResponseDto['days'] = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(now.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    const dueForDay = reviewItems.filter((r) => {
      const itemDate = r.dueAt.toISOString().slice(0, 10);
      return i === 0 ? itemDate <= date : itemDate === date;
    });
    const eventsForDay = upcomingEvents
      .filter((e) => e.scheduledAt.slice(0, 10) === date)
      .map((e) => ({
        id: e.id,
        companyName: e.companyName,
        role: e.role,
        type: e.type,
      }));
    const weakTopic = weakestTopics[i % Math.max(1, weakestTopics.length)];
    const actions: RevisionScheduleResponseDto['days'][number]['recommendedActions'] = [];
    if (dueForDay.length > 0) {
      actions.push({
        kind: 'REVIEW',
        title: `Complete ${dueForDay.length} spaced repetition card(s)`,
        route: '/interview',
      });
    }
    for (const ev of eventsForDay) {
      actions.push({
        kind: 'EVENT_PREP',
        title: `Prepare for ${ev.companyName} (${ev.role})`,
        route: '/interview',
      });
    }
    if (weakTopic) {
      actions.push({
        kind: 'WEAK_TOPIC',
        title: `Drill weak topic: ${weakTopic}`,
        route: '/interview/questions',
      });
    }

    days.push({
      date,
      dueReviewsCount: dueForDay.length,
      weakTopics: weakTopic ? [weakTopic] : [],
      events: eventsForDay,
      recommendedActions: actions,
    });
  }

  return {
    dueNowCount,
    weakestTopics,
    upcomingEventsCount: upcomingEvents.length,
    days,
  };
}

export async function buildCompanyPrepPack(
  userId: string,
  jobId: string,
): Promise<CompanyPrepResponseDto> {
  const jobRow = await db().job.findFirst({
    where: { id: jobId, ...catalog(userId), isExpired: false },
    include: {
      company: { select: { name: true } },
    },
  });
  if (!jobRow) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Selected job listing is unavailable.');
  }
  if (jobRow.sourcePlatform === 'MANUAL_IMPORT' && jobRow.importedById !== userId) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Selected job listing is unavailable.');
  }

  const [candidate, repos, sets, appRow, eventRows] = await Promise.all([
    snapshot(userId),
    db().projectRepository.findMany({
      where: { userId, status: 'READY' },
      orderBy: [{ updatedAt: 'desc' }],
      take: 10,
      select: { id: true, displayName: true, analysis: true },
    }),
    db().interviewQuestionSet.findMany({
      where: { userId, OR: [{ jobId: jobRow.id }, { jobId: null }] },
      orderBy: [{ createdAt: 'desc' }],
      take: 10,
      include: {
        _count: { select: { questions: { where: { userId } } } },
        questions: {
          where: { userId },
          orderBy: [{ questionOrder: 'asc' }],
          take: 6,
          select: { id: true, questionText: true, topic: true, difficulty: true },
        },
      },
    }),
    db().application.findFirst({
      where: { userId, jobId: jobRow.id },
      select: { notes: true, status: true },
    }),
    db().interviewEvent.findMany({
      where: { userId, jobId: jobRow.id },
      select: { role: true, companyName: true, notes: true },
    }),
  ]);

  const companyName = jobRow.company?.name ?? jobRow.importedCompany ?? null;
  const fit = evaluate(candidate, jobRow);

  const repoEvidenceBySkill = new Map<string, { evidence: string; citation: string }>();
  for (const repo of repos) {
    const parsed = RepoFactsContainerSchema.safeParse(repo.analysis);
    if (!parsed.success) continue;
    for (const fact of parsed.data.facts) {
      if (fact.status !== 'IMPLEMENTED' || !fact.evidence.length) continue;
      const ev = fact.evidence[0]!;
      const citation = `${repo.displayName}: ${ev.path}${ev.startLine ? `#L${ev.startLine}` : ''}`;
      const key = canonicalSkillKey(fact.label);
      if (!repoEvidenceBySkill.has(key)) {
        repoEvidenceBySkill.set(key, {
          evidence: `${fact.label} (${fact.detail})`,
          citation,
        });
      }
    }
  }

  const matchedEvidence: CompanyPrepResponseDto['matchedEvidence'] = [];
  const missingEvidence: string[] = [];
  const allJobSkills = [...new Set([...fit.matchedSkills, ...fit.missingSkills])];

  for (const skill of allJobSkills) {
    const repoMatch = repoEvidenceBySkill.get(canonicalSkillKey(skill));
    if (fit.matchedSkills.includes(skill)) {
      matchedEvidence.push({
        skill,
        evidence: repoMatch
          ? repoMatch.evidence
          : `Present in your verified resume/profile skills (${skill}).`,
        source: repoMatch ? 'REPOSITORY' : 'RESUME',
        citation: repoMatch?.citation ?? null,
      });
    } else if (repoMatch) {
      matchedEvidence.push({
        skill,
        evidence: repoMatch.evidence,
        source: 'REPOSITORY',
        citation: repoMatch.citation,
      });
    } else {
      missingEvidence.push(skill);
    }
  }

  const relevantSets = sets.slice(0, 5).map((s) => {
    assertOwnership(userId, s);
    return {
      id: s.id,
      title: s.title,
      questionCount: s._count.questions,
    };
  });

  const sampleQuestions = sets
    .flatMap((s) => s.questions)
    .slice(0, 8)
    .map((q) => ({
      id: q.id,
      questionText: q.questionText,
      topic: q.topic,
      difficulty: q.difficulty,
    }));

  const userNotes: CompanyPrepResponseDto['userNotes'] = [];
  if (appRow?.notes?.trim()) {
    userNotes.push({
      source: 'APPLICATION',
      label: `Application (${appRow.status})`,
      note: appRow.notes.trim().slice(0, 1000),
    });
  }
  for (const ev of eventRows) {
    if (ev.notes?.trim()) {
      userNotes.push({
        source: 'INTERVIEW_EVENT',
        label: `${ev.companyName} · ${ev.role}`,
        note: ev.notes.trim().slice(0, 1000),
      });
    }
  }

  return {
    job: {
      id: jobRow.id,
      title: jobRow.title,
      companyName,
      location: jobRow.location,
      sourcePlatform: jobRow.sourcePlatform,
    },
    groundingNotice:
      'Grounded strictly in the saved job description, your resume and verified repository facts, existing question sets, and your own saved notes. No invented company or insider claims.',
    requirements: [...jobRow.requirements, ...jobRow.skills].slice(0, 20),
    matchedEvidence: matchedEvidence.slice(0, 15),
    missingEvidence: missingEvidence.slice(0, 15),
    relevantQuestionSets: relevantSets,
    sampleQuestions,
    userNotes,
    generalAdvice: [
      'General practice advice: prepare 2 concrete examples connecting your resume/project choices to the listed requirements.',
      'General practice advice: explain trade-offs, testing strategy, and failure recovery before optimizing details.',
      'General practice advice: ask clear clarifying questions about scope and constraints before jumping to an architecture.',
    ],
  };
}
