import { createHmac, randomBytes } from 'node:crypto';
import type { ReferralOverviewDto } from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { db } from '../auth/session.js';
import { serial } from '../applications/applications.service.js';
import { initialize } from '../job-preferences/preferences.service.js';
import { clawbackBonusCredits, grantBonusCredits } from './ledger.js';

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'yopmail.com',
  'trashmail.com',
  'throwawaymail.com',
  'dispostable.com',
  'getnada.com',
  'fakeinbox.com',
  'sharklasers.com',
  'maildrop.cc',
  'mintemail.com',
  'emailondeck.com',
  'burnermail.io',
]);

export function normalizeEmailCanonical(rawEmail: string): string {
  const clean = rawEmail.trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at <= 0) return clean;
  let local = clean.slice(0, at);
  let domain = clean.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  const plusIdx = local.indexOf('+');
  if (plusIdx > 0) local = local.slice(0, plusIdx);
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

export function isDisposableEmail(rawEmail: string): boolean {
  const at = rawEmail.trim().toLowerCase().lastIndexOf('@');
  if (at < 0) return false;
  return DISPOSABLE_EMAIL_DOMAINS.has(rawEmail.trim().toLowerCase().slice(at + 1));
}

export function hashAbuseSignal(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update('referral:' + trimmed)
    .digest('hex');
}

function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  return `${local.slice(0, 1)}***@${domain}`;
}

function generateCandidateCode(): string {
  return 'JP' + randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
}

export async function ensureReferralCode(userId: string): Promise<string> {
  const existing = await db().referralCode.findUnique({ where: { userId } });
  if (existing) return existing.code;

  for (let i = 0; i < 6; i++) {
    const code = generateCandidateCode();
    try {
      const created = await db().referralCode.create({
        data: { userId, code },
      });
      return created.code;
    } catch (err) {
      const codeErr = (err as { code?: string })?.code;
      if (codeErr === 'P2002') {
        const retryExisting = await db().referralCode.findUnique({ where: { userId } });
        if (retryExisting) return retryExisting.code;
        continue;
      }
      throw err;
    }
  }
  throw new AppError(500, 'REFERRAL_CODE_ERROR', 'Could not allocate referral code.');
}

export async function settleMaturedReferrals(limit = 50): Promise<number> {
  const now = new Date();
  const candidates = await db().referral.findMany({
    where: {
      status: 'QUALIFIED',
      matureAt: { lte: now },
    },
    orderBy: { matureAt: 'asc' },
    take: limit,
    select: { id: true },
  });

  let rewarded = 0;
  for (const item of candidates) {
    const current = await db().referral.findUnique({
      where: { id: item.id },
      include: {
        referee: { select: { id: true, emailVerified: true, deletedAt: true } },
        referrer: { select: { id: true, deletedAt: true } },
      },
    });
    if (
      !current ||
      current.status !== 'QUALIFIED' ||
      !current.referee.emailVerified ||
      current.referee.deletedAt ||
      current.referrer.deletedAt
    ) {
      continue;
    }

    // Lock the referrer and referee in UUID order to prevent deadlocks.
    const [firstId, secondId] =
      current.referrerUserId <= current.refereeUserId
        ? [current.referrerUserId, current.refereeUserId]
        : [current.refereeUserId, current.referrerUserId];
    let settled = false;
    await db().$transaction(
      async (tx) => {
        const ref = await tx.referral.findUnique({ where: { id: current.id } });
        if (!ref || ref.status !== 'QUALIFIED') return;
        await initialize(tx, firstId);
        if (secondId !== firstId) await initialize(tx, secondId);

        const claim = await tx.referral.updateMany({
          where: { id: ref.id, status: 'QUALIFIED' },
          data: { status: 'REWARDED', rewardedAt: new Date() },
        });
        if (claim.count === 0) return;

        await grantBonusCredits(
          tx,
          ref.referrerUserId,
          ref.bonusCredits,
          'REFERRAL_BONUS',
          'Referral bonus · friend upgraded',
          `referral:reward:referrer:${ref.id}`,
        );
        await grantBonusCredits(
          tx,
          ref.refereeUserId,
          ref.bonusCredits,
          'REFERRAL_BONUS',
          'Referral welcome bonus',
          `referral:reward:referee:${ref.id}`,
        );
        settled = true;
      },
      { timeout: 15000 },
    );
    if (settled) rewarded++;
  }
  return rewarded;
}

