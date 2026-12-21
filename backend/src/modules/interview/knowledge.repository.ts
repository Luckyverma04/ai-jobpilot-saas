import { effective, allowance, exhausted } from './controls.js';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type {
  CreateKnowledgeDocumentDto,
  KnowledgeDocumentDto,
  KnowledgeLibraryListResponseDto,
  KnowledgeSearchRequestDto,
  KnowledgeSearchResponseDto,
  KnowledgeVisibility,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { contains } from '../jobs/jobs.service.js';
import { serializedInterview } from './interview.repository.js';
import {
  chunkKnowledgeUnits,
  cleanKnowledgeText,
  extractKnowledgeFromFile,
  parseMarkdownUnits,
  queryContextVaultOptional,
  rankKnowledgeChunks,
  tokenizeSearchQuery,
  unitsFromTranscriptSegments,
  type KnowledgeTextUnit,
} from './retrieval.js';

function mapDocument(
  row: {
    id: string;
    userId: string;
    visibility: 'PRIVATE' | 'ADMIN_APPROVED_SHARED';
    sourceType: 'NOTES' | 'PDF' | 'MARKDOWN' | 'TEXT' | 'TRANSCRIPT' | 'PROJECT_DOC' | 'CODE';
    title: string;
    topic: string;
    originalFileName: string | null;
    videoId: string | null;
    contentVersion: number;
    chunkCount: number;
    embeddingModel: string | null;
    embeddingDim: number | null;
    createdAt: Date;
    updatedAt: Date;
    saves?: Array<{ id: string }>;
  },
  actorId: string,
): KnowledgeDocumentDto {
  if (row.visibility !== 'ADMIN_APPROVED_SHARED') {
    assertOwnership(actorId, row);
  }
  return {
    id: row.id,
    isOwner: row.userId === actorId,
    visibility: row.visibility,
    sourceType: row.sourceType,
    title: row.title,
    topic: row.topic,
    originalFileName: row.originalFileName,
    videoId: row.videoId,
    contentVersion: row.contentVersion,
    chunkCount: row.chunkCount,
    embeddingModel: row.embeddingModel,
    embeddingDim: row.embeddingDim,
    isSaved: Boolean(row.saves?.length),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listKnowledgeLibrary(
  userId: string,
): Promise<KnowledgeLibraryListResponseDto> {
  const rows = await db().knowledgeDocument.findMany({
    where: {
      OR: [{ userId }, { visibility: 'ADMIN_APPROVED_SHARED' }],
    },
    orderBy: [{ updatedAt: 'desc' }],
    take: 100,
    include: {
      saves: { where: { userId }, select: { id: true } },
    },
  });

  const documents = rows.map((row) => mapDocument(row, userId));
  const topics = [...new Set(documents.map((d) => d.topic))].sort((a, b) => a.localeCompare(b));

  return {
    documents,
    topics,
    maxFileSizeMb: env.KNOWLEDGE_MAX_FILE_SIZE_MB,
    retrievalMode: env.KNOWLEDGE_RETRIEVAL_MODE,
    ragEnabled: effective().ENABLE_INTERVIEW_RAG,
  };
}

export async function createKnowledgeDocument(
  userId: string,
  isAdmin: boolean,
  input: CreateKnowledgeDocumentDto,
): Promise<KnowledgeDocumentDto> {
  const visibility: KnowledgeVisibility = input.visibility ?? 'PRIVATE';
  if (visibility === 'ADMIN_APPROVED_SHARED' && !isAdmin) {
    throw new AppError(
      403,
      'ADMIN_ONLY',
      'Only administrators can publish shared learning resources.',
    );
  }

  const units: KnowledgeTextUnit[] = input.segments?.length
    ? unitsFromTranscriptSegments(input.segments)
    : input.sourceType === 'MARKDOWN'
      ? parseMarkdownUnits(input.content)
      : cleanKnowledgeText(input.content)
          .split(/\n{2,}/)
          .filter(Boolean)
          .map((text) => ({ text }));

  const chunks = chunkKnowledgeUnits(units);
  if (!chunks.length) {
    throw new AppError(
      400,
      'EMPTY_KNOWLEDGE_CONTENT',
      'Provide non-empty study notes or transcript text.',
    );
  }

  const sha256 = createHash('sha256')
    .update(JSON.stringify([input.sourceType, input.title, chunks.map((c) => c.content)]))
    .digest('hex');

  const documentLimit = (await allowance(userId)).limits.documents;
  return serializedInterview(userId, async (tx) => {
    const duplicate = await tx.knowledgeDocument.findFirst({
      where: { userId, sha256 },
      include: { saves: { where: { userId }, select: { id: true } } },
    });
    if (duplicate) {
      assertOwnership(userId, duplicate);
      return mapDocument(duplicate, userId);
    }

    if ((await tx.knowledgeDocument.count({ where: { userId } })) >= documentLimit)
      throw exhausted('Library document');
    const created = await tx.knowledgeDocument.create({
      data: {
        userId,
        visibility,
        sourceType: input.sourceType,
        title: input.title.trim().slice(0, 200),
        topic: input.topic.trim().slice(0, 120) || 'General',
        sha256,
        videoId: input.videoId?.trim() || null,
        chunkCount: chunks.length,
        chunks: {
          create: chunks.map((c) => ({
            visibility,
            chunkIndex: c.chunkIndex,
            content: c.content,
            pageNumber: c.pageNumber,
            startSeconds: c.startSeconds,
            endSeconds: c.endSeconds,
            sectionTitle: c.sectionTitle,
          })),
        },
      },
      include: { saves: { where: { userId }, select: { id: true } } },
    });

    assertOwnership(userId, created);
    return mapDocument(created, userId);
  });
}

export async function createKnowledgeDocumentFromUpload(
  userId: string,
  isAdmin: boolean,
  file: Express.Multer.File,
  meta: {
    title?: string;
    topic?: string;
    videoId?: string;
    visibility?: KnowledgeVisibility;
  },
): Promise<KnowledgeDocumentDto> {
  const visibility: KnowledgeVisibility = meta.visibility ?? 'PRIVATE';
  if (visibility === 'ADMIN_APPROVED_SHARED' && !isAdmin) {
    throw new AppError(
      403,
      'ADMIN_ONLY',
      'Only administrators can publish shared learning resources.',
    );
  }

  const extracted = await extractKnowledgeFromFile(file);
  const chunks = chunkKnowledgeUnits(extracted.units);
  if (!chunks.length) {
    throw new AppError(400, 'EMPTY_KNOWLEDGE_CONTENT', 'No readable chunks extracted from file.');
  }

  const fallbackTitle = extracted.originalFileName.replace(/\.[a-z0-9]+$/i, '') || 'Uploaded Note';
  const title = (meta.title?.trim() || fallbackTitle).slice(0, 200);
  const topic = (meta.topic?.trim() || 'General').slice(0, 120);

  const documentLimit = (await allowance(userId)).limits.documents;
  return serializedInterview(userId, async (tx) => {
    const duplicate = await tx.knowledgeDocument.findFirst({
      where: { userId, sha256: extracted.sha256 },
      include: { saves: { where: { userId }, select: { id: true } } },
    });
    if (duplicate) {
      assertOwnership(userId, duplicate);
      return mapDocument(duplicate, userId);
    }

    if ((await tx.knowledgeDocument.count({ where: { userId } })) >= documentLimit)
      throw exhausted('Library document');
    const created = await tx.knowledgeDocument.create({
      data: {
        userId,
        visibility,
        sourceType: extracted.sourceType,
        title,
        topic,
        originalFileName: extracted.originalFileName,
        sha256: extracted.sha256,
        videoId: meta.videoId?.trim() || null,
        chunkCount: chunks.length,
        chunks: {
          create: chunks.map((c) => ({
            visibility,
            chunkIndex: c.chunkIndex,
            content: c.content,
            pageNumber: c.pageNumber,
            startSeconds: c.startSeconds,
            endSeconds: c.endSeconds,
            sectionTitle: c.sectionTitle,
          })),
        },
      },
      include: { saves: { where: { userId }, select: { id: true } } },
    });

    assertOwnership(userId, created);
    return mapDocument(created, userId);
  });
}

export async function searchKnowledgeLibrary(
  userId: string,
  input: KnowledgeSearchRequestDto,
): Promise<KnowledgeSearchResponseDto> {
  const topK = Math.min(input.topK ?? env.KNOWLEDGE_MAX_RESULTS, env.KNOWLEDGE_MAX_RESULTS);
  const terms = tokenizeSearchQuery(input.query);

  const where: Prisma.KnowledgeChunkWhereInput = {
    AND: [
      { OR: [{ ownerId: userId }, { visibility: 'ADMIN_APPROVED_SHARED' }] },
      ...(input.documentId ? [{ documentId: input.documentId }] : []),
      ...(input.topic ? [{ document: { topic: contains(input.topic) } }] : []),
      ...(terms.length
        ? [
            {
              OR: [
                ...terms.slice(0, 6).map((term) => ({ content: contains(term) })),
                ...terms.slice(0, 4).map((term) => ({ document: { title: contains(term) } })),
              ],
            },
          ]
        : []),
    ],
  };

  const rows = await db().knowledgeChunk.findMany({
    where,
    take: 250,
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
  });

  // Defense-in-depth runtime filter before any ranking
  const authorizedRows = rows.filter(
    (r) => r.ownerId === userId || r.visibility === 'ADMIN_APPROVED_SHARED',
  );

  const optionalCtx = await queryContextVaultOptional({
    userId,
    query: input.query,
    topK,
  });

  const effectiveMode =
    env.KNOWLEDGE_RETRIEVAL_MODE === 'contextvault' && !optionalCtx.available
      ? 'keyword_fallback'
      : env.KNOWLEDGE_RETRIEVAL_MODE;

  const items = rankKnowledgeChunks({
    query: input.query,
    rows: authorizedRows,
    topK,
    queryEmbedding: optionalCtx.queryEmbedding ?? null,
    queryEmbeddingModel: optionalCtx.embeddingModel ?? null,
  });

  return {
    query: input.query,
    retrievalMode: effectiveMode,
    items,
    found: items.length > 0,
    message:
      items.length > 0
        ? `Found ${items.length} relevant excerpt${items.length === 1 ? '' : 's'} with verified source citations.`
        : 'No indexed source matched your query. Upload relevant study notes or refine your keywords.',
  };
}

export async function reindexKnowledgeDocument(
  userId: string,
  documentId: string,
): Promise<KnowledgeDocumentDto> {
  return serializedInterview(userId, async (tx) => {
    const doc = await tx.knowledgeDocument.findFirst({
      where: { id: documentId, userId },
      include: {
        chunks: { orderBy: { chunkIndex: 'asc' } },
        saves: { where: { userId }, select: { id: true } },
      },
    });
    assertOwnership(userId, doc);

    const units: KnowledgeTextUnit[] = doc.chunks.map((c) => ({
      text: c.content,
      pageNumber: c.pageNumber,
      startSeconds: c.startSeconds,
      endSeconds: c.endSeconds,
      sectionTitle: c.sectionTitle,
    }));
    const rebuilt = chunkKnowledgeUnits(units);

    await tx.knowledgeChunk.deleteMany({
      where: { documentId: doc.id, ownerId: userId },
    });

    const updated = await tx.knowledgeDocument.update({
      where: { id: doc.id, userId },
      data: {
        contentVersion: { increment: 1 },
        chunkCount: rebuilt.length,
        chunks: {
          create: rebuilt.map((c) => ({
            visibility: doc.visibility,
            chunkIndex: c.chunkIndex,
            content: c.content,
            pageNumber: c.pageNumber,
            startSeconds: c.startSeconds,
            endSeconds: c.endSeconds,
            sectionTitle: c.sectionTitle,
          })),
        },
      },
      include: { saves: { where: { userId }, select: { id: true } } },
    });

    assertOwnership(userId, updated);
    return mapDocument(updated, userId);
  });
}

export async function toggleSaveKnowledgeDocument(
  userId: string,
  documentId: string,
  saved: boolean,
): Promise<KnowledgeDocumentDto> {
  const doc = await db().knowledgeDocument.findFirst({
    where: {
      id: documentId,
      OR: [{ userId }, { visibility: 'ADMIN_APPROVED_SHARED' }],
    },
  });
  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Learning resource was not found.');
  }
  if (doc.visibility !== 'ADMIN_APPROVED_SHARED') {
    assertOwnership(userId, doc);
  }

  return serializedInterview(userId, async (tx) => {
    if (saved) {
      await tx.interviewResourceSave.upsert({
        where: { userId_documentId: { userId, documentId: doc.id } },
        create: { userId, documentId: doc.id },
        update: {},
      });
    } else {
      await tx.interviewResourceSave.deleteMany({
        where: { userId, documentId: doc.id },
      });
    }

    const refreshed = await tx.knowledgeDocument.findFirstOrThrow({
      where: { id: doc.id },
      include: { saves: { where: { userId }, select: { id: true } } },
    });
    return mapDocument(refreshed, userId);
  });
}

export async function deleteKnowledgeDocument(
  userId: string,
  documentId: string,
): Promise<{ deletedId: string }> {
  return serializedInterview(userId, async (tx) => {
    const existing = await tx.knowledgeDocument.findFirst({
      where: { id: documentId, userId },
    });
    assertOwnership(userId, existing);
    await tx.knowledgeDocument.delete({
      where: { id: documentId, userId },
    });
    return { deletedId: documentId };
  });
}
