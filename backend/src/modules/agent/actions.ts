import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  AgentPendingActionSchema,
  SavedSearchQuerySchema,
  type AgentActionType,
  type AgentPendingActionDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { track, serial } from '../applications/applications.service.js';
import { recordSignal } from '../jobs/discoveryProfile.js';
import { setFeedback } from '../jobs/feedback.js';
import { bookmark, catalog } from '../jobs/jobs.service.js';
import { watchCompany } from '../jobs/watch.js';
import { preferences } from '../job-preferences/preferences.service.js';
import { create as createSavedSearch } from '../saved-searches/savedSearches.service.js';
import type { ProposedActionDraft, ToolExecutionBundle } from './agent.types.js';

const ACTION_EXPIRY_MS = 15 * 60_000;

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        if (record[key] !== undefined) acc[key] = stableSortValue(record[key]);
        return acc;
      }, {});
  }
  return value;
}

export function computeActionPayloadHash(type: AgentActionType, payload: unknown): string {
  const canonical = JSON.stringify({ type, payload: stableSortValue(payload) });
  return createHash('sha256').update(canonical).digest('hex');
}

export function presentPendingAction(
  userId: string,
  row: {
    id: string;
    userId: string;
    conversationId: string;
    type: AgentActionType;
    title: string;
    description: string;
    payload: Prisma.JsonValue;
    status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
    result: Prisma.JsonValue | null;
    expiresAt: Date;
    confirmedAt: Date | null;
    cancelledAt: Date | null;
    createdAt: Date;
  },
): AgentPendingActionDto {
  assertOwnership(userId, row);
  const now = Date.now();
  const effectiveStatus =
    row.status === 'PENDING' && row.expiresAt.getTime() <= now ? 'EXPIRED' : row.status;
  return AgentPendingActionSchema.parse({
    id: row.id,
    conversationId: row.conversationId,
    type: row.type,
    title: row.title,
    description: row.description,
    payload:
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {},
    status: effectiveStatus,
    result:
      row.result && typeof row.result === 'object' && !Array.isArray(row.result)
        ? (row.result as Record<string, unknown>)
        : null,
    expiresAt: row.expiresAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  });
}

/**
 * Generates strictly vetted action proposals ONLY from the user's explicit prompt and verified
 * tool output IDs. Never trusts text inside job descriptions or repositories to propose actions.
 */
export function proposeActionsFromTools(
  userText: string,
  bundle: ToolExecutionBundle,
): ProposedActionDraft[] {
  const drafts: ProposedActionDraft[] = [];

  if (bundle.intent === 'FIND_JOBS' && bundle.searchJobs?.length) {
    const firstUnsaved = bundle.searchJobs.find((j) => !j.isSaved);
    if (firstUnsaved) {
      drafts.push({
        type: 'SAVE_JOB',
        title: `Save job: ${firstUnsaved.title}`,
        description: firstUnsaved.companyName
          ? `Bookmark ${firstUnsaved.title} at ${firstUnsaved.companyName} to Saved Jobs.`
          : `Bookmark ${firstUnsaved.title} to Saved Jobs.`,
        payload: { jobId: firstUnsaved.id },
      });
    }
    const wantsTrack = /\b(track|tracker|add to application|apply later)\b/i.test(userText);
    const targetJob = bundle.searchJobs[0];
    if (wantsTrack && targetJob) {
      drafts.push({
        type: 'CREATE_APPLICATION',
        title: `Track application: ${targetJob.title}`,
        description: 'Create a SAVED manual tracker entry (does not submit or trigger Auto-Apply).',
        payload: { jobId: targetJob.id },
      });
    }
    const roleMatch = /\b(backend|frontend|full[\s-]?stack|devops|data|react|node|python|java)\b/i.exec(
      userText,
    );
    if (roleMatch) {
      const qTerm = roleMatch[1]!;
      drafts.push({
        type: 'CREATE_SAVED_SEARCH',
        title: `Save search: ${qTerm}`,
        description: `Save "${qTerm}" under Saved Searches for quick discovery updates.`,
        payload: {
          name: `${qTerm} jobs`.slice(0, 60),
          query: SavedSearchQuerySchema.parse({ q: qTerm, useMyPreferences: true }),
          frequency: 'WEEKLY',
        },
      });
    }
    const withCompany = bundle.searchJobs.find((j) => j.companyName && j.companyKey);
    if (withCompany && withCompany.companyKey && withCompany.companyName) {
      drafts.push({
        type: 'FOLLOW_COMPANY',
        title: `Follow ${withCompany.companyName}`,
        description: `Add ${withCompany.companyName} to your company watchlist.`,
        payload: { companyKey: withCompany.companyKey, displayName: withCompany.companyName },
      });
    }
  } else if (bundle.intent === 'EXPLAIN_MATCH_SCORES' && bundle.matchExplanation?.sampleMatches.length) {
    const low = [...bundle.matchExplanation.sampleMatches].sort((a, b) => a.score - b.score)[0];
    if (low && /\b(hide|dismiss|not interested|skip)\b/i.test(userText)) {
      drafts.push({
        type: 'HIDE_JOB',
        title: `Hide low match: ${low.title}`,
        description: 'Mark this role as Not Interested in job discovery.',
        payload: { jobId: low.jobId, reason: 'Low skill/fit match reviewed in Career Agent' },
      });
    }
  } else if (bundle.intent === 'APPLICATION_STATUS' && bundle.applicationSummary?.latestApplication) {
    const target =
      bundle.applicationSummary.staleItems[0] ?? bundle.applicationSummary.latestApplication;
    if (target) {
      const nextDate = new Date(Date.now() + 2 * 86_400_000).toISOString();
      drafts.push({
        type: 'CREATE_REMINDER',
        title: `Set follow-up reminder: ${target.title}`,
        description: 'Schedule a follow-up reminder 2 days from now in your Applications tracker.',
        payload: { applicationId: target.id, nextFollowUpAt: nextDate },
      });
      if (/\bnote\b/i.test(userText)) {
        drafts.push({
          type: 'ADD_NOTE',
          title: `Add tracker note: ${target.title}`,
          description: 'Record a follow-up note on this application.',
          payload: {
            applicationId: target.id,
            notes: 'Reviewed status in Career Agent; schedule follow-up.',
          },
        });
      }
    }
  }

  return drafts.slice(0, 3);
}

