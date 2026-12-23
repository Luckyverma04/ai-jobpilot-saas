import type { AiPrivacyReason } from '@jobpilot/shared';
import type {
  AgentActionType,
  AgentCitationDto,
  AgentIntent,
  AgentSuggestedMemoryDto,
} from '@jobpilot/shared';

export interface SearchJobSummary {
  id: string;
  title: string;
  companyName: string | null;
  companyKey: string | null;
  location: string | null;
  isSaved: boolean;
  experienceLabel: string | null;
  applyUrl: string;
}

export interface MatchExplanationBundle {
  hasEvidence: boolean;
  resumeCount: number;
  defaultResumeId: string | null;
  defaultResumeTitle: string | null;
  totalMatches: number;
  avgScore: number | null;
  topMissingSkills: Array<{ skill: string; count: number }>;
  locationMismatches: number;
  experienceMismatches: number;
  atsScore: number | null;
  atsIssues: string[];
  sampleMatches: Array<{
    jobId: string;
    title: string;
    companyName: string | null;
    score: number;
    missingSkills: string[];
    explanation: string;
  }>;
}

export interface SkillGapBundle {
  jobsAnalyzed: number;
  repositoriesCount: number;
  gaps: Array<{
    skill: string;
    count: number;
    actions: string[];
    suggestion: string;
  }>;
  strengths: Array<{
    skill: string;
    count: number;
    status: string;
  }>;
}

export interface ResumeReportBundle {
  hasResume: boolean;
  resumeId: string | null;
  resumeTitle: string | null;
  versionId: string | null;
  atsScore: number | null;
  weakBullets: number;
  missingSections: string[];
  layoutWarnings: string[];
  recommendations: string[];
}

export interface ApplicationSummaryBundle {
  total: number;
  byStatus: Record<string, number>;
  staleCount: number;
  staleItems: Array<{ id: string; jobId: string; title: string; companyName: string | null; status: string }>;
  upcomingInterviews: Array<{ id: string; title: string; companyName: string | null; interviewAt: string }>;
  dueFollowUps: Array<{ id: string; title: string; companyName: string | null; nextFollowUpAt: string }>;
  latestApplication: { id: string; jobId: string; title: string; status: string } | null;
}

export interface ProjectAskBundle {
  repositoriesCount: number;
  checkedRepos: Array<{ id: string; displayName: string; isPrivate: boolean; path: string }>;
  groundedAnswers: Array<{
    repositoryId: string;
    displayName: string;
    isPrivate: boolean;
    status: 'GROUNDED' | 'NOT_FOUND';
    answer: string;
    citations: Array<{ path: string; startLine: number; endLine: number; snippet: string }>;
  }>;
}

export interface InterviewPrepBundle {
  targetRole: string;
  topic: string | null;
  isTomorrowMode: boolean;
  profileId: string | null;
  questionSetsCount: number;
  sessionsCount: number;
  matchingQuestions: Array<{ id: string; topic: string; difficulty: string; questionText: string }>;
  projectNotes: Array<{ repositoryId: string; displayName: string; isPrivate: boolean; answer: string }>;
}

export interface ToolExecutionBundle {
  intent: AgentIntent;
  citations: AgentCitationDto[];
  searchJobs?: SearchJobSummary[];
  matchExplanation?: MatchExplanationBundle;
  skillGaps?: SkillGapBundle;
  resumeReport?: ResumeReportBundle;
  applicationSummary?: ApplicationSummaryBundle;
  interviewPrep?: InterviewPrepBundle;
  projectAsk?: ProjectAskBundle;
  profileSummary: {
    hasEvidence: boolean;
    preferredTitles: string[];
    preferredLocations: string[];
    skillsCount: number;
    yearsOfExperience: number | null;
    aiPool: 'FREE' | 'PREMIUM';
  };
}

export interface ProposedActionDraft {
  type: AgentActionType;
  title: string;
  description: string;
  payload: Record<string, unknown>;
}

export interface AgentAnswerDraft {
  intent: AgentIntent;
  content: string;
  fromData: string;
  suggestion: string;
  citations: AgentCitationDto[];
  proposedActions: ProposedActionDraft[];
  suggestedMemories: AgentSuggestedMemoryDto[];
  engine: 'DETERMINISTIC' | 'AI';
  tokens?: number | null;
  aiFallbackReason?: string | null;
  privacyReason?: AiPrivacyReason;
}
