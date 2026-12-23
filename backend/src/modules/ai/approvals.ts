/**
 * Admin approvals and user consent live in their own tables. No column is added to existing
 * tables, so authentication and AI administration keep working while the migration is pending,
 * and a missing table simply means "nothing is approved".
 */
import type { Prisma } from '@prisma/client';
import { getPrismaClient } from '../../config/prisma.js';

export type ApprovalTarget = 'PROVIDER' | 'GEMINI_KEY';
export type Approvals = Map<string, string>;

export const approvalKey = (type: ApprovalTarget, id: string) => `${type}:${id}`;

const missingTable = (err: unknown) =>
  !!err && typeof err === 'object' && 'code' in err && err.code === 'P2021';

/** Terms reference per approved target. Any read failure approves nothing. */
export async function loadApprovals(): Promise<Approvals> {
  try {
    const rows = (await getPrismaClient()?.aiPersonalDataApproval.findMany()) ?? [];
    return new Map(rows.map((r) => [`${r.targetType}:${r.targetId}`, r.termsRef]));
  } catch {
    return new Map();
  }
}

export async function grantApproval(
  tx: Prisma.TransactionClient,
  targetType: ApprovalTarget,
  targetId: string,
  termsRef: string,
  approvedById: string,
) {
  const data = { termsRef, approvedById, approvedAt: new Date() };
  await tx.aiPersonalDataApproval.upsert({
    where: { targetType_targetId: { targetType, targetId } },
    create: { targetType, targetId, ...data },
    update: data,
  });
}

/** Removes an approval; returns whether one existed. Call before replacing a credential. */
export async function revokeApproval(targetType: ApprovalTarget, targetId: string) {
  const db = getPrismaClient();
  if (!db) return false;
  try {
    const { count } = await db.aiPersonalDataApproval.deleteMany({
      where: { targetType, targetId },
    });
    return count > 0;
  } catch (err) {
    if (missingTable(err)) return false;
    throw err;
  }
}
