import { privacyReasonField } from './privacy.js';
import { z } from 'zod';
import { ExperienceLevel } from './enums.js';

export const InterviewSessionStatusSchema = z.enum([
  'CREATED',
  'IN_PROGRESS',
  'PAUSED',
  'COMPLETED',
  'ABANDONED',
  'FAILED',
]);
export type InterviewSessionStatus = z.infer<typeof InterviewSessionStatusSchema>;

export const InterviewQuestionCategorySchema = z.enum([
  'RESUME',
  'PROJECT',
  'TECHNICAL',
  'BEHAVIORAL',
  'HR',
  'SYSTEM_DESIGN',
  'CODING',
  'SITUATIONAL',
  'JOB_SPECIFIC',
]);
export type InterviewQuestionCategory = z.infer<typeof InterviewQuestionCategorySchema>;

export const InterviewDifficultySchema = z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']);
export type InterviewDifficulty = z.infer<typeof InterviewDifficultySchema>;

export const InterviewLanguageSchema = z.enum(['ENGLISH', 'HINDI', 'HINGLISH']);
export type InterviewLanguage = z.infer<typeof InterviewLanguageSchema>;

export const InterviewTypeSchema = z.enum([
  'TECHNICAL',
  'HR',
  'BEHAVIORAL',
  'PROJECT_BASED',
  'MIXED',
  'SYSTEM_DESIGN',
  'RESUME_BASED',
  'JOB_SPECIFIC',
]);
export type InterviewType = z.infer<typeof InterviewTypeSchema>;

export const InterviewGenerationModeSchema = z.enum(['DETERMINISTIC', 'AI_BATCHED', 'MANUAL']);
export type InterviewGenerationMode = z.infer<typeof InterviewGenerationModeSchema>;

export const InterviewFeaturesSchema = z.strictObject({
  prepEnabled: z.boolean(),
  aiEnabled: z.boolean(),
  ragEnabled: z.boolean(),
  voiceEnabled: z.boolean(),
  codingEnabled: z.boolean(),
  maxQuestions: z.number().int().min(1).max(20),
  maxAnswerLength: z.number().int().min(200).max(12000),
  maxSessionMinutes: z.number().int().min(5).max(120),
  // App-wide flag served with these features so navigation can hide browser automation.
  autoApplyEnabled: z.boolean().default(false),
});
export type InterviewFeaturesDto = z.infer<typeof InterviewFeaturesSchema>;

export const EvidenceReferenceSchema = z.strictObject({
  sourceType: z.enum(['RESUME_SKILL', 'RESUME_PROJECT', 'RESUME_EXPERIENCE', 'JOB_REQUIREMENT']),
  label: z.string().trim().min(1).max(160),
  excerpt: z.string().trim().min(1).max(400).optional(),
});

export const StructuredProfileMetadataSchema = z.strictObject({
  resumeTitle: z.string().trim().min(1).max(180).nullable(),
  resumeVersionNumber: z.number().int().positive().nullable(),
  hasParsedResume: z.boolean(),
  skillCount: z.number().int().min(0).max(500),
  highlightedSkills: z.array(z.string().trim().min(1).max(80)).max(25),
});
export type StructuredProfileMetadataDto = z.infer<typeof StructuredProfileMetadataSchema>;

export const SkillCategorySchema = z.enum([
  'LANGUAGE',
  'FRAMEWORK',
  'DATABASE',
  'CLOUD',
  'TOOL',
  'CONCEPT',
  'OTHER',
]);
export type SkillCategory = z.infer<typeof SkillCategorySchema>;

export const SkillEvidenceTypeSchema = z.enum([
  'PROJECT',
  'EXPERIENCE',
  'CERTIFICATION',
  'SUMMARY',
  'SELF_REPORTED',
  'MISSING',
]);
export type SkillEvidenceType = z.infer<typeof SkillEvidenceTypeSchema>;

export const SkillProficiencySchema = z.enum([
  'UNVERIFIED',
  'LEARNING',
  'PRACTICED',
  'DEMONSTRATED',
]);
export type SkillProficiency = z.infer<typeof SkillProficiencySchema>;

export const TechnologyEvidenceSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  canonicalKey: z.string().trim().min(1).max(100),
  category: SkillCategorySchema,
  evidenceType: SkillEvidenceTypeSchema,
  evidence: z.string().max(400),
  proficiency: SkillProficiencySchema,
  confidence: z.number().min(0).max(1),
  source: z.enum(['RESUME', 'PROFILE', 'USER_CORRECTION']),
  isLearningOnly: z.boolean().default(false),
});
export type TechnologyEvidenceDto = z.infer<typeof TechnologyEvidenceSchema>;

export const ProjectExtractionSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(180),
  purpose: z.string().max(600),
  technicalStack: z.array(z.string().trim().min(1).max(80)).max(30),
  candidateContribution: z.string().max(600),
  architectureEvidence: z.array(z.string().max(300)).max(15),
  technicalChallenges: z.array(z.string().max(300)).max(15),
  statedOutcomes: z.array(z.string().max(300)).max(15),
  possibleInterviewTopics: z.array(z.string().max(120)).max(20),
  missingImplementationDetails: z.array(z.string().max(240)).max(15),
  evidenceSource: z.enum(['RESUME', 'USER_CORRECTION']),
});
export type ProjectExtractionDto = z.infer<typeof ProjectExtractionSchema>;

export const WorkHistoryEntrySchema = z.strictObject({
  company: z.string().max(180),
  title: z.string().max(180),
  period: z.string().max(120).nullable(),
  durationMonths: z.number().int().min(0).max(600).nullable(),
  isInternship: z.boolean(),
  bullets: z.array(z.string().max(400)).max(20),
});
export type WorkHistoryEntryDto = z.infer<typeof WorkHistoryEntrySchema>;

export const EducationSummarySchema = z.strictObject({
  institution: z.string().max(180),
  degree: z.string().max(180).nullable(),
  fieldOfStudy: z.string().max(180).nullable(),
  period: z.string().max(120).nullable(),
});
export type EducationSummaryDto = z.infer<typeof EducationSummarySchema>;

export const CertificationSummarySchema = z.strictObject({
  name: z.string().max(200),
  issuer: z.string().max(180).nullable(),
  issueDate: z.string().max(60).nullable(),
});
export type CertificationSummaryDto = z.infer<typeof CertificationSummarySchema>;

export const ResumeIntelligenceDtoSchema = z.strictObject({
  parserVersion: z.string().min(1).max(32),
  normalizationVersion: z.string().min(1).max(32),
  analysisMode: z.enum(['DETERMINISTIC_REUSE', 'AI_ENRICHED']),
  analyzedAt: z.string(),
  targetRoles: z.array(z.string().trim().min(1).max(120)).max(10),
  professionalSummary: z.string().max(2000).nullable(),
  categorizedSkills: z.strictObject({
    languages: z.array(z.string().max(80)).max(40),
    frameworks: z.array(z.string().max(80)).max(40),
    databases: z.array(z.string().max(80)).max(30),
    cloudPlatforms: z.array(z.string().max(80)).max(30),
    tools: z.array(z.string().max(80)).max(40),
    other: z.array(z.string().max(80)).max(40),
  }),
  technologyEvidence: z.array(TechnologyEvidenceSchema).max(120),
  education: z.array(EducationSummarySchema).max(30),
  certifications: z.array(CertificationSummarySchema).max(30),
  employmentHistory: z.array(WorkHistoryEntrySchema).max(40),
  internships: z.array(WorkHistoryEntrySchema).max(20),
  relevantExperienceMonths: z.number().int().min(0).max(720).nullable(),
  achievements: z.array(z.string().max(400)).max(30),
  projects: z.array(ProjectExtractionSchema).max(30),
});
export type ResumeIntelligenceDto = z.infer<typeof ResumeIntelligenceDtoSchema>;

