import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { db } from '../auth/session.js';

export type OutcomeTapAction = 'INTERVIEW' | 'OFFER' | 'REJECTED' | 'NO_REPLY';

const VALID_ACTIONS = new Set<OutcomeTapAction>(['INTERVIEW', 'OFFER', 'REJECTED', 'NO_REPLY']);
const FOURTEEN_DAYS_MS = 14 * 86_400_000;

function tapSecret(): string {
  return `${env.JWT_ACCESS_SECRET}:outcome-tap`;
}

function signNonce(nonceHex: string): string {
  return createHmac('sha256', tapSecret()).update(nonceHex).digest('hex');
}

export function hashOutcomeToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function parseAndVerifyOutcomeToken(rawToken: string): { tokenHash: string } | null {
  const trimmed = rawToken.trim();
  const match = /^([0-9a-f]{48})\.([0-9a-f]{64})$/i.exec(trimmed);
  if (!match) return null;
  const nonce = match[1]!.toLowerCase();
  const sig = match[2]!.toLowerCase();
  const expected = signNonce(nonce);
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || a.length === 0 || !timingSafeEqual(a, b)) return null;
  return { tokenHash: hashOutcomeToken(`${nonce}.${sig}`) };
}

/**
 * A tap applies only while the application is still SUBMITTED and unchanged since the link was
 * emailed, so an old email can never overwrite a newer status.
 */
function untouchedSince(tokenCreatedAt: Date): Prisma.ApplicationWhereInput {
  return {
    status: 'SUBMITTED',
    AND: [
      { OR: [{ stageUpdatedAt: null }, { stageUpdatedAt: { lte: tokenCreatedAt } }] },
      { OR: [{ outcomeUpdatedAt: null }, { outcomeUpdatedAt: { lte: tokenCreatedAt } }] },
    ],
  };
}

export async function createOutcomeTapTokensTx(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    applicationId: string;
    promptGroupId: string;
    now: Date;
  },
): Promise<Record<OutcomeTapAction, string>> {
  const expiresAt = new Date(params.now.getTime() + FOURTEEN_DAYS_MS);
  const tokens: Partial<Record<OutcomeTapAction, string>> = {};
  const actions: OutcomeTapAction[] = ['INTERVIEW', 'OFFER', 'REJECTED', 'NO_REPLY'];
  for (const action of actions) {
    const nonce = randomBytes(24).toString('hex');
    const sig = signNonce(nonce);
    const rawToken = `${nonce}.${sig}`;
    tokens[action] = rawToken;
    await tx.outcomeTapToken.create({
      data: {
        promptGroupId: params.promptGroupId,
        userId: params.userId,
        applicationId: params.applicationId,
        tokenHash: hashOutcomeToken(rawToken),
        targetStatus: action,
        expiresAt,
      },
    });
  }
  return tokens as Record<OutcomeTapAction, string>;
}

export async function previewOutcomeTap(rawToken: string, now = new Date()) {
  const verified = parseAndVerifyOutcomeToken(rawToken);
  if (!verified) return { valid: false as const };
  const row = await db().outcomeTapToken.findUnique({
    where: { tokenHash: verified.tokenHash },
    include: {
      user: { select: { deletedAt: true, accountStatus: true } },
      application: {
        select: {
          id: true,
          userId: true,
          job: {
            select: {
              title: true,
              importedCompany: true,
              company: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (
    !row ||
    row.usedAt !== null ||
    row.expiresAt <= now ||
    row.user.deletedAt !== null ||
    row.user.accountStatus !== 'ACTIVE' ||
    !VALID_ACTIONS.has(row.targetStatus as OutcomeTapAction)
  ) {
    return { valid: false as const };
  }
  const current = await db().application.count({
    where: { id: row.applicationId, userId: row.userId, ...untouchedSince(row.createdAt) },
  });
  if (current !== 1) return { valid: false as const, reason: 'ALREADY_UPDATED' as const };
  return {
    valid: true as const,
    rawToken: rawToken.trim(),
    action: row.targetStatus as OutcomeTapAction,
    jobTitle: row.application.job.title,
    companyName:
      row.application.job.importedCompany ?? row.application.job.company?.name ?? 'this company',
  };
}

export async function redeemOutcomeTap(rawToken: string, now = new Date()) {
  const verified = parseAndVerifyOutcomeToken(rawToken);
  if (!verified) return { updated: false as const };

  return db().$transaction(async (tx) => {
    const row = await tx.outcomeTapToken.findUnique({
      where: { tokenHash: verified.tokenHash },
      include: {
        user: { select: { deletedAt: true, accountStatus: true } },
        application: {
          select: {
            id: true,
            userId: true,
            status: true,
            job: {
              select: {
                title: true,
                importedCompany: true,
                company: { select: { name: true } },
              },
            },
          },
        },
      },
    });
    if (
      !row ||
      row.usedAt !== null ||
      row.expiresAt <= now ||
      row.user.deletedAt !== null ||
      row.user.accountStatus !== 'ACTIVE' ||
      row.application.userId !== row.userId
    ) {
      return { updated: false as const };
    }
    const target = row.targetStatus as OutcomeTapAction;
    if (!VALID_ACTIONS.has(target)) return { updated: false as const };

    // Atomically mark all 4 action tokens in this prompt group as used so the prompt is single-use.
    const claimed = await tx.outcomeTapToken.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return { updated: false as const };

    await tx.outcomeTapToken.updateMany({
      where: { promptGroupId: row.promptGroupId, usedAt: null },
      data: { usedAt: now },
    });

    const applied = await tx.application.updateMany({
      where: { id: row.applicationId, userId: row.userId, ...untouchedSince(row.createdAt) },
      data:
        target === 'NO_REPLY'
          ? {
              outcomeSource: 'USER_TAP',
              outcomeUpdatedAt: now,
              nextFollowUpAt: new Date(now.getTime() + 7 * 86_400_000),
              followUpNotifiedAt: null,
            }
          : {
              status: target,
              stageUpdatedAt: now,
              outcomeSource: 'USER_TAP',
              outcomeUpdatedAt: now,
            },
    });
    // The prompt group stays used: none of its buttons can apply any more.
    if (applied.count !== 1) return { updated: false as const, reason: 'ALREADY_UPDATED' as const };

    return {
      updated: true as const,
      action: target,
      jobTitle: row.application.job.title,
      companyName:
        row.application.job.importedCompany ?? row.application.job.company?.name ?? 'this company',
    };
  });
}

export function outcomeLabel(action: OutcomeTapAction): string {
  switch (action) {
    case 'INTERVIEW':
      return 'Interview';
    case 'OFFER':
      return 'Offer';
    case 'REJECTED':
      return 'Rejected';
    case 'NO_REPLY':
      return 'No reply yet';
  }
}
