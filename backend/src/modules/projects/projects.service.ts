import { credential, checkConnection, githubStatus } from './githubApp.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, ProjectRepository } from '@prisma/client';
import {
  ProjectAiSummarySchema,
  ProjectAnalysisSchema,
  ProjectAnalysisVersion,
  type AskRepositoryResponseDto,
  type ProjectAnalysisDto,
  type ProjectAiSummaryResponseDto,
  type ProjectRepositoryDetailDto,
  type ProjectRepositoryItemDto,
  type ProjectRepositoryListDto,
  type RefreshRepositoryResponseDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { logger } from '../../config/logger.js';
import { structuredWithMeta, selectedAsync } from '../ai/provider.js';
import { safeErrorText } from '../ai/minimize.js';
import { db, lock } from '../auth/session.js';
import { getPoolForUser, getUserEntitlementsAndPool } from '../billing/entitlements.js';
import {
  AI_CREDIT_COSTS,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from '../billing/ledger.js';
import { effective } from '../interview/controls.js';
import type { SearchableChunkRow } from '../interview/retrieval.js';
import { analyzeRepository } from './analyze.js';
import { answerQuestion } from './ask.js';
import {
  mapFetchError,
  parseRepositoryUrl,
  resolveRepository,
  type RepoRef,
  type ResolvedRepo,
} from './github.js';
import { fetchSourceFiles, type SourceFile } from './ingest.js';
import {
  SUMMARY_SCHEMA,
  SUMMARY_SYSTEM_PROMPT,
  deterministicSections,
  summaryPrompt,
  validateSummary,
} from './summary.js';
import { buildQuestions, buildViews } from './views.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const CHUNK_CHARS = 1100;
const CHUNK_LINES = 40;
const CHUNK_LINE_CHARS = 400;
const INSERT_BATCH = 500;

const notFound = () =>
  new AppError(404, 'REPOSITORY_NOT_FOUND', 'Repository not found or not public');
const missing = () => new AppError(404, 'REPOSITORY_NOT_CONNECTED', 'Repository not found');

function item(
  row: Omit<ProjectRepository, 'analysis' | 'aiSummary'> & { aiSummary?: unknown },
  hasAi: boolean,
): ProjectRepositoryItemDto {
  return {
    id: row.id,
    visibility: row.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
    provider: row.provider === 'GITHUB_APP' ? 'GITHUB_APP' : 'GITHUB_PUBLIC',
    owner: row.owner,
    name: row.name,
    displayName: row.displayName,
    url: row.url,
    defaultBranch: row.defaultBranch,
    commitSha: row.commitSha,
    status: row.status === 'FAILED' ? 'FAILED' : 'READY',
    fileCount: row.fileCount,
    skippedCount: row.skippedCount,
    bytesStored: row.bytesStored,
    hasAiSummary: hasAi,
    analyzedAt: row.updatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

const cachedSummary = (row: ProjectRepository) => {
  const parsed = ProjectAiSummarySchema.safeParse(row.aiSummary);
  return parsed.success &&
    row.aiSummaryCommit === row.commitSha &&
    parsed.data.commitSha === row.commitSha
    ? parsed.data
    : null;
};

function detail(row: ProjectRepository): ProjectRepositoryDetailDto {
  const summary = cachedSummary(row);
  return {
    ...item(row, !!summary),
    analysis: ProjectAnalysisSchema.parse(row.analysis),
    aiSummary: summary,
  };
}

async function owned(userId: string, id: string): Promise<ProjectRepository> {
  const row = await db().projectRepository.findFirst({ where: { id, userId } });
  if (!row) throw missing();
  assertOwnership(userId, row);
  return row;
}

async function repositoryLimit(tx: Prisma.TransactionClient, userId: string): Promise<number> {
  const { pool } = await getUserEntitlementsAndPool(tx, userId);
  return pool === 'PREMIUM' ? env.PROJECT_REPOS_PAID : env.PROJECT_REPOS_FREE;
}

export async function listRepositories(userId: string): Promise<ProjectRepositoryListDto> {
  const [rows, limit] = await Promise.all([
    db().projectRepository.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      omit: { analysis: true },
    }),
    db().$transaction(async (tx) => repositoryLimit(tx, userId)),
  ]);
  return {
    github: await githubStatus(userId),
    repositories: rows.map((row) =>
      item(row, row.aiSummary != null && row.aiSummaryCommit === row.commitSha),
    ),
    limit,
  };
}

export async function getRepository(
  userId: string,
  id: string,
): Promise<ProjectRepositoryDetailDto> {
  return detail(await owned(userId, id));
}

export async function deleteRepository(userId: string, id: string): Promise<{ deleted: true }> {
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    const row = await tx.projectRepository.findFirst({ where: { id, userId } });
    if (!row) throw missing();
    if (row.knowledgeDocumentId)
      await tx.knowledgeDocument.deleteMany({ where: { id: row.knowledgeDocumentId, userId } });
    await tx.projectRepository.deleteMany({ where: { id, userId } });
  });
  return { deleted: true };
}

