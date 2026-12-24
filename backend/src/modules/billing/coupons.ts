import {
  PlanCode,
  getPlanBasePaise,
  type AdminCouponDto,
  type AdminCreateCouponDto,
  type BillingIntervalDto,
  type CouponValidateResponseDto,
} from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { AppError } from '../../utils/AppError.js';
import { db } from '../auth/session.js';
import { recordAdminAudit } from '../ai/controlCenter.js';
import { getConfiguredPlans } from './ledger.js';

export function computeCouponDiscount(
  basePaise: number,
  discountType: string,
  discountValue: number,
): number {
  const safeBase = Math.max(0, Math.trunc(basePaise));
  if (safeBase === 0) return 0;
  if (discountType === 'PERCENT') {
    const pct = Math.max(0, Math.min(100, discountValue));
    return Math.min(safeBase, Math.floor((safeBase * pct) / 100));
  }
  return Math.min(safeBase, Math.max(0, Math.trunc(discountValue)));
}

export async function validateCouponForPlan(params: {
  userId: string;
  code: string;
  planCode: PlanCode.PRO | PlanCode.SCALE;
  billingInterval?: BillingIntervalDto;
  basePaiseOverride?: number;
  tx?: Prisma.TransactionClient;
}): Promise<CouponValidateResponseDto & { couponId?: string }> {
  const client = params.tx ?? db();
  const normalizedCode = params.code.trim().toUpperCase();
  const liveTier =
    params.basePaiseOverride === undefined
      ? (await getConfiguredPlans(client))[params.planCode]
      : undefined;
  const basePaise =
    params.basePaiseOverride ??
    getPlanBasePaise(params.planCode, params.billingInterval ?? 'MONTHLY', liveTier);

  const coupon = await client.coupon.findUnique({ where: { code: normalizedCode } });
  if (!coupon || !coupon.active) {
    return {
      valid: false,
      code: normalizedCode,
      discountPaise: 0,
      finalSubtotalPaise: basePaise,
      reason: 'Coupon code is invalid or inactive.',
    };
  }
  if (coupon.expiresAt && coupon.expiresAt <= new Date()) {
    return {
      valid: false,
      code: normalizedCode,
      discountPaise: 0,
      finalSubtotalPaise: basePaise,
      reason: 'Coupon code has expired.',
    };
  }
  if (coupon.maxRedemptions !== null && coupon.redemptionCount >= coupon.maxRedemptions) {
    return {
      valid: false,
      code: normalizedCode,
      discountPaise: 0,
      finalSubtotalPaise: basePaise,
      reason: 'Coupon redemption limit has been reached.',
    };
  }
  const alreadyUsed = await client.couponRedemption.findUnique({
    where: { couponId_userId: { couponId: coupon.id, userId: params.userId } },
    select: { id: true },
  });
  if (alreadyUsed) {
    return {
      valid: false,
      code: normalizedCode,
      discountPaise: 0,
      finalSubtotalPaise: basePaise,
      reason: 'You have already redeemed this coupon.',
    };
  }

  const discountPaise = computeCouponDiscount(basePaise, coupon.discountType, coupon.discountValue);
  return {
    valid: true,
    couponId: coupon.id,
    code: coupon.code,
    discountType: coupon.discountType === 'PERCENT' ? 'PERCENT' : 'FIXED_PAISE',
    discountValue: coupon.discountValue,
    discountPaise,
    finalSubtotalPaise: Math.max(0, basePaise - discountPaise),
  };
}

export async function redeemCouponTx(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    code: string;
    invoiceId: string;
    discountPaise: number;
  },
): Promise<boolean> {
  const normalizedCode = params.code.trim().toUpperCase();
  const coupon = await tx.coupon.findUnique({ where: { code: normalizedCode } });
  if (!coupon || !coupon.active) return false;
  if (coupon.expiresAt && coupon.expiresAt <= new Date()) return false;

  const existing = await tx.couponRedemption.findUnique({
    where: { couponId_userId: { couponId: coupon.id, userId: params.userId } },
    select: { id: true },
  });
  if (existing) return false;

  if (coupon.maxRedemptions !== null) {
    const claimed = await tx.coupon.updateMany({
      where: {
        id: coupon.id,
        active: true,
        redemptionCount: { lt: coupon.maxRedemptions },
      },
      data: { redemptionCount: { increment: 1 } },
    });
    if (claimed.count === 0) return false;
  } else {
    await tx.coupon.update({
      where: { id: coupon.id },
      data: { redemptionCount: { increment: 1 } },
    });
  }

  await tx.couponRedemption.create({
    data: {
      couponId: coupon.id,
      userId: params.userId,
      invoiceId: params.invoiceId,
      discountPaise: Math.max(0, Math.trunc(params.discountPaise)),
    },
  });
  return true;
}

export async function createAdminCoupon(
  adminUserId: string,
  input: AdminCreateCouponDto,
): Promise<AdminCouponDto> {
  if (input.discountType === 'PERCENT' && (input.discountValue < 1 || input.discountValue > 99)) {
    throw new AppError(400, 'INVALID_COUPON', 'Percentage coupons must be between 1 and 99.');
  }
  const existing = await db().coupon.findUnique({ where: { code: input.code } });
  if (existing) {
    throw new AppError(409, 'COUPON_EXISTS', 'A coupon with this code already exists.');
  }
  const row = await db().coupon.create({
    data: {
      code: input.code,
      discountType: input.discountType,
      discountValue: input.discountValue,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      maxRedemptions: input.maxRedemptions ?? null,
      active: input.active ?? true,
    },
  });

  await recordAdminAudit({
    adminUserId,
    action: 'COUPON_CREATED',
    targetType: 'COUPON',
    targetId: row.id,
    summary: `Created coupon ${row.code} (${row.discountType}: ${row.discountValue})`,
  });

  return {
    id: row.id,
    code: row.code,
    discountType: row.discountType === 'PERCENT' ? 'PERCENT' : 'FIXED_PAISE',
    discountValue: row.discountValue,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    maxRedemptions: row.maxRedemptions,
    redemptionCount: row.redemptionCount,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listAdminCoupons(): Promise<AdminCouponDto[]> {
  const rows = await db().coupon.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    discountType: row.discountType === 'PERCENT' ? 'PERCENT' : 'FIXED_PAISE',
    discountValue: row.discountValue,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    maxRedemptions: row.maxRedemptions,
    redemptionCount: row.redemptionCount,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
  }));
}