export async function storePendingActions(
  userId: string,
  conversationId: string,
  drafts: ProposedActionDraft[],
): Promise<AgentPendingActionDto[]> {
  if (!drafts.length) return [];
  const expiresAt = new Date(Date.now() + ACTION_EXPIRY_MS);
  const created: AgentPendingActionDto[] = [];
  for (const draft of drafts) {
    const row = await db().agentPendingAction.create({
      data: {
        id: randomUUID(),
        userId,
        conversationId,
        type: draft.type,
        title: draft.title.slice(0, 160),
        description: draft.description.slice(0, 400),
        payload: draft.payload as Prisma.InputJsonValue,
        payloadHash: computeActionPayloadHash(draft.type, draft.payload),
        status: 'PENDING',
        expiresAt,
      },
    });
    created.push(presentPendingAction(userId, row));
  }
  return created;
}

const jobActionPayloadSchema = z.strictObject({ jobId: z.string().uuid() });
const hideJobPayloadSchema = z.strictObject({
  jobId: z.string().uuid(),
  reason: z.string().trim().max(200).optional(),
});
const notePayloadSchema = z.strictObject({
  applicationId: z.string().uuid(),
  notes: z.string().trim().min(1).max(2000),
});
const reminderPayloadSchema = z.strictObject({
  applicationId: z.string().uuid(),
  nextFollowUpAt: z.string().datetime(),
});
const savedSearchPayloadSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  query: SavedSearchQuerySchema,
  frequency: z.enum(['NONE', 'DAILY', 'WEEKLY']).default('NONE'),
});
const followCompanyPayloadSchema = z.strictObject({
  companyKey: z.string().trim().min(1).max(160),
  displayName: z.string().trim().min(1).max(160).optional(),
});

async function createManualTrackerEntry(userId: string, jobId: string) {
  const pref = await preferences(userId);
  return serial(userId, async (tx) => {
    const existing = await tx.application.findFirst({ where: { userId, jobId } });
    if (existing) {
      assertOwnership(userId, existing);
      return { applicationId: existing.id, status: existing.status, created: false };
    }
    const job = await tx.job.findFirst({
      where: { ...catalog(userId), id: jobId, isExpired: false },
      select: { id: true, applyUrl: true },
    });
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found');
    const row = await tx.application.create({
      data: {
        userId,
        jobId: job.id,
        applyUrl: job.applyUrl,
        submissionMode: pref.submissionMode,
        engineMode: 'DETERMINISTIC_FALLBACK',
        status: 'SAVED',
      },
    });
    await recordSignal(tx, userId, jobId, 'SAVE');
    return { applicationId: row.id, status: row.status, created: true };
  });
}

