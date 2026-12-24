import { effective, allowance, exhausted, usage, settings, fence, reserveInterviewAi } from './controls.js';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  EvidenceReferenceSchema,
  InterviewDifficultyStepSchema,
  InterviewPersonaSchema,
  InterviewQuestionGroupSchema,
  InterviewUserCorrectionsSchema,
  ParsedResumeContentSchema,
  ResumeIntelligenceDtoSchema,
  StructuredProfileMetadataSchema,
  type AnalyzeInterviewProfileRequestDto,
  type GenerateInterviewQuestionsDto,
  type GenerateJobPrepRequestDto,
  type InterviewJobPrepReportDto,
  type InterviewProfileCreateDto,
  type InterviewProfileDto,
  type InterviewProfileUpdateDto,
  type InterviewQuestionDto,
  type InterviewQuestionGroup,
  type InterviewQuestionSetDto,
  type InterviewQuestionsListQueryDto,
  type InterviewResumeOptionDto,
  type InterviewSessionDetailDto,
  type InterviewSessionSummaryDto,
  type InterviewUserCorrectionsDto,
  type ManualJobPrepRequestDto,
  type ParsedResumeContent,
  type StructuredProfileMetadataDto,
  type UpdateInterviewQuestionStateDto,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, hash, lock } from '../auth/session.js';
import { AI_CREDIT_COSTS } from '../billing/ledger.js';
import { normalize as normalizeConnectorJob } from '../job-sources/connectors.js';
import { manual as importManualJob } from '../jobs/imports.js';
import { catalog, contains } from '../jobs/jobs.service.js';
import { snapshot } from '../matching/candidate.js';
import { evaluate } from '../matching/engine.js';
import {
  buildIntelligenceInputHash,
  extractResumeIntelligence,
  packStructuredProfileJson,
} from './resume-intelligence.js';
import {
  buildQuestionSetInputHash,
  generateQuestionBatch,
  type QuestionGenContext,
} from './question-generator.js';
import { buildJobPreparationReport } from './job-prep.js';

const ANALYSIS_VERSION = 1;

export type InterviewActivityAction =
  | 'INTERVIEW_DASHBOARD_VIEWED'
  | 'INTERVIEW_PROFILE_CREATED'
  | 'INTERVIEW_PROFILE_UPDATED'
  | 'INTERVIEW_PROFILE_DELETED'
  | 'INTERVIEW_PROFILE_ANALYZED'
  | 'INTERVIEW_CORRECTIONS_SAVED'
  | 'INTERVIEW_QUESTIONS_GENERATED'
  | 'INTERVIEW_QUESTION_UPDATED'
  | 'INTERVIEW_JOB_PREP_VIEWED'
  | 'INTERVIEW_JOB_MANUAL_CREATED'
  | 'INTERVIEW_RAG_DOCUMENT_ADDED'
  | 'INTERVIEW_RAG_SEARCHED'
  | 'INTERVIEW_RAG_DELETED'
  | 'INTERVIEW_RAG_REINDEXED'
  | 'INTERVIEW_PROJECT_GUIDE_SAVED'
  | 'INTERVIEW_PROJECT_GUIDE_DELETED'
  | 'INTERVIEW_MOCK_STARTED'
  | 'INTERVIEW_MOCK_TURN_SUBMITTED'
  | 'INTERVIEW_MOCK_PAUSED'
  | 'INTERVIEW_MOCK_RESUMED'
  | 'INTERVIEW_MOCK_COMPLETED'
  | 'INTERVIEW_MOCK_DELETED'
  | 'INTERVIEW_ANSWER_EVALUATED'
  | 'INTERVIEW_ANSWER_RETRIED';

export function serializedInterview<T>(
  userId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      await fence(tx, userId);
      return fn(tx);
    },
    { timeout: 20000 },
  );
}

export async function recordInterviewActivity(
  userId: string,
  action: InterviewActivityAction,
  userAgent?: string,
  route:
    | '/interview'
    | '/interview/questions'
    | '/interview/jobs'
    | '/interview/library'
    | '/interview/projects'
    | '/interview/mock' = '/interview',
): Promise<void> {
  const device = /mobile|android|ipad/i.test(userAgent ?? '') ? 'mobile' : 'desktop';
  try {
    await db().workspaceActivity.create({
      data: {
        userId,
        route,
        action,
        device,
      },
    });
  } catch {
    // Non-fatal privacy-safe footprint; never fail interview workflow if activity log is unavailable.
  }
}

function hashProfileInput(input: {
  resumeId: string | null;
  resumeVersionId: string | null;
  targetRole: string;
  preferredLanguage: string;
  preferredDifficulty: string;
  experienceLevel: string | null;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        ANALYSIS_VERSION,
        input.resumeId,
        input.resumeVersionId,
        input.targetRole.trim().toLowerCase(),
        input.preferredLanguage,
        input.preferredDifficulty,
        input.experienceLevel,
      ]),
    )
    .digest('hex');
}

