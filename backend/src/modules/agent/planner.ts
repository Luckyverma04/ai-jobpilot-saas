import type { Prisma } from '@prisma/client';
import {
  AgentPlanSchema,
  AgentRoadmapSchema,
  AgentStarterPromptSchema,
  type AgentPlanDto,
  type AgentPlanItemDto,
  type AgentRoadmapDto,
  type AgentStarterPromptDto,
} from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { snapshot, hasEvidence } from '../matching/candidate.js';
import { consistency, gaps, normalizeSkill } from '../projects/reports.js';
import { ensureAgentSettings } from './memory.js';
import {
  runApplicationSummaryTool,
  runExplainMatchScoresTool,
  runResumeReportTool,
  runSearchJobsTool,
  runSkillGapsTool,
} from './tools.js';

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

const LEARNING_STEPS: Record<string, { learn: string; proof: string }> = {
  redis: {
    learn: 'Practice TTL invalidation, cache-aside patterns, and rate-limiting keys.',
    proof: 'Build a cache-aside endpoint with expiry and automated cache-miss tests.',
  },
  bullmq: {
    learn: 'Learn job retries, exponential backoff, dead-letter queues, and idempotency keys.',
    proof: 'Implement a retryable worker queue that verifies duplicate jobs are ignored.',
  },
  docker: {
    learn: 'Write multi-stage Dockerfiles, healthchecks, and non-root runtime images.',
    proof: 'Containerize an Express API with a `/health` probe and verify image startup.',
  },
  postgresql: {
    learn: 'Study B-tree/GIN indexes, EXPLAIN ANALYZE, and transaction isolation levels.',
    proof: 'Benchmark query plans before and after adding a composite index on a large table.',
  },
  typescript: {
    learn: 'Strengthen discriminated unions, Zod runtime validation, and strict generics.',
    proof: 'Share strict Zod request/response DTOs between backend routes and React forms.',
  },
  react: {
    learn: 'Focus on React Query cache invalidation, accessible forms, and error boundaries.',
    proof: 'Build a keyboard-accessible filterable list with loading, empty, and retry states.',
  },
  'node.js': {
    learn: 'Review event-loop phases, stream backpressure, timeouts, and graceful shutdown.',
    proof: 'Build an HTTP service with request timeouts, structured errors, and integration tests.',
  },
};