export async function getReferralOverview(userId: string): Promise<ReferralOverviewDto> {
  await settleMaturedReferrals(10);
  const code = await ensureReferralCode(userId);
  const monthStart = new Date(
    Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1),
  );

  const [sent, received, rewardsThisMonth] = await Promise.all([
    db().referral.findMany({
      where: { referrerUserId: userId },
      include: { referee: { select: { email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    db().referral.findUnique({
      where: { refereeUserId: userId },
      select: { code: true, status: true, matureAt: true },
    }),
    db().referral.count({
      where: {
        referrerUserId: userId,
        status: { in: ['QUALIFIED', 'REWARDED'] },
        createdAt: { gte: monthStart },
      },
    }),
  ]);

  let pendingCount = 0;
  let rewardedCount = 0;
  let reversedCount = 0;
  let blockedCount = 0;
  let totalCreditsEarned = 0;

  for (const row of sent) {
    if (row.status === 'PENDING' || row.status === 'QUALIFIED') pendingCount++;
    else if (row.status === 'REWARDED') {
      rewardedCount++;
      totalCreditsEarned += row.bonusCredits;
    } else if (row.status === 'REVERSED') reversedCount++;
    else if (row.status === 'BLOCKED') blockedCount++;
  }

  return {
    code,
    referralLink: `${env.APP_BASE_URL.replace(/\/$/, '')}/signup?ref=${encodeURIComponent(code)}`,
    bonusCreditsPerReferral: env.REFERRAL_BONUS_CREDITS,
    monthlyRewardCap: env.REFERRAL_MONTHLY_CAP,
    rewardsThisMonth,
    totalReferred: sent.length,
    pendingCount,
    rewardedCount,
    reversedCount,
    blockedCount,
    totalCreditsEarned,
    appliedByUser: received
      ? {
          code: received.code,
          status: received.status as ReferralOverviewDto['recentReferrals'][number]['status'],
          matureAt: received.matureAt ? received.matureAt.toISOString() : null,
        }
      : null,
    recentReferrals: sent.map((row) => ({
      id: row.id,
      status: row.status as ReferralOverviewDto['recentReferrals'][number]['status'],
      maskedRefereeEmail: maskEmail(row.referee?.email),
      blockReason: row.blockReason,
      bonusCredits: row.bonusCredits,
      matureAt: row.matureAt ? row.matureAt.toISOString() : null,
      rewardedAt: row.rewardedAt ? row.rewardedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function applyReferralCode(
  userId: string,
  rawCode: string,
  rawIp?: string,
  rawDeviceId?: string,
) {
  const code = rawCode.trim().toUpperCase();
  const referee = await db().user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, email: true, deletedAt: true },
  });
  if (referee.deletedAt) {
    throw new AppError(403, 'ACCOUNT_DELETED', 'Account is not active.');
  }
  if (isDisposableEmail(referee.email)) {
    throw new AppError(
      400,
      'DISPOSABLE_EMAIL',
      'Disposable email addresses are not eligible for referrals.',
    );
  }

  const alreadyApplied = await db().referral.findUnique({
    where: { refereeUserId: userId },
    select: { id: true },
  });
  if (alreadyApplied) {
    throw new AppError(409, 'REFERRAL_ALREADY_APPLIED', 'A referral code has already been applied.');
  }

  const ownerRecord = await db().referralCode.findUnique({
    where: { code },
    include: { user: { select: { id: true, email: true, deletedAt: true } } },
  });
  if (!ownerRecord || ownerRecord.user.deletedAt) {
    throw new AppError(404, 'REFERRAL_NOT_FOUND', 'Referral code not found.');
  }
  if (ownerRecord.userId === userId) {
    throw new AppError(400, 'SELF_REFERRAL', 'You cannot apply your own referral code.');
  }
  if (
    normalizeEmailCanonical(ownerRecord.user.email) === normalizeEmailCanonical(referee.email)
  ) {
    throw new AppError(
      400,
      'SELF_REFERRAL',
      'Self-referral using an email alias is not permitted.',
    );
  }
  if (isDisposableEmail(ownerRecord.user.email)) {
    throw new AppError(400, 'DISPOSABLE_EMAIL', 'Referrer email domain is not eligible.');
  }

  const ipHash = hashAbuseSignal(rawIp);
  const deviceHash = hashAbuseSignal(rawDeviceId);
  const lookback = new Date(Date.now() - 30 * 86_400_000);

  if (deviceHash) {
    const duplicateDevice = await db().referral.findFirst({
      where: {
        referrerUserId: ownerRecord.userId,
        deviceHash,
        createdAt: { gte: lookback },
      },
      select: { id: true },
    });
    if (duplicateDevice) {
      throw new AppError(
        409,
        'REFERRAL_DUPLICATE_SIGNAL',
        'Referral blocked by anti-abuse checks (shared device within 30 days).',
      );
    }
  }
  if (ipHash) {
    const ipCount = await db().referral.count({
      where: {
        referrerUserId: ownerRecord.userId,
        ipHash,
        createdAt: { gte: lookback },
        ...(deviceHash ? { OR: [{ deviceHash: null }, { deviceHash }] } : {}),
      },
    });
    const maxSameIp = deviceHash ? 2 : 0;
    if (ipCount > maxSameIp) {
      throw new AppError(
        409,
        'REFERRAL_DUPLICATE_SIGNAL',
        'Referral blocked by anti-abuse checks (shared IP within 30 days).',
      );
    }
  }

  await db().referral.create({
    data: {
      referrerUserId: ownerRecord.userId,
      refereeUserId: userId,
      code,
      status: 'PENDING',
      bonusCredits: env.REFERRAL_BONUS_CREDITS,
      ipHash,
      deviceHash,
    },
  });

  return getReferralOverview(userId);
}

export async function qualifyReferralOnPayment(
  tx: Prisma.TransactionClient,
  refereeUserId: string,
  qualifyingEventId: string,
) {
  const ref = await tx.referral.findUnique({
    where: { refereeUserId },
    include: {
      referee: { select: { email: true, emailVerified: true } },
      referrer: { select: { email: true, deletedAt: true } },
    },
  });
  if (!ref || ref.status !== 'PENDING') return null;

  if (!ref.referee.emailVerified || ref.referrer.deletedAt) {
    return null;
  }

  if (
    normalizeEmailCanonical(ref.referrer.email) === normalizeEmailCanonical(ref.referee.email) ||
    isDisposableEmail(ref.referee.email)
  ) {
    return tx.referral.update({
      where: { id: ref.id },
      data: { status: 'BLOCKED', blockReason: 'ABUSE_CHECK_FAILED' },
    });
  }

  // Serialize qualification per referrer so parallel payments cannot both slip under the cap.
  await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${ref.referrerUserId}::uuid FOR UPDATE`;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const holdMs = env.REFERRAL_HOLD_DAYS * 86_400_000;
  // The cap counts referrals that QUALIFIED this month (matureAt = qualifiedAt + hold),
  // not when the code was applied, so old pending referrals can't bypass it.
  const monthlyCount = await tx.referral.count({
    where: {
      referrerUserId: ref.referrerUserId,
      status: { in: ['QUALIFIED', 'REWARDED'] },
      matureAt: { gte: new Date(monthStart.getTime() + holdMs) },
    },
  });

  if (monthlyCount >= env.REFERRAL_MONTHLY_CAP) {
    return tx.referral.update({
      where: { id: ref.id },
      data: { status: 'BLOCKED', blockReason: 'MONTHLY_CAP_REACHED' },
    });
  }

  const matureAt = new Date(now.getTime() + holdMs);
  return tx.referral.update({
    where: { id: ref.id },
    data: {
      status: 'QUALIFIED',
      qualifyingEventId,
      matureAt,
    },
  });
}

export async function reverseReferralForRefund(refereeUserId: string) {
  const ref = await db().referral.findUnique({
    where: { refereeUserId },
  });
  if (!ref || (ref.status !== 'QUALIFIED' && ref.status !== 'REWARDED')) {
    return null;
  }

  if (ref.status === 'QUALIFIED') {
    return db().referral.update({
      where: { id: ref.id },
      data: { status: 'REVERSED', reversedAt: new Date() },
    });
  }

  const [firstId, secondId] =
    ref.referrerUserId <= ref.refereeUserId
      ? [ref.referrerUserId, ref.refereeUserId]
      : [ref.refereeUserId, ref.referrerUserId];
  return db().$transaction(
    async (tx) => {
      const current = await tx.referral.findUnique({ where: { id: ref.id } });
      if (!current || current.status !== 'REWARDED') return current;

      await initialize(tx, firstId);
      if (secondId !== firstId) await initialize(tx, secondId);

      const updated = await tx.referral.updateMany({
        where: { id: current.id, status: 'REWARDED' },
        data: { status: 'REVERSED', reversedAt: new Date() },
      });
      if (updated.count === 0) return current;

      await clawbackBonusCredits(
        tx,
        current.referrerUserId,
        current.bonusCredits,
        'REFERRAL_REVERSAL',
        'Referral bonus reversed after refund',
        `referral:reverse:referrer:${current.id}`,
      );
      await clawbackBonusCredits(
        tx,
        current.refereeUserId,
        current.bonusCredits,
        'REFERRAL_REVERSAL',
        'Referral welcome bonus reversed after refund',
        `referral:reverse:referee:${current.id}`,
      );
      return tx.referral.findUnique({ where: { id: current.id } });
    },
    { timeout: 15000 },
  );
}

export async function triggerImmediateReferralSettlementForUser(userId: string) {
  return serial(userId, async () => {
    // Reuses bounded queue-free settlement.
    return settleMaturedReferrals(10);
  });
}
