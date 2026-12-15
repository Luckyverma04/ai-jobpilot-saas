import { PlanCode, type PlanTierDto } from '@jobpilot/shared';
import type { Prisma, Subscription, UsageCredit } from '@prisma/client';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
export type Tx = Prisma.TransactionClient;
export const plans: Record<PlanCode, PlanTierDto> = {
  FREE: {
    planCode: PlanCode.FREE,
    name: 'Free',
    tagline: 'Start your search',
    monthlyPriceUsd: 0,
    monthlyAiCredits: 25,
    maxDailyApplications: 10,
    features: ['Job discovery and tracking', 'Manual review and automation'],
  },
  PRO: {
    planCode: PlanCode.PRO,
    name: 'Pro',
    tagline: 'For an active job search',
    monthlyPriceUsd: 19,
    monthlyAiCredits: 250,
    maxDailyApplications: 30,
    features: ['All Free tools', 'More AI reviews and drafts'],
  },
  SCALE: {
    planCode: PlanCode.SCALE,
    name: 'Scale',
    tagline: 'For higher volume searches',
    monthlyPriceUsd: 49,
    monthlyAiCredits: 1000,
    maxDailyApplications: 75,
    features: ['All Pro tools', 'Highest daily submission limit'],
  },
};
export function tier(plan: Subscription) {
  if (!['ACTIVE', 'TRIALING'].includes(plan.status)) return plans.FREE;
  const base = Object.values(plans).find((p) => p.planCode === plan.planCode) ?? plans.FREE;
  return { ...base, maxDailyApplications: plan.dailyOverride ?? base.maxDailyApplications };
}
export function tomorrow() {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d;
}
export async function event(
  tx: Tx,
  userId: string,
  kind: string,
  description: string,
  delta: number,
  balance: number,
  externalEventId?: string,
) {
  const row = await tx.billingEvent.create({
    data: { userId, kind, description, delta, balance, externalEventId },
  });
  assertOwnership(userId, row);
}
// Caller holds the account row lock. Preserve existing balances when first adopting the ledger.
export async function refresh(tx: Tx, userId: string, plan: Subscription, credit: UsageCredit) {
  assertOwnership(userId, plan);
  assertOwnership(userId, credit);
  const where = { userId },
    now = new Date();
  // Paid access is renewed by a captured payment, never by a calendar reset.
  if (
    plan.provider &&
    !plan.complimentary &&
    plan.planCode !== 'FREE' &&
    plan.currentPeriodEnd &&
    plan.currentPeriodEnd <= now
  ) {
    Object.assign(
      plan,
      await tx.subscription.update({
        where,
        data: { planCode: 'FREE', status: 'PAST_DUE', dailyOverride: null },
      }),
    );
  }
  const allowance = tier(plan).monthlyAiCredits;
  if (!plan.currentPeriodEnd || plan.currentPeriodEnd <= now) {
    const first = !plan.currentPeriodEnd;
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const before = credit.aiCreditsRemaining;
    const monthlyUsed = first ? Math.max(0, allowance - before) : 0;
    const bonusRemaining = first ? Math.max(0, before - allowance) : credit.bonusRemaining;
    const balance = allowance - monthlyUsed + bonusRemaining;
    await tx.subscription.update({ where, data: { currentPeriodEnd: end } });
    credit = await tx.usageCredit.update({
      where,
      data: { aiCreditsRemaining: balance, monthlyUsed, bonusRemaining },
    });
    await event(
      tx,
      userId,
      first ? 'OPENING' : 'RENEWAL',
      first ? 'Opening balance' : 'Monthly allowance refreshed',
      first ? 0 : balance - before,
      balance,
    );
  }
  if (credit.dailyResetAt <= now) {
    credit = await tx.usageCredit.update({
      where,
      data: { dailyApplicationsUsed: 0, dailyResetAt: tomorrow() },
    });
    await event(tx, userId, 'DAILY_RESET', 'New UTC day', 0, credit.aiCreditsRemaining);
  }
  return credit;
}
export async function debit(tx: Tx, userId: string, amount: number, description: string) {
  if (!Number.isSafeInteger(amount) || amount < 1)
    throw new AppError(400, 'INVALID_DEBIT', 'Invalid credit amount');
  const where = { userId };
  const plan = await tx.subscription.findUnique({ where }),
    current = await tx.usageCredit.findUnique({ where });
  assertOwnership(userId, plan);
  assertOwnership(userId, current);
  const credit = await refresh(tx, userId, plan, current);
  if (credit.aiCreditsRemaining < amount) return false;
  const fromBonus = Math.max(0, amount - (credit.aiCreditsRemaining - credit.bonusRemaining));
  const updated = await tx.usageCredit.update({
    where,
    data: {
      aiCreditsRemaining: { decrement: amount },
      monthlyUsed: { increment: amount - fromBonus },
      bonusRemaining: { decrement: fromBonus },
    },
  });
  assertOwnership(userId, updated);
  await event(tx, userId, 'AI_USAGE', description, -amount, updated.aiCreditsRemaining);
  return true;
}