export async function getActionPlan(
  userId: string,
  period: 'day' | 'week',
): Promise<AgentPlanDto> {
  const dateKey = todayUtc();
  const settings = await ensureAgentSettings(userId);
  const rawCached = period === 'day' ? settings.cachedDayPlan : settings.cachedWeekPlan;
  if (settings.cachedPlanDate === dateKey && rawCached) {
    const parsed = AgentPlanSchema.safeParse({
      period,
      dateKey,
      cached: true,
      items: rawCached,
    });
    if (parsed.success) return parsed.data;
  }

  const citations = [] as Parameters<typeof runSearchJobsTool>[2];
  const [cand, matches, apps, resume, skillGaps, savedSearches] = await Promise.all([
    snapshot(userId),
    runExplainMatchScoresTool(userId, citations),
    runApplicationSummaryTool(userId, citations),
    runResumeReportTool(userId, citations),
    runSkillGapsTool(userId, citations),
    db().savedSearch.findMany({ where: { userId }, take: 3, orderBy: { createdAt: 'desc' } }),
  ]);

  const items: AgentPlanItemDto[] = [];

  if (!resume.hasResume) {
    items.push({
      id: 'upload-resume',
      category: 'PROFILE',
      priority: 'HIGH',
      title: 'Upload your baseline resume',
      detail: 'Add a PDF or DOCX resume so matching, ATS checks, and Career Agent advice ground cleanly in your experience.',
      path: '/resumes',
    });
  } else if (resume.atsScore !== null && resume.atsScore < 75) {
    items.push({
      id: 'resume-ats-fix',
      category: 'RESUME',
      priority: 'HIGH',
      title: `Strengthen resume ATS score (currently ${resume.atsScore}%)`,
      detail: resume.recommendations[0] ?? `Address ${resume.weakBullets} weak bullets or missing sections in Resume Studio.`,
      path: '/resumes',
      citation: { type: 'RESUME', id: resume.resumeId!, label: resume.resumeTitle ?? 'Resume', path: '/resumes' },
    });
  }

  if (apps.upcomingInterviews.length > 0) {
    const nextInt = apps.upcomingInterviews[0]!;
    items.push({
      id: `interview-${nextInt.id}`,
      category: 'INTERVIEW',
      priority: 'HIGH',
      title: `Prepare for upcoming interview: ${nextInt.title}`,
      detail: `Review role requirements and run a practice session ahead of ${nextInt.interviewAt.slice(0, 10)}.`,
      path: '/interview',
      citation: { type: 'APPLICATION', id: nextInt.id, label: nextInt.title, path: '/applications' },
    });
  }

  if (apps.dueFollowUps.length > 0) {
    const due = apps.dueFollowUps[0]!;
    items.push({
      id: `followup-${due.id}`,
      category: 'FOLLOW_UP',
      priority: 'HIGH',
      title: `Follow up on ${due.title}`,
      detail: `Follow-up scheduled for ${due.nextFollowUpAt.slice(0, 10)}${due.companyName ? ` at ${due.companyName}` : ''}.`,
      path: '/applications',
      citation: { type: 'APPLICATION', id: due.id, label: due.title, path: '/applications' },
    });
  } else if (apps.staleItems.length > 0) {
    const stale = apps.staleItems[0]!;
    items.push({
      id: `stale-${stale.id}`,
      category: 'FOLLOW_UP',
      priority: 'MEDIUM',
      title: `Update stale application (${stale.title})`,
      detail: `Status has been ${stale.status} for over 7 days — check status or set a reminder.`,
      path: '/applications',
      citation: { type: 'APPLICATION', id: stale.id, label: stale.title, path: '/applications' },
    });
  }

  const strongMatch = matches.sampleMatches.find((m) => m.score >= 70);
  if (strongMatch) {
    items.push({
      id: `match-${strongMatch.jobId}`,
      category: 'MATCH',
      priority: 'HIGH',
      title: `Review ${strongMatch.score}% match: ${strongMatch.title}`,
      detail: strongMatch.companyName
        ? `Strong alignment at ${strongMatch.companyName}; tailor a draft or save for review.`
        : 'Strong alignment with your current profile; tailor a draft in Matches.',
      path: '/matches',
      citation: { type: 'JOB', id: strongMatch.jobId, label: strongMatch.title, path: '/matches' },
    });
  } else if (!hasEvidence(cand) || matches.totalMatches === 0) {
    items.push({
      id: 'run-matches',
      category: 'MATCH',
      priority: 'MEDIUM',
      title: 'Run job discovery and matching',
      detail: 'Discover live roles matching your target titles and score them against your profile.',
      path: '/matches',
    });
  }

  if (skillGaps.gaps.length > 0) {
    const topGap = skillGaps.gaps[0]!;
    items.push({
      id: `gap-${topGap.skill}`,
      category: 'SKILL',
      priority: period === 'week' ? 'HIGH' : 'MEDIUM',
      title: `Close high-demand gap: ${topGap.skill} (${topGap.count} jobs)`,
      detail: topGap.suggestion,
      path: '/interview/projects',
    });
  }

  if (savedSearches.length > 0) {
    const s = savedSearches[0]!;
    items.push({
      id: `search-${s.id}`,
      category: 'SEARCH',
      priority: 'LOW',
      title: `Check saved search "${s.name}"`,
      detail: 'Scan newly ingested roles matching your saved filters.',
      path: '/jobs',
    });
  }

  if (items.length < 3) {
    items.push({
      id: 'preferences-check',
      category: 'PROFILE',
      priority: 'LOW',
      title: 'Verify job titles and location preferences',
      detail: 'Keep preferred roles, remote preference, and target countries current for better discovery.',
      path: '/preferences',
    });
    if (items.length < 3) {
      items.push({
        id: 'practice-questions',
        category: 'INTERVIEW',
        priority: 'LOW',
        title: 'Practice targeted interview questions',
        detail: 'Complete 3 role-specific questions in Interview Copilot to build momentum.',
        path: '/interview/questions',
      });
    }
  }

  const finalItems = items.slice(0, period === 'day' ? 5 : 7);

  await db().agentSettings.upsert({
    where: { userId },
    create: {
      userId,
      memoryEnabled: settings.memoryEnabled,
      cachedPlanDate: dateKey,
      ...(period === 'day'
        ? { cachedDayPlan: finalItems as unknown as Prisma.InputJsonValue }
        : { cachedWeekPlan: finalItems as unknown as Prisma.InputJsonValue }),
    },
    update: {
      cachedPlanDate: dateKey,
      ...(period === 'day'
        ? { cachedDayPlan: finalItems as unknown as Prisma.InputJsonValue }
        : { cachedWeekPlan: finalItems as unknown as Prisma.InputJsonValue }),
    },
  });

  return AgentPlanSchema.parse({
    period,
    dateKey,
    cached: false,
    items: finalItems,
  });
}

