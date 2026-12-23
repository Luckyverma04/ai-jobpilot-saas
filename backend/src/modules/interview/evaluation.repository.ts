import { effective, reserveInterviewAi, digest, retryWrite } from './controls.js';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  EvaluationDimensionScoreSchema,
  InterviewDifficultyStepSchema,
  InterviewRubricTypeSchema,
  RecommendedEvaluationResourceSchema,
  StarAnalysisSchema,
  TechnicalDepthAnalysisSchema,
  type EvaluateQuestionRequestDto,
  type EvaluateTurnRequestDto,
  type EvaluateTurnResponseDto,
  type InterviewDifficultyStepDto,
  type InterviewEvaluationDto,
  type RecommendedEvaluationResourceDto,
  ResumeIntelligenceDtoSchema,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { AI_CREDIT_COSTS } from '../billing/ledger.js';
import { buildDeterministicEvaluation, evaluateAnswerHybrid } from './answer-evaluator.js';
import {
  analyzeStarAnswer,
  evaluateTechnicalDepth,
  loadUserProjectConnections,
} from './coaching.js';
import { nextAdaptiveDifficulty } from './interview-engine.js';
import { getSessionDetail, serializedInterview } from './interview.repository.js';
import { refreshDailyReadinessSnapshot } from './readiness.js';
import { recordEvaluationIntoReviewQueue } from './spaced-repetition.js';

type EvaluationDbRow = {
  id: string;
  userId: string;
  interviewSessionId: string | null;
  interviewTurnId: string | null;
  questionId: string | null;
  attemptNumber: number;
  questionText: string;
  answerSnapshot: string;
  rubricType: 'TECHNICAL' | 'PROJECT' | 'BEHAVIORAL' | 'HR' | 'CODING' | 'SYSTEM_DESIGN';
  evaluationMode: 'LIMITED_DETERMINISTIC' | 'AI_ASSISTED';
  score: number;
  dimensionScores: unknown;
  strengths: string[];
  missingConcepts: string[];
  incorrectClaims: string[];
  suggestedImprovements: string[];
  deductionReasons: string[];
  improvedAnswer: string;
  followUpQuestions: string[];
  recommendedResources: unknown;
  isUncertain: boolean;
  uncertaintyNote: string | null;
  starAnalysis?: unknown;
  depthAnalysis?: unknown;
  creditCharged: number;
  createdAt: Date;
};

