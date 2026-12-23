import { effective, usage, exhausted } from './controls.js';
import {
  InterviewDifficultyStepSchema,
  InterviewPersonaSchema,
  type CreateInterviewSessionDto,
  type CreateInterviewSessionResponseDto,
  type InterviewDifficultyStepDto,
  type InterviewSessionDetailDto,
  type SubmitInterviewAnswerDto,
  type SubmitInterviewAnswerResponseDto,
} from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { catalog } from '../jobs/jobs.service.js';
import {
  buildSessionSummary,
  evaluateTurnForInterviewFlow,
  nextAdaptiveDifficulty,
  questionSetConfigForSessionType,
} from './interview-engine.js';
import {
  generateQuestionSet,
  getSessionDetail,
  listResumeOptions,
  serializedInterview,
} from './interview.repository.js';

export async function createMockSession(
  userId: string,
  input: CreateInterviewSessionDto,
  idempotencyKey?: string,
): Promise<CreateInterviewSessionResponseDto> {
  const cappedQuestions = Math.min(input.questionCount, effective().INTERVIEW_MAX_QUESTIONS);
  const cappedMinutes = Math.min(input.durationMinutes, effective().INTERVIEW_MAX_SESSION_MINUTES);

  // Verify ownership of optional linked profile, resume, and job
  let effectiveProfileId = input.interviewProfileId;
  let effectiveResumeId = input.resumeId;

  if (effectiveProfileId) {
    const prof = await db().interviewProfile.findFirst({
      where: { id: effectiveProfileId, userId },
    });
    assertOwnership(userId, prof);
    if (!effectiveResumeId && prof.resumeId) effectiveResumeId = prof.resumeId;
  }

  if (effectiveResumeId) {
    const resRow = await db().resume.findFirst({
      where: { id: effectiveResumeId, userId, deletedAt: null },
      select: { id: true, userId: true },
    });
    assertOwnership(userId, resRow);
  } else {
    const resumes = await listResumeOptions(userId);
    effectiveResumeId = (resumes.find((r) => r.isDefault) ?? resumes[0])?.id;
  }

  const jobRow = input.jobId
    ? await db().job.findFirst({
        where: { id: input.jobId, ...catalog(userId), isExpired: false },
        select: { id: true, title: true },
      })
    : null;
  if (input.jobId && !jobRow) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Selected job listing is unavailable.');
  }

  const targetRole = input.targetRole?.trim() || jobRow?.title || 'Software Engineer';
  const cfg = questionSetConfigForSessionType(input.interviewType);

  const { limits, used, day, weekKey } = await usage(userId);
  if (input.useAi && used.weeklyAiMocks >= limits.weeklyAiMocks) throw exhausted('Weekly AI mock');
  if (used.mocks >= limits.mocks && (!input.useAi || !effective().ENABLE_INTERVIEW_AI))
    throw exhausted('Daily mock');
  const generated = await generateQuestionSet(
    userId,
    {
      ...(effectiveProfileId ? { interviewProfileId: effectiveProfileId } : {}),
      ...(effectiveResumeId ? { resumeId: effectiveResumeId } : {}),
      ...(jobRow ? { jobId: jobRow.id } : {}),
      title: `Mock · ${targetRole}`,
      category: cfg.category,
      questionGroups: cfg.questionGroups,
      difficulty: input.difficulty,
      count: cappedQuestions,
      useAi: input.useAi,
      forceRegenerate: false,
    },
    idempotencyKey,
    targetRole,
  );

  if (!generated.aiPersonalized && used.mocks >= limits.mocks) throw exhausted('Daily mock');
  const firstQuestion = generated.questions[0];
  if (!firstQuestion) {
    throw new AppError(
      500,
      'QUESTION_SET_EMPTY',
      'Could not prepare initial mock interview question.',
    );
  }

  const sessionId = await serializedInterview(userId, async (tx) => {
    const now = new Date();
    await tx.interviewOperation.update({
      where: { userId },
      data: generated.aiPersonalized
        ? { week: weekKey, weeklyMocks: used.weeklyAiMocks + 1 }
        : { day, dailyMocks: used.mocks + 1 },
    });
    const created = await tx.interviewSession.create({
      data: {
        userId,
        questionSetId: generated.questionSet.id,
        interviewProfileId: effectiveProfileId ?? null,
        resumeId: effectiveResumeId ?? null,
        jobId: jobRow?.id ?? null,
        status: 'IN_PROGRESS',
        interviewType: input.interviewType,
        language: input.language,
        difficulty: input.difficulty,
        persona: input.persona ?? 'neutral',
        targetRole: targetRole.slice(0, 120),
        companyName: input.companyName?.trim() ? input.companyName.trim().slice(0, 160) : null,
        targetQuestionCount: Math.min(cappedQuestions, generated.questions.length),
        durationMinutes: cappedMinutes,
        currentQuestionPosition: 1,
        sessionVersion: 1,
        startedAt: now,
        turns: {
          create: {
            questionId: firstQuestion.id,
            turnNumber: 1,
            turnKind: 'PRIMARY',
            difficulty: input.difficulty,
            promptText: firstQuestion.questionText,
            topic: firstQuestion.topic.slice(0, 120),
            expectedConcepts: firstQuestion.expectedConcepts,
          },
        },
      },
    });
    assertOwnership(userId, created);
    return created.id;
  });

  const detail = await getSessionDetail(userId, sessionId);
  return {
    session: detail,
    aiPersonalized: generated.aiPersonalized,
    creditCharged: generated.creditCharged,
    fallbackReason: generated.fallbackReason,
    ...(generated.privacyReason ? { privacyReason: generated.privacyReason } : {}),
  };
}