export async function getCareerRoadmap(
  userId: string,
  requestedRole?: string,
): Promise<AgentRoadmapDto> {
  const [cand, gapReport, inv] = await Promise.all([
    snapshot(userId),
    gaps(userId),
    consistency(userId),
  ]);

  const targetRole = requestedRole?.trim() || cand.titles[0] || 'Backend Software Engineer';
  const knownMap = new Map(inv.items.map((item) => [normalizeSkill(item.skill), item]));
  const userSkillsSet = new Set(cand.skills.map(normalizeSkill));

  const roleBaseline = /\bfront|react|ui\b/i.test(targetRole)
    ? ['typescript', 'react', 'javascript', 'css', 'testing', 'rest api']
    : /\bfull[\s-]?stack\b/i.test(targetRole)
      ? ['typescript', 'node.js', 'react', 'postgresql', 'docker', 'redis']
      : ['node.js', 'typescript', 'postgresql', 'redis', 'bullmq', 'docker'];

  const orderedSkills: Array<{ skill: string; demandCount: number }> = [];
  const seen = new Set<string>();

  for (const s of gapReport.strengths) {
    const key = normalizeSkill(s.skill);
    if (!seen.has(key)) {
      seen.add(key);
      orderedSkills.push({ skill: key, demandCount: s.count });
    }
  }
  for (const g of gapReport.gaps) {
    const key = normalizeSkill(g.skill);
    if (!seen.has(key)) {
      seen.add(key);
      orderedSkills.push({ skill: key, demandCount: g.count });
    }
  }
  for (const base of roleBaseline) {
    const key = normalizeSkill(base);
    if (!seen.has(key)) {
      seen.add(key);
      orderedSkills.push({ skill: key, demandCount: 0 });
    }
  }

  let haveCount = 0;
  const steps = orderedSkills.slice(0, 8).map((entry, idx) => {
    const invItem = knownMap.get(entry.skill);
    const inCandidate = userSkillsSet.has(entry.skill);
    const status: 'HAVE' | 'PARTIAL' | 'MISSING' =
      invItem?.status === 'SUPPORTED' || invItem?.status === 'UNCLAIMED_STRENGTH'
        ? 'HAVE'
        : invItem?.status === 'UNSUPPORTED_CLAIM' || inCandidate
          ? 'PARTIAL'
          : 'MISSING';
    if (status === 'HAVE') haveCount++;
    else if (status === 'PARTIAL') haveCount += 0.5;

    const evidenceNote =
      status === 'HAVE'
        ? `Proven across ${invItem?.claims.join(', ') || 'your profile'}${invItem?.proofs.length ? ` + ${invItem.proofs.length} repo(s)` : ''}.`
        : status === 'PARTIAL'
          ? 'Listed in resume/profile, no repository proof linked yet.'
          : entry.demandCount > 0
            ? `Requested in ${entry.demandCount} analyzed job(s), missing from resume & repos.`
            : `Core expectation for ${targetRole}, not yet evidenced in your profile.`;

    const guide = LEARNING_STEPS[entry.skill];
    const learningStep =
      guide?.learn ??
      (status === 'HAVE'
        ? `Prepare concise architecture trade-offs and failure modes for ${entry.skill}.`
        : `Study core fundamentals, error handling, and testing patterns for ${entry.skill}.`);
    const projectIdea =
      guide?.proof ??
      `Build and test a small, documented repository module demonstrating ${entry.skill} in ${targetRole} workflows.`;

    return {
      order: idx + 1,
      skill: entry.skill,
      status,
      demandCount: entry.demandCount,
      evidenceNote,
      learningStep,
      projectIdea,
      isSuggestion: true as const,
    };
  });

  const readinessPct = steps.length ? Math.round((haveCount / steps.length) * 100) : 0;

  return AgentRoadmapSchema.parse({
    targetRole,
    readinessPct,
    summary: `Based on ${gapReport.jobs} analyzed jobs and ${inv.repositories} connected repository snapshot(s), you show ${readinessPct}% coverage for ${targetRole}.`,
    steps,
    disclaimer:
      'Roadmap steps and project ideas are suggestions synthesized from job requirements vs your current evidence — verify priorities against specific target job descriptions.',
  });
}

