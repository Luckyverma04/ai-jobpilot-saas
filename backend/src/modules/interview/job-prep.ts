import type {
  InterviewJobPrepReportDto,
  InterviewQuestionDto,
  InterviewQuestionSetDto,
  InterviewResumeOptionDto,
  InterviewUserCorrectionsDto,
  JobPrepDayPlanDto,
  JobPrepLogisticsNoteDto,
  JobPrepRelevantProjectDto,
  JobPrepResearchItemDto,
  JobPrepSkillItemDto,
  JobPrepSkillQuestionGroupDto,
  JobPrepStarPromptDto,
  JobPrepStudyTopicDto,
  ResumeIntelligenceDto,
} from '@jobpilot/shared';
import { canonicalSkillKey } from '../jobs/relevance.js';
import { experienceInfo } from '../jobs/priority.js';
import type { Evaluation } from '../matching/engine.js';

const STUDY_TOPICS_MAP: Record<string, string[]> = {
  redis: [
    'Cache-aside vs write-through patterns and TTL invalidation',
    'Distributed locks (SET NX EX), fencing tokens, and DB fallback on Redis outage',
  ],
  postgresql: [
    'B-tree vs GIN indexing, EXPLAIN ANALYZE, and avoiding N+1 queries',
    'ACID isolation levels, row locks (SELECT FOR UPDATE), and atomic transactions',
  ],
  'node.js': [
    'Event loop phases, non-blocking I/O, and handling unhandled promise rejections',
    'Request validation, rate limiting, and graceful shutdown under load',
  ],
  typescript: [
    'Strict narrowing, discriminated unions, and runtime Zod schema boundaries',
    'Async error modeling and shared contract typing across client/server',
  ],
  react: [
    'State colocating, effect cleanup, and preventing race conditions in async fetches',
    'Query caching invalidation, optimistic UI safety, and accessible forms',
  ],
  kafka: [
    'Partitions, consumer groups, offset commits, and at-least-once idempotent consumers',
    'Dead-letter queues, backpressure, and ordering guarantees per partition key',
  ],
  kubernetes: [
    'Pods, Deployments, Services, liveness/readiness probes, and rolling updates',
    'Resource requests/limits, ConfigMaps/Secrets, and horizontal pod autoscaling',
  ],
  docker: [
    'Multi-stage image builds, layer caching, and minimal non-root runtime containers',
    'Container networking, environment injection, and healthchecks',
  ],
  aws: [
    'Least-privilege IAM roles, VPC subnets, and S3 pre-signed/private object access',
    'Managed queues/databases, scaling bottlenecks, and cost/observability trade-offs',
  ],
  python: [
    'Data structures complexity, async/sync concurrency, and clean exception boundaries',
    'API serialization, dependency isolation, and automated pytest verification',
  ],
};

function studyFocusForTopic(name: string): string[] {
  const key = canonicalSkillKey(name);
  if (STUDY_TOPICS_MAP[key]) return STUDY_TOPICS_MAP[key];
  return [
    `Core fundamentals, practical use cases, and failure modes of ${name}`,
    `How ${name} compares to tools you already have evidence for on your resume`,
  ];
}