export function mapEvaluationRow(
  row: EvaluationDbRow,
  previousAttemptScore: number | null = null,
): InterviewEvaluationDto {
  const dimsParsed = Array.isArray(row.dimensionScores)
    ? row.dimensionScores
        .map((d) => EvaluationDimensionScoreSchema.safeParse(d).data)
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
    : [];
  const resParsed = Array.isArray(row.recommendedResources)
    ? row.recommendedResources
        .map((r) => RecommendedEvaluationResourceSchema.safeParse(r).data)
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
    : [];

  return {
    id: row.id,
    interviewSessionId: row.interviewSessionId,
    interviewTurnId: row.interviewTurnId,
    questionId: row.questionId,
    attemptNumber: row.attemptNumber,
    questionText: row.questionText,
    answerSnapshot: row.answerSnapshot,
    rubricType: InterviewRubricTypeSchema.parse(row.rubricType),
    evaluationMode: row.evaluationMode,
    score: row.score,
    dimensionScores: dimsParsed.length
      ? dimsParsed
      : [
          {
            dimension: 'Overall assessment',
            weightPct: 100,
            score: row.score,
            rationale: 'Recorded score.',
          },
        ],
    strengths: row.strengths,
    missingConcepts: row.missingConcepts,
    incorrectClaims: row.incorrectClaims,
    suggestedImprovements: row.suggestedImprovements,
    deductionReasons: row.deductionReasons,
    improvedAnswer: row.improvedAnswer,
    followUpQuestions: row.followUpQuestions,
    recommendedResources: resParsed,
    isUncertain: row.isUncertain,
    uncertaintyNote: row.uncertaintyNote,
    starAnalysis: StarAnalysisSchema.safeParse(row.starAnalysis).data ?? null,
    depthAnalysis: TechnicalDepthAnalysisSchema.safeParse(row.depthAnalysis).data ?? null,
    creditCharged: row.creditCharged,
    previousAttemptScore,
    scoreDelta: previousAttemptScore === null ? null : row.score - previousAttemptScore,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadRagResources(
  userId: string,
  topic: string | null,
  expectedConcepts: string[],
): Promise<RecommendedEvaluationResourceDto[]> {
  if (!effective().ENABLE_INTERVIEW_RAG) return [];
  const searchTerms = [
    ...(topic ? topic.split(/\s+/) : []),
    ...expectedConcepts.slice(0, 3).flatMap((c) => c.split(/\s+/)),
  ]
    .map((t) => t.replace(/[^a-z0-9.+_-]/gi, '').trim())
    .filter((t) => t.length >= 3)
    .slice(0, 4);
  if (!searchTerms.length) return [];

  const chunks = await db().knowledgeChunk.findMany({
    where: {
      document: { topic: { not: 'private-github' } },
      OR: [{ ownerId: userId }, { visibility: 'ADMIN_APPROVED_SHARED' }],
      AND: [
        {
          OR: searchTerms.map((term) => ({
            content: { contains: term, mode: 'insensitive' as const },
          })),
        },
      ],
    },
    take: 6,
    orderBy: { createdAt: 'desc' },
    include: {
      document: {
        select: { id: true, userId: true, visibility: true, title: true, topic: true },
      },
    },
  });

  const seenDocs = new Set<string>();
  const out: RecommendedEvaluationResourceDto[] = [];
  for (const ch of chunks) {
    if (ch.document.visibility !== 'ADMIN_APPROVED_SHARED' && ch.document.userId !== userId) {
      continue;
    }
    if (seenDocs.has(ch.document.id)) continue;
    seenDocs.add(ch.document.id);
    const tsLabel =
      ch.startSeconds != null
        ? `${Math.floor(ch.startSeconds / 60)}:${String(Math.floor(ch.startSeconds % 60)).padStart(2, '0')}`
        : null;
    out.push({
      title: ch.document.title,
      topic: ch.document.topic,
      sourceType: 'KNOWLEDGE_LIBRARY',
      documentId: ch.document.id,
      pageNumber: ch.pageNumber,
      timestampLabel: tsLabel,
      note: ch.sectionTitle
        ? `Indexed section: ${ch.sectionTitle}`
        : 'Matched from your indexed interview library.',
    });
    if (out.length >= 3) break;
  }
  return out;
}

async function extractGroundedProfileFacts(
  userId: string,
  profileId: string | null,
): Promise<string[]> {
  if (!profileId) return [];
  const prof = await db().interviewProfile.findFirst({
    where: { id: profileId, userId },
    select: { userId: true, targetRole: true, structuredProfile: true },
  });
  if (!prof) return [];
  assertOwnership(userId, prof);
  const raw = prof.structuredProfile as Record<string, unknown> | null;
  const intel = raw?.intelligence
    ? ResumeIntelligenceDtoSchema.safeParse(raw.intelligence).data
    : undefined;
  const facts: string[] = [`Target Role: ${prof.targetRole}`];
  if (intel) {
    for (const ev of intel.technologyEvidence.filter((t) => !t.isLearningOnly).slice(0, 6)) {
      facts.push(`${ev.name} (${ev.evidenceType}: ${ev.evidence})`);
    }
    for (const proj of intel.projects.slice(0, 3)) {
      facts.push(`Project: ${proj.title} [${proj.technicalStack.join(', ')}]`);
    }
  }
  return facts;
}

async function reserveEvaluationCredits(userId: string, useAi: boolean, idempotencyKey: string, description: string) {
  return reserveInterviewAi({
    userId,
    useAi,
    quotaKind: 'eval',
    cost: AI_CREDIT_COSTS.AI_INTERVIEW_ANSWER_EVAL,
    idempotencyKey,
    operation: 'INTERVIEW_EVALUATION',
    description,
    dataClass: 'PERSONAL',
    disabledMessage:
      'External AI evaluation is disabled; generated limited deterministic feedback.',
    insufficientMessage:
      'Insufficient AI credits for AI evaluation; generated limited deterministic feedback.',
    dailyLimitReachedMessage: (dailyEvalLimit) =>
      `Daily AI evaluation limit reached (${dailyEvalLimit}/day); generated limited deterministic feedback.`,
  });
}

export async function evaluateSessionTurn(
  userId: string,
  sessionId: string,
  turnId: string,
  input: EvaluateTurnRequestDto,
): Promise<EvaluateTurnResponseDto & { isRetry: boolean }> {
  if (input.useAi && !input.idempotencyKey) {
    const answer =
      input.answer ??
      (
        await db().interviewTurn.findFirst({
          where: { userId, id: turnId, interviewSessionId: sessionId },
          select: { candidateAnswer: true },
        })
      )?.candidateAnswer;
    input = {
      ...input,
      idempotencyKey: 'auto:' + digest(JSON.stringify([sessionId, turnId, answer])),
    };
  }
  if (input.idempotencyKey) {
    const existing = await db().interviewEvaluation.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
    });
    if (existing) {
      assertOwnership(userId, existing);
      if (
        existing.interviewSessionId !== sessionId ||
        existing.interviewTurnId !== turnId ||
        (input.answer !== undefined && existing.answerSnapshot !== input.answer.trim())
      )
        throw new AppError(409, 'KEY_REUSED', 'This key belongs to a different submission.');
      const prevRow =
        existing.attemptNumber > 1 && existing.interviewTurnId
          ? await db().interviewEvaluation.findFirst({
              where: {
                userId,
                interviewTurnId: existing.interviewTurnId,
                attemptNumber: existing.attemptNumber - 1,
              },
            })
          : null;
      const session = await getSessionDetail(userId, sessionId);
      return {
        evaluation: mapEvaluationRow(existing, prevRow?.score ?? null),
        previousEvaluation: prevRow ? mapEvaluationRow(prevRow, null) : null,
        session,
        idempotentReplay: true,
        aiAssisted: existing.evaluationMode === 'AI_ASSISTED',
        creditCharged: 0,
        fallbackReason: null,
        isRetry: existing.attemptNumber > 1,
      };
    }
  }

  const sessionRow = await db().interviewSession.findFirst({
    where: { id: sessionId, userId },
    include: {
      turns: {
        where: { id: turnId, userId },
        include: {
          question: {
            select: {
              userId: true,
              category: true,
              questionText: true,
              topic: true,
              expectedConcepts: true,
            },
          },
          evaluations: {
            where: { userId },
            orderBy: [{ attemptNumber: 'desc' }],
            take: 1,
          },
        },
      },
    },
  });
  assertOwnership(userId, sessionRow);
  const turn = sessionRow.turns[0];
  if (!turn) {
    throw new AppError(404, 'TURN_NOT_FOUND', 'Interview turn was not found on this session.');
  }
  assertOwnership(userId, turn);
  if (turn.question) assertOwnership(userId, turn.question);

  const retryText = input.answer?.trim();
  const effectiveAnswer = retryText || turn.candidateAnswer?.trim() || '';
  if (!effectiveAnswer) {
    throw new AppError(
      400,
      'ANSWER_REQUIRED',
      'Provide or submit an answer before requesting evaluation.',
    );
  }
  if (effectiveAnswer.length > effective().INTERVIEW_MAX_ANSWER_LENGTH) {
    throw new AppError(
      400,
      'ANSWER_TOO_LONG',
      `Answer exceeds maximum allowed length of ${effective().INTERVIEW_MAX_ANSWER_LENGTH} characters.`,
    );
  }

  const questionText = turn.promptText ?? turn.question?.questionText ?? 'Interview question';
  const expectedConcepts = turn.expectedConcepts.length
    ? turn.expectedConcepts
    : (turn.question?.expectedConcepts ?? []);
  const topic = turn.topic ?? turn.question?.topic ?? null;

  const opKey = input.idempotencyKey
    ? `eval:${input.idempotencyKey}`
    : `eval:${turn.id}:${randomUUID()}`;

  // Load context first: reserving in parallel would leak the credit and daily quota
  // reservation if any loader throws before the try/finally below takes ownership.
  const [ragResources, groundedResumeFacts, projectConnections] = await Promise.all([
    loadRagResources(userId, topic, expectedConcepts),
    extractGroundedProfileFacts(userId, sessionRow.interviewProfileId),
    loadUserProjectConnections(userId, topic, expectedConcepts, true),
  ]);
  const reservation = await reserveEvaluationCredits(userId, input.useAi, opKey, 'AI interview answer evaluation');

  let hybrid: Awaited<ReturnType<typeof evaluateAnswerHybrid>>;
  let persistedResult: {
    created: EvaluationDbRow;
    previousRow: EvaluationDbRow | null;
    chargedCredits: number;
    isRetry: boolean;
  };
  let usedAi = false;

  try {
    hybrid = await evaluateAnswerHybrid({
      input: {
        questionText,
        questionCategory: turn.question?.category ?? null,
        interviewType: sessionRow.interviewType,
        topic,
        expectedConcepts,
        answer: effectiveAnswer,
        difficulty: sessionRow.difficulty,
        language: sessionRow.language,
        targetRole: sessionRow.targetRole,
        groundedResumeFacts,
        ragResources,
      },
      allowAi: reservation.allowed,
      userId,
      pool: reservation.quotaPool,
    });

    usedAi = hybrid.evaluation.evaluationMode === 'AI_ASSISTED' && reservation.allowed;
    if (!usedAi) await reservation.release();

    const finalEval =
      !reservation.allowed && hybrid.evaluation.evaluationMode === 'AI_ASSISTED'
        ? buildDeterministicEvaluation({
            questionText,
            questionCategory: turn.question?.category ?? null,
            interviewType: sessionRow.interviewType,
            topic,
            expectedConcepts,
            answer: effectiveAnswer,
            difficulty: sessionRow.difficulty,
            language: sessionRow.language,
            targetRole: sessionRow.targetRole,
            groundedResumeFacts,
            ragResources,
          })
        : hybrid.evaluation;

    const chargedCredits = usedAi ? AI_CREDIT_COSTS.AI_INTERVIEW_ANSWER_EVAL : 0;
    const isBehavioral = finalEval.rubricType === 'BEHAVIORAL' || finalEval.rubricType === 'HR';
    const starAnalysis = isBehavioral
      ? analyzeStarAnswer({
          answer: effectiveAnswer,
          questionText,
          topic: topic ?? undefined,
        })
      : null;
    const depthAnalysis = !isBehavioral
      ? evaluateTechnicalDepth({
          answer: effectiveAnswer,
          topic,
          expectedConcepts,
          projectConnections,
        })
      : null;

    persistedResult = await retryWrite(() =>
      serializedInterview(userId, async (tx) => {
        const latestRow = await tx.interviewEvaluation.findFirst({
          where: { userId, interviewTurnId: turn.id },
          orderBy: [{ attemptNumber: 'desc' }],
        });
        const nextAttempt = (latestRow?.attemptNumber ?? 0) + 1;

        const created = await tx.interviewEvaluation.create({
          data: {
            userId,
            interviewSessionId: sessionId,
            interviewTurnId: turn.id,
            questionId: turn.questionId,
            attemptNumber: nextAttempt,
            questionText,
            answerSnapshot: effectiveAnswer,
            rubricType: finalEval.rubricType,
            evaluationMode: finalEval.evaluationMode,
            score: finalEval.score,
            dimensionScores: finalEval.dimensionScores as unknown as Prisma.InputJsonValue,
            strengths: finalEval.strengths,
            missingConcepts: finalEval.missingConcepts,
            incorrectClaims: finalEval.incorrectClaims,
            suggestedImprovements: finalEval.suggestedImprovements,
            deductionReasons: finalEval.deductionReasons,
            improvedAnswer: finalEval.improvedAnswer,
            followUpQuestions: finalEval.followUpQuestions,
            recommendedResources: finalEval.recommendedResources as unknown as Prisma.InputJsonValue,
            starAnalysis: starAnalysis
              ? (starAnalysis as unknown as Prisma.InputJsonValue)
              : undefined,
            depthAnalysis: depthAnalysis
              ? (depthAnalysis as unknown as Prisma.InputJsonValue)
              : undefined,
            isUncertain: finalEval.isUncertain,
            uncertaintyNote: finalEval.uncertaintyNote,
            aiVendor: finalEval.aiVendor ?? null,
            aiModel: finalEval.aiModel ?? null,
            creditCharged: chargedCredits,
            idempotencyKey: input.idempotencyKey ?? null,
          },
        });

        await recordEvaluationIntoReviewQueue(tx, userId, {
          questionId: turn.questionId,
          promptText: questionText,
          topic: topic ?? finalEval.rubricType,
          expectedConcepts: expectedConcepts.length ? expectedConcepts : finalEval.missingConcepts,
          score: finalEval.score,
        });

        // Adapt difficulty on any unsubmitted subsequent turn inside the session when score triggers a step
        const baseDifficulty = turn.difficulty ?? sessionRow.difficulty;
        const adaptation = nextAdaptiveDifficulty(baseDifficulty, finalEval.score);
        const openNextTurn = await tx.interviewTurn.findFirst({
          where: {
            userId,
            interviewSessionId: sessionId,
            submittedAt: null,
            turnNumber: { gt: turn.turnNumber },
          },
          orderBy: [{ turnNumber: 'asc' }],
          select: { id: true, difficulty: true },
        });
        if (openNextTurn && adaptation.changed && openNextTurn.difficulty !== adaptation.nextDifficulty) {
          await tx.interviewTurn.update({
            where: { id: openNextTurn.id, userId },
            data: { difficulty: adaptation.nextDifficulty },
          });
          const existingPath: InterviewDifficultyStepDto[] = Array.isArray(sessionRow.difficultyPath)
            ? sessionRow.difficultyPath
                .map((item) => InterviewDifficultyStepSchema.safeParse(item).data)
                .filter((item): item is InterviewDifficultyStepDto => Boolean(item))
            : [];
          await tx.interviewSession.update({
            where: { id: sessionId, userId },
            data: {
              difficultyPath: [
                ...existingPath,
                {
                  turnNumber: turn.turnNumber,
                  from: baseDifficulty,
                  to: adaptation.nextDifficulty,
                  score: finalEval.score,
                  reason: adaptation.reason.slice(0, 200),
                },
              ] as unknown as Prisma.InputJsonValue,
            },
          });
        }

        if (
          (
            await tx.interviewLearningPlan.findUnique({
              where: { userId },
              select: { reminders: true },
            })
          )?.reminders
        )
          await tx.notification.create({
            data: {
              userId,
              title: 'Review interview feedback',
              body: 'Your latest mock feedback is ready in practice history.',
            },
          });
        const summaryLine = `Evaluated (Attempt #${nextAttempt}): ${finalEval.score}/100 · ${finalEval.rubricType.replace('_', ' ')}`;
        await tx.interviewTurn.update({
          where: { id: turn.id, userId },
          data: {
            ...(retryText
              ? {
                  candidateAnswer: retryText,
                  isSkipped: false,
                  submittedAt: turn.submittedAt ?? new Date(),
                }
              : {}),
            feedbackSummary: summaryLine,
          },
        });

        return {
          created,
          previousRow: latestRow,
          chargedCredits,
          isRetry: Boolean(retryText && latestRow),
        };
      }),
    );

    if (usedAi) {
      await reservation.settle({
        vendor: finalEval.aiVendor ?? 'ai',
        model: finalEval.aiModel ?? 'unknown',
      });
    }
  } finally {
    await reservation.release();
  }

  await refreshDailyReadinessSnapshot(userId).catch(() => {});

  const updatedSession = await getSessionDetail(userId, sessionId);
  const previousEvalDto = persistedResult.previousRow
    ? mapEvaluationRow(persistedResult.previousRow, null)
    : null;
  const evaluationDto = mapEvaluationRow(
    persistedResult.created,
    persistedResult.previousRow?.score ?? null,
  );

  const fallbackReason = reservation.fallbackReason ?? hybrid.fallbackReason ?? null;
  const privacyReason = reservation.privacyReason ?? hybrid.privacyReason;

  return {
    evaluation: evaluationDto,
    previousEvaluation: previousEvalDto,
    session: updatedSession,
    idempotentReplay: false,
    aiAssisted: evaluationDto.evaluationMode === 'AI_ASSISTED',
    creditCharged: persistedResult.chargedCredits,
    fallbackReason,
    ...(privacyReason ? { privacyReason } : {}),
    isRetry: persistedResult.isRetry,
  };
}