export async function getSuggestedPrompts(userId: string): Promise<AgentStarterPromptDto[]> {
  const [resumesCount, matchesCount, avgMatch, upcomingInterview, reposCount] = await Promise.all([
    db().resume.count({ where: { userId, deletedAt: null } }),
    db().jobMatch.count({ where: { userId } }),
    db().jobMatch.aggregate({ where: { userId }, _avg: { score: true } }),
    db().application.count({ where: { userId, interviewAt: { gte: new Date() } } }),
    db().projectRepository.count({ where: { userId, status: 'READY' } }),
  ]);

  const prompts: AgentStarterPromptDto[] = [];

  if (!resumesCount) {
    prompts.push({
      id: 'start-resume',
      label: 'Check my profile & resume readiness',
      prompt: 'Review my resume and what I should set up first',
      intent: 'RESUME_ADVICE',
    });
  }
  if (matchesCount > 0 && (avgMatch._avg.score ?? 100) < 70) {
    prompts.push({
      id: 'explain-low-scores',
      label: 'Why am I getting low match scores?',
      prompt: 'Why am I getting low match scores?',
      intent: 'EXPLAIN_MATCH_SCORES',
    });
  }
  if (upcomingInterview > 0) {
    prompts.push({
      id: 'prep-tomorrow',
      label: 'Prepare me for my upcoming interview',
      prompt: 'Prepare me for a React interview tomorrow',
      intent: 'INTERVIEW_PREP',
    });
  }
  if (reposCount > 0) {
    prompts.push({
      id: 'explain-repo',
      label: 'Explain my project architecture',
      prompt: 'Explain Redis and BullMQ using my actual project',
      intent: 'EXPLAIN_MY_PROJECT',
    });
  }

  prompts.push(
    {
      id: 'find-backend-jobs',
      label: 'Find the best backend jobs for my profile',
      prompt: 'Find the best backend jobs for my profile',
      intent: 'FIND_JOBS',
    },
    {
      id: 'skills-next',
      label: 'Which skills should I learn next?',
      prompt: 'Which skills should I learn next?',
      intent: 'SKILLS_TO_LEARN',
    },
    {
      id: 'weekly-focus',
      label: 'What should I focus on this week?',
      prompt: 'What should I focus on this week?',
      intent: 'WEEKLY_PLAN',
    },
  );

  return prompts
    .filter((p, idx, arr) => arr.findIndex((o) => o.id === p.id) === idx)
    .slice(0, 5)
    .map((p) => AgentStarterPromptSchema.parse(p));
}