export const ProjectCorrectionSchema = z.strictObject({
  projectId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(180).optional(),
  purpose: z.string().trim().max(600).optional(),
  technicalStack: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  candidateContribution: z.string().trim().max(600).optional(),
  technicalChallenges: z.array(z.string().trim().min(1).max(300)).max(15).optional(),
  statedOutcomes: z.array(z.string().trim().min(1).max(300)).max(15).optional(),
});

export const InterviewUserCorrectionsSchema = z.strictObject({
  targetRoles: z.array(z.string().trim().min(2).max(120)).max(8).optional(),
  professionalSummary: z.string().trim().max(2000).nullable().optional(),
  addedSkills: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        category: SkillCategorySchema.default('OTHER'),
        proficiency: SkillProficiencySchema.default('PRACTICED'),
        note: z.string().trim().max(240).optional(),
      }),
    )
    .max(30)
    .optional(),
  removedSkillKeys: z.array(z.string().trim().min(1).max(100)).max(40).optional(),
  learningSkillKeys: z.array(z.string().trim().min(1).max(100)).max(40).optional(),
  projectOverrides: z.array(ProjectCorrectionSchema).max(20).optional(),
  updatedAt: z.string().optional(),
});
export type InterviewUserCorrectionsDto = z.infer<typeof InterviewUserCorrectionsSchema>;

export const AnalyzeInterviewProfileRequestSchema = z.strictObject({
  profileId: z.uuid().optional(),
  resumeId: z.uuid().optional(),
  forceRefresh: z.boolean().default(false),
});
export type AnalyzeInterviewProfileRequestDto = z.infer<typeof AnalyzeInterviewProfileRequestSchema>;

export const StructuredProfileEnvelopeSchema = z.union([
  ResumeIntelligenceDtoSchema,
  StructuredProfileMetadataSchema,
]);

export const InterviewProfileCreateSchema = z.strictObject({
  resumeId: z.uuid().optional(),
  targetRole: z.string().trim().min(2, 'Target role must be at least 2 characters').max(120),
  preferredLanguage: InterviewLanguageSchema.default('ENGLISH'),
  preferredDifficulty: InterviewDifficultySchema.default('INTERMEDIATE'),
  experienceLevel: z.enum(ExperienceLevel).optional(),
});
export type InterviewProfileCreateDto = z.infer<typeof InterviewProfileCreateSchema>;

export const InterviewProfileUpdateSchema = z
  .strictObject({
    resumeId: z.uuid().nullable().optional(),
    targetRole: z.string().trim().min(2, 'Target role must be at least 2 characters').max(120).optional(),
    preferredLanguage: InterviewLanguageSchema.optional(),
    preferredDifficulty: InterviewDifficultySchema.optional(),
    experienceLevel: z.enum(ExperienceLevel).nullable().optional(),
  })
  .refine(
    (v) =>
      v.resumeId !== undefined ||
      v.targetRole !== undefined ||
      v.preferredLanguage !== undefined ||
      v.preferredDifficulty !== undefined ||
      v.experienceLevel !== undefined,
    { message: 'Provide at least one profile field to update.' },
  );
export type InterviewProfileUpdateDto = z.infer<typeof InterviewProfileUpdateSchema>;

export const InterviewProfileDtoSchema = z.strictObject({
  id: z.uuid(),
  resumeId: z.uuid().nullable(),
  resumeVersionId: z.uuid().nullable(),
  targetRole: z.string(),
  preferredLanguage: InterviewLanguageSchema,
  preferredDifficulty: InterviewDifficultySchema,
  experienceLevel: z.enum(ExperienceLevel).nullable(),
  analysisVersion: z.number().int().positive(),
  structuredProfile: StructuredProfileMetadataSchema.nullable(),
  intelligence: ResumeIntelligenceDtoSchema.nullable().optional(),
  userCorrections: InterviewUserCorrectionsSchema.nullable().optional(),
  lastAnalyzedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InterviewProfileDto = z.infer<typeof InterviewProfileDtoSchema>;

export const InterviewResumeOptionSchema = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  targetRole: z.string().nullable(),
  isDefault: z.boolean(),
  activeVersionId: z.uuid().nullable(),
  updatedAt: z.string(),
});
export type InterviewResumeOptionDto = z.infer<typeof InterviewResumeOptionSchema>;

export const InterviewQuestionGroupSchema = z.enum([
  'RESUME_INTRODUCTION',
  'TECHNICAL_FUNDAMENTALS',
  'PROJECT_IMPLEMENTATION',
  'ARCHITECTURE_DECISIONS',
  'DEBUGGING',
  'DATABASE_DESIGN',
  'SECURITY',
  'SYSTEM_DESIGN',
  'BEHAVIORAL',
  'HR',
]);
export type InterviewQuestionGroup = z.infer<typeof InterviewQuestionGroupSchema>;

export const InterviewQuestionDtoSchema = z.strictObject({
  id: z.uuid(),
  questionSetId: z.uuid(),
  resumeId: z.uuid().nullable().optional(),
  resumeTitle: z.string().nullable().optional(),
  questionText: z.string(),
  category: InterviewQuestionCategorySchema,
  questionGroup: InterviewQuestionGroupSchema,
  topic: z.string(),
  difficulty: InterviewDifficultySchema,
  expectedConcepts: z.array(z.string().max(120)).max(20),
  followUpQuestions: z.array(z.string().max(260)).max(8),
  evidenceReferences: z.array(EvidenceReferenceSchema).max(10).nullable(),
  answerGuidance: z.array(z.string().max(320)).max(10),
  estimatedAnswerSeconds: z.number().int().min(15).max(900),
  questionOrder: z.number().int().min(1),
  isBookmarked: z.boolean(),
  practicedAt: z.string().nullable(),
  practiceCount: z.number().int().min(0),
  createdAt: z.string(),
});
export type InterviewQuestionDto = z.infer<typeof InterviewQuestionDtoSchema>;