function mapProfile(row: {
  id: string;
  userId: string;
  resumeId: string | null;
  resumeVersionId: string | null;
  targetRole: string;
  preferredLanguage: 'ENGLISH' | 'HINDI' | 'HINGLISH';
  preferredDifficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  experienceLevel: 'ENTRY' | 'MID' | 'SENIOR' | 'LEAD' | 'EXECUTIVE' | null;
  analysisVersion: number;
  structuredProfile: unknown;
  userCorrections?: unknown;
  lastAnalyzedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): InterviewProfileDto {
  const raw =
    row.structuredProfile && typeof row.structuredProfile === 'object'
      ? (row.structuredProfile as Record<string, unknown>)
      : null;

  const metadataParsed = raw
    ? (StructuredProfileMetadataSchema.safeParse({
        resumeTitle: raw.resumeTitle ?? null,
        resumeVersionNumber: raw.resumeVersionNumber ?? null,
        hasParsedResume: raw.hasParsedResume ?? false,
        skillCount: raw.skillCount ?? 0,
        highlightedSkills: raw.highlightedSkills ?? [],
      }).data ?? null)
    : null;

  const intelligenceParsed = raw?.intelligence
    ? (ResumeIntelligenceDtoSchema.safeParse(raw.intelligence).data ?? null)
    : null;

  const correctionsParsed = row.userCorrections
    ? (InterviewUserCorrectionsSchema.safeParse(row.userCorrections).data ?? null)
    : null;

  return {
    id: row.id,
    resumeId: row.resumeId,
    resumeVersionId: row.resumeVersionId,
    targetRole: row.targetRole,
    preferredLanguage: row.preferredLanguage,
    preferredDifficulty: row.preferredDifficulty,
    experienceLevel: row.experienceLevel as InterviewProfileDto['experienceLevel'],
    analysisVersion: row.analysisVersion,
    structuredProfile: metadataParsed,
    intelligence: intelligenceParsed,
    userCorrections: correctionsParsed,
    lastAnalyzedAt: row.lastAnalyzedAt ? row.lastAnalyzedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapQuestionSet(row: {
  id: string;
  userId: string;
  interviewProfileId: string | null;
  jobId: string | null;
  resumeId: string | null;
  resumeVersionId: string | null;
  focusGroup?: string | null;
  projectId?: string | null;
  title: string;
  category:
    | 'RESUME'
    | 'PROJECT'
    | 'TECHNICAL'
    | 'BEHAVIORAL'
    | 'HR'
    | 'SYSTEM_DESIGN'
    | 'CODING'
    | 'SITUATIONAL'
    | 'JOB_SPECIFIC';
  difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  generationMode: 'DETERMINISTIC' | 'AI_BATCHED' | 'MANUAL';
  schemaVersion: number;
  _count: { questions: number };
  createdAt: Date;
  updatedAt: Date;
}): InterviewQuestionSetDto {
  return {
    id: row.id,
    interviewProfileId: row.interviewProfileId,
    jobId: row.jobId,
    resumeId: row.resumeId,
    resumeVersionId: row.resumeVersionId,
    focusGroup: row.focusGroup ?? null,
    projectId: row.projectId ?? null,
    title: row.title,
    category: row.category,
    difficulty: row.difficulty,
    generationMode: row.generationMode,
    schemaVersion: row.schemaVersion,
    questionCount: row._count.questions,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapQuestion(row: {
  id: string;
  userId: string;
  questionSetId: string;
  questionText: string;
  category:
    | 'RESUME'
    | 'PROJECT'
    | 'TECHNICAL'
    | 'BEHAVIORAL'
    | 'HR'
    | 'SYSTEM_DESIGN'
    | 'CODING'
    | 'SITUATIONAL'
    | 'JOB_SPECIFIC';
  questionGroup: string;
  topic: string;
  difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  expectedConcepts: string[];
  followUpQuestions: string[];
  evidenceReferences: unknown;
  answerGuidance: string[];
  estimatedAnswerSeconds: number;
  questionOrder: number;
  isBookmarked: boolean;
  practicedAt: Date | null;
  practiceCount: number;
  createdAt: Date;
  questionSet?: {
    resumeId: string | null;
    resume?: { title: string } | null;
  } | null;
}): InterviewQuestionDto {
  const refsParsed = Array.isArray(row.evidenceReferences)
    ? row.evidenceReferences
        .map((r) => EvidenceReferenceSchema.safeParse(r).data)
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
    : null;
  const groupParsed =
    InterviewQuestionGroupSchema.safeParse(row.questionGroup).data ?? 'TECHNICAL_FUNDAMENTALS';

  return {
    id: row.id,
    questionSetId: row.questionSetId,
    resumeId: row.questionSet?.resumeId ?? null,
    resumeTitle: row.questionSet?.resume?.title ?? null,
    questionText: row.questionText,
    category: row.category,
    questionGroup: groupParsed,
    topic: row.topic,
    difficulty: row.difficulty,
    expectedConcepts: row.expectedConcepts,
    followUpQuestions: row.followUpQuestions,
    evidenceReferences: refsParsed && refsParsed.length ? refsParsed : null,
    answerGuidance: row.answerGuidance,
    estimatedAnswerSeconds: row.estimatedAnswerSeconds,
    questionOrder: row.questionOrder,
    isBookmarked: row.isBookmarked,
    practicedAt: row.practicedAt ? row.practicedAt.toISOString() : null,
    practiceCount: row.practiceCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export function mapSessionSummary(row: {
  id: string;
  userId: string;
  questionSetId: string | null;
  interviewProfileId: string | null;
  resumeId?: string | null;
  jobId?: string | null;
  status: 'CREATED' | 'IN_PROGRESS' | 'PAUSED' | 'COMPLETED' | 'ABANDONED' | 'FAILED';
  interviewType:
    | 'TECHNICAL'
    | 'HR'
    | 'BEHAVIORAL'
    | 'PROJECT_BASED'
    | 'MIXED'
    | 'SYSTEM_DESIGN'
    | 'RESUME_BASED'
    | 'JOB_SPECIFIC';
  language: 'ENGLISH' | 'HINDI' | 'HINGLISH';
  difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  targetRole?: string;
  companyName?: string | null;
  targetQuestionCount?: number;
  durationMinutes?: number;
  currentQuestionPosition: number;
  sessionVersion: number;
  summaryFeedback?: string | null;
  difficultyPath?: unknown;
  persona?: string;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { turns: number };
}, missedConceptsSummary?: string[]): InterviewSessionSummaryDto {
  const parsedPath = Array.isArray(row.difficultyPath)
    ? row.difficultyPath
        .map((item) => InterviewDifficultyStepSchema.safeParse(item).data)
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
    : [];
  return {
    id: row.id,
    questionSetId: row.questionSetId,
    interviewProfileId: row.interviewProfileId,
    resumeId: row.resumeId ?? null,
    jobId: row.jobId ?? null,
    status: row.status,
    interviewType: row.interviewType,
    language: row.language,
    difficulty: row.difficulty,
    targetRole: row.targetRole,
    companyName: row.companyName ?? null,
    targetQuestionCount: row.targetQuestionCount,
    durationMinutes: row.durationMinutes,
    currentQuestionPosition: row.currentQuestionPosition,
    sessionVersion: row.sessionVersion,
    turnCount: row._count.turns,
    summaryFeedback: row.summaryFeedback ?? null,
    difficultyPath: parsedPath.length > 0 ? parsedPath : undefined,
    missedConceptsSummary: missedConceptsSummary?.length ? missedConceptsSummary : undefined,
    persona: row.persona ? InterviewPersonaSchema.catch('neutral').parse(row.persona) : undefined,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function resolveOwnedResumeMetadata(
  tx: Prisma.TransactionClient,
  userId: string,
  resumeId: string,
): Promise<{
  resumeId: string;
  resumeVersionId: string | null;
  metadata: StructuredProfileMetadataDto;
}> {
  const resume = await tx.resume.findFirst({
    where: { id: resumeId, userId, deletedAt: null },
    select: {
      id: true,
      userId: true,
      title: true,
      activeVersionId: true,
      activeVersion: {
        select: {
          id: true,
          userId: true,
          versionNumber: true,
          parsedData: {
            select: { userId: true, structuredData: true },
          },
        },
      },
    },
  });
  if (!resume) {
    throw new AppError(404, 'RESUME_NOT_FOUND', 'Selected resume is unavailable.');
  }
  assertOwnership(userId, resume);

  const version = resume.activeVersion;
  if (version) assertOwnership(userId, version);
  if (version?.parsedData) assertOwnership(userId, version.parsedData);

  const parsed = ParsedResumeContentSchema.safeParse(version?.parsedData?.structuredData).data;
  const userSkills = await tx.userSkill.findMany({
    where: { userId },
    select: { name: true },
    take: 25,
    orderBy: { id: 'asc' },
  });
  const highlighted = [
    ...new Set([
      ...(parsed?.skills.map((s) => s.name.trim()).filter(Boolean) ?? []),
      ...userSkills.map((s) => s.name.trim()).filter(Boolean),
    ]),
  ].slice(0, 25);

  return {
    resumeId: resume.id,
    resumeVersionId: version?.id ?? null,
    metadata: {
      resumeTitle: resume.title,
      resumeVersionNumber: version?.versionNumber ?? null,
      hasParsedResume: Boolean(parsed),
      skillCount: parsed?.skills.length ?? userSkills.length,
      highlightedSkills: highlighted,
    },
  };
}

export async function listResumeOptions(
  userId: string,
  client: Prisma.TransactionClient = db(),
): Promise<InterviewResumeOptionDto[]> {
  const rows = await client.resume.findMany({
    where: { userId, deletedAt: null },
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
    select: {
      id: true,
      userId: true,
      title: true,
      targetRole: true,
      isDefault: true,
      activeVersionId: true,
      updatedAt: true,
    },
  });
  return rows.map((row) => {
    assertOwnership(userId, row);
    return {
      id: row.id,
      title: row.title,
      targetRole: row.targetRole,
      isDefault: row.isDefault,
      activeVersionId: row.activeVersionId,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function listProfiles(userId: string): Promise<InterviewProfileDto[]> {
  const rows = await db().interviewProfile.findMany({
    where: { userId },
    orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
  });
  return rows.map((row) => {
    assertOwnership(userId, row);
    return mapProfile(row);
  });
}

export async function createProfile(
  userId: string,
  input: InterviewProfileCreateDto,
): Promise<InterviewProfileDto> {
  return serializedInterview(userId, async (tx) => {
    let resumeId: string | null = null;
    let resumeVersionId: string | null = null;
    let metadata: StructuredProfileMetadataDto | null = null;

    if (input.resumeId) {
      const resolved = await resolveOwnedResumeMetadata(tx, userId, input.resumeId);
      resumeId = resolved.resumeId;
      resumeVersionId = resolved.resumeVersionId;
      metadata = resolved.metadata;
    }

    const normalizedRole = input.targetRole.trim();
    const existing = await tx.interviewProfile.findFirst({
      where: {
        userId,
        resumeId,
        targetRole: { equals: normalizedRole, mode: 'insensitive' },
        preferredLanguage: input.preferredLanguage,
        preferredDifficulty: input.preferredDifficulty,
        experienceLevel: input.experienceLevel ?? null,
      },
    });
    if (existing) {
      assertOwnership(userId, existing);
      throw new AppError(
        409,
        'DUPLICATE_PROFILE',
        'An interview profile with the same resume, role, language, and difficulty already exists.',
      );
    }

    const sourceInputHash = hashProfileInput({
      resumeId,
      resumeVersionId,
      targetRole: normalizedRole,
      preferredLanguage: input.preferredLanguage,
      preferredDifficulty: input.preferredDifficulty,
      experienceLevel: input.experienceLevel ?? null,
    });

    const created = await tx.interviewProfile.create({
      data: {
        userId,
        resumeId,
        resumeVersionId,
        targetRole: normalizedRole,
        preferredLanguage: input.preferredLanguage,
        preferredDifficulty: input.preferredDifficulty,
        experienceLevel: input.experienceLevel ?? null,
        sourceInputHash,
        analysisVersion: ANALYSIS_VERSION,
        structuredProfile: (metadata as Prisma.InputJsonObject | null) ?? undefined,
      },
    });
    assertOwnership(userId, created);
    return mapProfile(created);
  });
}

export async function updateProfile(
  userId: string,
  profileId: string,
  input: InterviewProfileUpdateDto,
): Promise<InterviewProfileDto> {
  return serializedInterview(userId, async (tx) => {
    const existing = await tx.interviewProfile.findFirst({
      where: { id: profileId, userId },
    });
    assertOwnership(userId, existing);

    let resumeId = existing.resumeId;
    let resumeVersionId = existing.resumeVersionId;
    let structuredProfile = existing.structuredProfile;

    if (input.resumeId === null) {
      resumeId = null;
      resumeVersionId = null;
      structuredProfile = null;
    } else if (typeof input.resumeId === 'string') {
      const resolved = await resolveOwnedResumeMetadata(tx, userId, input.resumeId);
      resumeId = resolved.resumeId;
      resumeVersionId = resolved.resumeVersionId;
      structuredProfile = resolved.metadata as unknown as Prisma.JsonValue;
    }

    const nextRole = input.targetRole?.trim() ?? existing.targetRole;
    const nextLanguage = input.preferredLanguage ?? existing.preferredLanguage;
    const nextDifficulty = input.preferredDifficulty ?? existing.preferredDifficulty;
    const nextExperience =
      input.experienceLevel === undefined ? existing.experienceLevel : input.experienceLevel;

    const conflict = await tx.interviewProfile.findFirst({
      where: {
        userId,
        id: { not: profileId },
        resumeId,
        targetRole: { equals: nextRole, mode: 'insensitive' },
        preferredLanguage: nextLanguage,
        preferredDifficulty: nextDifficulty,
        experienceLevel: nextExperience,
      },
    });
    if (conflict) {
      throw new AppError(
        409,
        'DUPLICATE_PROFILE',
        'Another interview profile already matches this resume, role, language, and difficulty.',
      );
    }

    const sourceInputHash = hashProfileInput({
      resumeId,
      resumeVersionId,
      targetRole: nextRole,
      preferredLanguage: nextLanguage,
      preferredDifficulty: nextDifficulty,
      experienceLevel: nextExperience,
    });

    const updated = await tx.interviewProfile.update({
      where: { id: profileId, userId },
      data: {
        resumeId,
        resumeVersionId,
        targetRole: nextRole,
        preferredLanguage: nextLanguage,
        preferredDifficulty: nextDifficulty,
        experienceLevel: nextExperience,
        sourceInputHash,
        ...(input.resumeId === null
          ? { structuredProfile: Prisma.DbNull, lastAnalyzedAt: null }
          : typeof input.resumeId === 'string'
            ? {
                structuredProfile: structuredProfile as Prisma.InputJsonObject,
                lastAnalyzedAt: null,
              }
            : {}),
      },
    });
    assertOwnership(userId, updated);
    return mapProfile(updated);
  });
}

export async function deleteProfile(userId: string, profileId: string): Promise<{ deleted: true }> {
  return serializedInterview(userId, async (tx) => {
    const existing = await tx.interviewProfile.findFirst({
      where: { id: profileId, userId },
    });
    assertOwnership(userId, existing);

    // Detach rather than cascading so historical question sets & sessions remain preserved.
    await tx.interviewQuestionSet.updateMany({
      where: { userId, interviewProfileId: profileId },
      data: { interviewProfileId: null },
    });
    await tx.interviewSession.updateMany({
      where: { userId, interviewProfileId: profileId },
      data: { interviewProfileId: null },
    });
    await tx.interviewProfile.delete({
      where: { id: profileId, userId },
    });
    return { deleted: true };
  });
}

export async function listQuestionSets(userId: string, page: number, limit: number) {
  const where: Prisma.InterviewQuestionSetWhereInput = {
    userId,
    OR: [{ jobId: null }, { job: catalog(userId) }],
  };
  const [rows, total] = await db().$transaction([
    db().interviewQuestionSet.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: { _count: { select: { questions: { where: { userId } } } } },
    }),
    db().interviewQuestionSet.count({ where }),
  ]);
  const items = rows.map((row) => {
    assertOwnership(userId, row);
    return mapQuestionSet(row);
  });
  return {
    items,
    page,
    limit,
    total,
    hasMore: page * limit < total,
  };
}

export async function listSessions(userId: string, page: number, limit: number) {
  const where: Prisma.InterviewSessionWhereInput = { userId };
  const cap = (await allowance(userId)).limits.history;
  const [rows, count] = await db().$transaction([
    db().interviewSession.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: Math.max(0, Math.min(limit, cap - (page - 1) * limit)),
      include: { _count: { select: { turns: { where: { userId } } } } },
    }),
    db().interviewSession.count({ where }),
  ]);
  const total = Math.min(count, cap);
  const items = rows.map((row) => {
    assertOwnership(userId, row);
    return mapSessionSummary(row);
  });
  return {
    items,
    page,
    limit,
    total,
    hasMore: page * limit < total,
  };
}

import { mapEvaluationRow } from './evaluation.repository.js';

export async function getSessionDetail(
  userId: string,
  sessionId: string,
): Promise<InterviewSessionDetailDto> {
  const row = await db().interviewSession.findFirst({
    where: { id: sessionId, userId },
    include: {
      _count: { select: { turns: { where: { userId } } } },
      turns: {
        where: { userId },
        orderBy: [{ turnNumber: 'asc' }],
        include: {
          question: {
            select: { userId: true, questionText: true, topic: true },
          },
          evaluations: {
            where: { userId },
            orderBy: [{ attemptNumber: 'asc' }],
          },
        },
      },
    },
  });
  assertOwnership(userId, row);

  const turns = row.turns.map((turn) => {
    assertOwnership(userId, turn);
    if (turn.question) assertOwnership(userId, turn.question);
    const attemptDtos = turn.evaluations.map((ev, idx) => {
      assertOwnership(userId, ev);
      const prevScore = idx > 0 ? (turn.evaluations[idx - 1]?.score ?? null) : null;
      return mapEvaluationRow(ev, prevScore);
    });
    const latestEvaluation = attemptDtos.length > 0 ? attemptDtos[attemptDtos.length - 1]! : null;
    return {
      id: turn.id,
      interviewSessionId: turn.interviewSessionId,
      questionId: turn.questionId,
      turnNumber: turn.turnNumber,
      turnKind: (turn.turnKind === 'FOLLOW_UP' ? 'FOLLOW_UP' : 'PRIMARY') as
        'PRIMARY' | 'FOLLOW_UP',
      difficulty: turn.difficulty ?? row.difficulty,
      questionText: turn.promptText ?? turn.question?.questionText ?? null,
      topic: turn.topic ?? turn.question?.topic ?? null,
      expectedConcepts: turn.expectedConcepts ?? [],
      candidateAnswer: turn.candidateAnswer,
      isSkipped: turn.isSkipped,
      feedbackSummary: turn.feedbackSummary ?? null,
      latestEvaluation,
      evaluationAttempts: attemptDtos,
      submittedAt: turn.submittedAt ? turn.submittedAt.toISOString() : null,
      createdAt: turn.createdAt.toISOString(),
      updatedAt: turn.updatedAt.toISOString(),
    };
  });

  const activeTurn =
    row.status === 'IN_PROGRESS' || row.status === 'PAUSED'
      ? (turns.find((t) => t.submittedAt === null) ?? null)
      : null;

  const missedConcepts = [
    ...new Set(
      turns.flatMap((t) =>
        t.latestEvaluation
          ? t.latestEvaluation.missingConcepts
          : t.isSkipped
            ? t.expectedConcepts
            : [],
      ),
    ),
  ].slice(0, 12);

  return {
    ...mapSessionSummary(row, missedConcepts),
    turns,
    activeTurn,
  };
}

export async function getDashboardSummary(userId: string) {
  const client = db();
  const qWhere: Prisma.InterviewQuestionSetWhereInput = {
    userId,
    OR: [{ jobId: null }, { job: catalog(userId) }],
  };
  const [
    profiles,
    resumes,
    recentQuestionSets,
    recentSessions,
    profileCount,
    questionSetCount,
    sessionCount,
    completedSessionCount,
  ] = await Promise.all([
    listProfiles(userId),
    listResumeOptions(userId),
    client.interviewQuestionSet.findMany({
      where: qWhere,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
      include: { _count: { select: { questions: { where: { userId } } } } },
    }),
    client.interviewSession.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
      include: { _count: { select: { turns: { where: { userId } } } } },
    }),
    client.interviewProfile.count({ where: { userId } }),
    client.interviewQuestionSet.count({ where: qWhere }),
    client.interviewSession.count({ where: { userId } }),
    client.interviewSession.count({ where: { userId, status: 'COMPLETED' } }),
  ]);

  return {
    profiles,
    resumes,
    recentQuestionSets: recentQuestionSets.map((r) => {
      assertOwnership(userId, r);
      return mapQuestionSet(r);
    }),
    recentSessions: recentSessions.map((r) => {
      assertOwnership(userId, r);
      return mapSessionSummary(r);
    }),
    stats: {
      profileCount,
      questionSetCount,
      sessionCount,
      completedSessionCount,
    },
  };
}

export async function analyzeProfile(
  userId: string,
  input: AnalyzeInterviewProfileRequestDto,
): Promise<{ profile: InterviewProfileDto; cached: boolean }> {
  return serializedInterview(userId, async (tx) => {
    let profile = input.profileId
      ? await tx.interviewProfile.findFirst({ where: { id: input.profileId, userId } })
      : null;

    if (input.profileId) {
      assertOwnership(userId, profile);
    }

    let resumeId = profile?.resumeId ?? null;
    let resumeTitle: string | null = null;
    let resumeVersionId = profile?.resumeVersionId ?? null;
    let resumeVersionNumber: number | null = null;
    let resumeVersionUpdatedAt: Date | null = null;
    let extractedText: string | null = null;
    let userEdited = false;
    let parsedData: ParsedResumeContent | null = null;

    if (input.resumeId) {
      const resolved = await resolveOwnedResumeMetadata(tx, userId, input.resumeId);
      resumeId = resolved.resumeId;
      resumeVersionId = resolved.resumeVersionId;
      resumeTitle = resolved.metadata.resumeTitle;
      resumeVersionNumber = resolved.metadata.resumeVersionNumber;
    }

    if (!profile) {
      profile = await tx.interviewProfile.findFirst({
        where: resumeId ? { userId, resumeId } : { userId },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      });
    }

    if (!profile && !resumeId) {
      throw new AppError(
        400,
        'PROFILE_OR_RESUME_REQUIRED',
        'Create an interview profile or select a resume before running analysis.',
      );
    }

    const effectiveResumeId = resumeId ?? profile?.resumeId ?? null;
    if (effectiveResumeId) {
      const resume = await tx.resume.findFirst({
        where: { id: effectiveResumeId, userId, deletedAt: null },
        select: {
          id: true,
          userId: true,
          title: true,
          activeVersion: {
            select: {
              id: true,
              userId: true,
              versionNumber: true,
              updatedAt: true,
              extractedText: true,
              parsedData: {
                select: { userId: true, structuredData: true, userEdited: true },
              },
            },
          },
        },
      });
      if (!resume) {
        throw new AppError(404, 'RESUME_NOT_FOUND', 'Selected resume is unavailable.');
      }
      assertOwnership(userId, resume);
      resumeTitle = resume.title;
      if (resume.activeVersion) {
        assertOwnership(userId, resume.activeVersion);
        resumeVersionId = resume.activeVersion.id;
        resumeVersionNumber = resume.activeVersion.versionNumber;
        resumeVersionUpdatedAt = resume.activeVersion.updatedAt;
        userEdited = Boolean(resume.activeVersion.parsedData?.userEdited);
        extractedText = !userEdited ? resume.activeVersion.extractedText : null;
        if (resume.activeVersion.parsedData) {
          assertOwnership(userId, resume.activeVersion.parsedData);
          parsedData =
            ParsedResumeContentSchema.safeParse(resume.activeVersion.parsedData.structuredData)
              .data ?? null;
        }
      }
    }

    const person = await tx.user.findFirstOrThrow({
      where: { id: userId },
      select: {
        profile: true,
        skills: { where: { userId }, orderBy: { id: 'asc' } },
        experience: { where: { userId }, orderBy: { startDate: 'desc' } },
        education: { where: { userId }, orderBy: { startDate: 'desc' } },
      },
    });
    if (person.profile) assertOwnership(userId, person.profile);
    for (const row of [...person.skills, ...person.experience, ...person.education]) {
      assertOwnership(userId, row);
    }

    const targetRole = profile?.targetRole ?? resumeTitle ?? 'Software Engineer';
    const rawTextHash = extractedText
      ? createHash('sha256').update(extractedText).digest('hex')
      : null;
    const inputHash = buildIntelligenceInputHash({
      targetRole,
      resumeId: effectiveResumeId,
      resumeVersionId,
      resumeVersionUpdatedAt,
      userEdited,
      parsedData,
      rawTextHash,
      profileSummary: person.profile?.summary ?? null,
      userSkills: person.skills.map((s) => ({
        name: s.name,
        proficiency: s.proficiency,
        years: s.years,
      })),
      experienceCount: person.experience.length,
      educationCount: person.education.length,
    });

    const mappedExisting = profile ? mapProfile(profile) : null;
    if (
      profile &&
      !input.forceRefresh &&
      profile.sourceInputHash === inputHash &&
      profile.lastAnalyzedAt &&
      mappedExisting?.intelligence
    ) {
      return { profile: mappedExisting, cached: true };
    }

    const { metadata, intelligence } = extractResumeIntelligence({
      targetRole,
      resumeTitle,
      resumeVersionNumber,
      parsedData,
      extractedText,
      userEdited,
      profileSummary: person.profile?.summary ?? null,
      profileTitles: person.profile?.preferredJobTitles ?? [],
      profileYearsOfExperience: person.profile?.yearsOfExperience ?? null,
      userSkills: person.skills.map((s) => ({
        name: s.name,
        proficiency: s.proficiency,
        years: s.years,
      })),
      dbExperience: person.experience.map((e) => ({
        company: e.company,
        title: e.title,
        description: e.description,
        startDate: e.startDate,
        endDate: e.endDate,
        current: e.current,
      })),
      dbEducation: person.education.map((e) => ({
        institution: e.institution,
        degree: e.degree,
        fieldOfStudy: e.fieldOfStudy,
        startDate: e.startDate,
        endDate: e.endDate,
        current: e.current,
      })),
    });

    const packedJson = packStructuredProfileJson(metadata, intelligence);
    const now = new Date();

    const saved = profile
      ? await tx.interviewProfile.update({
          where: { id: profile.id, userId },
          data: {
            resumeId: effectiveResumeId,
            resumeVersionId,
            sourceInputHash: inputHash,
            structuredProfile: packedJson,
            lastAnalyzedAt: now,
          },
        })
      : await tx.interviewProfile.create({
          data: {
            userId,
            resumeId: effectiveResumeId,
            resumeVersionId,
            targetRole,
            preferredLanguage: 'ENGLISH',
            preferredDifficulty: 'INTERMEDIATE',
            sourceInputHash: inputHash,
            analysisVersion: ANALYSIS_VERSION,
            structuredProfile: packedJson,
            lastAnalyzedAt: now,
          },
        });

    assertOwnership(userId, saved);
    return { profile: mapProfile(saved), cached: false };
  });
}

export async function saveUserCorrections(
  userId: string,
  profileId: string,
  corrections: InterviewUserCorrectionsDto,
): Promise<InterviewProfileDto> {
  return serializedInterview(userId, async (tx) => {
    const existing = await tx.interviewProfile.findFirst({
      where: { id: profileId, userId },
    });
    assertOwnership(userId, existing);

    const payload: InterviewUserCorrectionsDto = {
      ...corrections,
      updatedAt: new Date().toISOString(),
    };

    const updated = await tx.interviewProfile.update({
      where: { id: profileId, userId },
      data: {
        userCorrections: payload as unknown as Prisma.InputJsonObject,
      },
    });
    assertOwnership(userId, updated);
    return mapProfile(updated);
  });
}

const DEFAULT_GROUPS_BY_CATEGORY: Record<string, InterviewQuestionGroup[]> = {
  RESUME: ['RESUME_INTRODUCTION', 'PROJECT_IMPLEMENTATION', 'TECHNICAL_FUNDAMENTALS'],
  PROJECT: ['PROJECT_IMPLEMENTATION', 'ARCHITECTURE_DECISIONS', 'DEBUGGING'],
  TECHNICAL: ['TECHNICAL_FUNDAMENTALS', 'DEBUGGING', 'DATABASE_DESIGN', 'SECURITY'],
  SYSTEM_DESIGN: ['SYSTEM_DESIGN', 'ARCHITECTURE_DECISIONS', 'DATABASE_DESIGN'],
  BEHAVIORAL: ['BEHAVIORAL', 'HR'],
  HR: ['HR', 'BEHAVIORAL'],
  CODING: ['DEBUGGING', 'TECHNICAL_FUNDAMENTALS'],
  SITUATIONAL: ['DEBUGGING', 'BEHAVIORAL'],
  JOB_SPECIFIC: ['TECHNICAL_FUNDAMENTALS', 'ARCHITECTURE_DECISIONS', 'PROJECT_IMPLEMENTATION'],
};

export async function generateQuestionSet(
  userId: string,
  input: GenerateInterviewQuestionsDto,
  idempotencyKey?: string,
  requestedRole?: string,
) {
  if (!settings().bank) throw new AppError(403, 'BANK_DISABLED', 'Question generation is paused.');
  const cappedCount = Math.min(input.count, effective().INTERVIEW_MAX_QUESTIONS);
  const questionGroups = input.questionGroups ??
    DEFAULT_GROUPS_BY_CATEGORY[input.category] ?? ['TECHNICAL_FUNDAMENTALS'];

  // Phase A: Resolve profile, resume, job (respecting catalog(userId)), and existing history cleanly
  const profileRow = input.interviewProfileId
    ? await db().interviewProfile.findFirst({ where: { id: input.interviewProfileId, userId } })
    : await db().interviewProfile.findFirst({
        where: input.resumeId ? { userId, resumeId: input.resumeId } : { userId },
        orderBy: [{ updatedAt: 'desc' }],
      });

  if (input.interviewProfileId) {
    assertOwnership(userId, profileRow);
  }

  let resumeId = profileRow?.resumeId ?? null;
  let resumeVersionId = profileRow?.resumeVersionId ?? null;
  if (input.resumeId) {
    const ownResume = await db().resume.findFirst({
      where: { id: input.resumeId, userId, deletedAt: null },
      select: { id: true, userId: true, activeVersionId: true },
    });
    assertOwnership(userId, ownResume);
    resumeId = ownResume.id;
    resumeVersionId = ownResume.activeVersionId;
  }

  const jobRow = input.jobId
    ? await db().job.findFirst({
        where: { id: input.jobId, ...catalog(userId), isExpired: false },
      })
    : null;
  if (input.jobId && !jobRow) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Selected job listing is unavailable.');
  }

  const mappedProfile = profileRow ? mapProfile(profileRow) : null;
  const selectedProject = input.projectId
    ? (mappedProfile?.intelligence?.projects.find((p) => p.id === input.projectId) ?? null)
    : null;
  if (input.projectId && !selectedProject) {
    throw new AppError(
      400,
      'INVALID_PROJECT',
      'Selected project was not found on this interview profile. Run Resume Intelligence analysis first.',
    );
  }

  let matchedSkills: string[] = [];
  let missingSkills: string[] = [];
  if (jobRow) {
    const candidate = await snapshot(userId, resumeId ?? undefined, profileRow?.targetRole);
    const fit = evaluate(candidate, jobRow);
    matchedSkills = fit.matchedSkills;
    missingSkills = fit.missingSkills;
  }

  const { limits } = await allowance(userId);
  const creditRow = input.useAi
    ? await db().usageCredit.findUnique({ where: { userId }, select: { aiCreditsRemaining: true } })
    : null;
  const cacheAttemptAi = Boolean(
    input.useAi &&
      effective().ENABLE_INTERVIEW_AI &&
      creditRow &&
      creditRow.aiCreditsRemaining >= AI_CREDIT_COSTS.AI_INTERVIEW_QUESTION_BATCH,
  );

  const targetRole =
    requestedRole || profileRow?.targetRole || jobRow?.title || 'Software Engineer';
  const hashFor = (useAi: boolean) =>
    buildQuestionSetInputHash({
      userId,
      profileInputHash: createHash('sha256')
        .update(
          JSON.stringify([
            profileRow?.sourceInputHash,
            resumeId,
            resumeVersionId,
            targetRole,
            jobRow?.id,
          ]),
        )
        .digest('hex'),
      jobFingerprint: jobRow?.fingerprint ?? null,
      projectId: selectedProject?.id ?? null,
      category: input.category,
      questionGroups,
      difficulty: input.difficulty,
      count: cappedCount,
      useAi,
    });
  const inputHash = hashFor(cacheAttemptAi);

  // Return cached set cleanly when unchanged & not force-regenerating
  if (!input.forceRegenerate) {
    const cachedSet = await db().interviewQuestionSet.findFirst({
      where: { userId, inputHash },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { questions: { where: { userId } } } },
        questions: {
          where: { userId },
          orderBy: { questionOrder: 'asc' },
          include: {
            questionSet: { select: { resumeId: true, resume: { select: { title: true } } } },
          },
        },
      },
    });
    if (cachedSet && cachedSet.questions.length > 0) {
      assertOwnership(userId, cachedSet);
      return {
        questionSet: mapQuestionSet(cachedSet),
        questions: cachedSet.questions.map((q) => {
          assertOwnership(userId, q);
          return mapQuestion(q);
        }),
        cached: true,
        aiPersonalized: cachedSet.generationMode === 'AI_BATCHED',
        creditCharged: 0,
        fallbackReason: null,
      };
    }
  }

  // Load recent user questions for duplicate/near-duplicate prevention + prior topics
  const recentQuestions = await db().interviewQuestion.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 150,
    select: { questionText: true, topic: true, practicedAt: true },
  });

  if (input.useAi && idempotencyKey) {
    const existingLedger = await db().aiOperationLedger.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: 'qbatch:' + idempotencyKey } },
    });
    if (existingLedger && existingLedger.status !== 'RELEASED') {
      throw new AppError(409, 'KEY_REUSED', 'This generation key was already billed.');
    }
  }

  const context: QuestionGenContext = {
    targetRole,
    experienceLevel: profileRow?.experienceLevel ?? null,
    difficulty: input.difficulty,
    category: input.category,
    questionGroups,
    count: cappedCount,
    intelligence: mappedProfile?.intelligence ?? null,
    userCorrections: mappedProfile?.userCorrections ?? null,
    selectedProject,
    jobTitle: jobRow?.title ?? null,
    matchedSkills,
    missingSkills,
    priorTopics: recentQuestions.filter((q) => q.practicedAt != null).map((q) => q.topic),
    existingQuestions: input.forceRegenerate ? recentQuestions.map((q) => q.questionText) : [],
  };
  const opKey = idempotencyKey ? `qbatch:${idempotencyKey}` : `qbatch:${hashFor(input.useAi)}:${randomUUID()}`;
  const reservation = await reserveInterviewAi({
    userId,
    useAi: input.useAi,
    quotaKind: 'batch',
    cost: AI_CREDIT_COSTS.AI_INTERVIEW_QUESTION_BATCH,
    idempotencyKey: opKey,
    operation: 'INTERVIEW_QUESTIONS',
    dataClass: 'PERSONAL',
    description: 'Personalized interview questions batch',
    disabledMessage:
      'Interview AI personalization is disabled; generated deterministic questions.',
    insufficientMessage:
      'Insufficient AI credits for AI personalization; used deterministic question bank.',
    dailyLimitReachedMessage: (dailyBatchLimit) =>
      `Daily AI batch limit reached (${dailyBatchLimit}/day); used deterministic bank.`,
  });

  const meter = await usage(userId);
  if (!reservation.allowed && meter.used.questions + cappedCount > limits.questions) {
    await reservation.release();
    throw exhausted('Daily question');
  }

  try {
    const generated = await generateQuestionBatch({
      context,
      allowAi: reservation.allowed,
      userId,
      pool: reservation.quotaPool,
    });

    const usedAi = generated.aiPersonalized && reservation.allowed;
    if (!usedAi) await reservation.release();
    if (!usedAi && meter.used.questions + generated.questions.length > limits.questions) {
      throw exhausted('Daily question');
    }
    const effectiveFallback = reservation.fallbackReason ?? generated.fallbackReason;
    const privacyReason = reservation.privacyReason ?? generated.privacyReason;
    const setTitle =
      input.title?.trim() ||
      (jobRow
        ? `${jobRow.title} Prep`
        : selectedProject
          ? `${selectedProject.title} Deep Questions`
          : `${targetRole} · ${input.category}`);

    const chargedCredits = usedAi ? AI_CREDIT_COSTS.AI_INTERVIEW_QUESTION_BATCH : 0;
    const finalMode: 'DETERMINISTIC' | 'AI_BATCHED' = usedAi ? 'AI_BATCHED' : 'DETERMINISTIC';

    const saved = await serializedInterview(userId, async (tx) => {
      const createdSet = await tx.interviewQuestionSet.create({
        data: {
          userId,
          interviewProfileId: profileRow?.id ?? null,
          jobId: jobRow?.id ?? null,
          resumeId,
          resumeVersionId,
          focusGroup: questionGroups[0] ?? null,
          projectId: selectedProject?.id ?? null,
          title: setTitle.slice(0, 180),
          category: input.category,
          difficulty: input.difficulty,
          generationMode: finalMode,
          inputHash: hashFor(usedAi),
          questions: {
            create: generated.questions.map((q, idx) => ({
              questionText: q.questionText,
              category: q.category,
              questionGroup: q.questionGroup,
              topic: q.topic.slice(0, 120),
              difficulty: q.difficulty,
              expectedConcepts: q.expectedConcepts.slice(0, 20),
              followUpQuestions: q.followUpQuestions.slice(0, 8),
              evidenceReferences: q.evidenceReferences as unknown as Prisma.InputJsonValue,
              answerGuidance: q.answerGuidance.slice(0, 10),
              estimatedAnswerSeconds: q.estimatedAnswerSeconds,
              questionOrder: idx + 1,
            })),
          },
        },
        include: {
          _count: { select: { questions: { where: { userId } } } },
          questions: {
            where: { userId },
            orderBy: { questionOrder: 'asc' },
            include: {
              questionSet: { select: { resumeId: true, resume: { select: { title: true } } } },
            },
          },
        },
      });
      assertOwnership(userId, createdSet);
      return {
        questionSet: mapQuestionSet(createdSet),
        questions: createdSet.questions.map((q) => {
          assertOwnership(userId, q);
          return mapQuestion(q);
        }),
        cached: false,
        aiPersonalized: finalMode === 'AI_BATCHED',
        creditCharged: chargedCredits,
        fallbackReason: effectiveFallback,
        ...(privacyReason ? { privacyReason } : {}),
      };
    });

    if (usedAi) {
      await reservation.settle({
        vendor: generated.vendor ?? 'ai',
        model: generated.model ?? 'unknown',
      });
    }

    return saved;
  } finally {
    await reservation.release();
  }
}