export async function submitMockTurnAnswer(
  userId: string,
  sessionId: string,
  input: SubmitInterviewAnswerDto,
): Promise<SubmitInterviewAnswerResponseDto> {
  if (input.answer && input.answer.length > effective().INTERVIEW_MAX_ANSWER_LENGTH) {
    throw new AppError(
      400,
      'ANSWER_TOO_LONG',
      `Answer exceeds maximum allowed ${effective().INTERVIEW_MAX_ANSWER_LENGTH} characters.`,
    );
  }

  const outcome = await serializedInterview(userId, async (tx) => {
    const sessionRow = await tx.interviewSession.findFirst({
      where: { id: sessionId, userId },
      include: {
        turns: {
          where: { userId },
          orderBy: [{ turnNumber: 'asc' }],
        },
      },
    });
    assertOwnership(userId, sessionRow);

    if (input.idempotencyKey) {
      const replayTurn = sessionRow.turns.find(
        (t) => t.submissionIdempotencyKey === input.idempotencyKey,
      );
      if (replayTurn) {
        if (
          replayTurn.id !== input.turnId ||
          replayTurn.isSkipped !== input.skip ||
          (!input.skip && replayTurn.candidateAnswer !== input.answer?.trim())
        )
          throw new AppError(409, 'KEY_REUSED', 'This answer key was already used.');
        return {
          submittedTurnId: replayTurn.id,
          followUpTriggered: false,
          idempotentReplay: true,
          completed: sessionRow.status === 'COMPLETED',
        };
      }
    }

    if (
      input.expectedSessionVersion != null &&
      sessionRow.sessionVersion !== input.expectedSessionVersion
    ) {
      throw new AppError(
        409,
        'SESSION_VERSION_CONFLICT',
        'Interview session changed in another tab; refreshed state is required.',
      );
    }

    if (sessionRow.status !== 'IN_PROGRESS') {
      throw new AppError(
        409,
        'SESSION_NOT_IN_PROGRESS',
        `Cannot submit answers while session status is ${sessionRow.status}.`,
      );
    }

    const activeTurn = sessionRow.turns.find((t) => t.id === input.turnId);
    if (!activeTurn) {
      throw new AppError(404, 'TURN_NOT_FOUND', 'Interview turn was not found on this session.');
    }
    if (activeTurn.submittedAt != null) {
      throw new AppError(
        409,
        'TURN_ALREADY_SUBMITTED',
        'This interview question was already submitted.',
      );
    }

    const setQuestions = sessionRow.questionSetId
      ? await tx.interviewQuestion.findMany({
          where: { questionSetId: sessionRow.questionSetId, userId },
          orderBy: [{ questionOrder: 'asc' }],
        })
      : [];

    const sourceQuestion = activeTurn.questionId
      ? setQuestions.find((q) => q.id === activeTurn.questionId)
      : undefined;

    const followUpCount = activeTurn.questionId
      ? sessionRow.turns.filter(
          (t) => t.questionId === activeTurn.questionId && t.turnKind === 'FOLLOW_UP',
        ).length
      : activeTurn.turnKind === 'FOLLOW_UP'
        ? 1
        : 0;
    const persona = InterviewPersonaSchema.catch('neutral').parse(sessionRow.persona);
    const currentTurnDifficulty = activeTurn.difficulty ?? sessionRow.difficulty;

    const assessment = evaluateTurnForInterviewFlow({
      turnKind: activeTurn.turnKind === 'FOLLOW_UP' ? 'FOLLOW_UP' : 'PRIMARY',
      topic: activeTurn.topic ?? sourceQuestion?.topic ?? null,
      expectedConcepts: activeTurn.expectedConcepts.length
        ? activeTurn.expectedConcepts
        : (sourceQuestion?.expectedConcepts ?? []),
      storedFollowUps: sourceQuestion?.followUpQuestions ?? [],
      answer: input.skip ? null : (input.answer?.trim() ?? null),
      isSkipped: input.skip,
      language: sessionRow.language,
      difficulty: currentTurnDifficulty,
      followUpCount,
      persona,
    });

    const existingPath: InterviewDifficultyStepDto[] = Array.isArray(sessionRow.difficultyPath)
      ? sessionRow.difficultyPath
          .map((item) => InterviewDifficultyStepSchema.safeParse(item).data)
          .filter((item): item is InterviewDifficultyStepDto => Boolean(item))
      : [];
    const adaptation = nextAdaptiveDifficulty(currentTurnDifficulty, assessment.estimatedScore);
    const nextDifficulty = adaptation.nextDifficulty;
    const nextDifficultyPath: InterviewDifficultyStepDto[] = [
      ...existingPath,
      {
        turnNumber: activeTurn.turnNumber,
        from: currentTurnDifficulty,
        to: nextDifficulty,
        score: assessment.estimatedScore,
        reason: adaptation.reason.slice(0, 200),
      },
    ];

    const now = new Date();
    const cleanedAnswer = input.skip ? null : (input.answer?.trim() ?? null);

    await tx.interviewTurn.update({
      where: { id: activeTurn.id, userId },
      data: {
        difficulty: currentTurnDifficulty,
        candidateAnswer: cleanedAnswer,
        isSkipped: input.skip,
        feedbackSummary: assessment.feedbackSummary,
        submissionIdempotencyKey: input.idempotencyKey ?? null,
        submittedAt: now,
      },
    });

    if (!input.skip && activeTurn.questionId) {
      await tx.interviewQuestion.updateMany({
        where: { id: activeTurn.questionId, userId },
        data: { practicedAt: now, practiceCount: { increment: 1 } },
      });
    }

    const maxHistoryTurns = sessionRow.targetQuestionCount * 3;
    const nextTurnNumber = (sessionRow.turns[sessionRow.turns.length - 1]?.turnNumber ?? 0) + 1;

    if (
      assessment.needsFollowUp &&
      assessment.followUpPrompt &&
      sessionRow.turns.length < maxHistoryTurns
    ) {
      await tx.interviewTurn.create({
        data: {
          userId,
          interviewSessionId: sessionRow.id,
          questionId: activeTurn.questionId,
          turnNumber: nextTurnNumber,
          turnKind: 'FOLLOW_UP',
          difficulty: currentTurnDifficulty,
          promptText: assessment.followUpPrompt,
          topic: (assessment.followUpTopic ?? activeTurn.topic ?? 'Follow-up').slice(0, 120),
          expectedConcepts: assessment.followUpConcepts,
        },
      });
      await tx.interviewSession.update({
        where: { id: sessionRow.id, userId },
        data: {
          difficultyPath: nextDifficultyPath as unknown as Prisma.InputJsonValue,
          sessionVersion: { increment: 1 },
        },
      });
      return {
        submittedTurnId: activeTurn.id,
        followUpTriggered: true,
        idempotentReplay: false,
        completed: false,
      };
    }

    const askedQuestionIds = new Set(
      sessionRow.turns.map((t) => t.questionId).filter((id): id is string => Boolean(id)),
    );
    const coveredTopics = new Set(
      sessionRow.turns.filter((t) => t.topic).map((t) => t.topic!.toLowerCase()),
    );
    const primaryCount = sessionRow.turns.filter((t) => t.turnKind === 'PRIMARY').length;

    let nextPrimary =
      primaryCount < sessionRow.targetQuestionCount
        ? (setQuestions.find(
            (q) =>
              !askedQuestionIds.has(q.id) &&
              q.difficulty === nextDifficulty &&
              !coveredTopics.has(q.topic.toLowerCase()),
          ) ??
          setQuestions.find(
            (q) => !askedQuestionIds.has(q.id) && !coveredTopics.has(q.topic.toLowerCase()),
          ) ??
          setQuestions.find((q) => !askedQuestionIds.has(q.id)))
        : undefined;

    if (nextPrimary && sessionRow.turns.length < maxHistoryTurns) {
      await tx.interviewTurn.create({
        data: {
          userId,
          interviewSessionId: sessionRow.id,
          questionId: nextPrimary.id,
          turnNumber: nextTurnNumber,
          turnKind: 'PRIMARY',
          difficulty: nextDifficulty,
          promptText: nextPrimary.questionText,
          topic: nextPrimary.topic.slice(0, 120),
          expectedConcepts: nextPrimary.expectedConcepts,
        },
      });
      await tx.interviewSession.update({
        where: { id: sessionRow.id, userId },
        data: {
          difficultyPath: nextDifficultyPath as unknown as Prisma.InputJsonValue,
          currentQuestionPosition: { increment: 1 },
          sessionVersion: { increment: 1 },
        },
      });
      return {
        submittedTurnId: activeTurn.id,
        followUpTriggered: false,
        idempotentReplay: false,
        completed: false,
      };
    }

    const updatedTurns = [
      ...sessionRow.turns.filter((t) => t.id !== activeTurn.id),
      {
        turnKind: activeTurn.turnKind,
        topic: activeTurn.topic,
        candidateAnswer: cleanedAnswer,
        isSkipped: input.skip,
      },
    ];
    const priorEvalRows = await tx.interviewEvaluation.findMany({
      where: { userId, interviewSessionId: sessionRow.id },
      select: { missingConcepts: true },
    });
    const missedConcepts = [
      ...new Set([
        ...assessment.missingConcepts,
        ...priorEvalRows.flatMap((e) => e.missingConcepts),
        ...sessionRow.turns.filter((t) => t.isSkipped).flatMap((t) => t.expectedConcepts),
      ]),
    ].slice(0, 12);
    const summaryFeedback = buildSessionSummary({
      targetRole: sessionRow.targetRole,
      companyName: sessionRow.companyName,
      status: 'COMPLETED',
      turns: updatedTurns,
      difficultyPath: nextDifficultyPath,
      missedConcepts,
    });

    await tx.interviewSession.update({
      where: { id: sessionRow.id, userId },
      data: {
        status: 'COMPLETED',
        completedAt: now,
        summaryFeedback,
        difficultyPath: nextDifficultyPath as unknown as Prisma.InputJsonValue,
        sessionVersion: { increment: 1 },
      },
    });

    return {
      submittedTurnId: activeTurn.id,
      followUpTriggered: false,
      idempotentReplay: false,
      completed: true,
    };
  });

  const detail = await getSessionDetail(userId, sessionId);
  const submittedTurn =
    detail.turns.find((t) => t.id === outcome.submittedTurnId) ?? detail.turns[0]!;
  return {
    session: detail,
    submittedTurn,
    followUpTriggered: outcome.followUpTriggered,
    idempotentReplay: outcome.idempotentReplay,
    completed: outcome.completed,
  };
}