/** Takes one slot of the rolling daily analysis allowance, under the user lock. */
async function reserveAnalysis(userId: string): Promise<void> {
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    const since = new Date(Date.now() - DAY_MS);
    await tx.projectAnalysisRun.deleteMany({ where: { userId, createdAt: { lt: since } } });
    if (
      (await tx.projectAnalysisRun.count({ where: { userId, createdAt: { gte: since } } })) >=
      env.PROJECT_ANALYSES_PER_DAY
    )
      throw new AppError(
        429,
        'ANALYSIS_RATE_LIMITED',
        'Daily repository analysis limit reached. Try again tomorrow.',
      );
    await tx.projectAnalysisRun.create({ data: { userId } });
  });
}

interface Analysed {
  analysis: ProjectAnalysisDto;
  chunks: Array<{ chunkIndex: number; content: string; pageNumber: number; sectionTitle: string }>;
  bytesStored: number;
}

/** One chunk per run of up to 40 lines / ~1100 chars of a single file; pageNumber holds the 1-based start line. */
export function chunkSourceFiles(files: SourceFile[]): Analysed['chunks'] {
  const chunks: Analysed['chunks'] = [];
  for (const file of files) {
    const lines = file.content.split('\n');
    let start = 0;
    while (start < lines.length) {
      let end = start;
      let size = 0;
      while (
        end < lines.length &&
        end - start < CHUNK_LINES &&
        (size < CHUNK_CHARS || end === start)
      ) {
        size += Math.min(lines[end]!.length, CHUNK_LINE_CHARS) + 1;
        end++;
      }
      const content = lines
        .slice(start, end)
        .map((l) => l.slice(0, CHUNK_LINE_CHARS))
        .join('\n');
      if (content.trim())
        chunks.push({
          chunkIndex: chunks.length,
          content,
          pageNumber: start + 1,
          sectionTitle: file.path,
        });
      start = end;
    }
  }
  return chunks;
}

async function download(
  resolved: ResolvedRepo,
  signal: AbortSignal,
  token?: string,
): Promise<Analysed> {
  try {
    const ingest = await fetchSourceFiles(
      resolved.owner,
      resolved.name,
      resolved.sha,
      signal,
      token,
    );
    if (!ingest.files.length)
      throw new AppError(
        422,
        'NO_SOURCE_FILES',
        'No analysable source files were found in this repository.',
      );
    const result = analyzeRepository(ingest.files);
    signal.throwIfAborted();
    return {
      analysis: {
        facts: result.facts,
        views: buildViews(result),
        questions: buildQuestions(result),
        stats: {
          fileCount: ingest.files.length,
          skippedCount: ingest.skippedCount,
          bytesStored: ingest.bytesStored,
          skipped: ingest.skipped,
        },
      },
      chunks: chunkSourceFiles(ingest.files),
      bytesStored: ingest.bytesStored,
    };
  } catch (error) {
    return mapFetchError(error);
  }
}

async function writeDocument(
  tx: Prisma.TransactionClient,
  userId: string,
  resolved: ResolvedRepo,
  data: Analysed,
  privateSource = false,
): Promise<string> {
  const title = `${resolved.owner}/${resolved.name}@${resolved.sha.slice(0, 7)}`;
  const documentId = randomUUID();
  await tx.knowledgeDocument.create({
    data: {
      id: documentId,
      userId,
      visibility: 'PRIVATE',
      sourceType: 'CODE',
      title,
      topic: privateSource ? 'private-github' : 'project',
      sha256: createHash('sha256')
        .update(`github:${resolved.owner}/${resolved.name}@${resolved.sha}`.toLowerCase())
        .digest('hex'),
      chunkCount: data.chunks.length,
    },
  });
  for (let i = 0; i < data.chunks.length; i += INSERT_BATCH)
    await tx.knowledgeChunk.createMany({
      data: data.chunks
        .slice(i, i + INSERT_BATCH)
        .map((c) => ({ ...c, documentId, ownerId: userId, visibility: 'PRIVATE' as const })),
    });
  return documentId;
}