export async function listQuestions(userId: string, query: InterviewQuestionsListQueryDto) {
  const setScope: Prisma.InterviewQuestionSetWhereInput = {
    userId,
    OR: [{ jobId: null }, { job: catalog(userId) }],
    ...(query.resumeId ? { resumeId: query.resumeId } : {}),
  };

  const where: Prisma.InterviewQuestionWhereInput = {
    userId,
    questionSet: setScope,
    ...(query.questionSetId ? { questionSetId: query.questionSetId } : {}),
    ...(query.category ? { category: query.category } : {}),
    ...(query.difficulty ? { difficulty: query.difficulty } : {}),
    ...(query.questionGroup ? { questionGroup: query.questionGroup } : {}),
    ...(query.topic ? { topic: contains(query.topic) } : {}),
    ...(query.bookmarkedOnly ? { isBookmarked: true } : {}),
    ...(query.unansweredOnly ? { practicedAt: null } : {}),
    ...(query.search
      ? {
          OR: [{ questionText: contains(query.search) }, { topic: contains(query.search) }],
        }
      : {}),
  };

  const [rows, total, allTopicRows, resumeOptions] = await db().$transaction([
    db().interviewQuestion.findMany({
      where,
      orderBy: [{ isBookmarked: 'desc' }, { createdAt: 'desc' }, { questionOrder: 'asc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: {
        questionSet: {
          select: { resumeId: true, resume: { select: { title: true } } },
        },
      },
    }),
    db().interviewQuestion.count({ where }),
    db().interviewQuestion.findMany({
      where: { userId },
      select: { topic: true },
      distinct: ['topic'],
      take: 80,
      orderBy: { topic: 'asc' },
    }),
    db().resume.findMany({
      where: { userId, deletedAt: null },
      select: { id: true, title: true },
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
    }),
  ]);

  return {
    items: rows.map((row) => {
      assertOwnership(userId, row);
      return mapQuestion(row);
    }),
    topics: allTopicRows.map((t) => t.topic),
    resumes: resumeOptions,
    page: query.page,
    limit: query.limit,
    total,
    hasMore: query.page * query.limit < total,
  };
}

export async function updateQuestionState(
  userId: string,
  questionId: string,
  input: UpdateInterviewQuestionStateDto,
): Promise<InterviewQuestionDto> {
  return serializedInterview(userId, async (tx) => {
    const existing = await tx.interviewQuestion.findFirst({
      where: { id: questionId, userId },
    });
    assertOwnership(userId, existing);

    const updated = await tx.interviewQuestion.update({
      where: { id: questionId, userId },
      data: {
        ...(input.isBookmarked !== undefined ? { isBookmarked: input.isBookmarked } : {}),
        ...(input.practiced === true
          ? { practicedAt: new Date(), practiceCount: { increment: 1 } }
          : input.practiced === false
            ? { practicedAt: null }
            : {}),
      },
      include: {
        questionSet: { select: { resumeId: true, resume: { select: { title: true } } } },
      },
    });
    assertOwnership(userId, updated);
    return mapQuestion(updated);
  });
}

export async function getJobPreparationReport(
  userId: string,
  jobId: string,
  resumeId?: string,
): Promise<InterviewJobPrepReportDto> {
  const jobRow = await db().job.findFirst({
    where: { id: jobId, ...catalog(userId) },
    include: { company: { select: { name: true } } },
  });
  if (!jobRow) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Requested job listing is unavailable.');
  }

  const availableResumes = await listResumeOptions(userId);
  let selectedResumeOption: InterviewResumeOptionDto | null = null;
  if (resumeId) {
    const ownedResume = availableResumes.find((r) => r.id === resumeId);
    if (!ownedResume) {
      throw new AppError(404, 'RESUME_NOT_FOUND', 'Selected resume was not found.');
    }
    selectedResumeOption = ownedResume;
  } else {
    selectedResumeOption = availableResumes.find((r) => r.isDefault) ?? availableResumes[0] ?? null;
  }

  const candidate = await snapshot(userId, selectedResumeOption?.id, jobRow.title);
  const evaluation = evaluate(candidate, jobRow);

  const profileRow = await db().interviewProfile.findFirst({
    where: selectedResumeOption ? { userId, resumeId: selectedResumeOption.id } : { userId },
    orderBy: [{ updatedAt: 'desc' }],
  });
  const mappedProfile = profileRow ? mapProfile(profileRow) : null;

  let intelligence = mappedProfile?.intelligence ?? null;
  let resumeExtractedText: string | null = null;
  if (!intelligence && selectedResumeOption) {
    const resumeDetail = await db().resume.findFirst({
      where: { id: selectedResumeOption.id, userId, deletedAt: null },
      include: {
        activeVersion: {
          include: { parsedData: true },
        },
      },
    });
    assertOwnership(userId, resumeDetail);
    resumeExtractedText = resumeDetail.activeVersion?.extractedText ?? null;
    const parsedContent = resumeDetail.activeVersion?.parsedData?.structuredData
      ? (ParsedResumeContentSchema.safeParse(resumeDetail.activeVersion.parsedData.structuredData)
          .data ?? null)
      : null;
    if (resumeDetail.activeVersion || parsedContent) {
      const person = await db().user.findFirst({
        where: { id: userId },
        select: {
          profile: true,
          skills: { where: { userId }, orderBy: { id: 'asc' } },
          experience: { where: { userId }, orderBy: { startDate: 'desc' } },
          education: { where: { userId }, orderBy: { startDate: 'desc' } },
        },
      });
      intelligence = extractResumeIntelligence({
        targetRole: profileRow?.targetRole ?? jobRow.title,
        resumeTitle: resumeDetail.title,
        resumeVersionNumber: resumeDetail.activeVersion?.versionNumber ?? null,
        parsedData: parsedContent,
        extractedText: resumeDetail.activeVersion?.extractedText ?? null,
        userEdited: resumeDetail.activeVersion?.parsedData?.userEdited ?? false,
        profileSummary: person?.profile?.summary ?? null,
        profileTitles: person?.profile?.preferredJobTitles ?? [],
        profileYearsOfExperience: person?.profile?.yearsOfExperience ?? null,
        userSkills: (person?.skills ?? []).map((s) => ({
          name: s.name,
          proficiency: s.proficiency,
          years: s.years,
        })),
        dbExperience: (person?.experience ?? []).map((e) => ({
          company: e.company,
          title: e.title,
          description: e.description,
          startDate: e.startDate,
          endDate: e.endDate,
          current: e.current,
        })),
        dbEducation: (person?.education ?? []).map((e) => ({
          institution: e.institution,
          degree: e.degree,
          fieldOfStudy: e.fieldOfStudy,
          startDate: e.startDate,
          endDate: e.endDate,
          current: e.current,
        })),
      }).intelligence;
    }
  }

  if (!resumeExtractedText && selectedResumeOption?.activeVersionId) {
    const bulletCount =
      (intelligence?.employmentHistory.reduce((acc, r) => acc + r.bullets.length, 0) ?? 0) +
      (intelligence?.internships.reduce((acc, r) => acc + r.bullets.length, 0) ?? 0) +
      (intelligence?.projects.length ?? 0);
    if (bulletCount < 3) {
      const rv = await db().resumeVersion.findFirst({
        where: { id: selectedResumeOption.activeVersionId, userId, resume: { userId, deletedAt: null } },
        select: { extractedText: true },
      });
      resumeExtractedText = rv?.extractedText ?? null;
    }
  }

  const existingSet = await db().interviewQuestionSet.findFirst({
    where: {
      userId,
      jobId: jobRow.id,
      ...(selectedResumeOption ? { resumeId: selectedResumeOption.id } : {}),
    },
    orderBy: [{ createdAt: 'desc' }],
    include: {
      _count: { select: { questions: { where: { userId } } } },
      questions: {
        where: { userId },
        orderBy: { questionOrder: 'asc' },
        include: {
          questionSet: { select: { resumeId: true, resume: { select: { title: true } } } },
        },
      },
    },
  });

  if (existingSet) assertOwnership(userId, existingSet);
  const potentialQuestions = existingSet
    ? existingSet.questions.map((q) => {
        assertOwnership(userId, q);
        return mapQuestion(q);
      })
    : [];

  return buildJobPreparationReport({
    job: {
      id: jobRow.id,
      title: jobRow.title,
      companyName: jobRow.company?.name ?? jobRow.importedCompany ?? null,
      location: jobRow.location,
      sourcePlatform: jobRow.sourcePlatform,
      jobUrl: jobRow.jobUrl,
      applyUrl: jobRow.applyUrl,
      description: jobRow.description,
      skills: jobRow.skills,
      requirements: jobRow.requirements,
      experienceLevel: jobRow.experienceLevel,
      isExpired: jobRow.isExpired,
      isPrivateImport: jobRow.importedById === userId && jobRow.sourcePlatform === 'MANUAL_IMPORT',
    },
    selectedResume: selectedResumeOption
      ? {
          id: selectedResumeOption.id,
          title: selectedResumeOption.title,
          targetRole: selectedResumeOption.targetRole,
        }
      : null,
    availableResumes,
    evaluation,
    intelligence,
    userCorrections: mappedProfile?.userCorrections ?? null,
    resumeText: resumeExtractedText,
    resumesAnalyzed: Boolean(intelligence),
    linkedQuestionSet: existingSet ? mapQuestionSet(existingSet) : null,
    potentialQuestions,
  });
}