async function executeAction(
  userId: string,
  type: AgentActionType,
  rawPayload: unknown,
): Promise<{ result: Record<string, unknown>; summary: string }> {
  if (type === 'SAVE_JOB') {
    const { jobId } = jobActionPayloadSchema.parse(rawPayload);
    const out = await bookmark(userId, jobId, true);
    return { result: out, summary: 'Saved job to Saved Jobs.' };
  }
  if (type === 'HIDE_JOB') {
    const { jobId, reason } = hideJobPayloadSchema.parse(rawPayload);
    const out = await setFeedback(userId, jobId, {
      kind: 'NOT_INTERESTED',
      reason: reason ?? 'Dismissed via Career Agent',
    });
    return { result: out, summary: 'Marked job as Not Interested.' };
  }
  if (type === 'CREATE_APPLICATION') {
    const { jobId } = jobActionPayloadSchema.parse(rawPayload);
    const out = await createManualTrackerEntry(userId, jobId);
    return {
      result: out,
      summary: out.created
        ? 'Created SAVED tracker entry in Applications.'
        : 'Application is already tracked.',
    };
  }
  if (type === 'ADD_NOTE') {
    const { applicationId, notes } = notePayloadSchema.parse(rawPayload);
    const detail = await track(userId, applicationId, { notes });
    return { result: { applicationId: detail.id, notes: detail.notes }, summary: 'Saved application note.' };
  }
  if (type === 'CREATE_REMINDER') {
    const { applicationId, nextFollowUpAt } = reminderPayloadSchema.parse(rawPayload);
    const detail = await track(userId, applicationId, { nextFollowUpAt });
    return {
      result: { applicationId: detail.id, nextFollowUpAt: detail.nextFollowUpAt },
      summary: 'Scheduled application follow-up reminder.',
    };
  }
  if (type === 'CREATE_SAVED_SEARCH') {
    const input = savedSearchPayloadSchema.parse(rawPayload);
    const saved = await createSavedSearch(userId, input);
    return { result: { id: saved.id, name: saved.name }, summary: `Created saved search "${saved.name}".` };
  }
  const { companyKey, displayName } = followCompanyPayloadSchema.parse(rawPayload);
  const watched = await watchCompany(userId, companyKey, displayName);
  return { result: watched, summary: `Followed ${watched.displayName}.` };
}

/**
 * Confirms a user-owned pending action exactly once (idempotent if already confirmed), verifies the
 * canonical payload hash against tampering, checks expiry, and delegates to existing services.
 */
export async function confirmPendingAction(userId: string, actionId: string) {
  const row = await db().agentPendingAction.findFirst({ where: { id: actionId, userId } });
  assertOwnership(userId, row);

  const expectedHash = computeActionPayloadHash(row.type, row.payload);
  if (expectedHash !== row.payloadHash) {
    throw new AppError(409, 'PAYLOAD_TAMPERED', 'Pending action payload integrity check failed.');
  }

  if (row.status === 'CONFIRMED') {
    return {
      action: presentPendingAction(userId, row),
      message: 'Action was already confirmed.',
    };
  }
  if (row.status === 'CANCELLED') {
    throw new AppError(409, 'ACTION_CANCELLED', 'Cancelled actions cannot be confirmed.');
  }
  if (row.status === 'EXPIRED' || row.expiresAt.getTime() <= Date.now()) {
    if (row.status === 'PENDING') {
      await db().agentPendingAction.updateMany({
        where: { id: row.id, userId, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
    }
    throw new AppError(409, 'ACTION_EXPIRED', 'This pending action expired. Ask again for a fresh confirmation.');
  }

  // Claim before executing: only one confirmer can move PENDING -> CONFIRMED, so double clicks,
  // parallel tabs or a racing cancel can never run the action twice or after cancellation.
  const claimedAt = new Date();
  const claim = await db().agentPendingAction.updateMany({
    where: { id: row.id, userId, status: 'PENDING', expiresAt: { gt: claimedAt } },
    data: { status: 'CONFIRMED', confirmedAt: claimedAt },
  });
  if (claim.count !== 1) {
    const current = await db().agentPendingAction.findFirstOrThrow({ where: { id: row.id, userId } });
    if (current.status === 'CONFIRMED')
      return { action: presentPendingAction(userId, current), message: 'Action was already confirmed.' };
    if (current.status === 'CANCELLED')
      throw new AppError(409, 'ACTION_CANCELLED', 'Cancelled actions cannot be confirmed.');
    throw new AppError(409, 'ACTION_EXPIRED', 'This pending action expired. Ask again for a fresh confirmation.');
  }

  let execution: Awaited<ReturnType<typeof executeAction>>;
  try {
    execution = await executeAction(userId, row.type, row.payload);
  } catch (error) {
    // The action did not happen: release the claim so the user can retry or cancel.
    await db()
      .agentPendingAction.updateMany({
        where: { id: row.id, userId, status: 'CONFIRMED', confirmedAt: claimedAt },
        data: { status: 'PENDING', confirmedAt: null },
      })
      .catch(() => undefined);
    throw error;
  }
  const latest = await db().agentPendingAction.update({
    where: { id: row.id },
    data: { result: execution.result as Prisma.InputJsonValue },
  });
  return { action: presentPendingAction(userId, latest), message: execution.summary };
}

export async function cancelPendingAction(userId: string, actionId: string) {
  const row = await db().agentPendingAction.findFirst({ where: { id: actionId, userId } });
  assertOwnership(userId, row);

  if (row.status === 'CONFIRMED') {
    throw new AppError(409, 'ALREADY_CONFIRMED', 'Confirmed actions cannot be cancelled.');
  }
  if (row.status === 'PENDING') {
    await db().agentPendingAction.updateMany({
      where: { id: row.id, userId, status: 'PENDING' },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
  }
  const latest = await db().agentPendingAction.findFirstOrThrow({ where: { id: row.id, userId } });
  return presentPendingAction(userId, latest);
}
