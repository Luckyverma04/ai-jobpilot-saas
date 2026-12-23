import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  AgentCitationSchema,
  AgentConversationSchema,
  AgentMessageSchema,
  AgentSuggestedMemorySchema,
  SendAgentMessageResponseSchema,
  type AgentConversationDto,
  type AgentMessageDto,
  type AgentMessagesPageDto,
  type SendAgentMessageInput,
} from '@jobpilot/shared';
import { z } from 'zod';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { aiRoute } from '../ai/privacy.js';
import { presentPendingAction, storePendingActions } from './actions.js';
import { classifyIntent } from './intent.js';
import { ensureAgentSettings, listMemories } from './memory.js';
import { buildAgentAnswer } from './respond.js';
import { collectToolBundle, sanitizeUntrustedText } from './tools.js';

const MAX_STORED_MESSAGES_PER_CONVERSATION = 200;

function presentConversation(
  userId: string,
  row: {
    id: string;
    userId: string;
    title: string;
    archivedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  },
): AgentConversationDto {
  assertOwnership(userId, row);
  return AgentConversationSchema.parse({
    id: row.id,
    title: row.title,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function presentMessage(
  userId: string,
  row: {
    id: string;
    conversationId: string;
    userId: string;
    role: 'USER' | 'ASSISTANT' | 'TOOL';
    content: string;
    dataSummary: string | null;
    suggestion: string | null;
    citations: Prisma.JsonValue;
    suggestedMemories: Prisma.JsonValue;
    intent: string | null;
    engine: 'DETERMINISTIC' | 'AI';
    tokens: number | null;
    createdAt: Date;
  },
  actionRows: Parameters<typeof presentPendingAction>[1][],
): AgentMessageDto {
  assertOwnership(userId, row);
  const parsedCitations = z.array(AgentCitationSchema).catch([]).parse(row.citations);
  const parsedMemories = z.array(AgentSuggestedMemorySchema).catch([]).parse(row.suggestedMemories);
  return AgentMessageSchema.parse({
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    fromData: row.dataSummary ?? null,
    suggestion: row.suggestion ?? null,
    citations: parsedCitations,
    actions: actionRows.map((a) => presentPendingAction(userId, a)),
    suggestedMemories: parsedMemories,
    intent: (row.intent as AgentMessageDto['intent']) ?? null,
    engine: row.engine,
    tokens: row.tokens,
    createdAt: row.createdAt.toISOString(),
  });
}

export async function listConversations(userId: string): Promise<AgentConversationDto[]> {
  const rows = await db().agentConversation.findMany({
    where: { userId, archivedAt: null },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: 50,
  });
  return rows.map((row) => presentConversation(userId, row));
}

export async function createConversation(
  userId: string,
  rawTitle?: string,
): Promise<AgentConversationDto> {
  const title = rawTitle ? sanitizeUntrustedText(rawTitle, 120) : 'New career chat';
  const row = await db().agentConversation.create({
    data: {
      id: randomUUID(),
      userId,
      title: title || 'New career chat',
    },
  });
  return presentConversation(userId, row);
}

export async function updateConversation(
  userId: string,
  conversationId: string,
  patch: { title?: string; archived?: boolean },
): Promise<AgentConversationDto> {
  const existing = await db().agentConversation.findFirst({ where: { id: conversationId, userId } });
  assertOwnership(userId, existing);
  const updated = await db().agentConversation.update({
    where: { id: conversationId, userId },
    data: {
      ...(patch.title !== undefined
        ? { title: sanitizeUntrustedText(patch.title, 120) || existing.title }
        : {}),
      ...(patch.archived !== undefined ? { archivedAt: patch.archived ? new Date() : null } : {}),
    },
  });
  return presentConversation(userId, updated);
}

export async function deleteConversation(userId: string, conversationId: string) {
  const { count } = await db().agentConversation.deleteMany({
    where: { id: conversationId, userId },
  });
  if (!count) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  return { deleted: true };
}

export async function listMessages(
  userId: string,
  conversationId: string,
  cursor?: string,
): Promise<AgentMessagesPageDto> {
  const conversation = await db().agentConversation.findFirst({
    where: { id: conversationId, userId },
  });
  assertOwnership(userId, conversation);

  const limit = 40;
  let beforeCreatedAt: Date | undefined;
  if (cursor) {
    const anchor = await db().agentMessage.findFirst({
      where: { id: cursor, conversationId, userId },
      select: { createdAt: true },
    });
    if (!anchor) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    beforeCreatedAt = anchor.createdAt;
  }

  const rows = await db().agentMessage.findMany({
    where: {
      conversationId,
      userId,
      ...(beforeCreatedAt ? { createdAt: { lt: beforeCreatedAt } } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageDesc = hasMore ? rows.slice(0, limit) : rows;
  const chronological = [...pageDesc].reverse();

  const allActionIds = chronological.flatMap((m) =>
    z.array(z.string().uuid()).catch([]).parse(m.actions),
  );
  const actions = allActionIds.length
    ? await db().agentPendingAction.findMany({
        where: { id: { in: allActionIds }, userId, conversationId },
      })
    : [];
  const actionMap = new Map(actions.map((a) => [a.id, a]));

  return {
    conversation: presentConversation(userId, conversation),
    items: chronological.map((row) => {
      const ids = z.array(z.string().uuid()).catch([]).parse(row.actions);
      const linked = ids
        .map((id) => actionMap.get(id))
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      return presentMessage(userId, row, linked);
    }),
    nextCursor: hasMore ? chronological[0]!.id : null,
  };
}

async function pruneAndSummarizeHistory(
  userId: string,
  conversationId: string,
  currentSummary: string | null,
) {
  const total = await db().agentMessage.count({ where: { conversationId, userId } });
  if (total <= MAX_STORED_MESSAGES_PER_CONVERSATION) return;
  const overflow = total - MAX_STORED_MESSAGES_PER_CONVERSATION;
  const oldest = await db().agentMessage.findMany({
    where: { conversationId, userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: overflow,
    select: { id: true, role: true, intent: true, content: true },
  });
  if (!oldest.length) return;
  const snippets = oldest
    .filter((m) => m.role === 'USER')
    .map((m) => sanitizeUntrustedText(m.content, 80))
    .slice(-4);
  const nextSummary = [currentSummary, ...snippets]
    .filter(Boolean)
    .join(' | ')
    .slice(-800);
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    await tx.agentMessage.deleteMany({
      where: { id: { in: oldest.map((o) => o.id) }, userId, conversationId },
    });
    await tx.agentConversation.update({
      where: { id: conversationId, userId },
      data: { summary: nextSummary || null },
    });
  });
}

export async function sendMessage(
  userId: string,
  conversationId: string,
  input: SendAgentMessageInput,
) {
  const conversation = await db().agentConversation.findFirst({
    where: { id: conversationId, userId },
  });
  assertOwnership(userId, conversation);

  const [settings, memories, recentRows, aiProvider] = await Promise.all([
    ensureAgentSettings(userId),
    listMemories(userId),
    db().agentMessage.findMany({
      where: { conversationId, userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 8,
      select: { role: true, content: true },
    }),
    input.useAi ? aiRoute(userId, 'PERSONAL') : Promise.resolve(undefined),
  ]);

  const cleanText = sanitizeUntrustedText(input.text, 2000);
  const intent = await classifyIntent(cleanText, Boolean(input.useAi && aiProvider?.allowed), userId);
  const bundle = await collectToolBundle(userId, intent, cleanText);

  const answer = await buildAgentAnswer({
    userId,
    conversationId,
    userText: cleanText,
    useAi: Boolean(input.useAi),
    bundle,
    memories,
    memoryEnabled: settings.memoryEnabled,
    recentHistory: [...recentRows].reverse(),
    conversationSummary: conversation.summary,
  });

  const userMsgRow = await db().agentMessage.create({
    data: {
      id: randomUUID(),
      conversationId,
      userId,
      role: 'USER',
      content: cleanText,
      intent,
      engine: 'DETERMINISTIC',
    },
  });

  const storedActions = await storePendingActions(userId, conversationId, answer.proposedActions);

  const assistantMsgRow = await db().agentMessage.create({
    data: {
      id: randomUUID(),
      conversationId,
      userId,
      role: 'ASSISTANT',
      content: answer.content,
      dataSummary: answer.fromData,
      suggestion: answer.suggestion,
      citations: answer.citations as unknown as Prisma.InputJsonValue,
      actions: storedActions.map((a) => a.id) as unknown as Prisma.InputJsonValue,
      suggestedMemories: answer.suggestedMemories as unknown as Prisma.InputJsonValue,
      intent: answer.intent,
      engine: answer.engine,
      tokens: answer.tokens ?? null,
    },
  });

  const isDefaultTitle = conversation.title === 'New career chat';
  const nextTitle = isDefaultTitle ? cleanText.slice(0, 80) : conversation.title;
  const updatedConv = await db().agentConversation.update({
    where: { id: conversationId, userId },
    data: { title: nextTitle, updatedAt: new Date() },
  });

  await pruneAndSummarizeHistory(userId, conversationId, conversation.summary);

  const actionRows = storedActions.length
    ? await db().agentPendingAction.findMany({
        where: { id: { in: storedActions.map((a) => a.id) }, userId },
      })
    : [];

  return SendAgentMessageResponseSchema.parse({
    conversation: presentConversation(userId, updatedConv),
    userMessage: presentMessage(userId, userMsgRow, []),
    message: presentMessage(userId, assistantMsgRow, actionRows),
    citations: answer.citations,
    proposedActions: storedActions,
    suggestedMemories: answer.suggestedMemories,
    engine: answer.engine,
    aiFallbackReason: answer.aiFallbackReason ?? null,
    ...(answer.privacyReason ? { privacyReason: answer.privacyReason } : {}),
  });
}