export async function prepareForJob(
  userId: string,
  jobId: string,
  input: GenerateJobPrepRequestDto,
  idempotencyKey?: string,
) {
  const jobRow = await db().job.findFirst({
    where: { id: jobId, ...catalog(userId) },
    select: { id: true, title: true, isExpired: true },
  });
  if (!jobRow) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Requested job listing is unavailable.');
  }

  let effectiveResumeId = input.resumeId;
  if (effectiveResumeId) {
    const ownedResume = await db().resume.findFirst({
      where: { id: effectiveResumeId, userId, deletedAt: null },
      select: { id: true, userId: true },
    });
    assertOwnership(userId, ownedResume);
  } else {
    const resumes = await listResumeOptions(userId);
    effectiveResumeId = (resumes.find((r) => r.isDefault) ?? resumes[0])?.id;
  }

  const profileRow = await db().interviewProfile.findFirst({
    where: effectiveResumeId ? { userId, resumeId: effectiveResumeId } : { userId },
    orderBy: [{ updatedAt: 'desc' }],
  });

  const generated = await generateQuestionSet(
    userId,
    {
      ...(profileRow ? { interviewProfileId: profileRow.id } : {}),
      ...(effectiveResumeId ? { resumeId: effectiveResumeId } : {}),
      jobId: jobRow.id,
      title: `${jobRow.title} · Prep Set`,
      category: 'JOB_SPECIFIC',
      questionGroups: [
        'TECHNICAL_FUNDAMENTALS',
        'PROJECT_IMPLEMENTATION',
        'ARCHITECTURE_DECISIONS',
      ],
      difficulty: input.difficulty,
      count: input.count,
      useAi: input.useAi,
      forceRegenerate: input.forceRegenerate,
    },
    idempotencyKey,
  );

  const report = await getJobPreparationReport(userId, jobId, effectiveResumeId);
  return {
    report,
    cached: generated.cached,
    aiPersonalized: generated.aiPersonalized,
    creditCharged: generated.creditCharged,
    fallbackReason: generated.fallbackReason,
    ...(generated.privacyReason ? { privacyReason: generated.privacyReason } : {}),
  };
}