export async function evaluateQuestionBankAnswer(
  userId: string,
  questionId: string,
  input: EvaluateQuestionRequestDto,
): Promise<EvaluateTurnResponseDto> {
  if (input.useAi && !input.idempotencyKey)
    input = {
      ...input,
      idempotencyKey: 'auto:' + digest(JSON.stringify([questionId, input.answer])),
    };
  if (input.idempotencyKey) {
    const existing = await db().interviewEvaluation.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
    });
    if (existing) {
      assertOwnership(userId, existing);
      if (
        existing.questionId !== questionId ||
        existing.interviewTurnId !== null ||
        (input.answer !== undefined && existing.answerSnapshot !== input.answer.trim())
      )
        throw new AppError(409, 'KEY_REUSED', 'This key belongs to a different submission.');
      const prevRow =
        existing.attemptNumber > 1 && existing.questionId
          ? await db().interviewEvaluation.findFirst({
              where: {
                userId,
                questionId: existing.questionId,
                interviewTurnId: null,
                attemptNumber: existing.attemptNumber - 1,
              },
            })
          : null;
      return {
        evaluation: mapEvaluationRow(existing, prevRow?.score ?? null),
        previousEvaluation: prevRow ? mapEvaluationRow(prevRow, null) : null,
        session: null,
        idempotentReplay: true,
        aiAssisted: existing.evaluationMode === 'AI_ASSISTED',
        creditCharged: 0,
        fallbackReason: null,
      };
    }
  }

  const questionRow = await db().interviewQuestion.findFirst({
    where: { id: questionId, userId },
    include: {
      questionSet: {
        select: {
          userId: true,
          interviewProfileId: true,
          interviewProfile: { select: { targetRole: true, preferredLanguage: true } },
        },
      },
    },
  });
  assertOwnership(userId, questionRow);
  assertOwnership(userId, questionRow.questionSet);

  const answerText = input.answer.trim();
  if (answerText.length > effective().INTERVIEW_MAX_ANSWER_LENGTH) {
    throw new AppError(
      400,
      'ANSWER_TOO_LONG',
      `Answer exceeds maximum allowed length of ${effective().INTERVIEW_MAX_ANSWER_LENGTH} characters.`,
    );
  }

  const opKey = input.idempotencyKey
    ? `qeval:${input.idempotencyKey}`
    : `qeval:${questionRow.id}:${randomUUID()}`;

  // Reserve only after context loads succeed (see evaluateSessionTurn).
  const [ragResources, groundedResumeFacts, projectConnections] = await Promise.all([
    loadRagResources(userId, questionRow.topic, questionRow.expectedConcepts),
    extractGroundedProfileFacts(userId, questionRow.questionSet.interviewProfileId),
    loadUserProjectConnections(userId, questionRow.topic, questionRow.expectedConcepts, true),
  ]);
  const reservation = await reserveEvaluationCredits(userId, input.useAi, opKey, 'AI question-bank answer evaluation');

  let hybrid: Awaited<ReturnType<typeof evaluateAnswerHybrid>>;
  let persisted: {
    created: EvaluationDbRow;
    previousRow: EvaluationDbRow | null;
    chargedCredits: number;
  };
  let usedAi = false;

  try {
    hybrid = await evaluateAnswerHybrid({
      input: {
        questionText: questionRow.questionText,
        questionCategory: questionRow.category,
        interviewType: null,
        topic: questionRow.topic,
        expectedConcepts: questionRow.expectedConcepts,
        answer: answerText,
        difficulty: questionRow.difficulty,
        language: questionRow.questionSet.interviewProfile?.preferredLanguage ?? 'ENGLISH',
        targetRole: questionRow.questionSet.interviewProfile?.targetRole ?? 'Software Engineer',
        groundedResumeFacts,
        ragResources,
      },
      allowAi: reservation.allowed,
      userId,
      pool: reservation.quotaPool,
    });

    usedAi = hybrid.evaluation.evaluationMode === 'AI_ASSISTED' && reservation.allowed;
    if (!usedAi) await reservation.release();

    const finalEval =
      !reservation.allowed && hybrid.evaluation.evaluationMode === 'AI_ASSISTED'
        ? buildDeterministicEvaluation({
            questionText: questionRow.questionText,
            questionCategory: questionRow.category,
            interviewType: null,
            topic: questionRow.topic,
            expectedConcepts: questionRow.expectedConcepts,
            answer: answerText,
            difficulty: questionRow.difficulty,
            language: questionRow.questionSet.interviewProfile?.preferredLanguage ?? 'ENGLISH',
            targetRole:
              questionRow.questionSet.interviewProfile?.targetRole ?? 'Software Engineer',
            groundedResumeFacts,
            ragResources,
          })
        : hybrid.evaluation;

    const chargedCredits = usedAi ? AI_CREDIT_COSTS.AI_INTERVIEW_ANSWER_EVAL : 0;
    const isBehavioral = finalEval.rubricType === 'BEHAVIORAL' || finalEval.rubricType === 'HR';
    const starAnalysis = isBehavioral
      ? analyzeStarAnswer({
          answer: answerText,
          questionText: questionRow.questionText,
          topic: questionRow.topic,
        })
      : null;
    const depthAnalysis = !isBehavioral
      ? evaluateTechnicalDepth({
          answer: answerText,
          topic: questionRow.topic,
          expectedConcepts: questionRow.expectedConcepts,
          projectConnections,
        })
      : null;

    persisted = await retryWrite(() =>
      serializedInterview(userId, async (tx) => {
        const latestRow = await tx.interviewEvaluation.findFirst({
          where: { userId, questionId: questionRow.id, interviewTurnId: null },
          orderBy: [{ attemptNumber: 'desc' }],
        });
        const nextAttempt = (latestRow?.attemptNumber ?? 0) + 1;

        const now = new Date();
        await tx.interviewQuestion.update({
          where: { id: questionRow.id, userId },
          data: { practicedAt: now, practiceCount: { increment: 1 } },
        });

        const created = await tx.interviewEvaluation.create({
          data: {
            userId,
            interviewSessionId: null,
            interviewTurnId: null,
            questionId: questionRow.id,
            attemptNumber: nextAttempt,
            questionText: questionRow.questionText,
            answerSnapshot: answerText,
            rubricType: finalEval.rubricType,
            evaluationMode: finalEval.evaluationMode,
            score: finalEval.score,
            dimensionScores: finalEval.dimensionScores as unknown as Prisma.InputJsonValue,
            strengths: finalEval.strengths,
            missingConcepts: finalEval.missingConcepts,
            incorrectClaims: finalEval.incorrectClaims,
            suggestedImprovements: finalEval.suggestedImprovements,
            deductionReasons: finalEval.deductionReasons,
            improvedAnswer: finalEval.improvedAnswer,
            followUpQuestions: finalEval.followUpQuestions,
            recommendedResources: finalEval.recommendedResources as unknown as Prisma.InputJsonValue,
            starAnalysis: starAnalysis
              ? (starAnalysis as unknown as Prisma.InputJsonValue)
              : undefined,
            depthAnalysis: depthAnalysis
              ? (depthAnalysis as unknown as Prisma.InputJsonValue)
              : undefined,
            isUncertain: finalEval.isUncertain,
            uncertaintyNote: finalEval.uncertaintyNote,
            aiVendor: finalEval.aiVendor ?? null,
            aiModel: finalEval.aiModel ?? null,
            creditCharged: chargedCredits,
            idempotencyKey: input.idempotencyKey ?? null,
          },
        });

        await recordEvaluationIntoReviewQueue(tx, userId, {
          questionId: questionRow.id,
          promptText: questionRow.questionText,
          topic: questionRow.topic,
          expectedConcepts: questionRow.expectedConcepts,
          score: finalEval.score,
          now,
        });

        return { created, previousRow: latestRow, chargedCredits };
      }),
    );

    if (usedAi) {
      await reservation.settle({
        vendor: finalEval.aiVendor ?? 'ai',
        model: finalEval.aiModel ?? 'unknown',
      });
    }
  } finally {
    await reservation.release();
  }

  await refreshDailyReadinessSnapshot(userId).catch(() => {});

  return {
    evaluation: mapEvaluationRow(persisted.created, persisted.previousRow?.score ?? null),
    previousEvaluation: persisted.previousRow
      ? mapEvaluationRow(persisted.previousRow, null)
      : null,
    session: null,
    idempotentReplay: false,
    aiAssisted: persisted.created.evaluationMode === 'AI_ASSISTED',
    creditCharged: persisted.chargedCredits,
    fallbackReason: reservation.fallbackReason ?? hybrid.fallbackReason,
    ...((reservation.privacyReason ?? hybrid.privacyReason)
      ? { privacyReason: reservation.privacyReason ?? hybrid.privacyReason }
      : {}),
  };
}
