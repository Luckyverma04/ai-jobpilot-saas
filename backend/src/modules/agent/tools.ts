import {
  JobSearchQuerySchema,
  type AgentCitationDto,
  type AgentIntent,
  type AgentMemoryDto,
} from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { getPoolForUser } from '../billing/entitlements.js';
import { preferences } from '../job-preferences/preferences.service.js';
import { catalog, include, present, presentContext } from '../jobs/jobs.service.js';
import { parseRoleQuery } from '../jobs/relevance.js';
import { rankedPage } from '../jobs/search.js';
import { hasEvidence, snapshot } from '../matching/candidate.js';
import { evaluate } from '../matching/engine.js';
import { askRepository } from '../projects/projects.service.js';
import { consistency, gaps } from '../projects/reports.js';
import { analyze as analyzeResume } from '../resumes/studio.service.js';
import type {
  ApplicationSummaryBundle,
  InterviewPrepBundle,
  MatchExplanationBundle,
  ProjectAskBundle,
  ResumeReportBundle,
  SearchJobSummary,
  SkillGapBundle,
  ToolExecutionBundle,
} from './agent.types.js';
import { replaceChars, isControlOrDelete } from '../../utils/controlChars.js';

export function sanitizeUntrustedText(raw: string | null | undefined, maxLen = 280): string {
  if (!raw) return '';
  return replaceChars(raw, ' ', isControlOrDelete)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function addCitation(list: AgentCitationDto[], item: AgentCitationDto) {
  if (!list.some((existing) => existing.type === item.type && existing.id === item.id)) {
    list.push({
      ...item,
      label: sanitizeUntrustedText(item.label, 140) || item.id,
    });
  }
}

function extractSearchQueryFromText(text: string, fallbackRoles: string[]): string | undefined {
  const cleaned = text
    .replace(
      /\b(find|search|discover|show|recommend|suggest|list|best|top|good|for my profile|my profile|jobs|roles|openings|positions|opportunities|please|me)\b/gi,
      ' ',
    )
    .replace(/[^a-z0-9.+#\s-]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length >= 2) return cleaned.slice(0, 80);
  return fallbackRoles[0] || undefined;
}

export async function runSearchJobsTool(
  userId: string,
  userText: string,
  citations: AgentCitationDto[],
): Promise<SearchJobSummary[]> {
  const pref = await preferences(userId);
  const queryTerm = extractSearchQueryFromText(userText, pref.jobTitles);
  const query = JobSearchQuerySchema.parse({
    q: queryTerm,
    page: 1,
    limit: 5,
    sort: 'RELEVANCE',
    useMyPreferences: pref.jobTitles.length > 0 || pref.locations.length > 0,
  });
  const roles = query.q && parseRoleQuery(query.q).isTech ? [query.q] : pref.jobTitles;
  const { ids } = await rankedPage(userId, roles, {
    kind: 'jobs',
    query,
    preferences: query.useMyPreferences ? pref : undefined,
  });
  if (!ids.length) return [];
  const rows = await db().job.findMany({
    where: { ...catalog(userId), id: { in: ids }, isExpired: false },
    include: include(userId),
  });
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const ctx = await presentContext(userId);
  return rows.slice(0, 5).map((row) => {
    const p = present(userId, row, ctx);
    const summary: SearchJobSummary = {
      id: p.id,
      title: sanitizeUntrustedText(p.title, 120),
      companyName: p.companyName ? sanitizeUntrustedText(p.companyName, 80) : null,
      companyKey: p.companyKey ?? null,
      location: p.location ? sanitizeUntrustedText(p.location, 80) : null,
      isSaved: p.isSaved,
      experienceLabel: p.experienceLabel ?? null,
      applyUrl: p.applyUrl,
    };
    addCitation(citations, {
      type: 'JOB',
      id: p.id,
      label: summary.companyName ? `${summary.title} (${summary.companyName})` : summary.title,
      path: `/jobs?q=${encodeURIComponent(summary.title)}`,
    });
    return summary;
  });
}

export async function runResumeReportTool(
  userId: string,
  citations: AgentCitationDto[],
): Promise<ResumeReportBundle> {
  const resume = await db().resume.findFirst({
    where: { userId, deletedAt: null },
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
    select: {
      id: true,
      title: true,
      activeVersionId: true,
      activeVersion: { select: { id: true, extractedText: true } },
    },
  });
  if (!resume) {
    return {
      hasResume: false,
      resumeId: null,
      resumeTitle: null,
      versionId: null,
      atsScore: null,
      weakBullets: 0,
      missingSections: [],
      layoutWarnings: [],
      recommendations: [],
    };
  }
  addCitation(citations, {
    type: 'RESUME',
    id: resume.id,
    label: resume.title,
    path: '/resumes',
  });
  if (!resume.activeVersionId || !resume.activeVersion) {
    return {
      hasResume: true,
      resumeId: resume.id,
      resumeTitle: resume.title,
      versionId: null,
      atsScore: null,
      weakBullets: 0,
      missingSections: [],
      layoutWarnings: [],
      recommendations: ['Upload a readable PDF or DOCX version so ATS checks can run.'],
    };
  }
  try {
    const report = await analyzeResume({
      userId,
      resumeId: resume.id,
      id: resume.activeVersionId,
    });
    return {
      hasResume: true,
      resumeId: resume.id,
      resumeTitle: resume.title,
      versionId: resume.activeVersionId,
      atsScore: report.score,
      weakBullets: report.issues.filter((i) => i.category === 'impact').length,
      missingSections: report.issues
        .filter((i) => i.category === 'structure')
        .map((i) => i.message)
        .slice(0, 4),
      layoutWarnings: report.issues
        .filter((i) => i.category === 'parseability' || i.category === 'hygiene')
        .map((i) => i.message)
        .slice(0, 4),
      recommendations: report.issues.slice(0, 4).map((i) => i.suggestion),
    };
  } catch {
    return {
      hasResume: true,
      resumeId: resume.id,
      resumeTitle: resume.title,
      versionId: resume.activeVersionId,
      atsScore: null,
      weakBullets: 0,
      missingSections: [],
      layoutWarnings: [],
      recommendations: [],
    };
  }
}

export async function runExplainMatchScoresTool(
  userId: string,
  citations: AgentCitationDto[],
): Promise<MatchExplanationBundle> {
  const [cand, resumeCount, matches, resumeReport] = await Promise.all([
    snapshot(userId),
    db().resume.count({ where: { userId, deletedAt: null } }),
    db().jobMatch.findMany({
      where: { userId, job: { ...catalog(userId), isExpired: false } },
      orderBy: [{ score: 'desc' }, { updatedAt: 'desc' }],
      take: 15,
      include: { job: { include: { company: true } } },
    }),
    runResumeReportTool(userId, citations),
  ]);

  const evidencePresent = hasEvidence(cand);
  if (evidencePresent) {
    addCitation(citations, {
      type: 'PROFILE',
      id: userId,
      label: cand.titles[0] ? `Candidate profile (${cand.titles[0]})` : 'Candidate profile',
      path: '/profile',
    });
  }

  const missingCounts = new Map<string, number>();
  let locationMismatches = 0;
  let experienceMismatches = 0;
  let scoreSum = 0;
  const sampleMatches: MatchExplanationBundle['sampleMatches'] = [];

  for (const m of matches) {
    const fit = evaluate(cand, m.job);
    scoreSum += m.score;
    for (const skill of m.missingSkills) {
      const clean = sanitizeUntrustedText(skill, 60);
      if (clean) missingCounts.set(clean, (missingCounts.get(clean) ?? 0) + 1);
    }
    if (!m.locationMatch) locationMismatches++;
    if (!m.experienceMatch) experienceMismatches++;
    if (sampleMatches.length < 4) {
      const companyName = m.job.importedCompany ?? m.job.company?.name ?? null;
      sampleMatches.push({
        jobId: m.jobId,
        title: sanitizeUntrustedText(m.job.title, 100),
        companyName: companyName ? sanitizeUntrustedText(companyName, 80) : null,
        score: m.score,
        missingSkills: m.missingSkills.slice(0, 4).map((s) => sanitizeUntrustedText(s, 40)),
        explanation: sanitizeUntrustedText(fit.explanation, 180),
      });
      addCitation(citations, {
        type: 'JOB',
        id: m.jobId,
        label: companyName ? `${m.job.title} (${companyName})` : m.job.title,
        path: '/matches',
      });
    }
  }

  const topMissingSkills = [...missingCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([skill, count]) => ({ skill, count }));

  return {
    hasEvidence: evidencePresent,
    resumeCount,
    defaultResumeId: resumeReport.resumeId,
    defaultResumeTitle: resumeReport.resumeTitle,
    totalMatches: matches.length,
    avgScore: matches.length ? Math.round(scoreSum / matches.length) : null,
    topMissingSkills,
    locationMismatches,
    experienceMismatches,
    atsScore: resumeReport.atsScore,
    atsIssues: [...resumeReport.missingSections.map((s) => `Missing ${s}`), ...resumeReport.layoutWarnings].slice(0, 4),
    sampleMatches,
  };
}

export async function runSkillGapsTool(
  userId: string,
  citations: AgentCitationDto[],
): Promise<SkillGapBundle> {
  const [gapReport, inv, repos] = await Promise.all([
    gaps(userId),
    consistency(userId),
    db().projectRepository.findMany({
      where: { userId, status: 'READY' },
      take: 5,
      orderBy: { updatedAt: 'desc' },
      select: { id: true, displayName: true, visibility: true, provider: true },
    }),
  ]);

  for (const r of repos) {
    addCitation(citations, {
      type: 'REPOSITORY',
      id: r.id,
      label: r.displayName,
      path: `/interview/projects/repo/${r.id}`,
    });
  }
  if (inv.items.length) {
    addCitation(citations, {
      type: 'PROFILE',
      id: userId,
      label: 'Skills & Evidence Inventory',
      path: '/interview/projects',
    });
  }

  return {
    jobsAnalyzed: gapReport.jobs,
    repositoriesCount: inv.repositories,
    gaps: gapReport.gaps.slice(0, 6).map((g) => ({
      skill: g.skill,
      count: g.count,
      actions: g.actions,
      suggestion: g.suggestion,
    })),
    strengths: gapReport.strengths.slice(0, 6).map((s) => ({
      skill: s.skill,
      count: s.count,
      status: s.proofs.length ? (s.claims.length ? 'SUPPORTED' : 'REPO_PROVEN') : 'CLAIMED',
    })),
  };
}

export async function runApplicationSummaryTool(
  userId: string,
  citations: AgentCitationDto[],
): Promise<ApplicationSummaryBundle> {
  const rows = await db().application.findMany({
    where: { userId },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: 50,
    include: { job: { include: { company: true } } },
  });

  const now = Date.now();
  const staleCutoff = now - 7 * 86_400_000;
  const byStatus: Record<string, number> = {};
  const staleItems: ApplicationSummaryBundle['staleItems'] = [];
  const upcomingInterviews: ApplicationSummaryBundle['upcomingInterviews'] = [];
  const dueFollowUps: ApplicationSummaryBundle['dueFollowUps'] = [];

  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    const companyName = row.job.importedCompany ?? row.job.company?.name ?? null;
    const title = sanitizeUntrustedText(row.job.title, 100);
    if (
      ['SAVED', 'PENDING', 'SUBMITTED'].includes(row.status) &&
      row.updatedAt.getTime() < staleCutoff &&
      staleItems.length < 5
    ) {
      staleItems.push({ id: row.id, jobId: row.jobId, title, companyName, status: row.status });
      addCitation(citations, {
        type: 'APPLICATION',
        id: row.id,
        label: companyName ? `${title} (${companyName})` : title,
        path: '/applications',
      });
    }
    if (row.interviewAt && row.interviewAt.getTime() >= now - 86_400_000) {
      upcomingInterviews.push({
        id: row.id,
        title,
        companyName,
        interviewAt: row.interviewAt.toISOString(),
      });
      addCitation(citations, {
        type: 'APPLICATION',
        id: row.id,
        label: `Interview: ${title}`,
        path: '/applications',
      });
    }
    if (row.nextFollowUpAt && row.nextFollowUpAt.getTime() <= now + 3 * 86_400_000) {
      dueFollowUps.push({
        id: row.id,
        title,
        companyName,
        nextFollowUpAt: row.nextFollowUpAt.toISOString(),
      });
      addCitation(citations, {
        type: 'APPLICATION',
        id: row.id,
        label: `Follow-up: ${title}`,
        path: '/applications',
      });
    }
  }

  const latest = rows[0]
    ? {
        id: rows[0].id,
        jobId: rows[0].jobId,
        title: sanitizeUntrustedText(rows[0].job.title, 100),
        status: rows[0].status,
      }
    : null;
  if (latest) {
    addCitation(citations, {
      type: 'APPLICATION',
      id: latest.id,
      label: latest.title,
      path: '/applications',
    });
  }

  return {
    total: rows.length,
    byStatus,
    staleCount: staleItems.length,
    staleItems,
    upcomingInterviews: upcomingInterviews.slice(0, 5),
    dueFollowUps: dueFollowUps.slice(0, 5),
    latestApplication: latest,
  };
}

export async function runProjectAskTool(
  userId: string,
  question: string,
  citations: AgentCitationDto[],
): Promise<ProjectAskBundle> {
  const repos = await db().projectRepository.findMany({
    where: { userId, status: 'READY' },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: 5,
    select: {
      id: true,
      displayName: true,
      visibility: true,
      provider: true,
      knowledgeDocumentId: true,
    },
  });

  if (!repos.length) {
    return { repositoriesCount: 0, checkedRepos: [], groundedAnswers: [] };
  }

  const docIds = repos.map((r) => r.knowledgeDocumentId).filter((x): x is string => Boolean(x));
  const docs = docIds.length
    ? await db().knowledgeDocument.findMany({
        where: { id: { in: docIds }, userId },
        select: { id: true, topic: true },
      })
    : [];
  const docTopicById = new Map(docs.map((d) => [d.id, d.topic]));

  const checkedRepos: ProjectAskBundle['checkedRepos'] = [];
  const groundedAnswers: ProjectAskBundle['groundedAnswers'] = [];

  for (const repo of repos) {
    const topic = repo.knowledgeDocumentId ? docTopicById.get(repo.knowledgeDocumentId) : undefined;
    const isPrivate =
      repo.visibility === 'PRIVATE' || repo.provider === 'GITHUB_APP' || topic === 'private-github';
    const path = `/interview/projects/repo/${repo.id}`;
    checkedRepos.push({ id: repo.id, displayName: repo.displayName, isPrivate, path });
    addCitation(citations, {
      type: 'REPOSITORY',
      id: repo.id,
      label: repo.displayName,
      path,
    });
    try {
      const res = await askRepository(userId, repo.id, question);
      groundedAnswers.push({
        repositoryId: repo.id,
        displayName: repo.displayName,
        isPrivate,
        status: res.status,
        answer: sanitizeUntrustedText(res.answer, 600),
        citations: res.citations.slice(0, 3),
      });
    } catch {
      // Skip malformed repo cleanly
    }
  }

  return {
    repositoriesCount: repos.length,
    checkedRepos,
    groundedAnswers,
  };
}

export async function runInterviewPrepTool(
  userId: string,
  text: string,
  citations: AgentCitationDto[],
): Promise<InterviewPrepBundle> {
  const isTomorrowMode = /\b(tomorrow|tonight|urgent|next day)\b/i.test(text);
  const topicMatch =
    /\b(react|node(?:\.js|js)?|typescript|javascript|redis|bullmq|postgresql|postgres|sql|docker|kubernetes|system design|python|java|graphql|aws)\b/i.exec(
      text,
    );
  const topic = topicMatch ? topicMatch[1]! : null;

  const [profile, setsCount, sessionsCount, questions] = await Promise.all([
    db().interviewProfile.findFirst({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, targetRole: true },
    }),
    db().interviewQuestionSet.count({ where: { userId } }),
    db().interviewSession.count({ where: { userId } }),
    db().interviewQuestion.findMany({
      where: {
        userId,
        ...(topic
          ? {
              OR: [
                { topic: { contains: topic, mode: 'insensitive' } },
                { questionText: { contains: topic, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ isBookmarked: 'desc' }, { createdAt: 'desc' }],
      take: 5,
      select: { id: true, topic: true, difficulty: true, questionText: true },
    }),
  ]);

  if (profile) {
    addCitation(citations, {
      type: 'INTERVIEW',
      id: profile.id,
      label: `Interview profile (${profile.targetRole})`,
      path: '/interview',
    });
  }
  for (const q of questions) {
    addCitation(citations, {
      type: 'INTERVIEW',
      id: q.id,
      label: sanitizeUntrustedText(q.topic, 80),
      path: '/interview/questions',
    });
  }

  let projectNotes: InterviewPrepBundle['projectNotes'] = [];
  if (topic) {
    const projectRes = await runProjectAskTool(userId, `Explain ${topic} in this project`, citations);
    projectNotes = projectRes.groundedAnswers
      .filter((a) => a.status === 'GROUNDED')
      .map((a) => ({
        repositoryId: a.repositoryId,
        displayName: a.displayName,
        isPrivate: a.isPrivate,
        answer: a.answer,
      }));
  }

  return {
    targetRole: profile?.targetRole ?? 'Software Engineer',
    topic,
    isTomorrowMode,
    profileId: profile?.id ?? null,
    questionSetsCount: setsCount,
    sessionsCount,
    matchingQuestions: questions.map((q) => ({
      id: q.id,
      topic: q.topic,
      difficulty: q.difficulty,
      questionText: sanitizeUntrustedText(q.questionText, 180),
    })),
    projectNotes,
  };
}

export async function collectToolBundle(
  userId: string,
  intent: AgentIntent,
  userText: string,
): Promise<ToolExecutionBundle> {
  const citations: AgentCitationDto[] = [];
  const [cand, aiPool] = await Promise.all([snapshot(userId), getPoolForUser(userId)]);
  const evidencePresent = hasEvidence(cand);

  const bundle: ToolExecutionBundle = {
    intent,
    citations,
    profileSummary: {
      hasEvidence: evidencePresent,
      preferredTitles: cand.titles.slice(0, 4).map((t) => sanitizeUntrustedText(t, 80)),
      preferredLocations: cand.preference.locations.slice(0, 4).map((l) => sanitizeUntrustedText(l, 60)),
      skillsCount: cand.skills.length,
      yearsOfExperience: cand.years,
      aiPool,
    },
  };

  if (intent === 'FIND_JOBS') {
    bundle.searchJobs = await runSearchJobsTool(userId, userText, citations);
  } else if (intent === 'EXPLAIN_MATCH_SCORES') {
    bundle.matchExplanation = await runExplainMatchScoresTool(userId, citations);
  } else if (intent === 'SKILLS_TO_LEARN') {
    bundle.skillGaps = await runSkillGapsTool(userId, citations);
  } else if (intent === 'RESUME_ADVICE') {
    bundle.resumeReport = await runResumeReportTool(userId, citations);
  } else if (intent === 'APPLICATION_STATUS') {
    bundle.applicationSummary = await runApplicationSummaryTool(userId, citations);
  } else if (intent === 'EXPLAIN_MY_PROJECT') {
    bundle.projectAsk = await runProjectAskTool(userId, userText, citations);
  } else if (intent === 'INTERVIEW_PREP') {
    bundle.interviewPrep = await runInterviewPrepTool(userId, userText, citations);
  } else if (intent === 'DAILY_PLAN' || intent === 'WEEKLY_PLAN') {
    const [matchExplanation, applicationSummary, resumeReport, skillGaps] = await Promise.all([
      runExplainMatchScoresTool(userId, citations),
      runApplicationSummaryTool(userId, citations),
      runResumeReportTool(userId, citations),
      runSkillGapsTool(userId, citations),
    ]);
    bundle.matchExplanation = matchExplanation;
    bundle.applicationSummary = applicationSummary;
    bundle.resumeReport = resumeReport;
    bundle.skillGaps = skillGaps;
  } else {
    const [searchJobs, applicationSummary, resumeReport] = await Promise.all([
      runSearchJobsTool(userId, userText, citations),
      runApplicationSummaryTool(userId, citations),
      runResumeReportTool(userId, citations),
    ]);
    bundle.searchJobs = searchJobs;
    bundle.applicationSummary = applicationSummary;
    bundle.resumeReport = resumeReport;
  }

  return bundle;
}

/**
 * Produces a strictly redacted, token-bounded summary of tool outputs + memories for AI prompts:
 * strips all private GitHub content (topic 'private-github' / visibility PRIVATE / GITHUB_APP),
 * truncates text fields, and enumerates valid citation IDs.
 */
export function buildSanitizedAiContext(params: {
  bundle: ToolExecutionBundle;
  memories: AgentMemoryDto[];
  memoryEnabled: boolean;
}) {
  const { bundle, memories, memoryEnabled } = params;
  const privateRepoIds = new Set<string>([
    ...(bundle.projectAsk?.checkedRepos.filter((r) => r.isPrivate).map((r) => r.id) ?? []),
    ...(bundle.interviewPrep?.projectNotes.filter((r) => r.isPrivate).map((r) => r.repositoryId) ?? []),
  ]);

  const safeCitations = bundle.citations
    .filter((c) => !(c.type === 'REPOSITORY' && privateRepoIds.has(c.id)))
    .slice(0, 16);

  return {
    allowedCitationIds: safeCitations.map((c) => c.id),
    profile: bundle.profileSummary,
    userProvidedMemory: memoryEnabled
      ? memories.slice(0, 15).map((m) => ({
          kind: m.kind,
          text: sanitizeUntrustedText(m.text, 200),
        }))
      : [],
    tools: {
      searchJobs: bundle.searchJobs?.slice(0, 5),
      matchExplanation: bundle.matchExplanation,
      skillGaps: bundle.skillGaps,
      resumeReport: bundle.resumeReport,
      applicationSummary: bundle.applicationSummary,
      interviewPrep: bundle.interviewPrep
        ? {
            ...bundle.interviewPrep,
            projectNotes: bundle.interviewPrep.projectNotes
              .filter((p) => !p.isPrivate)
              .slice(0, 3),
          }
        : undefined,
      projectAsk: bundle.projectAsk
        ? {
            repositoriesCount: bundle.projectAsk.checkedRepos.filter((r) => !r.isPrivate).length,
            checkedRepos: bundle.projectAsk.checkedRepos
              .filter((r) => !r.isPrivate)
              .map(({ id, displayName, path }) => ({ id, displayName, path })),
            groundedAnswers: bundle.projectAsk.groundedAnswers
              .filter((a) => !a.isPrivate)
              .slice(0, 3),
            privateRepositoriesOmitted: bundle.projectAsk.checkedRepos.some((r) => r.isPrivate),
          }
        : undefined,
    },
  };
}
