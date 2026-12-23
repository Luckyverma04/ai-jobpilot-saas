import { effective, reserveInterviewAi } from './controls.js';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  ExplainProjectScriptSetSchema,
  ProjectDeepDiveSectionSchema,
  ProjectDefenseQuestionSchema,
  ResumeIntelligenceDtoSchema,
  type GenerateProjectDeepDiveRequestDto,
  type GenerateProjectDeepDiveResponseDto,
  type InterviewProjectGuideDto,
  type ProjectDeepDiveListResponseDto,
  type ProjectExtractionDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { AI_CREDIT_COSTS } from '../billing/ledger.js';
import { serializedInterview } from './interview.repository.js';
import {
  buildProjectDeepDiveInputHash,
  generateProjectDeepDive,
  projectSourceFromExtracted,
  projectSourceFromManual,
  type ProjectSourceInput,
} from './project-deep-dive.js';

const StoredGuidePayloadSchema = z.strictObject({
  technicalStack: z.array(z.string()),
  sections: z.array(ProjectDeepDiveSectionSchema),
  explainScripts: z.array(ExplainProjectScriptSetSchema),
  defenseQuestions: z.array(ProjectDefenseQuestionSchema),
  frequentlyAskedQuestions: z.array(
    z.strictObject({
      question: z.string(),
      suggestedStructure: z.string(),
    }),
  ),
  futureImprovementsNote: z.string(),
});

function mapProjectGuide(
  row: {
    id: string;
    userId: string;
    interviewProfileId: string | null;
    projectKey: string;
    projectTitle: string;
    isManual: boolean;
    repositoryUrl: string | null;
    projectRepositoryId?: string | null;
    deepDivePayload: unknown;
    generationMode: 'DETERMINISTIC' | 'AI_BATCHED' | 'MANUAL';
    createdAt: Date;
    updatedAt: Date;
  },
  actorId: string,
): InterviewProjectGuideDto {
  assertOwnership(actorId, row);
  const payload = StoredGuidePayloadSchema.parse(row.deepDivePayload);
  return {
    id: row.id,
    interviewProfileId: row.interviewProfileId,
    projectKey: row.projectKey,
    projectTitle: row.projectTitle,
    isManual: row.isManual,
    repositoryUrl: row.repositoryUrl,
    projectRepositoryId: row.projectRepositoryId ?? null,
    technicalStack: payload.technicalStack,
    generationMode: row.generationMode,
    sections: payload.sections,
    explainScripts: payload.explainScripts,
    defenseQuestions: payload.defenseQuestions,
    frequentlyAskedQuestions: payload.frequentlyAskedQuestions,
    futureImprovementsNote: payload.futureImprovementsNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function extractProjectsFromProfileRow(structuredProfile: unknown): ProjectExtractionDto[] {
  if (!structuredProfile || typeof structuredProfile !== 'object') return [];
  const raw = (structuredProfile as { intelligence?: unknown }).intelligence;
  const parsed = ResumeIntelligenceDtoSchema.safeParse(raw);
  return parsed.success ? parsed.data.projects : [];
}

export async function listProjectDeepDives(
  userId: string,
): Promise<ProjectDeepDiveListResponseDto> {
  const [profiles, guideRows] = await Promise.all([
    db().interviewProfile.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }],
      include: { resume: { select: { title: true } } },
    }),
    db().interviewProjectGuide.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }],
      take: 50,
    }),
  ]);

  const seenProjectIds = new Set<string>();
  const extractedProjects: ProjectDeepDiveListResponseDto['extractedProjects'] = [];
  for (const prof of profiles) {
    assertOwnership(userId, prof);
    for (const project of extractProjectsFromProfileRow(prof.structuredProfile)) {
      const dedupeKey = `${prof.id}:${project.id}`;
      if (seenProjectIds.has(dedupeKey)) continue;
      seenProjectIds.add(dedupeKey);
      extractedProjects.push({
        profileId: prof.id,
        resumeTitle: prof.resume?.title ?? null,
        project,
      });
    }
  }

  return {
    extractedProjects,
    guides: guideRows.map((g) => mapProjectGuide(g, userId)),
  };
}