export async function createManualJobPrep(userId: string, input: ManualJobPrepRequestDto) {
  if (input.resumeId) {
    const ownedResume = await db().resume.findFirst({
      where: { id: input.resumeId, userId, deletedAt: null },
      select: { id: true, userId: true },
    });
    assertOwnership(userId, ownedResume);
  }

  let jobId: string;
  const trimmedUrl = input.applyUrl?.trim();
  if (trimmedUrl) {
    const imported = await importManualJob(userId, {
      title: input.title,
      companyName: input.companyName,
      location: input.location?.trim() || undefined,
      applyUrl: trimmedUrl,
      description: input.description,
      bookmark: false,
      match: false,
    });
    jobId = imported.jobId;
  } else {
    const fingerprint = hash(
      JSON.stringify([
        userId,
        'manual-interview-prep',
        input.companyName,
        input.title,
        input.description,
        input.location ?? '',
      ]),
    );
    const placeholderUrl = `https://manual.invalid/prep/${fingerprint.slice(0, 12)}`;
    const {
      companyName,
      companySlug: _slug,
      sourcePlatform: _sp,
      ...fields
    } = normalizeConnectorJob(
      { type: 'PUBLIC_FEED', baseUrl: 'https://manual.invalid/', name: input.companyName },
      {
        title: input.title,
        location: input.location?.trim() || undefined,
        description: input.description,
        jobUrl: placeholderUrl,
        externalId: fingerprint,
        postedAt: new Date().toISOString(),
      },
    );
    jobId = await serializedInterview(userId, async (tx) => {
      const key = { type: 'MANUAL_IMPORT' as const, baseUrl: 'https://manual.invalid/' };
      const source = await tx.jobSource.upsert({
        where: { type_baseUrl: key },
        create: { ...key, name: 'Private imports', isActive: false },
        update: {},
      });
      const job = await tx.job.upsert({
        where: { fingerprint, importedById: userId },
        create: {
          ...fields,
          sourceId: source.id,
          sourcePlatform: 'MANUAL_IMPORT',
          fingerprint,
          importedCompany: companyName,
          importedById: userId,
        },
        update: {},
      });
      assertOwnership(userId, { userId: job.importedById! });
      return job.id;
    });
  }

  const prep = await prepareForJob(userId, jobId, {
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    difficulty: input.difficulty,
    count: input.count,
    useAi: input.useAi,
    forceRegenerate: false,
  });

  return {
    jobId,
    report: prep.report,
  };
}
