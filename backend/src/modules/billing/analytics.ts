import {
  PlanCode,
  type AdminCostPerUserResponseDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { db } from '../auth/session.js';

export async function getAdminCostPerUserAnalytics(
  page = 1,
  limit = 25,
): Promise<AdminCostPerUserResponseDto> {
  const windowDays = 30;
  const safePage = Math.max(1, Math.trunc(page));
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const since = new Date(Date.now() - windowDays * 86_400_000);
  const client = db();

  const [totalUsers, users, invoices, creditNotes, aiLogs, aiLedger, planCounts] =
    await Promise.all([
      client.user.count({ where: { deletedAt: null } }),
      client.user.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          email: true,
          subscription: { select: { planCode: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
      }),
      client.invoice.findMany({
        where: { createdAt: { gte: since } },
        select: { userId: true, planCode: true, totalPaise: true },
      }),
      client.creditNote.findMany({
        where: { createdAt: { gte: since } },
        select: {
          userId: true,
          totalPaise: true,
          invoice: { select: { planCode: true } },
        },
      }),
      client.aiRequestLog.groupBy({
        by: ['userId'],
        where: { createdAt: { gte: since }, userId: { not: null } },
        _count: { _all: true },
        _sum: { estimatedCostUsd: true },
      }),
      client.aiOperationLedger.groupBy({
        by: ['userId'],
        where: {
          createdAt: { gte: since },
          status: { in: ['CHARGED', 'SETTLED'] },
        },
        _sum: { creditsCharged: true },
      }),
      client.subscription.groupBy({
        by: ['planCode'],
        _count: { _all: true },
      }),
    ]);

  const userPlanRows = await client.subscription.findMany({
    select: { userId: true, planCode: true },
  });
  const planByUserId = new Map<string, PlanCode>();
  for (const row of userPlanRows) {
    planByUserId.set(
      row.userId,
      row.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : row.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE,
    );
  }

  const aiByUser = new Map<string, { requests: number; costUsd: number }>();
  for (const row of aiLogs) {
    if (!row.userId) continue;
    aiByUser.set(row.userId, {
      requests: row._count._all,
      costUsd: Number((row._sum.estimatedCostUsd ?? 0).toFixed(6)),
    });
  }

  const creditsByUser = new Map<string, number>();
  for (const row of aiLedger) {
    creditsByUser.set(row.userId, row._sum.creditsCharged ?? 0);
  }

  const grossByUser = new Map<string, number>();
  const grossByPlan = new Map<PlanCode, number>([
    [PlanCode.FREE, 0],
    [PlanCode.PRO, 0],
    [PlanCode.SCALE, 0],
  ]);
  for (const inv of invoices) {
    const code =
      inv.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : inv.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    grossByPlan.set(code, (grossByPlan.get(code) ?? 0) + inv.totalPaise);
    if (inv.userId) {
      grossByUser.set(inv.userId, (grossByUser.get(inv.userId) ?? 0) + inv.totalPaise);
    }
  }

  const refundByUser = new Map<string, number>();
  const refundByPlan = new Map<PlanCode, number>([
    [PlanCode.FREE, 0],
    [PlanCode.PRO, 0],
    [PlanCode.SCALE, 0],
  ]);
  for (const cn of creditNotes) {
    const code =
      cn.invoice?.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : cn.invoice?.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    refundByPlan.set(code, (refundByPlan.get(code) ?? 0) + cn.totalPaise);
    if (cn.userId) {
      refundByUser.set(cn.userId, (refundByUser.get(cn.userId) ?? 0) + cn.totalPaise);
    }
  }

  const activeByPlan = new Map<PlanCode, number>([
    [PlanCode.FREE, 0],
    [PlanCode.PRO, 0],
    [PlanCode.SCALE, 0],
  ]);
  for (const row of planCounts) {
    const code =
      row.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : row.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    activeByPlan.set(code, row._count._all);
  }

  const aiReqByPlan = new Map<PlanCode, number>([
    [PlanCode.FREE, 0],
    [PlanCode.PRO, 0],
    [PlanCode.SCALE, 0],
  ]);
  const aiUsdByPlan = new Map<PlanCode, number>([
    [PlanCode.FREE, 0],
    [PlanCode.PRO, 0],
    [PlanCode.SCALE, 0],
  ]);
  for (const [uid, stats] of aiByUser.entries()) {
    const code = planByUserId.get(uid) ?? PlanCode.FREE;
    aiReqByPlan.set(code, (aiReqByPlan.get(code) ?? 0) + stats.requests);
    aiUsdByPlan.set(code, (aiUsdByPlan.get(code) ?? 0) + stats.costUsd);
  }

  const rate = env.USD_TO_INR_PAISE;
  const byPlan = [PlanCode.FREE, PlanCode.PRO, PlanCode.SCALE].map((planCode) => {
    const gross = grossByPlan.get(planCode) ?? 0;
    const refunded = refundByPlan.get(planCode) ?? 0;
    const net = gross - refunded;
    const aiUsd = Number((aiUsdByPlan.get(planCode) ?? 0).toFixed(4));
    const aiPaise = Math.round(aiUsd * rate);
    return {
      planCode,
      activeUsers: activeByPlan.get(planCode) ?? 0,
      grossRevenuePaise: gross,
      refundedPaise: refunded,
      netRevenuePaise: net,
      aiRequests30d: aiReqByPlan.get(planCode) ?? 0,
      aiCostUsd30d: aiUsd,
      aiCostPaiseApprox: aiPaise,
      estimatedMarginPaise: net - aiPaise,
    };
  });

  const items = users.map((user) => {
    const rawCode = user.subscription?.planCode;
    const planCode =
      rawCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : rawCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE;
    const gross = grossByUser.get(user.id) ?? 0;
    const refunded = refundByUser.get(user.id) ?? 0;
    const net = gross - refunded;
    const ai = aiByUser.get(user.id) ?? { requests: 0, costUsd: 0 };
    const aiPaise = Math.round(ai.costUsd * rate);
    return {
      userId: user.id,
      email: user.email,
      planCode,
      netRevenue30dPaise: net,
      aiRequests30d: ai.requests,
      aiCostUsd30d: ai.costUsd,
      creditsUsed30d: creditsByUser.get(user.id) ?? 0,
      marginPaiseApprox: net - aiPaise,
    };
  });

  return {
    windowDays,
    usdToInrPaiseRate: rate,
    byPlan,
    items,
    total: totalUsers,
    page: safePage,
    limit: safeLimit,
  };
}