export async function pauseMockSession(
  userId: string,
  sessionId: string,
): Promise<InterviewSessionDetailDto> {
  await serializedInterview(userId, async (tx) => {
    const row = await tx.interviewSession.findFirst({ where: { id: sessionId, userId } });
    assertOwnership(userId, row);
    if (
      (
        await tx.interviewLearningPlan.findUnique({
          where: { userId },
          select: { reminders: true },
        })
      )?.reminders &&
      row.status === 'IN_PROGRESS'
    ) {
      await tx.notification.create({
        data: {
          userId,
          title: 'Resume interview practice',
          body: 'Your paused mock is saved in practice history.',
        },
      });
    }
    if (row.status !== 'IN_PROGRESS') {
      throw new AppError(409, 'SESSION_NOT_IN_PROGRESS', 'Only an active session can be paused.');
    }
    await tx.interviewSession.update({
      where: { id: sessionId, userId },
      data: { status: 'PAUSED', sessionVersion: { increment: 1 } },
    });
  });
  return getSessionDetail(userId, sessionId);
}

export async function resumeMockSession(
  userId: string,
  sessionId: string,
): Promise<InterviewSessionDetailDto> {
  await serializedInterview(userId, async (tx) => {
    const row = await tx.interviewSession.findFirst({ where: { id: sessionId, userId } });
    assertOwnership(userId, row);
    if (row.status !== 'PAUSED') {
      throw new AppError(409, 'SESSION_NOT_PAUSED', 'Only a paused session can be resumed.');
    }
    await tx.interviewSession.update({
      where: { id: sessionId, userId },
      data: { status: 'IN_PROGRESS', sessionVersion: { increment: 1 } },
    });
  });
  return getSessionDetail(userId, sessionId);
}

