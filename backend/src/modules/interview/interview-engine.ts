import type {
  InterviewDifficulty,
  InterviewDifficultyStepDto,
  InterviewLanguage,
  InterviewPersona,
  InterviewQuestionCategory,
  InterviewQuestionGroup,
  InterviewType,
} from '@jobpilot/shared';

export function questionSetConfigForSessionType(interviewType: InterviewType): {
  category: InterviewQuestionCategory;
  questionGroups: InterviewQuestionGroup[];
} {
  switch (interviewType) {
    case 'HR':
      return { category: 'HR', questionGroups: ['HR', 'BEHAVIORAL'] };
    case 'BEHAVIORAL':
      return { category: 'BEHAVIORAL', questionGroups: ['BEHAVIORAL', 'HR'] };
    case 'PROJECT_BASED':
      return {
        category: 'PROJECT',
        questionGroups: ['PROJECT_IMPLEMENTATION', 'ARCHITECTURE_DECISIONS', 'DEBUGGING'],
      };
    case 'SYSTEM_DESIGN':
      return {
        category: 'SYSTEM_DESIGN',
        questionGroups: ['SYSTEM_DESIGN', 'ARCHITECTURE_DECISIONS', 'DATABASE_DESIGN'],
      };
    case 'RESUME_BASED':
      return {
        category: 'RESUME',
        questionGroups: ['RESUME_INTRODUCTION', 'PROJECT_IMPLEMENTATION', 'TECHNICAL_FUNDAMENTALS'],
      };
    case 'JOB_SPECIFIC':
      return {
        category: 'JOB_SPECIFIC',
        questionGroups: [
          'TECHNICAL_FUNDAMENTALS',
          'PROJECT_IMPLEMENTATION',
          'ARCHITECTURE_DECISIONS',
        ],
      };
    case 'TECHNICAL':
      return {
        category: 'TECHNICAL',
        questionGroups: ['TECHNICAL_FUNDAMENTALS', 'DATABASE_DESIGN', 'DEBUGGING', 'SECURITY'],
      };
    case 'MIXED':
    default:
      return {
        category: 'TECHNICAL',
        questionGroups: [
          'RESUME_INTRODUCTION',
          'TECHNICAL_FUNDAMENTALS',
          'PROJECT_IMPLEMENTATION',
          'BEHAVIORAL',
          'SYSTEM_DESIGN',
        ],
      };
  }
}

function normalizedWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9.+_-]+/i)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
}

export interface TurnEvaluationAssessment {
  needsFollowUp: boolean;
  feedbackSummary: string;
  followUpPrompt: string | null;
  followUpTopic: string | null;
  followUpConcepts: string[];
  coveredConcepts: string[];
  missingConcepts: string[];
  estimatedScore: number;
}

const DIFFICULTY_LADDER: InterviewDifficulty[] = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED'];

export function nextAdaptiveDifficulty(
  current: InterviewDifficulty,
  score: number,
  bounds: { min?: InterviewDifficulty; max?: InterviewDifficulty } = {},
): { nextDifficulty: InterviewDifficulty; changed: boolean; reason: string } {
  const idx = DIFFICULTY_LADDER.indexOf(current);
  const minIdx = bounds.min ? DIFFICULTY_LADDER.indexOf(bounds.min) : 0;
  const maxIdx = bounds.max ? DIFFICULTY_LADDER.indexOf(bounds.max) : DIFFICULTY_LADDER.length - 1;

  if (score >= 80 && idx < maxIdx) {
    const next = DIFFICULTY_LADDER[idx + 1]!;
    return {
      nextDifficulty: next,
      changed: true,
      reason: `Strong score (${score}/100 >= 80) increased difficulty from ${current} to ${next}.`,
    };
  }
  if (score <= 40 && idx > minIdx) {
    const next = DIFFICULTY_LADDER[idx - 1]!;
    return {
      nextDifficulty: next,
      changed: true,
      reason: `Score (${score}/100 <= 40) stepped difficulty down from ${current} to ${next}.`,
    };
  }
  return {
    nextDifficulty: current,
    changed: false,
    reason: `Maintained ${current} difficulty (score ${score}/100).`,
  };
}