export async function createOrUpdateProjectDeepDive(
  userId: string,
  input: GenerateProjectDeepDiveRequestDto,
  idempotencyKey?: string,
): Promise<GenerateProjectDeepDiveResponseDto> {
  let source: ProjectSourceInput;

  if (input.extractedProjectId) {
    const profileRow = input.interviewProfileId
      ? await db().interviewProfile.findFirst({
          where: { id: input.interviewProfileId, userId },
        })
      : await db().interviewProfile.findFirst({
          where: { userId, lastAnalyzedAt: { not: null } },
          orderBy: [{ updatedAt: 'desc' }],
        });
    assertOwnership(userId, profileRow);
    const projects = extractProjectsFromProfileRow(profileRow.structuredProfile);
    const match = projects.find((p) => p.id === input.extractedProjectId);
    if (!match) {
      throw new AppError(
        404,
        'PROJECT_NOT_FOUND',
        'Selected extracted project was not found on this interview profile.',
      );
    }
    source = projectSourceFromExtracted(profileRow.id, match);
  } else if (input.manualProject) {
    if (input.interviewProfileId) {
      const ownedProf = await db().interviewProfile.findFirst({
        where: { id: input.interviewProfileId, userId },
        select: { id: true, userId: true },
      });
      assertOwnership(userId, ownedProf);
    }
    source = projectSourceFromManual(input.manualProject, input.interviewProfileId ?? null);
  } else {
    throw new AppError(
      400,
      'INVALID_PROJECT_INPUT',
      'Provide a resume project or manual project details.',
    );
  }

  const creditRow = input.useAi
    ? await db().usageCredit.findUnique({ where: { userId }, select: { aiCreditsRemaining: true } })
    : null;
  const cacheAttemptAi = Boolean(
    input.useAi &&
      effective().ENABLE_INTERVIEW_AI &&
      creditRow &&
      creditRow.aiCreditsRemaining >= AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE,
  );

  const inputHash = buildProjectDeepDiveInputHash(userId, source, cacheAttemptAi);
  if (!input.forceRegenerate) {
    const existing = await db().interviewProjectGuide.findFirst({
      where: { userId, projectKey: source.projectKey },
    });
    if (existing && existing.inputHash === inputHash) {
      return {
        guide: mapProjectGuide(existing, userId),
        cached: true,
        aiPersonalized: existing.generationMode === 'AI_BATCHED',
        creditCharged: 0,
        fallbackReason: null,
      };
    }
  }

  if (input.useAi && idempotencyKey) {
    const existingLedger = await db().aiOperationLedger.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: 'pdd:' + idempotencyKey } },
    });
    if (existingLedger && existingLedger.status !== 'RELEASED') {
      throw new AppError(409, 'KEY_REUSED', 'This generation key was already billed.');
    }
  }

  const opKey = idempotencyKey
    ? `pdd:${idempotencyKey}`
    : `pdd:${buildProjectDeepDiveInputHash(userId, source, input.useAi)}:${randomUUID()}`;
  const reservation = await reserveInterviewAi({
    userId,
    useAi: input.useAi,
    quotaKind: 'batch',
    cost: AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE,
    idempotencyKey: opKey,
    operation: 'INTERVIEW_PROJECT_DEEP_DIVE',
    dataClass: 'PERSONAL',
    description: 'Interview Project Deep Dive enrichment',
    disabledMessage: 'Interview AI personalization is disabled; generated deterministic guide.',
    insufficientMessage: 'Insufficient AI credits; generated deterministic project deep dive.',
    dailyLimitReachedMessage: (dailyBatchLimit) =>
      `Daily AI batch limit reached (${dailyBatchLimit}/day); generated deterministic guide.`,
  });

  try {
    const generated = await generateProjectDeepDive({
      source,
      allowAi: reservation.allowed,
      userId,
      pool: reservation.quotaPool,
    });
    const usedAi = generated.aiPersonalized && reservation.allowed;
    if (!usedAi) await reservation.release();
    const effectiveFallback = reservation.fallbackReason ?? generated.fallbackReason;
    const privacyReason = reservation.privacyReason ?? generated.privacyReason;
    const creditCharged = usedAi ? AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE : 0;
    const finalMode: 'DETERMINISTIC' | 'AI_BATCHED' = usedAi ? 'AI_BATCHED' : 'DETERMINISTIC';
    const effectiveHash = buildProjectDeepDiveInputHash(userId, source, usedAi);

    const payloadJson: Prisma.InputJsonObject = {
      technicalStack: source.technicalStack,
      sections: generated.sections as unknown as Prisma.InputJsonValue,
      explainScripts: generated.explainScripts as unknown as Prisma.InputJsonValue,
      defenseQuestions: generated.defenseQuestions as unknown as Prisma.InputJsonValue,
      frequentlyAskedQuestions:
        generated.frequentlyAskedQuestions as unknown as Prisma.InputJsonValue,
      futureImprovementsNote: generated.futureImprovementsNote,
    };

    const sourceSnapshotJson: Prisma.InputJsonObject = {
      title: source.title,
      purpose: source.purpose,
      technicalStack: source.technicalStack,
      candidateContribution: source.candidateContribution,
      repositoryUrl: source.repositoryUrl,
    };

    const result = await serializedInterview(userId, async (tx) => {
      const saved = await tx.interviewProjectGuide.upsert({
        where: { userId_projectKey: { userId, projectKey: source.projectKey } },
        create: {
          userId,
          interviewProfileId: source.interviewProfileId,
          projectKey: source.projectKey,
          projectTitle: source.title.slice(0, 180),
          isManual: source.isManual,
          repositoryUrl: source.repositoryUrl,
          sourceSnapshot: sourceSnapshotJson,
          deepDivePayload: payloadJson,
          generationMode: finalMode,
          inputHash: effectiveHash,
        },
        update: {
          interviewProfileId: source.interviewProfileId,
          projectTitle: source.title.slice(0, 180),
          isManual: source.isManual,
          repositoryUrl: source.repositoryUrl,
          sourceSnapshot: sourceSnapshotJson,
          deepDivePayload: payloadJson,
          generationMode: finalMode,
          inputHash: effectiveHash,
        },
      });

      assertOwnership(userId, saved);
      return {
        guide: mapProjectGuide(saved, userId),
        cached: false,
        aiPersonalized: finalMode === 'AI_BATCHED',
        creditCharged,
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

    return result;
  } finally {
    await reservation.release();
  }
}

export async function deleteProjectDeepDive(
  userId: string,
  guideId: string,
): Promise<{ deletedId: string }> {
  return serializedInterview(userId, async (tx) => {
    const existing = await tx.interviewProjectGuide.findFirst({
      where: { id: guideId, userId },
    });
    assertOwnership(userId, existing);
    await tx.interviewProjectGuide.delete({
      where: { id: guideId, userId },
    });
    return { deletedId: guideId };
  });
}