function snapshot(resolved: ResolvedRepo, data: Analysed) {
  return {
    displayName: `${resolved.owner}/${resolved.name}`,
    url: `https://github.com/${resolved.owner}/${resolved.name}`,
    defaultBranch: resolved.defaultBranch,
    commitSha: resolved.sha,
    status: 'READY',
    errorCode: null,
    fileCount: data.analysis.stats.fileCount,
    skippedCount: data.analysis.stats.skippedCount,
    bytesStored: data.bytesStored,
    analysis: data.analysis as unknown as Prisma.InputJsonValue,
    analysisVersion: ProjectAnalysisVersion,
  };
}

export async function connectRepository(
  userId: string,
  rawUrl: string,
  privateRepo = false,
): Promise<ProjectRepositoryDetailDto> {
  const ref = parseRepositoryUrl(rawUrl);
  const key = { owner: ref.ownerKey, name: ref.nameKey };
  // Cheap early checks; the authoritative ones repeat under the user lock when saving.
  if (await db().projectRepository.findFirst({ where: { userId, ...key }, select: { id: true } }))
    throw new AppError(409, 'REPOSITORY_EXISTS', 'This repository is already connected.');
  const early = await db().$transaction(async (tx) => ({
    count: await tx.projectRepository.count({ where: { userId } }),
    limit: await repositoryLimit(tx, userId),
  }));
  if (early.count >= early.limit) throw limitReached(early.limit);

  const access = privateRepo ? await credential(userId) : null;
  const signal = AbortSignal.timeout(
    access ? Math.min(env.GITHUB_ANALYSIS_BUDGET_MS, 18000) : env.GITHUB_ANALYSIS_BUDGET_MS,
  );
  let resolved: ResolvedRepo;
  try {
    resolved = await resolveRepository(ref, signal, access?.token);
  } catch (error) {
    return mapFetchError(error);
  }
  await reserveAnalysis(userId);
  const data = await download(resolved, signal, access?.token);

  const id = await db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      if (access) await checkConnection(tx, userId, access.generation);
      if (await tx.projectRepository.findFirst({ where: { userId, ...key }, select: { id: true } }))
        throw new AppError(409, 'REPOSITORY_EXISTS', 'This repository is already connected.');
      const limit = await repositoryLimit(tx, userId);
      if ((await tx.projectRepository.count({ where: { userId } })) >= limit)
        throw limitReached(limit);
      const knowledgeDocumentId = await writeDocument(tx, userId, resolved, data, !!access);
      const created = await tx.projectRepository.create({
        data: {
          userId,
          ...(access ? { provider: 'GITHUB_APP', visibility: 'PRIVATE' } : {}),
          ...key,
          ...snapshot(resolved, data),
          knowledgeDocumentId,
        },
        select: { id: true },
      });
      return created.id;
    },
    { timeout: access ? 22000 : 30000 },
  );
  if (!access)
    logger.info(
      {
        userId,
        repository: `${resolved.owner}/${resolved.name}`,
        files: data.analysis.stats.fileCount,
      },
      'repository analysed',
    );
  return getRepository(userId, id);
}

const limitReached = (limit: number) =>
  new AppError(
    409,
    'REPOSITORY_LIMIT',
    `Repository limit reached (${limit}). Delete one or upgrade your plan.`,
  );