function applyPersonaToPrompt(
  prompt: string,
  persona: InterviewPersona,
  language: InterviewLanguage,
): string {
  if (persona === 'friendly' && language === 'ENGLISH') {
    return `Good start — let's explore this a bit further: ${prompt}`;
  }
  if (persona === 'tough' && language === 'ENGLISH') {
    return `Let's pressure-test that claim directly: ${prompt}`;
  }
  return prompt;
}

export function evaluateTurnForInterviewFlow(params: {
  turnKind: 'PRIMARY' | 'FOLLOW_UP';
  topic: string | null;
  expectedConcepts: string[];
  storedFollowUps: string[];
  answer: string | null;
  isSkipped: boolean;
  language: InterviewLanguage;
  difficulty: InterviewDifficulty;
  alreadyFollowedUp?: boolean;
  followUpCount?: number;
  persona?: InterviewPersona;
}): TurnEvaluationAssessment {
  const {
    turnKind,
    topic,
    expectedConcepts,
    storedFollowUps,
    answer,
    isSkipped,
    language,
    persona = 'neutral',
  } = params;
  const followUpCount = params.followUpCount ?? (params.alreadyFollowedUp ? 1 : 0);

  if (isSkipped || !answer?.trim()) {
    return {
      needsFollowUp: false,
      feedbackSummary: 'Question skipped. Marked for later revision.',
      followUpPrompt: null,
      followUpTopic: null,
      followUpConcepts: [],
      coveredConcepts: [],
      missingConcepts: expectedConcepts,
      estimatedScore: 0,
    };
  }

  const lower = answer.toLowerCase();
  const words = normalizedWords(answer);
  const coveredConcepts: string[] = [];
  const missingConcepts: string[] = [];

  for (const concept of expectedConcepts) {
    const tokens = normalizedWords(concept);
    const matched = tokens.some((tok) => lower.includes(tok));
    if (matched) coveredConcepts.push(concept);
    else missingConcepts.push(concept);
  }

  const wordCount = words.length;
  const conceptRatio = expectedConcepts.length
    ? coveredConcepts.length / expectedConcepts.length
    : wordCount >= 18
      ? 1
      : 0.4;
  const depthFactor = Math.min(1, wordCount / 40);
  const estimatedScore = Math.max(
    10,
    Math.min(100, Math.round(conceptRatio * 65 + depthFactor * 35)),
  );

  const isBriefOrIncomplete = wordCount < 18 || (expectedConcepts.length > 0 && conceptRatio < 0.5);
  const hasTechnicalReasoning =
    /(because|trade-?off|failover|pool|timeout|index|cache|queue|lock|latency|consistency|async|constraint|retry)/i.test(
      lower,
    );
  const canAskFirstFollowUp = turnKind === 'PRIMARY' && followUpCount === 0 && isBriefOrIncomplete;
  const canAskSecondFollowUp =
    turnKind === 'FOLLOW_UP' &&
    followUpCount === 1 &&
    missingConcepts.length > 0 &&
    (wordCount < 18 || (coveredConcepts.length === 0 && !hasTechnicalReasoning));

  if (canAskFirstFollowUp || canAskSecondFollowUp) {
    const focusMissing = missingConcepts[0] ?? 'edge cases and failure handling';
    const topicLabel = topic ?? 'this concept';

    let followUpPrompt =
      followUpCount === 0 ? storedFollowUps[0]?.trim() : storedFollowUps[1]?.trim();
    if (!followUpPrompt || (missingConcepts.length > 0 && (wordCount < 18 || followUpCount === 1))) {
      if (language === 'HINGLISH') {
        followUpPrompt = `Aapne "${topicLabel}" par brief jawab diya hai. Kya aap thoda detail mein bata sakte hain ki "${focusMissing}" ko kaise handle karenge?`;
      } else if (language === 'HINDI') {
        followUpPrompt = `आपने "${topicLabel}" का संक्षिप्त उत्तर दिया है। कृपया विस्तार से समझाइए कि आप "${focusMissing}" को कैसे संभालेंगे?`;
      } else if (followUpCount === 1) {
        followUpPrompt = `You still haven't covered ${focusMissing} for "${topicLabel}". Specifically, how does ${focusMissing} affect trade-offs or failure behavior?`;
      } else {
        followUpPrompt = `You kept your response on "${topicLabel}" brief and didn't cover ${focusMissing} yet. How would your design handle ${focusMissing} in practice?`;
      }
    }

    return {
      needsFollowUp: true,
      feedbackSummary:
        coveredConcepts.length > 0
          ? `Covered ${coveredConcepts.join(', ')}; brief explanation prompted a follow-up on ${focusMissing}.`
          : `Answer was brief (${wordCount} words); interviewer asked a clarifying follow-up on ${focusMissing}.`,
      followUpPrompt: applyPersonaToPrompt(followUpPrompt, persona, language),
      followUpTopic: topicLabel,
      followUpConcepts: missingConcepts.slice(0, 3),
      coveredConcepts,
      missingConcepts,
      estimatedScore,
    };
  }

  const feedbackSummary =
    coveredConcepts.length > 0
      ? `Addressed ${coveredConcepts.join(', ')}${missingConcepts.length ? ` (also worth mentioning: ${missingConcepts.slice(0, 2).join(', ')})` : ''}.`
      : `Recorded response (${wordCount} words). Deterministic flow noted explanation clarity.`;

  return {
    needsFollowUp: false,
    feedbackSummary,
    followUpPrompt: null,
    followUpTopic: null,
    followUpConcepts: [],
    coveredConcepts,
    missingConcepts,
    estimatedScore,
  };
}