export const InterviewQuestionSetDtoSchema = z.strictObject({
  id: z.uuid(),
  interviewProfileId: z.uuid().nullable(),
  jobId: z.uuid().nullable(),
  resumeId: z.uuid().nullable(),
  resumeVersionId: z.uuid().nullable(),
  focusGroup: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  title: z.string(),
  category: InterviewQuestionCategorySchema,
  difficulty: InterviewDifficultySchema,
  generationMode: InterviewGenerationModeSchema,
  schemaVersion: z.number().int().positive(),
  questionCount: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InterviewQuestionSetDto = z.infer<typeof InterviewQuestionSetDtoSchema>;

export const GenerateInterviewQuestionsSchema = z.strictObject({
  interviewProfileId: z.uuid().optional(),
  resumeId: z.uuid().optional(),
  jobId: z.uuid().optional(),
  projectId: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(2).max(160).optional(),
  category: InterviewQuestionCategorySchema.default('TECHNICAL'),
  questionGroups: z.array(InterviewQuestionGroupSchema).min(1).max(10).optional(),
  difficulty: InterviewDifficultySchema.default('INTERMEDIATE'),
  count: z.coerce.number().int().min(1).max(15).default(5),
  useAi: z.boolean().default(false),
  forceRegenerate: z.boolean().default(false),
});
export type GenerateInterviewQuestionsDto = z.infer<typeof GenerateInterviewQuestionsSchema>;

export const InterviewQuestionsListQuerySchema = z.strictObject({
  search: z.string().trim().max(120).optional(),
  topic: z.string().trim().max(120).optional(),
  category: InterviewQuestionCategorySchema.optional(),
  difficulty: InterviewDifficultySchema.optional(),
  questionGroup: InterviewQuestionGroupSchema.optional(),
  bookmarkedOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  unansweredOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  resumeId: z.uuid().optional(),
  questionSetId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type InterviewQuestionsListQueryDto = z.infer<typeof InterviewQuestionsListQuerySchema>;

export const UpdateInterviewQuestionStateSchema = z
  .strictObject({
    isBookmarked: z.boolean().optional(),
    practiced: z.boolean().optional(),
  })
  .refine((v) => v.isBookmarked !== undefined || v.practiced !== undefined, {
    message: 'Provide isBookmarked or practiced.',
  });
export type UpdateInterviewQuestionStateDto = z.infer<typeof UpdateInterviewQuestionStateSchema>;

export const InterviewPaginatedQuestionsSchema = z.strictObject({
  items: z.array(InterviewQuestionDtoSchema),
  topics: z.array(z.string().max(120)),
  resumes: z.array(
    z.strictObject({
      id: z.uuid(),
      title: z.string(),
    }),
  ),
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().min(0),
  hasMore: z.boolean(),
});
export type InterviewPaginatedQuestionsDto = z.infer<typeof InterviewPaginatedQuestionsSchema>;

export const InterviewQuestionGenerateResponseSchema = z.strictObject({
  questionSet: InterviewQuestionSetDtoSchema,
  questions: z.array(InterviewQuestionDtoSchema),
  cached: z.boolean(),
  aiPersonalized: z.boolean(),
  creditCharged: z.number().int().min(0),
  fallbackReason: z.string().nullable(),
  privacyReason: privacyReasonField,
});
export type InterviewQuestionGenerateResponseDto = z.infer<
  typeof InterviewQuestionGenerateResponseSchema
>;

export const InterviewEvaluationModeSchema = z.enum([
  'LIMITED_DETERMINISTIC',
  'AI_ASSISTED',
]);
export type InterviewEvaluationMode = z.infer<typeof InterviewEvaluationModeSchema>;

export const InterviewRubricTypeSchema = z.enum([
  'TECHNICAL',
  'PROJECT',
  'BEHAVIORAL',
  'HR',
  'CODING',
  'SYSTEM_DESIGN',
]);
export type InterviewRubricType = z.infer<typeof InterviewRubricTypeSchema>;

export const EvaluationDimensionScoreSchema = z.strictObject({
  dimension: z.string().max(80),
  weightPct: z.number().int().min(1).max(100),
  score: z.number().int().min(0).max(100),
  rationale: z.string().max(320),
});
export type EvaluationDimensionScoreDto = z.infer<typeof EvaluationDimensionScoreSchema>;

export const RecommendedEvaluationResourceSchema = z.strictObject({
  title: z.string().max(200),
  topic: z.string().max(120),
  sourceType: z.enum(['KNOWLEDGE_LIBRARY', 'STUDY_TOPIC']),
  documentId: z.uuid().nullable().optional(),
  pageNumber: z.number().int().min(1).nullable().optional(),
  timestampLabel: z.string().max(64).nullable().optional(),
  note: z.string().max(320),
});
export type RecommendedEvaluationResourceDto = z.infer<typeof RecommendedEvaluationResourceSchema>;

export const InterviewPersonaSchema = z.enum(['friendly', 'neutral', 'tough']);
export type InterviewPersona = z.infer<typeof InterviewPersonaSchema>;

export const StarPartSchema = z.strictObject({
  present: z.boolean(),
  quality: z.enum(['MISSING', 'WEAK', 'CLEAR']),
  excerpt: z.string().max(240).nullable(),
  note: z.string().max(240),
});
export type StarPartDto = z.infer<typeof StarPartSchema>;

export const StarAnalysisSchema = z.strictObject({
  score: z.number().int().min(0).max(100),
  situation: StarPartSchema,
  task: StarPartSchema,
  action: StarPartSchema,
  result: StarPartSchema,
  ownershipPronoun: z.enum(['I_OWNED', 'BALANCED', 'WE_HEAVY', 'NONE']),
  iCount: z.number().int().min(0),
  weCount: z.number().int().min(0),
  wordCount: z.number().int().min(0),
  lengthAssessment: z.enum(['TOO_SHORT', 'OPTIMAL', 'TOO_LONG']),
  vagueResult: z.boolean(),
  missingParts: z.array(z.enum(['Situation', 'Task', 'Action', 'Result'])),
  placeholders: z.array(z.string().max(200)).max(6),
  feedback: z.array(z.string().max(320)).max(8),
  aiRewriteTip: z.string().max(1500).nullable().optional(),
  aiAssisted: z.boolean().optional(),
  creditCharged: z.number().int().min(0).optional(),
  fallbackReason: z.string().max(320).nullable().optional(),
  privacyReason: privacyReasonField,
});
export type StarAnalysisDto = z.infer<typeof StarAnalysisSchema>;

export const TechnicalDepthLevelSchema = z.enum([
  'DEFINITION',
  'HOW_IT_WORKS',
  'TRADE_OFFS',
  'REAL_USAGE',
]);
export type TechnicalDepthLevel = z.infer<typeof TechnicalDepthLevelSchema>;

export const ProjectConnectionHintSchema = z.strictObject({
  repositoryId: z.uuid(),
  repositoryName: z.string().max(160),
  technology: z.string().max(80),
  fileCitation: z.string().max(300),
  suggestion: z.string().max(400),
});
export type ProjectConnectionHintDto = z.infer<typeof ProjectConnectionHintSchema>;

export const TechnicalDepthAnalysisSchema = z.strictObject({
  levelReached: TechnicalDepthLevelSchema,
  levelIndex: z.number().int().min(1).max(4),
  levels: z
    .array(
      z.strictObject({
        level: TechnicalDepthLevelSchema,
        label: z.string().max(60),
        reached: z.boolean(),
        evidence: z.string().max(240),
      }),
    )
    .length(4),
  nextStepPrompt: z.string().max(320),
  projectConnections: z.array(ProjectConnectionHintSchema).max(4),
});
export type TechnicalDepthAnalysisDto = z.infer<typeof TechnicalDepthAnalysisSchema>;

export const InterviewDifficultyStepSchema = z.strictObject({
  turnNumber: z.number().int().min(1),
  from: InterviewDifficultySchema,
  to: InterviewDifficultySchema,
  score: z.number().int().min(0).max(100),
  reason: z.string().max(200),
});
export type InterviewDifficultyStepDto = z.infer<typeof InterviewDifficultyStepSchema>;

export const InterviewEvaluationDtoSchema = z.strictObject({
  id: z.uuid(),
  interviewSessionId: z.uuid().nullable(),
  interviewTurnId: z.uuid().nullable(),
  questionId: z.uuid().nullable(),
  attemptNumber: z.number().int().min(1),
  questionText: z.string().max(2000),
  answerSnapshot: z.string().max(12000),
  rubricType: InterviewRubricTypeSchema,
  evaluationMode: InterviewEvaluationModeSchema,
  score: z.number().int().min(0).max(100),
  dimensionScores: z.array(EvaluationDimensionScoreSchema).min(1).max(8),
  strengths: z.array(z.string().max(320)).max(10),
  missingConcepts: z.array(z.string().max(240)).max(12),
  incorrectClaims: z.array(z.string().max(320)).max(10),
  suggestedImprovements: z.array(z.string().max(320)).max(10),
  deductionReasons: z.array(z.string().max(320)).max(10),
  improvedAnswer: z.string().max(4000),
  followUpQuestions: z.array(z.string().max(320)).max(6),
  recommendedResources: z.array(RecommendedEvaluationResourceSchema).max(6),
  isUncertain: z.boolean(),
  uncertaintyNote: z.string().max(400).nullable(),
  starAnalysis: StarAnalysisSchema.nullable().optional(),
  depthAnalysis: TechnicalDepthAnalysisSchema.nullable().optional(),
  creditCharged: z.number().int().min(0),
  previousAttemptScore: z.number().int().min(0).max(100).nullable().optional(),
  scoreDelta: z.number().int().min(-100).max(100).nullable().optional(),
  createdAt: z.string(),
});
export type InterviewEvaluationDto = z.infer<typeof InterviewEvaluationDtoSchema>;

export const InterviewTurnDtoSchema = z.strictObject({
  id: z.uuid(),
  interviewSessionId: z.uuid(),
  questionId: z.uuid().nullable(),
  turnNumber: z.number().int().min(1),
  turnKind: z.enum(['PRIMARY', 'FOLLOW_UP']).default('PRIMARY'),
  difficulty: InterviewDifficultySchema.nullable().optional(),
  questionText: z.string().nullable(),
  topic: z.string().nullable(),
  expectedConcepts: z.array(z.string()).optional(),
  candidateAnswer: z.string().nullable(),
  isSkipped: z.boolean().default(false),
  feedbackSummary: z.string().nullable().optional(),
  latestEvaluation: InterviewEvaluationDtoSchema.nullable().optional(),
  evaluationAttempts: z.array(InterviewEvaluationDtoSchema).optional(),
  submittedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InterviewTurnDto = z.infer<typeof InterviewTurnDtoSchema>;

export const InterviewSessionSummarySchema = z.strictObject({
  id: z.uuid(),
  questionSetId: z.uuid().nullable(),
  interviewProfileId: z.uuid().nullable(),
  resumeId: z.uuid().nullable().optional(),
  jobId: z.uuid().nullable().optional(),
  status: InterviewSessionStatusSchema,
  interviewType: InterviewTypeSchema,
  language: InterviewLanguageSchema,
  difficulty: InterviewDifficultySchema,
  targetRole: z.string().max(120).optional(),
  companyName: z.string().max(160).nullable().optional(),
  targetQuestionCount: z.number().int().min(1).optional(),
  durationMinutes: z.number().int().min(5).optional(),
  currentQuestionPosition: z.number().int().min(0),
  sessionVersion: z.number().int().min(1),
  turnCount: z.number().int().min(0),
  summaryFeedback: z.string().nullable().optional(),
  difficultyPath: z.array(InterviewDifficultyStepSchema).optional(),
  missedConceptsSummary: z.array(z.string().max(120)).optional(),
  persona: InterviewPersonaSchema.optional(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InterviewSessionSummaryDto = z.infer<typeof InterviewSessionSummarySchema>;

export const InterviewSessionDetailSchema = InterviewSessionSummarySchema.extend({
  turns: z.array(InterviewTurnDtoSchema),
  activeTurn: InterviewTurnDtoSchema.nullable().optional(),
});
export type InterviewSessionDetailDto = z.infer<typeof InterviewSessionDetailSchema>;

export const InterviewPaginationQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const InterviewPaginatedQuestionSetsSchema = z.strictObject({
  items: z.array(InterviewQuestionSetDtoSchema),
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().min(0),
  hasMore: z.boolean(),
});

export const InterviewPaginatedSessionsSchema = z.strictObject({
  items: z.array(InterviewSessionSummarySchema),
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().min(0),
  hasMore: z.boolean(),
});

export const InterviewProfileListResponseSchema = z.strictObject({
  features: InterviewFeaturesSchema,
  profiles: z.array(InterviewProfileDtoSchema),
  resumes: z.array(InterviewResumeOptionSchema),
});

export const InterviewDashboardResponseSchema = z.strictObject({
  features: InterviewFeaturesSchema,
  profiles: z.array(InterviewProfileDtoSchema),
  resumes: z.array(InterviewResumeOptionSchema),
  recentQuestionSets: z.array(InterviewQuestionSetDtoSchema),
  recentSessions: z.array(InterviewSessionSummarySchema),
  stats: z.strictObject({
    profileCount: z.number().int().min(0),
    questionSetCount: z.number().int().min(0),
    sessionCount: z.number().int().min(0),
    completedSessionCount: z.number().int().min(0),
  }),
});
export type InterviewDashboardResponseDto = z.infer<typeof InterviewDashboardResponseSchema>;

export const JobPrepSkillStatusSchema = z.enum([
  'STRONG_EVIDENCE',
  'NEEDS_REVISION',
  'REQUIRES_CLARIFICATION',
  'MISSING_EVIDENCE',
]);
export type JobPrepSkillStatus = z.infer<typeof JobPrepSkillStatusSchema>;

export const JobPrepSkillItemSchema = z.strictObject({
  name: z.string().max(120),
  canonicalKey: z.string().max(120),
  evidence: z.string().max(400),
  status: JobPrepSkillStatusSchema,
  note: z.string().max(400),
});
export type JobPrepSkillItemDto = z.infer<typeof JobPrepSkillItemSchema>;

export const JobPrepRelevantProjectSchema = z.strictObject({
  id: z.string().max(64),
  title: z.string().max(180),
  purpose: z.string().max(600),
  matchedTechnologies: z.array(z.string().max(80)).max(20),
  relevantTopics: z.array(z.string().max(120)).max(12),
  talkingPoints: z.array(z.string().max(320)).max(8),
});
export type JobPrepRelevantProjectDto = z.infer<typeof JobPrepRelevantProjectSchema>;

export const JobPrepStudyTopicSchema = z.strictObject({
  topic: z.string().max(120),
  priority: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  reason: z.string().max(320),
  focusPoints: z.array(z.string().max(260)).max(6),
});
export type JobPrepStudyTopicDto = z.infer<typeof JobPrepStudyTopicSchema>;

export const JobPrepLogisticsNoteSchema = z.strictObject({
  dimension: z.enum(['LOCATION', 'SALARY', 'EXPERIENCE', 'EMPLOYMENT_TYPE']),
  status: z.enum(['ALIGNED', 'NOT_ALIGNED', 'UNKNOWN']),
  summary: z.string().max(300),
});
export type JobPrepLogisticsNoteDto = z.infer<typeof JobPrepLogisticsNoteSchema>;

export const JobPrepResearchItemSchema = z.strictObject({
  id: z.string().max(64),
  title: z.string().max(180),
  detail: z.string().max(320),
  source: z.enum(['COMPANY', 'ROLE', 'STACK', 'LOGISTICS']),
});
export type JobPrepResearchItemDto = z.infer<typeof JobPrepResearchItemSchema>;

export const JobPrepSkillQuestionGroupSchema = z.strictObject({
  skill: z.string().max(120),
  status: z.enum(['STRONG_EVIDENCE', 'NEEDS_REVISION', 'NEEDS_CLARIFICATION', 'MISSING_EVIDENCE']),
  questions: z.array(z.string().max(260)).max(3),
});
export type JobPrepSkillQuestionGroupDto = z.infer<typeof JobPrepSkillQuestionGroupSchema>;

export const JobPrepStarPromptSchema = z.strictObject({
  id: z.string().max(64),
  skillFocus: z.string().max(120),
  sourceLabel: z.string().max(160),
  cvBullet: z.string().max(360),
  situationTaskPrompt: z.string().max(260),
  actionPrompt: z.string().max(260),
  resultPrompt: z.string().max(260),
});
export type JobPrepStarPromptDto = z.infer<typeof JobPrepStarPromptSchema>;

export const JobPrepDayPlanSchema = z.strictObject({
  day: z.number().int().min(1).max(7),
  title: z.string().max(140),
  focusSkills: z.array(z.string().max(100)).max(5),
  tasks: z.array(z.string().max(260)).max(4),
});
export type JobPrepDayPlanDto = z.infer<typeof JobPrepDayPlanSchema>;

export const InterviewJobPrepReportSchema = z.strictObject({
  job: z.strictObject({
    id: z.uuid(),
    title: z.string().max(300),
    companyName: z.string().max(200).nullable(),
    location: z.string().max(200).nullable(),
    sourcePlatform: z.string().max(64),
    jobUrl: z.string().max(2048),
    applyUrl: z.string().max(2048),
    experienceLabel: z.string().max(120).nullable(),
    isExpired: z.boolean(),
    isPrivateImport: z.boolean(),
  }),
  selectedResume: z
    .strictObject({
      id: z.uuid(),
      title: z.string().max(180),
      targetRole: z.string().max(180).nullable(),
    })
    .nullable(),
  availableResumes: z.array(InterviewResumeOptionSchema),
  matchSummary: z.strictObject({
    score: z.number().min(0).max(100),
    skillMatchPct: z.number().min(0).max(100),
    recommendation: z.string().max(48),
    matchedSkills: z.array(z.string().max(120)),
    missingSkills: z.array(z.string().max(120)),
    whyMatched: z.array(z.string().max(400)),
    scoreBreakdown: z.strictObject({
      skills: z.number().min(0).max(100),
      role: z.number().min(0).max(100).nullable(),
      experience: z.number().min(0).max(100).nullable(),
      location: z.number().min(0).max(100).nullable(),
      salary: z.number().min(0).max(100).nullable(),
      recency: z.number().min(0).max(100).nullable(),
    }),
  }),
  logisticsNotes: z.array(JobPrepLogisticsNoteSchema).max(6),
  jobRequirements: z.array(z.string().max(320)).max(30),
  strongEvidence: z.array(JobPrepSkillItemSchema),
  needsRevision: z.array(JobPrepSkillItemSchema),
  requiresClarification: z.array(JobPrepSkillItemSchema),
  missingEvidence: z.array(JobPrepSkillItemSchema),
  relevantProjects: z.array(JobPrepRelevantProjectSchema),
  likelyTechnicalTopics: z.array(z.string().max(120)).max(20),
  recommendedPreparationOrder: z.array(z.string().max(320)).max(10),
  suggestedStudyResources: z.array(JobPrepStudyTopicSchema).max(12),
  linkedQuestionSet: InterviewQuestionSetDtoSchema.nullable(),
  potentialQuestions: z.array(InterviewQuestionDtoSchema),
  resumesAnalyzed: z.boolean(),
  companyResearchChecklist: z.array(JobPrepResearchItemSchema).max(8).default([]),
  skillQuestionPrompts: z.array(JobPrepSkillQuestionGroupSchema).max(12).default([]),
  starPrompts: z.array(JobPrepStarPromptSchema).max(3).default([]),
  sevenDayPlan: z.array(JobPrepDayPlanSchema).max(7).default([]),
});
export type InterviewJobPrepReportDto = z.infer<typeof InterviewJobPrepReportSchema>;

export const InterviewJobPrepQuerySchema = z.strictObject({
  resumeId: z.uuid().optional(),
});
export type InterviewJobPrepQueryDto = z.infer<typeof InterviewJobPrepQuerySchema>;

export const GenerateJobPrepRequestSchema = z.strictObject({
  resumeId: z.uuid().optional(),
  difficulty: InterviewDifficultySchema.default('INTERMEDIATE'),
  count: z.coerce.number().int().min(1).max(15).default(5),
  useAi: z.boolean().default(false),
  forceRegenerate: z.boolean().default(false),
});
export type GenerateJobPrepRequestDto = z.infer<typeof GenerateJobPrepRequestSchema>;

export const GenerateJobPrepResponseSchema = z.strictObject({
  report: InterviewJobPrepReportSchema,
  cached: z.boolean(),
  aiPersonalized: z.boolean(),
  creditCharged: z.number().int().min(0),
  fallbackReason: z.string().nullable(),
  privacyReason: privacyReasonField,
});
export type GenerateJobPrepResponseDto = z.infer<typeof GenerateJobPrepResponseSchema>;

export const ManualJobPrepRequestSchema = z.strictObject({
  title: z.string().trim().min(2).max(160),
  companyName: z.string().trim().min(1).max(160),
  location: z.string().trim().max(160).optional(),
  applyUrl: z.string().trim().max(2048).optional(),
  description: z.string().trim().min(20).max(50000),
  resumeId: z.uuid().optional(),
  difficulty: InterviewDifficultySchema.default('INTERMEDIATE'),
  count: z.coerce.number().int().min(1).max(15).default(5),
  useAi: z.boolean().default(false),
});
export type ManualJobPrepRequestDto = z.infer<typeof ManualJobPrepRequestSchema>;

export const ManualJobPrepResponseSchema = z.strictObject({
  jobId: z.uuid(),
  report: InterviewJobPrepReportSchema,
});
export type ManualJobPrepResponseDto = z.infer<typeof ManualJobPrepResponseSchema>;

export const KnowledgeVisibilitySchema = z.enum(['PRIVATE', 'ADMIN_APPROVED_SHARED']);
export type KnowledgeVisibility = z.infer<typeof KnowledgeVisibilitySchema>;

export const KnowledgeSourceTypeSchema = z.enum([
  'NOTES',
  'PDF',
  'MARKDOWN',
  'TEXT',
  'TRANSCRIPT',
  'PROJECT_DOC',
  'CODE',
]);
export type KnowledgeSourceType = z.infer<typeof KnowledgeSourceTypeSchema>;

export const KnowledgeDocumentDtoSchema = z.strictObject({
  id: z.uuid(),
  isOwner: z.boolean(),
  visibility: KnowledgeVisibilitySchema,
  sourceType: KnowledgeSourceTypeSchema,
  title: z.string().max(200),
  topic: z.string().max(120),
  originalFileName: z.string().max(240).nullable(),
  videoId: z.string().max(120).nullable(),
  contentVersion: z.number().int().min(1),
  chunkCount: z.number().int().min(0),
  embeddingModel: z.string().max(120).nullable(),
  embeddingDim: z.number().int().min(1).nullable(),
  isSaved: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KnowledgeDocumentDto = z.infer<typeof KnowledgeDocumentDtoSchema>;

export const TranscriptSegmentInputSchema = z.strictObject({
  start: z.coerce.number().min(0).max(86400),
  end: z.coerce.number().min(0).max(86400),
  text: z.string().trim().min(1).max(4000),
});
export type TranscriptSegmentInputDto = z.infer<typeof TranscriptSegmentInputSchema>;

export const CreateKnowledgeDocumentSchema = z.strictObject({
  title: z.string().trim().min(2).max(200),
  topic: z.string().trim().min(1).max(120).default('General'),
  sourceType: KnowledgeSourceTypeSchema.exclude(['CODE']).default('NOTES'),
  content: z.string().trim().min(10).max(250000),
  videoId: z.string().trim().max(120).optional(),
  visibility: KnowledgeVisibilitySchema.default('PRIVATE'),
  segments: z.array(TranscriptSegmentInputSchema).max(2000).optional(),
});
export type CreateKnowledgeDocumentDto = z.infer<typeof CreateKnowledgeDocumentSchema>;

export const KnowledgeSearchRequestSchema = z.strictObject({
  query: z.string().trim().min(2).max(400),
  topic: z.string().trim().max(120).optional(),
  documentId: z.uuid().optional(),
  topK: z.coerce.number().int().min(1).max(20).optional(),
});
export type KnowledgeSearchRequestDto = z.infer<typeof KnowledgeSearchRequestSchema>;

export const KnowledgeCitationDtoSchema = z.strictObject({
  documentId: z.uuid(),
  chunkId: z.uuid(),
  title: z.string().max(200),
  topic: z.string().max(120),
  sourceType: KnowledgeSourceTypeSchema,
  visibility: KnowledgeVisibilitySchema,
  pageNumber: z.number().int().min(1).nullable(),
  videoId: z.string().max(120).nullable(),
  startSeconds: z.number().min(0).nullable(),
  endSeconds: z.number().min(0).nullable(),
  sectionTitle: z.string().max(200).nullable(),
  embeddingModel: z.string().max(120).nullable(),
  embeddingDim: z.number().int().nullable(),
  contentVersion: z.number().int().min(1),
  locationLabel: z.string().max(120),
  score: z.number().min(0).max(1),
  excerpt: z.string().max(1500),
});
export type KnowledgeCitationDto = z.infer<typeof KnowledgeCitationDtoSchema>;

export const KnowledgeSearchResponseSchema = z.strictObject({
  query: z.string().max(400),
  retrievalMode: z.string().max(40),
  items: z.array(KnowledgeCitationDtoSchema),
  found: z.boolean(),
  message: z.string().max(400),
});
export type KnowledgeSearchResponseDto = z.infer<typeof KnowledgeSearchResponseSchema>;

export const KnowledgeLibraryListResponseSchema = z.strictObject({
  documents: z.array(KnowledgeDocumentDtoSchema),
  topics: z.array(z.string().max(120)),
  maxFileSizeMb: z.number().int().min(1).max(25),
  retrievalMode: z.string().max(40),
  ragEnabled: z.boolean(),
});
export type KnowledgeLibraryListResponseDto = z.infer<typeof KnowledgeLibraryListResponseSchema>;

export const ProjectDeepDiveSectionKeySchema = z.enum([
  'PROJECT_INTRODUCTION',
  'PROBLEM_STATEMENT',
  'PROPOSED_SOLUTION',
  'CANDIDATE_CONTRIBUTION',
  'ARCHITECTURE',
  'TECHNOLOGY_CHOICES',
  'DATABASE_DESIGN',
  'API_DESIGN',
  'AUTHENTICATION',
  'SECURITY',
  'PERFORMANCE',
  'DEPLOYMENT',
  'TECHNICAL_CHALLENGES',
  'SCALABILITY',
  'FUTURE_IMPROVEMENTS',
]);
export type ProjectDeepDiveSectionKey = z.infer<typeof ProjectDeepDiveSectionKeySchema>;

export const ProjectDeepDiveSectionSchema = z.strictObject({
  key: ProjectDeepDiveSectionKeySchema,
  title: z.string().max(120),
  isFutureProposal: z.boolean(),
  groundedInSource: z.boolean(),
  content: z.string().max(2500),
  bulletPoints: z.array(z.string().max(400)).max(12),
});
export type ProjectDeepDiveSectionDto = z.infer<typeof ProjectDeepDiveSectionSchema>;

export const ExplainProjectLanguageStyleSchema = z.enum([
  'SIMPLE_ENGLISH',
  'TECHNICAL_ENGLISH',
  'HINGLISH',
]);
export type ExplainProjectLanguageStyle = z.infer<typeof ExplainProjectLanguageStyleSchema>;

export const ExplainProjectScriptSetSchema = z.strictObject({
  style: ExplainProjectLanguageStyleSchema,
  intro30Seconds: z.string().max(1500),
  intro60Seconds: z.string().max(2500),
  explanation2Minutes: z.string().max(4000),
  detailedArchitecture: z.string().max(5000),
});
export type ExplainProjectScriptSetDto = z.infer<typeof ExplainProjectScriptSetSchema>;

export const ProjectDefenseQuestionSchema = z.strictObject({
  angle: z.enum([
    'TECH_SELECTION',
    'ALTERNATIVES',
    'TRADEOFFS',
    'FAILURE_HANDLING',
    'EDGE_CASES',
    'TESTING',
    'DESIGN_DECISIONS',
    'SCALING_LIMITS',
  ]),
  question: z.string().max(500),
  whyAsked: z.string().max(320),
  answerApproach: z.array(z.string().max(320)).max(6),
  followUps: z.array(z.string().max(300)).max(4),
});
export type ProjectDefenseQuestionDto = z.infer<typeof ProjectDefenseQuestionSchema>;

export const ManualProjectInputSchema = z.strictObject({
  title: z.string().trim().min(2).max(180),
  purpose: z.string().trim().min(10).max(1200),
  technicalStack: z.array(z.string().trim().min(1).max(80)).min(1).max(30),
  candidateContribution: z.string().trim().min(5).max(1200).optional(),
  architectureNotes: z.string().trim().max(6000).optional(),
  databaseNotes: z.string().trim().max(2000).optional(),
  apiNotes: z.string().trim().max(2000).optional(),
  authAndSecurityNotes: z.string().trim().max(2000).optional(),
  performanceNotes: z.string().trim().max(2000).optional(),
  deploymentNotes: z.string().trim().max(1500).optional(),
  challengesNotes: z.string().trim().max(2000).optional(),
  repositoryUrl: z
    .string()
    .trim()
    .max(512)
    .optional()
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const u = new URL(val);
          return u.protocol === 'https:' && u.hostname === 'github.com' && u.pathname.split('/').filter(Boolean).length >= 2 && !u.username && !u.password;
        } catch {
          return false;
        }
      },
      'Provide a valid public https://github.com/owner/repo URL without credentials.',
    ),
});
export type ManualProjectInputDto = z.infer<typeof ManualProjectInputSchema>;

export const GenerateProjectDeepDiveRequestSchema = z.strictObject({
  interviewProfileId: z.uuid().optional(),
  extractedProjectId: z.string().trim().min(1).max(64).optional(),
  manualProject: ManualProjectInputSchema.optional(),
  useAi: z.boolean().default(false),
  forceRegenerate: z.boolean().default(false),
}).refine(
  (v) => Boolean(v.extractedProjectId || v.manualProject),
  'Select an extracted resume project or provide manual project details.',
);
export type GenerateProjectDeepDiveRequestDto = z.infer<typeof GenerateProjectDeepDiveRequestSchema>;

export const InterviewProjectGuideDtoSchema = z.strictObject({
  projectRepositoryId: z.string().uuid().nullable().optional(),
  id: z.uuid(),
  interviewProfileId: z.uuid().nullable(),
  projectKey: z.string().max(80),
  projectTitle: z.string().max(180),
  isManual: z.boolean(),
  repositoryUrl: z.string().max(512).nullable(),
  technicalStack: z.array(z.string().max(80)),
  generationMode: InterviewGenerationModeSchema,
  sections: z.array(ProjectDeepDiveSectionSchema).length(15),
  explainScripts: z.array(ExplainProjectScriptSetSchema).length(3),
  defenseQuestions: z.array(ProjectDefenseQuestionSchema),
  frequentlyAskedQuestions: z.array(
    z.strictObject({
      question: z.string().max(400),
      suggestedStructure: z.string().max(600),
    }),
  ),
  futureImprovementsNote: z.string().max(320),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InterviewProjectGuideDto = z.infer<typeof InterviewProjectGuideDtoSchema>;

export const ProjectDeepDiveListResponseSchema = z.strictObject({
  extractedProjects: z.array(
    z.strictObject({
      profileId: z.uuid(),
      resumeTitle: z.string().nullable(),
      project: ProjectExtractionSchema,
    }),
  ),
  guides: z.array(InterviewProjectGuideDtoSchema),
});
export type ProjectDeepDiveListResponseDto = z.infer<typeof ProjectDeepDiveListResponseSchema>;

export const GenerateProjectDeepDiveResponseSchema = z.strictObject({
  guide: InterviewProjectGuideDtoSchema,
  cached: z.boolean(),
  aiPersonalized: z.boolean(),
  creditCharged: z.number().int().min(0),
  fallbackReason: z.string().nullable(),
  privacyReason: privacyReasonField,
});
export type GenerateProjectDeepDiveResponseDto = z.infer<typeof GenerateProjectDeepDiveResponseSchema>;

export const CreateInterviewSessionSchema = z.strictObject({
  interviewProfileId: z.uuid().optional(),
  resumeId: z.uuid().optional(),
  jobId: z.uuid().optional(),
  targetRole: z.string().trim().min(2).max(120).optional(),
  companyName: z.string().trim().max(160).optional(),
  experienceLevel: z.enum(ExperienceLevel).nullable().optional(),
  interviewType: InterviewTypeSchema.default('MIXED'),
  difficulty: InterviewDifficultySchema.default('INTERMEDIATE'),
  language: InterviewLanguageSchema.default('ENGLISH'),
  questionCount: z.coerce.number().int().min(1).max(15).default(5),
  durationMinutes: z.coerce.number().int().min(5).max(120).default(20),
  persona: InterviewPersonaSchema.default('neutral').optional(),
  useAi: z.boolean().default(false),
});
export type CreateInterviewSessionDto = z.infer<typeof CreateInterviewSessionSchema>;

export const SubmitInterviewAnswerSchema = z
  .strictObject({
    turnId: z.uuid(),
    answer: z.string().trim().max(12000).optional(),
    skip: z.boolean().default(false),
    expectedSessionVersion: z.coerce.number().int().min(1).optional(),
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
  })
  .refine((v) => v.skip || (v.answer && v.answer.trim().length > 0), {
    message: 'Enter an answer or skip the question.',
  });
export type SubmitInterviewAnswerDto = z.infer<typeof SubmitInterviewAnswerSchema>;

export const CreateInterviewSessionResponseSchema = z.strictObject({
  session: InterviewSessionDetailSchema,
  aiPersonalized: z.boolean(),
  creditCharged: z.number().int().min(0),
  fallbackReason: z.string().nullable(),
  privacyReason: privacyReasonField,
});
export type CreateInterviewSessionResponseDto = z.infer<typeof CreateInterviewSessionResponseSchema>;

export const SubmitInterviewAnswerResponseSchema = z.strictObject({
  session: InterviewSessionDetailSchema,
  submittedTurn: InterviewTurnDtoSchema,
  followUpTriggered: z.boolean(),
  idempotentReplay: z.boolean(),
  completed: z.boolean(),
});
export type SubmitInterviewAnswerResponseDto = z.infer<typeof SubmitInterviewAnswerResponseSchema>;

export const EvaluateTurnRequestSchema = z.strictObject({
  answer: z.string().trim().min(1).max(12000).optional(),
  useAi: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type EvaluateTurnRequestDto = z.infer<typeof EvaluateTurnRequestSchema>;

export const EvaluateQuestionRequestSchema = z.strictObject({
  answer: z.string().trim().min(3).max(12000),
  useAi: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type EvaluateQuestionRequestDto = z.infer<typeof EvaluateQuestionRequestSchema>;

export const EvaluateTurnResponseSchema = z.strictObject({
  evaluation: InterviewEvaluationDtoSchema,
  previousEvaluation: InterviewEvaluationDtoSchema.nullable(),
  session: InterviewSessionDetailSchema.nullable().optional(),
  idempotentReplay: z.boolean(),
  aiAssisted: z.boolean(),
  creditCharged: z.number().int().min(0),
  fallbackReason: z.string().nullable(),
  privacyReason: privacyReasonField,
});
export type EvaluateTurnResponseDto = z.infer<typeof EvaluateTurnResponseSchema>;

export const AnalyzeStarRequestSchema = z.strictObject({
  answer: z.string().trim().min(3).max(12000),
  questionText: z.string().trim().max(2000).optional(),
  topic: z.string().trim().max(120).optional(),
  useAi: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type AnalyzeStarRequestDto = z.infer<typeof AnalyzeStarRequestSchema>;

export const InterviewReviewItemDtoSchema = z.strictObject({
  id: z.uuid(),
  questionId: z.uuid().nullable(),
  conceptKey: z.string().max(160),
  promptText: z.string().max(2000),
  topic: z.string().max(120),
  expectedConcepts: z.array(z.string().max(120)).max(20),
  ease: z.number().min(1.3).max(5),
  intervalDays: z.number().int().min(0),
  repetitions: z.number().int().min(0),
  lapses: z.number().int().min(0),
  lastScore: z.number().int().min(0).max(100).nullable(),
  dueAt: z.string(),
  lastReviewedAt: z.string().nullable(),
  isDue: z.boolean(),
});
export type InterviewReviewItemDto = z.infer<typeof InterviewReviewItemDtoSchema>;

export const DueReviewsResponseSchema = z.strictObject({
  items: z.array(InterviewReviewItemDtoSchema),
  dueCount: z.number().int().min(0),
  totalCount: z.number().int().min(0),
});
export type DueReviewsResponseDto = z.infer<typeof DueReviewsResponseSchema>;

export const GradeReviewRequestSchema = z.strictObject({
  score: z.coerce.number().int().min(0).max(100),
  answer: z.string().trim().max(12000).optional(),
});
export type GradeReviewRequestDto = z.infer<typeof GradeReviewRequestSchema>;

export const GradeReviewResponseSchema = z.strictObject({
  item: InterviewReviewItemDtoSchema,
  nextDueInDays: z.number().int().min(0),
});
export type GradeReviewResponseDto = z.infer<typeof GradeReviewResponseSchema>;

export const InterviewEventTypeSchema = z.enum([
  'PHONE',
  'TECHNICAL',
  'BEHAVIORAL',
  'SYSTEM_DESIGN',
  'HR',
  'OTHER',
]);
export type InterviewEventType = z.infer<typeof InterviewEventTypeSchema>;

export const InterviewEventDtoSchema = z.strictObject({
  id: z.uuid(),
  applicationId: z.uuid().nullable(),
  jobId: z.uuid().nullable(),
  companyName: z.string().max(160),
  role: z.string().max(160),
  scheduledAt: z.string(),
  type: InterviewEventTypeSchema,
  notes: z.string().max(2000).nullable(),
  daysUntil: z.number().int(),
  isTomorrowChecklist: z.boolean(),
  source: z.enum(['EVENT', 'APPLICATION_LINKED']),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InterviewEventDto = z.infer<typeof InterviewEventDtoSchema>;

export const InterviewEventsListResponseSchema = z.strictObject({
  events: z.array(InterviewEventDtoSchema),
});
export type InterviewEventsListResponseDto = z.infer<typeof InterviewEventsListResponseSchema>;

export const CreateInterviewEventSchema = z.strictObject({
  applicationId: z.uuid().optional(),
  jobId: z.uuid().optional(),
  companyName: z.string().trim().min(1).max(160),
  role: z.string().trim().min(1).max(160),
  scheduledAt: z.string().datetime({ offset: true }),
  type: InterviewEventTypeSchema.default('TECHNICAL'),
  notes: z.string().trim().max(2000).optional(),
});
export type CreateInterviewEventDto = z.infer<typeof CreateInterviewEventSchema>;

export const UpdateInterviewEventSchema = z
  .strictObject({
    companyName: z.string().trim().min(1).max(160).optional(),
    role: z.string().trim().min(1).max(160).optional(),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    type: InterviewEventTypeSchema.optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: 'Provide at least one field to update.',
  });
export type UpdateInterviewEventDto = z.infer<typeof UpdateInterviewEventSchema>;

export const InterviewEventDayPlanSchema = z.strictObject({
  dayNumber: z.number().int().min(1),
  date: z.string(),
  label: z.string().max(120),
  focus: z.string().max(200),
  tasks: z.array(
    z.strictObject({
      kind: z.enum(['MOCK_SESSION', 'DUE_REVIEW', 'STAR_STORY', 'PROJECT_EXPLANATION', 'JOB_TOPIC']),
      title: z.string().max(220),
      detail: z.string().max(320),
      route: z.string().max(160).optional(),
    }),
  ),
});
export type InterviewEventDayPlanDto = z.infer<typeof InterviewEventDayPlanSchema>;

export const InterviewEventPlanResponseSchema = z.strictObject({
  event: InterviewEventDtoSchema,
  compressedMode: z.boolean(),
  checklist: z.array(z.string().max(260)).max(12),
  days: z.array(InterviewEventDayPlanSchema),
});
export type InterviewEventPlanResponseDto = z.infer<typeof InterviewEventPlanResponseSchema>;

export const ReadinessTrendPointSchema = z.strictObject({
  date: z.string(),
  overall: z.number().int().min(0).max(100),
  byCategory: z.record(z.string(), z.number().int().min(0).max(100)),
  assessmentCount: z.number().int().min(0),
});
export type ReadinessTrendPointDto = z.infer<typeof ReadinessTrendPointSchema>;

export const ReadinessTrendResponseSchema = z.strictObject({
  days: z.number().int().min(7).max(90),
  currentOverall: z.number().int().min(0).max(100).nullable(),
  delta: z.number().int().min(-100).max(100).nullable(),
  points: z.array(ReadinessTrendPointSchema),
  weakestAreas: z
    .array(
      z.strictObject({
        topic: z.string().max(120),
        score: z.number().int().min(0).max(100),
        attempts: z.number().int().min(1),
      }),
    )
    .max(3),
});
export type ReadinessTrendResponseDto = z.infer<typeof ReadinessTrendResponseSchema>;

export const CompanyPrepResponseSchema = z.strictObject({
  job: z.strictObject({
    id: z.uuid(),
    title: z.string(),
    companyName: z.string().nullable(),
    location: z.string().nullable(),
    sourcePlatform: z.string(),
  }),
  groundingNotice: z.string(),
  requirements: z.array(z.string().max(240)),
  matchedEvidence: z.array(
    z.strictObject({
      skill: z.string().max(120),
      evidence: z.string().max(320),
      source: z.enum(['RESUME', 'REPOSITORY']),
      citation: z.string().max(240).nullable(),
    }),
  ),
  missingEvidence: z.array(z.string().max(120)),
  relevantQuestionSets: z.array(
    z.strictObject({
      id: z.uuid(),
      title: z.string(),
      questionCount: z.number().int().min(0),
    }),
  ),
  sampleQuestions: z.array(
    z.strictObject({
      id: z.uuid(),
      questionText: z.string(),
      topic: z.string(),
      difficulty: InterviewDifficultySchema,
    }),
  ),
  userNotes: z.array(
    z.strictObject({
      source: z.enum(['APPLICATION', 'INTERVIEW_EVENT']),
      label: z.string(),
      note: z.string(),
    }),
  ),
  generalAdvice: z.array(z.string().max(320)),
});
export type CompanyPrepResponseDto = z.infer<typeof CompanyPrepResponseSchema>;

export const RevisionScheduleDaySchema = z.strictObject({
  date: z.string(),
  dueReviewsCount: z.number().int().min(0),
  weakTopics: z.array(z.string().max(120)),
  events: z.array(
    z.strictObject({
      id: z.uuid(),
      companyName: z.string(),
      role: z.string(),
      type: InterviewEventTypeSchema,
    }),
  ),
  recommendedActions: z.array(
    z.strictObject({
      kind: z.enum(['REVIEW', 'WEAK_TOPIC', 'EVENT_PREP']),
      title: z.string().max(220),
      route: z.string().max(160),
    }),
  ),
});
export type RevisionScheduleDayDto = z.infer<typeof RevisionScheduleDaySchema>;

export const RevisionScheduleResponseSchema = z.strictObject({
  dueNowCount: z.number().int().min(0),
  weakestTopics: z.array(z.string().max(120)).max(5),
  upcomingEventsCount: z.number().int().min(0),
  days: z.array(RevisionScheduleDaySchema).length(7),
});
export type RevisionScheduleResponseDto = z.infer<typeof RevisionScheduleResponseSchema>;
