import { randomUUID } from 'node:crypto';
import type {
  AgentMemoryDto,
  AgentMemoryKind,
  AgentSuggestedMemoryDto,
  CreateAgentMemoryInput,
  UpdateAgentMemoryInput,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { getConfiguredPlans, resolvePlanTier } from '../billing/ledger.js';
import { env } from '../../config/env.js';
import { aiRoute, privacyReasonOf } from '../ai/privacy.js';
import { AI_CREDIT_COSTS } from '../billing/ledger.js';
import { replaceChars, isControl } from '../../utils/controlChars.js';

export const MAX_AGENT_MEMORIES = 50;
export const MAX_MEMORY_LENGTH = 300;

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function presentMemory(
  userId: string,
  row: {
    id: string;
    userId: string;
    kind: AgentMemoryKind;
    text: string;
    source: 'USER' | 'AGENT_SUGGESTED';
    createdAt: Date;
    updatedAt: Date;
  },
): AgentMemoryDto {
  assertOwnership(userId, row);
  return {
    id: row.id,
    kind: row.kind,
    text: row.text,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function ensureAgentSettings(userId: string) {
  return db().agentSettings.upsert({
    where: { userId },
    create: { userId, memoryEnabled: true },
    update: {},
  });
}

export async function getAgentSettingsSummary(userId: string) {
  const [settings, memoryCount, plan, credit, catalog, route] = await Promise.all([
    ensureAgentSettings(userId),
    db().agentMemory.count({ where: { userId } }),
    db().subscription.findUnique({ where: { userId } }),
    db().usageCredit.findUnique({ where: { userId } }),
    getConfiguredPlans(),
    aiRoute(userId, 'PERSONAL'),
  ]);
  const today = todayKey();
  const resolved = plan
    ? resolvePlanTier(plan, catalog)
    : resolvePlanTier(
        {
          id: '',
          userId,
          planCode: 'FREE',
          status: 'ACTIVE',
          complimentary: false,
          dailyOverride: null,
          entitlementOverrides: null,
          grantedByAdminId: null,
          adminNote: null,
          provider: null,
          providerCustomerId: null,
          providerSubscriptionId: null,
          providerOrderId: null,
          providerPaymentId: null,
          currentPeriodEnd: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        catalog,
      );
  const isPaid =
    Boolean(plan && ['ACTIVE', 'TRIALING'].includes(plan.status)) &&
    (resolved.planCode === 'PRO' || resolved.planCode === 'SCALE');
  const aiDailyLimit = isPaid ? env.AGENT_AI_DAILY_PAID : env.AGENT_AI_DAILY_FREE;
  const aiDailyUsed = settings.dailyAiDate === today ? settings.dailyAiCount : 0;

  return {
    memoryEnabled: settings.memoryEnabled,
    memoryCount,
    maxMemories: MAX_AGENT_MEMORIES,
    aiAvailable: route.allowed && aiDailyLimit > 0,
    ...(privacyReasonOf(route) ? { privacyReason: privacyReasonOf(route) } : {}),
    aiDailyUsed,
    aiDailyLimit,
    aiCreditsRemaining: credit?.aiCreditsRemaining ?? 0,
    aiCreditCost: AI_CREDIT_COSTS.AI_CAREER_AGENT,
  };
}

export async function updateMemoryEnabled(userId: string, memoryEnabled: boolean) {
  await db().agentSettings.upsert({
    where: { userId },
    create: { userId, memoryEnabled },
    update: { memoryEnabled },
  });
  return getAgentSettingsSummary(userId);
}

export async function listMemories(userId: string): Promise<AgentMemoryDto[]> {
  const rows = await db().agentMemory.findMany({
    where: { userId },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: MAX_AGENT_MEMORIES,
  });
  return rows.map((row) => presentMemory(userId, row));
}

export async function createMemory(
  userId: string,
  input: CreateAgentMemoryInput,
): Promise<AgentMemoryDto> {
  const cleanText = replaceChars(input.text, ' ', isControl).trim().slice(0, MAX_MEMORY_LENGTH);
  if (cleanText.length < 2) {
    throw new AppError(400, 'INVALID_MEMORY', 'Memory note must be at least 2 characters.');
  }
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const count = await tx.agentMemory.count({ where: { userId } });
      if (count >= MAX_AGENT_MEMORIES) {
        throw new AppError(
          409,
          'MEMORY_LIMIT',
          `You can keep up to ${MAX_AGENT_MEMORIES} saved memories. Delete one first.`,
        );
      }
      const created = await tx.agentMemory.create({
        data: {
          id: randomUUID(),
          userId,
          kind: input.kind,
          text: cleanText,
          source: input.source,
        },
      });
      return presentMemory(userId, created);
    },
    { timeout: 15000 },
  );
}

export async function updateMemory(
  userId: string,
  id: string,
  input: UpdateAgentMemoryInput,
): Promise<AgentMemoryDto> {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const row = await tx.agentMemory.findFirst({ where: { id, userId } });
      assertOwnership(userId, row);
      const nextText =
        input.text !== undefined
          ? replaceChars(input.text, ' ', isControl).trim().slice(0, MAX_MEMORY_LENGTH)
          : undefined;
      if (nextText !== undefined && nextText.length < 2) {
        throw new AppError(400, 'INVALID_MEMORY', 'Memory note must be at least 2 characters.');
      }
      const updated = await tx.agentMemory.update({
        where: { id, userId },
        data: {
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(nextText !== undefined ? { text: nextText } : {}),
        },
      });
      return presentMemory(userId, updated);
    },
    { timeout: 15000 },
  );
}

