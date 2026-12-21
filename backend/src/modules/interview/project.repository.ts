import { effective, allowance, reserve, exhausted } from './controls.js';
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
import { AI_CREDIT_COSTS, debit } from '../billing/ledger.js';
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

  const { pool, limits } = await allowance(userId);
  const dailyBatchLimit = limits.batches;
  const dateKey = new Date().toISOString().slice(0, 10);
  const batchVendorKey = `job_api:interview_ai_batch:${userId}`;
  const todayBatchUsage = await db().aiProviderUsage.findUnique({
    where: {
      vendor_dateKey_pool: { vendor: batchVendorKey, dateKey, pool: 'JOB_API' },
    },
    select: { reservedCount: true },
  });
  const creditRow = await db().usageCredit.findUnique({ where: { userId } });

  let fallbackPrecheck: string | null = null;
  let canAttemptAi = false;
  if (input.useAi) {
    if (!effective().ENABLE_INTERVIEW_AI) {
      fallbackPrecheck = 'Interview AI personalization is disabled; generated deterministic guide.';
    } else if ((todayBatchUsage?.reservedCount ?? 0) >= dailyBatchLimit) {
      fallbackPrecheck = `Daily AI batch limit reached (${dailyBatchLimit}/day); generated deterministic guide.`;
    } else if (
      !creditRow ||
      creditRow.aiCreditsRemaining < AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE
    ) {
      fallbackPrecheck = 'Insufficient AI credits; generated deterministic project deep dive.';
    } else {
      canAttemptAi = true;
    }
  }

  const inputHash = buildProjectDeepDiveInputHash(userId, source, canAttemptAi);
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

  if (
    canAttemptAi &&
    idempotencyKey &&
    (await db().aiOperationLedger.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: 'pdd:' + idempotencyKey } },
    }))
  )
    throw new AppError(409, 'KEY_REUSED', 'This generation key was already billed.');
  const release = canAttemptAi ? await reserve(userId, 'batch', dailyBatchLimit) : null;
  if (canAttemptAi && !release)
    fallbackPrecheck = 'AI budget reached. Using deterministic practice.';
  canAttemptAi = !!release;
  const generated = await generateProjectDeepDive({
    source,
    allowAi: canAttemptAi,
    userId,
    pool,
  });
  if (!generated.aiPersonalized) await release?.();
  const effectiveFallback = fallbackPrecheck ?? generated.fallbackReason;

  const batchAllowed = !!release;

  return serializedInterview(userId, async (tx) => {
    let creditCharged = 0;
    const finalMode = generated.generationMode;

    if (generated.aiPersonalized) {
      const opKey = idempotencyKey ? `pdd:${idempotencyKey}` : `pdd:${inputHash}:${randomUUID()}`;
      const debited = batchAllowed
        ? await debit(
            tx,
            userId,
            AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE,
            'Interview Project Deep Dive enrichment',
            {
              idempotencyKey: opKey,
              operation: 'INTERVIEW_PROJECT_DEEP_DIVE',
              vendor: generated.vendor ?? 'ai',
              model: generated.model ?? 'unknown',
            },
          )
        : false;
      if (debited) {
        creditCharged = AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE;
      } else {
        throw exhausted('AI credit');
      }
    }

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
        inputHash,
      },
      update: {
        interviewProfileId: source.interviewProfileId,
        projectTitle: source.title.slice(0, 180),
        isManual: source.isManual,
        repositoryUrl: source.repositoryUrl,
        sourceSnapshot: sourceSnapshotJson,
        deepDivePayload: payloadJson,
        generationMode: finalMode,
        inputHash,
      },
    });

    assertOwnership(userId, saved);
    return {
      guide: mapProjectGuide(saved, userId),
      cached: false,
      aiPersonalized: finalMode === 'AI_BATCHED',
      creditCharged,
      fallbackReason: effectiveFallback,
    };
  });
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
