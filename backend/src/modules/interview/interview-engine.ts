import type {
  InterviewDifficulty,
  InterviewLanguage,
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
  alreadyFollowedUp: boolean;
}): TurnEvaluationAssessment {
  const {
    turnKind,
    topic,
    expectedConcepts,
    storedFollowUps,
    answer,
    isSkipped,
    language,
    alreadyFollowedUp,
  } = params;

  if (isSkipped || !answer?.trim()) {
    return {
      needsFollowUp: false,
      feedbackSummary: 'Question skipped. Marked for later revision.',
      followUpPrompt: null,
      followUpTopic: null,
      followUpConcepts: [],
      coveredConcepts: [],
      missingConcepts: expectedConcepts,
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

  const isBriefOrIncomplete = wordCount < 18 || (expectedConcepts.length > 0 && conceptRatio < 0.5);

  if (turnKind === 'PRIMARY' && !alreadyFollowedUp && isBriefOrIncomplete) {
    const focusMissing = missingConcepts[0] ?? 'edge cases and failure handling';
    const topicLabel = topic ?? 'this concept';

    let followUpPrompt = storedFollowUps[0]?.trim();
    if (!followUpPrompt || (missingConcepts.length > 0 && wordCount < 18)) {
      if (language === 'HINGLISH') {
        followUpPrompt = `Aapne "${topicLabel}" par brief jawab diya hai. Kya aap thoda detail mein bata sakte hain ki "${focusMissing}" ko kaise handle karenge?`;
      } else if (language === 'HINDI') {
        followUpPrompt = `आपने "${topicLabel}" का संक्षिप्त उत्तर दिया है। कृपया विस्तार से समझाइए कि आप "${focusMissing}" को कैसे संभालेंगे?`;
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
      followUpPrompt,
      followUpTopic: topicLabel,
      followUpConcepts: missingConcepts.slice(0, 3),
      coveredConcepts,
      missingConcepts,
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

  return [
    `Mock interview ${params.status === 'COMPLETED' ? 'completed' : 'ended early'} for ${roleContext}.`,
    `Answered ${answeredPrimary} primary question${answeredPrimary === 1 ? '' : 's'}` +
      (followUpsAnswered > 0 ? ` and ${followUpsAnswered} follow-up${followUpsAnswered === 1 ? '' : 's'}` : '') +
      (skipped > 0 ? `; skipped ${skipped}` : '.'),
    coveredTopics.length > 0 ? `Topics practiced: ${coveredTopics.slice(0, 6).join(', ')}.` : '',
    skippedTopics.length > 0 ? `Revisit skipped topics: ${skippedTopics.slice(0, 4).join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