export function buildSessionSummary(params: {
  targetRole: string;
  companyName: string | null;
  status: 'COMPLETED' | 'ABANDONED';
  turns: Array<{
    turnKind: string;
    topic: string | null;
    candidateAnswer: string | null;
    isSkipped: boolean;
  }>;
  difficultyPath?: InterviewDifficultyStepDto[];
  missedConcepts?: string[];
}): string {
  const answeredPrimary = params.turns.filter(
    (t) => t.turnKind === 'PRIMARY' && !t.isSkipped && Boolean(t.candidateAnswer?.trim()),
  ).length;
  const followUpsAnswered = params.turns.filter(
    (t) => t.turnKind === 'FOLLOW_UP' && !t.isSkipped && Boolean(t.candidateAnswer?.trim()),
  ).length;
  const skipped = params.turns.filter((t) => t.isSkipped).length;
  const coveredTopics = [
    ...new Set(
      params.turns
        .filter((t) => !t.isSkipped && t.topic)
        .map((t) => t.topic as string),
    ),
  ];
  const skippedTopics = [
    ...new Set(
      params.turns
        .filter((t) => t.isSkipped && t.topic)
        .map((t) => t.topic as string),
    ),
  ];

  const roleContext = params.companyName
    ? `${params.targetRole} (${params.companyName})`
    : params.targetRole;

  const pathLabels =
    params.difficultyPath && params.difficultyPath.length > 0
      ? [
          params.difficultyPath[0]!.from,
          ...params.difficultyPath.filter((s) => s.to !== s.from).map((s) => s.to),
        ]
      : [];
  const missed = [...new Set(params.missedConcepts ?? [])].slice(0, 6);

  return [
    `Mock interview ${params.status === 'COMPLETED' ? 'completed' : 'ended early'} for ${roleContext}.`,
    `Answered ${answeredPrimary} primary question${answeredPrimary === 1 ? '' : 's'}` +
      (followUpsAnswered > 0 ? ` and ${followUpsAnswered} follow-up${followUpsAnswered === 1 ? '' : 's'}` : '') +
      (skipped > 0 ? `; skipped ${skipped}` : '.'),
    coveredTopics.length > 0 ? `Topics practiced: ${coveredTopics.slice(0, 6).join(', ')}.` : '',
    pathLabels.length > 1 ? `Difficulty path: ${pathLabels.join(' -> ')}.` : '',
    missed.length > 0 ? `Concepts missed: ${missed.join(', ')}.` : '',
    skippedTopics.length > 0 ? `Revisit skipped topics: ${skippedTopics.slice(0, 4).join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
