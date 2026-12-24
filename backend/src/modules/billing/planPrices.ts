import { randomUUID } from 'node:crypto';
import {
  BASE_PLAN_CATALOG,
  BillingInterval,
  PlanCode,
  PlanPriceItemSchema,
  getPlanBasePaise,
  type AdminUpdatePlanPriceDto,
  type BillingIntervalDto,
  type PlanPriceItemDto,
  type PlanTierDto,
} from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { AppError } from '../../utils/AppError.js';
import type { getPrismaClient } from '../../config/prisma.js';
import { db } from '../auth/session.js';

export type StoredPlanPriceRow = {
  planCode: string;
  billingInterval: string;
  amountPaise: number;
  active: boolean;
  updatedAt: Date;
};

export function parseBillingInterval(raw: string | null | undefined): BillingIntervalDto {
  const parsed = BillingInterval.safeParse(raw);
  return parsed.success ? parsed.data : 'MONTHLY';
}

const PRICE_SLOTS: ReadonlyArray<{
  planCode: PlanCode.PRO | PlanCode.SCALE;
  billingInterval: BillingIntervalDto;
  label: string;
}> = [
  { planCode: PlanCode.PRO, billingInterval: 'SPRINT', label: 'Job Sprint (30-day pass)' },
  { planCode: PlanCode.PRO, billingInterval: 'MONTHLY', label: 'Pro · Monthly' },
  { planCode: PlanCode.PRO, billingInterval: 'QUARTERLY', label: 'Pro · Quarterly' },
  { planCode: PlanCode.PRO, billingInterval: 'YEARLY', label: 'Pro · Yearly' },
  { planCode: PlanCode.SCALE, billingInterval: 'MONTHLY', label: 'Pro+ · Monthly' },
  { planCode: PlanCode.SCALE, billingInterval: 'QUARTERLY', label: 'Pro+ · Quarterly' },
  { planCode: PlanCode.SCALE, billingInterval: 'YEARLY', label: 'Pro+ · Yearly' },
];

export async function readPlanPricesSafe(
  client: Prisma.TransactionClient | NonNullable<ReturnType<typeof getPrismaClient>>,
): Promise<StoredPlanPriceRow[]> {
  const isTx = typeof (client as { $transaction?: unknown }).$transaction !== 'function';
  const hasRawExec =
    '$executeRawUnsafe' in client &&
    typeof (client as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === 'function';
  const useSavepoint = isTx && hasRawExec;
  if (useSavepoint) {
    await (client as Prisma.TransactionClient).$executeRawUnsafe('SAVEPOINT sp_plan_prices');
  }
  try {
    const rows = await client.planPrice.findMany({
      select: {
        planCode: true,
        billingInterval: true,
        amountPaise: true,
        active: true,
        updatedAt: true,
      },
    });
    if (useSavepoint) {
      await (client as Prisma.TransactionClient)
        .$executeRawUnsafe('RELEASE SAVEPOINT sp_plan_prices')
        .catch(() => {});
    }
    return rows;
  } catch {
    if (useSavepoint) {
      await (client as Prisma.TransactionClient)
        .$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_plan_prices')
        .catch(() => {});
    }
    return [];
  }
}

export function applyPriceRowsToTier(
  tier: PlanTierDto,
  rows: StoredPlanPriceRow[],
): PlanTierDto {
  if (tier.planCode === PlanCode.FREE) return tier;
  const activeForPlan = rows.filter((r) => r.planCode === tier.planCode && r.active);
  const byInterval = new Map(activeForPlan.map((r) => [r.billingInterval, r.amountPaise]));
  const monthly = byInterval.get('MONTHLY') ?? tier.monthlyPriceInrPaise;
  const quarterly = byInterval.get('QUARTERLY') ?? tier.quarterlyPriceInrPaise;
  const yearly = byInterval.get('YEARLY') ?? tier.yearlyPriceInrPaise;
  const sprint =
    tier.planCode === PlanCode.PRO
      ? (byInterval.get('SPRINT') ?? tier.sprintPriceInrPaise)
      : tier.sprintPriceInrPaise;
  return {
    ...tier,
    monthlyPriceInrPaise: monthly,
    quarterlyPriceInrPaise: quarterly,
    yearlyPriceInrPaise: yearly,
    sprintPriceInrPaise: sprint,
    draftMonthlyPriceInr:
      monthly !== undefined ? Math.round(monthly / 100) : tier.draftMonthlyPriceInr,
  };
}

export async function listAdminPlanPrices(
  client?: Prisma.TransactionClient | ReturnType<typeof getPrismaClient>,
): Promise<PlanPriceItemDto[]> {
  const dbClient = client ?? db();
  const rows = dbClient ? await readPlanPricesSafe(dbClient) : [];
  const byKey = new Map(rows.map((r) => [`${r.planCode}:${r.billingInterval}`, r]));
  return PRICE_SLOTS.map((slot) => {
    const existing = byKey.get(`${slot.planCode}:${slot.billingInterval}`);
    const defaultAmountPaise = getPlanBasePaise(slot.planCode, slot.billingInterval);
    const active = existing ? existing.active : true;
    return PlanPriceItemSchema.parse({
      planCode: slot.planCode,
      billingInterval: slot.billingInterval,
      label: slot.label,
      amountPaise: existing && active ? existing.amountPaise : defaultAmountPaise,
      defaultAmountPaise,
      active,
      isCustom: Boolean(existing && active && existing.amountPaise !== defaultAmountPaise),
      updatedAt: existing ? existing.updatedAt.toISOString() : null,
    });
  });
}

export async function updateAdminPlanPrice(
  adminUserId: string,
  input: AdminUpdatePlanPriceDto,
): Promise<PlanPriceItemDto[]> {
  if (input.billingInterval === 'SPRINT' && input.planCode !== PlanCode.PRO) {
    throw new AppError(400, 'INVALID_PRICE_SLOT', 'Job Sprint is only available on Pro.');
  }
  const previous = await db().planPrice.findUnique({
    where: {
      planCode_billingInterval: {
        planCode: input.planCode,
        billingInterval: input.billingInterval,
      },
    },
  });
  const active = input.active ?? true;
  await db().planPrice.upsert({
    where: {
      planCode_billingInterval: {
        planCode: input.planCode,
        billingInterval: input.billingInterval,
      },
    },
    create: {
      planCode: input.planCode,
      billingInterval: input.billingInterval,
      amountPaise: input.amountPaise,
      active,
      updatedByAdminId: adminUserId,
    },
    update: {
      amountPaise: input.amountPaise,
      active,
      updatedByAdminId: adminUserId,
    },
  });

  await db().adminAuditEvent.create({
    data: {
      id: randomUUID(),
      adminUserId,
      action: 'PLAN_PRICE_UPDATED',
      targetType: 'PLAN_PRICE',
      targetId: `${input.planCode}:${input.billingInterval}`,
      summary: `Updated ${input.planCode} (${input.billingInterval}) from ${previous?.amountPaise ?? getPlanBasePaise(input.planCode, input.billingInterval)} to ${input.amountPaise} paise (active=${active})`.slice(
        0,
        300,
      ),
    },
  });

  return listAdminPlanPrices();
}

export { BASE_PLAN_CATALOG };