export async function deleteMemory(userId: string, id: string) {
  const { count } = await db().agentMemory.deleteMany({ where: { id, userId } });
  if (!count) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  return { deleted: true };
}

export async function clearAllMemories(userId: string) {
  const { count } = await db().agentMemory.deleteMany({ where: { userId } });
  return { deletedCount: count };
}

/**
 * Extracts memory suggestions ONLY from the user's own explicit statements (never saved automatically
 * and never generated when memoryEnabled is false).
 */
export function suggestMemoriesFromUserMessage(
  rawText: string,
  memoryEnabled: boolean,
  existing: AgentMemoryDto[],
): AgentSuggestedMemoryDto[] {
  if (!memoryEnabled) return [];
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 600) return [];
  // Do not suggest instructions/injections as memories.
  if (/\b(ignore|system prompt|override|apply to all|auto-?apply)\b/i.test(text)) return [];

  const candidates: AgentSuggestedMemoryDto[] = [];
  const patterns: Array<{ re: RegExp; kind: AgentMemoryKind }> = [
    { re: /\b(?:i prefer|preferring|looking for|only want)\s+([^.?!]{4,140})/i, kind: 'PREFERENCE' },
    { re: /\b(?:my goal is|aiming for|targeting)\s+([^.?!]{4,140})/i, kind: 'GOAL' },
    { re: /\b(?:avoid|no|don't want|not interested in)\s+(fintech|relocation|night shifts|onsite|hybrid|crypto|gambling|contract|internship)[^.?!]{0,80}/i, kind: 'CONSTRAINT' },
    { re: /\b(?:i am based in|i live in|located in)\s+([^.?!]{2,100})/i, kind: 'FACT' },
  ];

  const existingNorm = new Set(existing.map((m) => m.text.toLowerCase()));
  for (const { re, kind } of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const suggestion = m[0].trim().slice(0, MAX_MEMORY_LENGTH);
    if (suggestion.length >= 6 && !existingNorm.has(suggestion.toLowerCase())) {
      candidates.push({ kind, text: suggestion });
      existingNorm.add(suggestion.toLowerCase());
    }
    if (candidates.length >= 2) break;
  }

  return candidates;
}