export async function refreshRepository(
  userId: string,
  id: string,
): Promise<RefreshRepositoryResponseDto> {
  const row = await owned(userId, id);
  const ref: RepoRef = parseRepositoryUrl(row.url);
  const access = row.provider === 'GITHUB_APP' ? await credential(userId) : null;
  const signal = AbortSignal.timeout(
    access ? Math.min(env.GITHUB_ANALYSIS_BUDGET_MS, 18000) : env.GITHUB_ANALYSIS_BUDGET_MS,
  );
  let resolved: ResolvedRepo;
  try {
    resolved = await resolveRepository(ref, signal, access?.token);
  } catch (error) {
    return mapFetchError(error);
  }
  if (resolved.sha === row.commitSha) return { unchanged: true, repository: detail(row) };

  await reserveAnalysis(userId);
  const data = await download(resolved, signal, access?.token);
  await db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      if (access) await checkConnection(tx, userId, access.generation);
      const current = await tx.projectRepository.findFirst({ where: { id, userId } });
      if (!current) throw missing();
      if (current.knowledgeDocumentId)
        await tx.knowledgeDocument.deleteMany({
          where: { id: current.knowledgeDocumentId, userId },
        });
      const knowledgeDocumentId = await writeDocument(tx, userId, resolved, data, !!access);
      await tx.projectRepository.updateMany({
        where: { id, userId },
        data: { ...snapshot(resolved, data), knowledgeDocumentId },
      });
    },
    { timeout: access ? 22000 : 30000 },
  );
  return { unchanged: false, repository: await getRepository(userId, id) };
}

export async function askRepository(
  userId: string,
  id: string,
  question: string,
): Promise<AskRepositoryResponseDto> {
  const row = await owned(userId, id);
  const analysis = ProjectAnalysisSchema.parse(row.analysis);
  const rows: SearchableChunkRow[] = row.knowledgeDocumentId
    ? await db().knowledgeChunk.findMany({
        where: { documentId: row.knowledgeDocumentId, ownerId: userId },
        include: {
          document: {
            select: {
              id: true,
              title: true,
              topic: true,
              sourceType: true,
              visibility: true,
              videoId: true,
              contentVersion: true,
            },
          },
        },
      })
    : [];
  return answerQuestion(question, analysis.facts, rows);
}

export async function aiSummary(userId: string, id: string): Promise<ProjectAiSummaryResponseDto> {
  const row = await owned(userId, id);
  const analysis = ProjectAnalysisSchema.parse(row.analysis);
  const cached = cachedSummary(row);
  if (cached) return { mode: 'AI', cached: true, creditsCharged: 0, sections: cached.sections };
  const fallback: ProjectAiSummaryResponseDto = {
    mode: 'DETERMINISTIC',
    cached: false,
    creditsCharged: 0,
    sections: deterministicSections(analysis.views),
  };
  if (row.visibility === 'PRIVATE' || !effective().ENABLE_INTERVIEW_AI || !(await selectedAsync()))
    return fallback;

  const key = `project-summary:${id}:${row.commitSha}`;
  const reservation = await reserveCredits(userId, AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE, {
    idempotencyKey: key,
    operation: 'PROJECT_SUMMARY',
    description: 'Repository AI write-up',
  });
  if (!reservation.reserved) return fallback;
  if (reservation.existing) {
    // Charged earlier for this commit (or in flight): serve the stored write-up when present.
    const again = cachedSummary(await owned(userId, id));
    return again
      ? { mode: 'AI', cached: true, creditsCharged: 0, sections: again.sections }
      : fallback;
  }
  let settled = false;
  try {
    const result = await structuredWithMeta(
      'project_summary',
      SUMMARY_SCHEMA,
      [
        { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
        { role: 'user', content: summaryPrompt(analysis.facts) },
      ],
      {
        timeout: 15000,
        maxDeadlineMs: 25000,
        userId,
        pool: await getPoolForUser(userId),
        // Public-repository facts only; private repositories returned above.
        dataClass: 'PUBLIC',
        operation: 'PROJECT_SUMMARY',
      },
    );
    const valid = result ? validateSummary(result.content, analysis.facts, row.commitSha) : null;
    if (result && valid) {
      const saved = await db().projectRepository.updateMany({
        where: { id, userId, commitSha: row.commitSha },
        data: {
          aiSummary: valid as unknown as Prisma.InputJsonValue,
          aiSummaryCommit: row.commitSha,
        },
      });
      if (saved.count === 1) {
        settled = await settleCredits(userId, key, { vendor: result.vendor, model: result.model });
        return {
          mode: 'AI',
          cached: false,
          creditsCharged: AI_CREDIT_COSTS.AI_INTERVIEW_PROJECT_GUIDE,
          sections: valid.sections,
        };
      }
    }
  } catch (error) {
    logger.warn(
      { userId, err: error instanceof Error ? safeErrorText(error.message) : 'unknown' },
      'repository AI write-up failed',
    );
  } finally {
    // Every path that did not deliver an AI write-up returns the reserved credits.
    if (!settled) await releaseCredits(userId, key).catch(() => {});
  }
  return fallback;
}