export function buildJobPreparationReport(params: {
  job: {
    id: string;
    title: string;
    companyName: string | null;
    location: string | null;
    sourcePlatform: string;
    jobUrl: string;
    applyUrl: string;
    description: string;
    skills: string[];
    requirements: string[];
    experienceLevel: string | null;
    isExpired: boolean;
    isPrivateImport: boolean;
  };
  selectedResume: { id: string; title: string; targetRole: string | null } | null;
  availableResumes: InterviewResumeOptionDto[];
  evaluation: Evaluation;
  intelligence: ResumeIntelligenceDto | null;
  userCorrections: InterviewUserCorrectionsDto | null;
  resumeText?: string | null;
  resumesAnalyzed: boolean;
  linkedQuestionSet: InterviewQuestionSetDto | null;
  potentialQuestions: InterviewQuestionDto[];
}): InterviewJobPrepReportDto {
  const {
    job,
    selectedResume,
    availableResumes,
    evaluation,
    intelligence,
    userCorrections,
    resumeText,
    resumesAnalyzed,
    linkedQuestionSet,
    potentialQuestions,
  } = params;

  const removedSet = new Set(
    (userCorrections?.removedSkillKeys ?? []).map((k) => canonicalSkillKey(k)),
  );
  const learningSet = new Set(
    (userCorrections?.learningSkillKeys ?? []).map((k) => canonicalSkillKey(k)),
  );

  const evidenceMap = new Map<
    string,
    {
      name: string;
      evidence: string;
      evidenceType: string;
      proficiency: string;
      isLearningOnly: boolean;
    }
  >();

  for (const ev of intelligence?.technologyEvidence ?? []) {
    const key = canonicalSkillKey(ev.canonicalKey || ev.name);
    if (removedSet.has(key)) continue;
    const isLearning = learningSet.has(key) || ev.isLearningOnly || ev.proficiency === 'LEARNING';
    evidenceMap.set(key, {
      name: ev.name,
      evidence: ev.evidence,
      evidenceType: ev.evidenceType,
      proficiency: isLearning ? 'LEARNING' : ev.proficiency,
      isLearningOnly: isLearning,
    });
  }

  for (const added of userCorrections?.addedSkills ?? []) {
    const key = canonicalSkillKey(added.name);
    if (removedSet.has(key) || evidenceMap.has(key)) continue;
    const isLearning = learningSet.has(key) || added.proficiency === 'LEARNING';
    evidenceMap.set(key, {
      name: added.name,
      evidence: added.note || 'Added via candidate interview profile corrections.',
      evidenceType: 'SELF_REPORTED',
      proficiency: isLearning ? 'LEARNING' : added.proficiency,
      isLearningOnly: isLearning,
    });
  }

  const strongEvidence: JobPrepSkillItemDto[] = [];
  const needsRevision: JobPrepSkillItemDto[] = [];
  const requiresClarification: JobPrepSkillItemDto[] = [];
  const missingEvidence: JobPrepSkillItemDto[] = [];
  const seenKeys = new Set<string>();

  for (const skill of evaluation.matchedSkills) {
    const key = canonicalSkillKey(skill);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const ev = evidenceMap.get(key);
    if (ev?.isLearningOnly) {
      needsRevision.push({
        name: skill,
        canonicalKey: key,
        evidence: ev.evidence || 'Marked as currently learning.',
        status: 'NEEDS_REVISION',
        note: 'Listed as learning-stage knowledge. Revise core fundamentals and clarify hands-on scope honestly.',
      });
    } else if (
      ev &&
      (ev.evidenceType === 'PROJECT' ||
        ev.evidenceType === 'EXPERIENCE' ||
        ev.proficiency === 'DEMONSTRATED' ||
        ev.proficiency === 'PRACTICED')
    ) {
      strongEvidence.push({
        name: skill,
        canonicalKey: key,
        evidence: ev.evidence || `Evidenced in ${ev.evidenceType.toLowerCase()}.`,
        status: 'STRONG_EVIDENCE',
        note: 'Strong evidence on your resume; prepare to defend implementation choices and edge cases.',
      });
    } else if (ev) {
      requiresClarification.push({
        name: skill,
        canonicalKey: key,
        evidence: ev.evidence || 'Listed without detailed project or work bullets.',
        status: 'REQUIRES_CLARIFICATION',
        note: 'Present on resume/profile without deep project metrics; prepare one concrete practical example.',
      });
    } else {
      requiresClarification.push({
        name: skill,
        canonicalKey: key,
        evidence: 'Matched via normalized profile skills or aliases.',
        status: 'REQUIRES_CLARIFICATION',
        note: 'Clarify exact context, tools, and depth of usage during resume screening.',
      });
    }
  }

  for (const gap of evaluation.missingSkills) {
    const key = canonicalSkillKey(gap);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const ev = evidenceMap.get(key);
    if (ev?.isLearningOnly) {
      needsRevision.push({
        name: gap,
        canonicalKey: key,
        evidence: ev.evidence || 'Currently learning.',
        status: 'NEEDS_REVISION',
        note: 'Job requires this skill and you flagged it as learning; review fundamentals before interviewing.',
      });
    } else {
      missingEvidence.push({
        name: gap,
        canonicalKey: key,
        evidence: 'No direct evidence found in the selected resume.',
        status: 'MISSING_EVIDENCE',
        note: 'Not evidenced on your resume yet (this does not prove lack of ability—frame transferable fundamentals honestly).',
      });
    }
  }

  // Keep logistics / compensation strictly separate from interview technical competency
  const expInfo = experienceInfo({
    title: job.title,
    location: job.location,
    experienceLevel: job.experienceLevel,
    requirements: job.requirements,
    description: job.description,
  });

  const logisticsNotes: JobPrepLogisticsNoteDto[] = [
    {
      dimension: 'LOCATION',
      status:
        evaluation.scoreBreakdown.location == null
          ? 'UNKNOWN'
          : evaluation.locationMatch
            ? 'ALIGNED'
            : 'NOT_ALIGNED',
      summary:
        evaluation.scoreBreakdown.location == null
          ? 'Location preference comparison is unavailable for this posting.'
          : evaluation.locationMatch
            ? `Location & work mode (${job.location || 'Remote'}) align with your preferences.`
            : `Location/work mode (${job.location || 'Unspecified'}) differs from your preference — treated strictly as a logistics factor, not technical readiness.`,
    },
    {
      dimension: 'SALARY',
      status:
        evaluation.scoreBreakdown.salary == null
          ? 'UNKNOWN'
          : evaluation.salaryMatch
            ? 'ALIGNED'
            : 'NOT_ALIGNED',
      summary:
        evaluation.scoreBreakdown.salary == null
          ? 'Compensation range not listed on this posting.'
          : evaluation.salaryMatch
            ? 'Listed compensation range aligns with your target minimum.'
            : 'Compensation range differs from your configured expectation — separate from technical interview preparation.',
    },
    {
      dimension: 'EXPERIENCE',
      status:
        evaluation.scoreBreakdown.experience == null
          ? 'UNKNOWN'
          : evaluation.experienceMatch
            ? 'ALIGNED'
            : 'NOT_ALIGNED',
      summary: expInfo
        ? `Job mentions ${expInfo.label}; your background alignment was ${evaluation.experienceMatch ? 'verified' : 'flagged as a potential stretch'}.`
        : 'Explicit years-of-experience requirement was not listed.',
    },
  ];

  // Rank candidate projects by overlap with job skills
  const jobTargetKeys = new Set(
    [...evaluation.matchedSkills, ...evaluation.missingSkills, ...job.skills].map((s) =>
      canonicalSkillKey(s),
    ),
  );

  const relevantProjects: JobPrepRelevantProjectDto[] = (intelligence?.projects ?? [])
    .map((proj) => {
      const matchedTech = proj.technicalStack.filter((t) =>
        jobTargetKeys.has(canonicalSkillKey(t)),
      );
      const talkingPoints = [
        proj.candidateContribution || proj.purpose,
        ...proj.architectureEvidence.slice(0, 2),
        ...(proj.missingImplementationDetails.length > 0
          ? [`Clarify before interview: ${proj.missingImplementationDetails[0]}`]
          : []),
      ]
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5);
      return {
        id: proj.id,
        title: proj.title,
        purpose: proj.purpose,
        matchedTechnologies: matchedTech.length ? matchedTech : proj.technicalStack.slice(0, 4),
        relevantTopics: proj.possibleInterviewTopics.slice(0, 6),
        talkingPoints,
        _overlap: matchedTech.length,
      };
    })
    .sort((a, b) => b._overlap - a._overlap)
    .slice(0, 4)
    .map(({ _overlap: _unused, ...rest }) => rest);

  // Extract clean requirement bullets
  const jobRequirements = [
    ...job.requirements.map((r) => r.trim()),
    ...job.description
      .split(/\n+/)
      .map((l) => l.replace(/^[-•*]\s*/, '').trim())
      .filter(
        (l) =>
          l.length >= 16 &&
          l.length <= 240 &&
          /\b(experience|proficien|knowledge|build|design|develop|manage|architect|testing|database|api|scalable)\b/i.test(
            l,
          ),
      ),
  ]
    .filter((v, idx, arr) => v.length > 0 && arr.indexOf(v) === idx)
    .slice(0, 15);

  const likelyTechnicalTopics = [
    ...strongEvidence.map((s) => s.name),
    ...needsRevision.map((s) => `${s.name} (revision)`),
    ...missingEvidence.slice(0, 4).map((s) => `${s.name} (fundamentals & conceptual comparison)`),
    ...relevantProjects.flatMap((p) => p.relevantTopics).slice(0, 4),
  ]
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(0, 14);

  const recommendedPreparationOrder: string[] = [];
  if (strongEvidence.length > 0) {
    recommendedPreparationOrder.push(
      `1. Lock in strengths: rehearse concrete trade-offs and edge cases for ${strongEvidence
        .slice(0, 4)
        .map((s) => s.name)
        .join(', ')}.`,
    );
  }
  if (needsRevision.length > 0) {
    recommendedPreparationOrder.push(
      `Revise learning/partial areas: refresh fundamentals of ${needsRevision
        .slice(0, 4)
        .map((s) => s.name)
        .join(', ')} without overstating experience.`,
    );
  }
  if (requiresClarification.length > 0) {
    recommendedPreparationOrder.push(
      `Prepare short proof examples for skills needing clarification: ${requiresClarification
        .slice(0, 3)
        .map((s) => s.name)
        .join(', ')}.`,
    );
  }
  if (missingEvidence.length > 0) {
    recommendedPreparationOrder.push(
      `Bridge missing-evidence requirements (${missingEvidence
        .slice(0, 4)
        .map((s) => s.name)
        .join(', ')}) by studying core architecture concepts and mapping analogies from your existing stack.`,
    );
  }
  if (relevantProjects.length > 0) {
    recommendedPreparationOrder.push(
      `Rehearse your 2-minute walkthrough of "${relevantProjects[0]!.title}" covering architecture, failure modes, and personal contribution.`,
    );
  }
  recommendedPreparationOrder.push(
    'Practice the job-specific questions below and bookmark weak items for follow-up revision.',
  );

  const suggestedStudyResources: JobPrepStudyTopicDto[] = [
    ...needsRevision.slice(0, 4).map((item) => ({
      topic: item.name,
      priority: 'HIGH' as const,
      reason: 'Required or learning-level topic needing solid conceptual clarity.',
      focusPoints: studyFocusForTopic(item.name),
    })),
    ...missingEvidence.slice(0, 4).map((item) => ({
      topic: item.name,
      priority: 'MEDIUM' as const,
      reason: 'Listed in job requirements without direct evidence on the selected resume.',
      focusPoints: studyFocusForTopic(item.name),
    })),
    ...strongEvidence.slice(0, 2).map((item) => ({
      topic: item.name,
      priority: 'LOW' as const,
      reason: 'Core evidenced strength — focus on senior follow-ups, failure handling, and trade-offs.',
      focusPoints: studyFocusForTopic(item.name),
    })),
  ].slice(0, 10);

  const companyLabel = job.companyName?.trim() || 'the hiring team';
  const topStackSkills = [
    ...strongEvidence.map((s) => s.name),
    ...needsRevision.map((s) => s.name),
    ...missingEvidence.map((s) => s.name),
  ]
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(0, 4);

  const companyResearchChecklist: JobPrepResearchItemDto[] = [
    {
      id: 'research-company',
      title: `Review ${companyLabel}'s core product & engineering model`,
      detail: `Check how ${companyLabel} delivers value to users and what scale or reliability challenges a ${job.title} owns (stick to verified public company info).`,
      source: 'COMPANY',
    },
    {
      id: 'research-role',
      title: `Map JD outcomes for ${job.title}`,
      detail:
        jobRequirements.length > 0
          ? `Review the top listed expectations (starting with: "${jobRequirements[0]!.slice(0, 140)}") and note 1 concrete question for the interviewer.`
          : `Break down core responsibilities in the ${job.title} posting and prepare 2 clarifying scope questions.`,
      source: 'ROLE',
    },
    {
      id: 'research-stack',
      title: 'Inspect stack alignment & trade-offs',
      detail:
        topStackSkills.length > 0
          ? `Compare how this role uses ${topStackSkills.join(', ')} against the tools evidenced on your resume.`
          : 'Identify the primary tools requested in the posting and prepare practical trade-off examples.',
      source: 'STACK',
    },
    {
      id: 'research-logistics',
      title: 'Confirm role logistics & level expectations',
      detail: `Verify ${expInfo?.label ?? (job.experienceLevel || 'experience expectations')}, work location (${job.location || 'listed format'}), and notice period alignment before HR screens.`,
      source: 'LOGISTICS',
    },
  ];

  const skillQuestionPrompts: JobPrepSkillQuestionGroupDto[] = [
    ...strongEvidence.map((s) => ({
      skill: s.name,
      status: 'STRONG_EVIDENCE' as const,
      questions: [
        `Walk through a production bug or performance bottleneck you resolved using ${s.name}.`,
        `What key architectural trade-offs do you weigh when choosing or scaling ${s.name}?`,
      ],
    })),
    ...needsRevision.map((s) => ({
      skill: s.name,
      status: 'NEEDS_REVISION' as const,
      questions: [
        `Explain the core execution model and common failure modes of ${s.name} clearly.`,
        `Describe what you have built or studied with ${s.name} so far without overstating production scale.`,
      ],
    })),
    ...requiresClarification.map((s) => ({
      skill: s.name,
      status: 'NEEDS_CLARIFICATION' as const,
      questions: [
        `Share one specific feature, test, or workflow where you applied ${s.name}.`,
        `How would you validate or debug an issue involving ${s.name} during an incident?`,
      ],
    })),
    ...missingEvidence.map((s) => ({
      skill: s.name,
      status: 'MISSING_EVIDENCE' as const,
      questions: [
        `Explain the fundamentals of ${s.name} and how it relates to technologies already on your resume.`,
        `How would you ramp up quickly on ${s.name} in your first 30 days on the job?`,
      ],
    })),
  ].slice(0, 12);

  type CandidateBullet = {
    sourceLabel: string;
    text: string;
    hintSkills: string[];
  };
  const candidateBullets: CandidateBullet[] = [];
  for (const role of [...(intelligence?.employmentHistory ?? []), ...(intelligence?.internships ?? [])]) {
    const label = [role.title, role.company].filter(Boolean).join(' @ ') || 'Resume Experience';
    for (const b of role.bullets) {
      const clean = b.trim();
      if (clean.length >= 20) {
        candidateBullets.push({ sourceLabel: label, text: clean, hintSkills: [] });
      }
    }
  }
  for (const proj of intelligence?.projects ?? []) {
    const candidates = [
      proj.candidateContribution,
      ...proj.statedOutcomes,
      ...proj.architectureEvidence,
    ]
      .map((s) => s.trim())
      .filter((s) => s.length >= 20);
    for (const text of candidates) {
      candidateBullets.push({
        sourceLabel: `Project: ${proj.title}`,
        text,
        hintSkills: proj.technicalStack,
      });
    }
  }
  for (const ach of intelligence?.achievements ?? []) {
    const clean = ach.trim();
    if (clean.length >= 20) {
      candidateBullets.push({ sourceLabel: 'Resume Achievement', text: clean, hintSkills: [] });
    }
  }
  if (candidateBullets.length < 3 && resumeText) {
    for (const raw of resumeText.split(/\r?\n/)) {
      const match = /^\s*(?:[-*•]|(?:\d+\.))\s*(.+)$/.exec(raw);
      const clean = match?.[1]?.trim() ?? '';
      if (clean.length >= 24 && !/@|https?:\/\//i.test(clean)) {
        candidateBullets.push({ sourceLabel: 'Resume Bullet', text: clean, hintSkills: [] });
      }
    }
  }

  const jdSkillTerms = [...job.skills, ...evaluation.matchedSkills, ...evaluation.missingSkills]
    .filter((v, idx, arr) => v.trim().length > 0 && arr.indexOf(v) === idx);
  const scoredBullets: Array<CandidateBullet & { skillFocus: string; overlap: number }> = [];
  const seenBulletText = new Set<string>();
  for (const item of candidateBullets) {
    const normalized = item.text.toLowerCase();
    if (seenBulletText.has(normalized)) continue;
    seenBulletText.add(normalized);
    const matchingSkill =
      jdSkillTerms.find((sk) => normalized.includes(sk.toLowerCase())) ??
      jdSkillTerms.find((sk) => item.hintSkills.some((h) => canonicalSkillKey(h) === canonicalSkillKey(sk)));
    scoredBullets.push({
      ...item,
      skillFocus: matchingSkill ?? (strongEvidence[0]?.name || job.title),
      overlap: matchingSkill ? 2 : item.sourceLabel.startsWith('Project:') ? 1 : 0,
    });
  }
  scoredBullets.sort((a, b) => b.overlap - a.overlap);

  const starPrompts: JobPrepStarPromptDto[] = scoredBullets.slice(0, 3).map((b, idx) => ({
    id: `star-${idx + 1}`,
    skillFocus: b.skillFocus,
    sourceLabel: b.sourceLabel.slice(0, 150),
    cvBullet: b.text.slice(0, 350),
    situationTaskPrompt: `Situation & Task: What problem, constraint, or user need triggered "${b.text.slice(0, 90)}"?`,
    actionPrompt: `Action: Which concrete technical decisions or trade-offs did YOU personally make using ${b.skillFocus}?`,
    resultPrompt: `Result: What measurable outcome or verified lesson came out (only state real metrics you witnessed)?`,
  }));

  const highTopics = needsRevision.slice(0, 3).map((s) => s.name);
  const gapTopics = missingEvidence.slice(0, 3).map((s) => s.name);
  const coreTopics = strongEvidence.slice(0, 3).map((s) => s.name);

  const sevenDayPlan: JobPrepDayPlanDto[] = [
    {
      day: 1,
      title: 'Role breakdown & company context',
      focusSkills: topStackSkills.slice(0, 3),
      tasks: [
        `Complete the ${companyLabel} & ${job.title} research checklist.`,
        `Map 3 target outcomes from the job requirements to your own resume evidence.`,
      ],
    },
    {
      day: 2,
      title: 'Core strength deep-dive',
      focusSkills: coreTopics.length ? coreTopics : topStackSkills.slice(0, 2),
      tasks: [
        coreTopics.length
          ? `Drill senior-level trade-offs & debugging questions for ${coreTopics.join(', ')}.`
          : 'Practice core architecture & debugging questions for your primary stack.',
        'Generate and save targeted job questions to your Question Bank.',
      ],
    },
    {
      day: 3,
      title: 'Revision topics & fundamentals',
      focusSkills: highTopics.length ? highTopics : topStackSkills.slice(0, 2),
      tasks: [
        highTopics.length
          ? `Review fundamentals and failure modes of ${highTopics.join(', ')}.`
          : 'Review one core backend/system concept you marked for sharpening.',
        'Draft 1 short architecture note comparing what you know to what this team uses.',
      ],
    },
    {
      day: 4,
      title: 'Bridge missing requirements honestly',
      focusSkills: gapTopics.length ? gapTopics : topStackSkills.slice(0, 2),
      tasks: [
        gapTopics.length
          ? `Study conceptual foundations for ${gapTopics.join(', ')} and map analogies from your evidenced stack.`
          : 'Identify 2 edge-case questions from the job posting and outline structured answers.',
        'Bookmark any tough questions for spaced review.',
      ],
    },
    {
      day: 5,
      title: 'CV STAR stories & project walkthrough',
      focusSkills: starPrompts.map((s) => s.skillFocus).slice(0, 3),
      tasks: [
        starPrompts.length > 0
          ? `Rehearse your ${starPrompts.length} CV-backed STAR stories aloud in under 2 minutes each.`
          : 'Prepare 2 concise STAR stories from your verified work or project bullets.',
        relevantProjects.length > 0
          ? `Walk through "${relevantProjects[0]!.title}" covering architecture & personal contribution.`
          : 'Practice explaining your primary project end-to-end.',
      ],
    },
    {
      day: 6,
      title: 'Timed mock interview practice',
      focusSkills: topStackSkills.slice(0, 3),
      tasks: [
        'Run an interactive mock session targeting this role using saved questions.',
        'Review answer structure and close any remaining clarification gaps.',
      ],
    },
    {
      day: 7,
      title: 'Final revision & interviewer questions',
      focusSkills: [job.title.slice(0, 40)],
      tasks: [
        'Review bookmarked questions and quick revision bullets only (avoid cramming).',
        'Finalize 2 thoughtful questions for the hiring team on architecture, testing, and onboarding.',
      ],
    },
  ];

  return {
    job: {
      id: job.id,
      title: job.title,
      companyName: job.companyName,
      location: job.location,
      sourcePlatform: job.sourcePlatform,
      jobUrl: job.jobUrl,
      applyUrl: job.applyUrl,
      experienceLabel: expInfo?.label ?? (job.experienceLevel || null),
      isExpired: job.isExpired,
      isPrivateImport: job.isPrivateImport,
    },
    selectedResume,
    availableResumes,
    matchSummary: {
      score: evaluation.score,
      skillMatchPct: evaluation.skillMatchPct,
      recommendation: evaluation.recommendation,
      matchedSkills: evaluation.matchedSkills,
      missingSkills: evaluation.missingSkills,
      whyMatched: evaluation.whyMatched,
      scoreBreakdown: evaluation.scoreBreakdown,
    },
    logisticsNotes,
    jobRequirements,
    strongEvidence,
    needsRevision,
    requiresClarification,
    missingEvidence,
    relevantProjects,
    likelyTechnicalTopics,
    recommendedPreparationOrder: recommendedPreparationOrder.slice(0, 8),
    suggestedStudyResources,
    linkedQuestionSet,
    potentialQuestions,
    resumesAnalyzed,
    companyResearchChecklist,
    skillQuestionPrompts,
    starPrompts,
    sevenDayPlan,
  };
}