export async function endMockSession(
  userId: string,
  sessionId: string,
): Promise<InterviewSessionDetailDto> {
  await serializedInterview(userId, async (tx) => {
    const row = await tx.interviewSession.findFirst({
      where: { id: sessionId, userId },
      include: { turns: { where: { userId } } },
    });
    assertOwnership(userId, row);
    if (row.status === 'COMPLETED' || row.status === 'ABANDONED') {
      return;
    }
    const hasAnswered = row.turns.some((t) => !t.isSkipped && Boolean(t.candidateAnswer?.trim()));
    const nextStatus = hasAnswered ? 'COMPLETED' : 'ABANDONED';
    const summaryFeedback = buildSessionSummary({
      targetRole: row.targetRole,
      companyName: row.companyName,
      status: nextStatus,
      turns: row.turns,
    });
    await tx.interviewSession.update({
      where: { id: sessionId, userId },
      data: {
        status: nextStatus,
        completedAt: new Date(),
        summaryFeedback,
        sessionVersion: { increment: 1 },
      },
    });
  });
  return getSessionDetail(userId, sessionId);
}

export async function deleteMockSession(
  userId: string,
  sessionId: string,
): Promise<{ deletedId: string }> {
  await serializedInterview(userId, async (tx) => {
    const row = await tx.interviewSession.findFirst({ where: { id: sessionId, userId } });
    assertOwnership(userId, row);
    await tx.interviewEvaluation.deleteMany({
      where: { userId, interviewSessionId: sessionId },
    });
    await tx.interviewSession.delete({ where: { id: sessionId, userId } });
  });
  return { deletedId: sessionId };
}
