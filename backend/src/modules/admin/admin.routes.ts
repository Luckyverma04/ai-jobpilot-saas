import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  AccessSchema,
  AdminCreateCouponSchema,
  AdminDecideRefundRequestSchema,
  AdminJobReportActionSchema,
  AdminJobReportQuerySchema,
  AdminQuerySchema,
  AdminRetryCheckpointsSchema,
  AdminPageSchema,
  AdminOverviewSchema,
  AdminUpdatePlanPriceSchema,
  CreateGeminiKeySchema,
  SetAiProviderKeySchema,
  TestGeminiAlertSchema,
  UpdateAiGlobalSettingsSchema,
  UpdateAiProviderSchema,
  UpdateGeminiKeySchema,
  UpdatePlanAllowancesSchema,
  type AccessDto,
  type AdminQuery,
} from '@jobpilot/shared';
import { Prisma } from '@prisma/client';
import { actor, db, isAdmin, lock, requireAdmin, requireAuth } from '../auth/session.js';
import { event, getConfiguredPlans, resolvePlanTier } from '../billing/ledger.js';
import { clampTrialToBonusInTx } from '../billing/trialCredits.js';
import { initialize } from '../job-preferences/preferences.service.js';
import { contains } from '../jobs/jobs.service.js';
import {
  keyAction,
  addGeminiPoolKey,
  deleteGeminiPoolKey,
  getAiControlCenterOverview,
  recordAdminAudit,
  setProviderApiKey,
  testProviderConnection,
  triggerTestGeminiAlert,
  updateGeminiPoolKey,
  updateGlobalAiSettings,
  updatePlanAllowances,
  updateProviderConfig,
} from '../ai/controlCenter.js';
import { adminRetryFailedAiCheckpoints } from '../ai/checkpoints.js';
import { checkSystemHealth } from '../health/health.service.js';
import { health as redisHealth } from '../../queues/redis.js';
import { footprintReport } from './activity.js';
import { getAdminAnalyticsFunnel, getAdminRetentionAnalytics } from '../analytics/analytics.events.js';
import { getFreeLimitsReport } from '../monitoring/limits.js';
import { getMetricsSnapshot } from '../monitoring/metrics.js';
import { getReconciliationReport } from '../billing/invoices.js';
import { getPaymentsMode } from '../billing/paymentMode.js';
import { getLatestRazorpayReconcile, runRazorpayReconcileNow } from '../billing/reconcile.js';
import { getAdminCostPerUserAnalytics } from '../billing/analytics.js';
import { createAdminCoupon, listAdminCoupons } from '../billing/coupons.js';
import { listAdminPlanPrices, updateAdminPlanPrice } from '../billing/planPrices.js';
import { adminDecideRefundRequest, adminListRefundRequests } from '../billing/refunds.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { ingestionRouter } from '../ingestion/ingestion.routes.js';
import { listReports, resolveReport } from '../jobs/reports.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';

export { requireAdmin };
const forbidden = () => new AppError(403, 'ADMIN_ONLY', 'Administrator access required');
export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);
adminRouter.use('/ingestion', ingestionRouter);

adminRouter.get(
  '/overview',
  endpoint(async () => {
    const c = db(),
      where = { deletedAt: null };
    const [totalUsers, proUsers, scaleUsers, complimentaryUsers, totalApplications] =
      await c.$transaction([
        c.user.count({ where }),
        c.user.count({ where: { ...where, subscription: { planCode: 'PRO' } } }),
        c.user.count({ where: { ...where, subscription: { planCode: 'SCALE' } } }),
        c.user.count({ where: { ...where, subscription: { complimentary: true } } }),
        c.application.count(),
      ]);
    return AdminOverviewSchema.parse({
      totalUsers,
      proUsers,
      scaleUsers,
      complimentaryUsers,
      totalApplications,
    });
  }),
);

async function users({ page, limit, search, planCode }: AdminQuery) {
  const c = db(),
    where = {
      deletedAt: null,
      AND: [
        ...(search ? [{ OR: [{ email: contains(search) }, { fullName: contains(search) }] }] : []),
        ...(planCode
          ? [
              {
                OR: [
                  { subscription: { planCode } },
                  ...(planCode === 'FREE' ? [{ subscription: null }] : []),
                ],
              },
            ]
          : []),
      ],
    };
  const [total, rows, catalog] = await Promise.all([
    c.user.count({ where }),
    c.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        fullName: true,
        email: true,
        accountStatus: true,
        subscription: true,
        usageCredit: true,
        jobPreference: { select: { userId: true, maxApplicationsPerDay: true } },
        _count: { select: { applications: true } },
      },
    }),
    getConfiguredPlans(c),
  ]);
  const items = rows.map(
    ({
      id,
      fullName,
      email,
      accountStatus,
      subscription: p,
      usageCredit: u,
      jobPreference: j,
      _count,
    }) => {
      for (const owned of [p, u, j]) if (owned) assertOwnership(id, owned);
      const plan = p
        ? resolvePlanTier(p, catalog)
        : resolvePlanTier(
            {
              id: '',
              userId: id,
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
      const expired = p?.currentPeriodEnd && p.currentPeriodEnd <= new Date();
      const activeDay = u && u.dailyResetAt > new Date();
      return {
        id,
        fullName,
        email,
        accountStatus,
        planCode: plan.planCode,
        complimentary: p?.complimentary ?? false,
        aiCreditsRemaining: expired
          ? plan.monthlyAiCredits + (u?.bonusRemaining ?? 0)
          : (u?.aiCreditsRemaining ?? plan.monthlyAiCredits),
        dailyApplicationsUsed: activeDay ? u.dailyApplicationsUsed : 0,
        maxApplicationsPerDay: Math.min(
          j?.maxApplicationsPerDay ?? plan.maxDailyApplications,
          plan.maxDailyApplications,
        ),
        applicationCount: _count.applications,
        currentPeriodEnd: p?.currentPeriodEnd?.toISOString() ?? null,
        dailySearchesUsed: activeDay ? u.dailySearchesUsed : 0,
        dailyMatchRunsUsed: activeDay ? u.dailyMatchRunsUsed : 0,
        adminNote: p?.adminNote ?? null,
        entitlementOverrides:
          p?.entitlementOverrides && typeof p.entitlementOverrides === 'object'
            ? p.entitlementOverrides
            : null,
      };
    },
  );
  return AdminPageSchema.parse({ total, page, limit, items });
}

adminRouter.get(
  '/job-reports',
  endpoint(async (req) => listReports(AdminJobReportQuerySchema.parse(req.query))),
);
adminRouter.patch(
  '/job-reports/:id',
  endpoint(async (req) =>
    resolveReport(
      actor(req).id,
      z.string().uuid().parse(req.params.id),
      AdminJobReportActionSchema.parse(req.body).action,
    ),
  ),
);
adminRouter.get(
  '/footprint',
  endpoint(async (req) => footprintReport(req)),
);

adminRouter.get(
  '/users',
  endpoint(async (req) => users(AdminQuerySchema.parse(req.query))),
);

async function access(admin: string, userId: string, q: AccessDto) {
  if (admin === userId && q.accountStatus === 'SUSPENDED')
    throw new AppError(400, 'SELF_SUSPEND', 'You cannot suspend yourself');
  return db().$transaction(
    async (tx) => {
      for (const id of [...new Set([admin, userId])].sort()) {
        const user = await lock(tx, id, id !== admin);
        if (id === admin && !isAdmin(user)) throw forbidden();
      }
      const where = { userId };
      await initialize(tx, userId);
      const catalog = await getConfiguredPlans(tx);

      const resolvedExpiry =
        q.durationDays !== undefined
          ? new Date(Date.now() + q.durationDays * 86400000)
          : q.currentPeriodEnd !== undefined
            ? q.currentPeriodEnd
              ? new Date(q.currentPeriodEnd)
              : null
            : undefined;

      const p = await tx.subscription.update({
        where,
        data: {
          ...(q.planCode
            ? {
                planCode: q.planCode,
                provider: null,
                providerSubscriptionId: null,
                providerCustomerId: null,
                providerPaymentId: null,
                providerOrderId: null,
                complimentary: q.complimentary ?? q.planCode !== 'FREE',
                status: 'ACTIVE',
                dailyOverride: null,
                grantedByAdminId: admin,
              }
            : {}),
          ...(q.complimentary !== undefined && !q.planCode
            ? { complimentary: q.complimentary, grantedByAdminId: admin }
            : {}),
          ...(resolvedExpiry !== undefined ? { currentPeriodEnd: resolvedExpiry } : {}),
          ...(q.adminNote !== undefined ? { adminNote: q.adminNote } : {}),
          ...(q.entitlementOverrides !== undefined
            ? {
                entitlementOverrides:
                  q.entitlementOverrides === null
                    ? Prisma.DbNull
                    : (q.entitlementOverrides as Prisma.InputJsonObject),
              }
            : {}),
          ...(q.maxApplicationsPerDay !== undefined
            ? { dailyOverride: q.maxApplicationsPerDay }
            : {}),
        },
      });
      assertOwnership(userId, p);
      const plan = resolvePlanTier(p, catalog);
      const u = await tx.usageCredit.findUniqueOrThrow({ where });
      assertOwnership(userId, u);
      let monthlyUsed = u.monthlyUsed,
        bonusRemaining = u.bonusRemaining + (q.addCredits ?? 0);
      if (q.aiCreditsRemaining !== undefined) {
        monthlyUsed = Math.max(0, plan.monthlyAiCredits - q.aiCreditsRemaining);
        bonusRemaining = Math.max(0, q.aiCreditsRemaining - plan.monthlyAiCredits);
      }
      const balance = Math.max(0, plan.monthlyAiCredits - monthlyUsed) + bonusRemaining;
      if (balance > 1000000) throw new AppError(400, 'CREDIT_LIMIT', 'Balance exceeds one million');
      await tx.usageCredit.update({
        where,
        data: { monthlyUsed, bonusRemaining, aiCreditsRemaining: balance },
      });
      await clampTrialToBonusInTx(tx, userId);
      if (
        q.planCode ||
        q.maxApplicationsPerDay !== undefined ||
        q.entitlementOverrides !== undefined
      )
        await tx.jobPreference.update({
          where,
          data: { maxApplicationsPerDay: plan.maxDailyApplications },
        });
      if (q.accountStatus)
        await tx.user.update({ where: { id: userId }, data: { accountStatus: q.accountStatus } });
      if (q.accountStatus === 'SUSPENDED')
        await tx.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      const sanitizedPatch = { ...q, adminNote: q.adminNote ? '[updated]' : q.adminNote };
      await event(
        tx,
        userId,
        'ADMIN_ACCESS',
        admin + ' ' + JSON.stringify(sanitizedPatch),
        balance - u.aiCreditsRemaining,
        balance,
      );
      await tx.adminAuditEvent.create({
        data: {
          id: randomUUID(),
          adminUserId: admin,
          action: 'USER_ACCESS_UPDATE',
          targetType: 'USER',
          targetId: userId,
          summary: `Updated user access (${Object.keys(q).join(', ')})`,
        },
      });
      await tx.notification.create({
        data: {
          userId,
          title: 'Account access updated',
          body: [
            q.accountStatus,
            q.planCode && plan.name + ' plan',
            q.maxApplicationsPerDay !== undefined
              ? plan.maxDailyApplications + ' applications per day'
              : null,
            balance + ' AI credits available',
          ]
            .filter(Boolean)
            .join(' · '),
        },
      });
      return { updated: true };
    },
    { timeout: 15000 },
  );
}

adminRouter.patch(
  '/users/:targetUserId/access',
  endpoint(async (req) =>
    access(
      actor(req).id,
      z.string().uuid().parse(req.params.targetUserId).toLowerCase(),
      AccessSchema.parse(req.body),
    ),
  ),
);

adminRouter.get(
  '/ai/overview',
  endpoint(async () => getAiControlCenterOverview()),
);

adminRouter.post(
  '/ai/providers/:vendor/key',
  endpoint(async (req) =>
    setProviderApiKey(
      req,
      actor(req).id,
      req.params.vendor ?? '',
      SetAiProviderKeySchema.parse(req.body),
    ),
  ),
);

adminRouter.patch(
  '/ai/providers/:vendor',
  endpoint(async (req) =>
    updateProviderConfig(
      req,
      actor(req).id,
      req.params.vendor ?? '',
      UpdateAiProviderSchema.parse(req.body),
    ),
  ),
);

adminRouter.post(
  '/ai/providers/:vendor/test',
  endpoint(async (req) => {
    const body = z
      .strictObject({ model: z.string().trim().min(1).max(200).optional() })
      .parse(req.body ?? {});
    return testProviderConnection(actor(req).id, req.params.vendor ?? '', body.model);
  }),
);

adminRouter.patch(
  '/ai/settings',
  endpoint(async (req) =>
    updateGlobalAiSettings(req, actor(req).id, UpdateAiGlobalSettingsSchema.parse(req.body)),
  ),
);

adminRouter.patch(
  '/ai/plan-allowances',
  endpoint(async (req) =>
    updatePlanAllowances(actor(req).id, UpdatePlanAllowancesSchema.parse(req.body)),
  ),
);

adminRouter.post(
  '/ai/gemini-keys',
  endpoint(async (req) =>
    addGeminiPoolKey(req, actor(req).id, CreateGeminiKeySchema.parse(req.body)),
  ),
);

adminRouter.patch(
  '/ai/gemini-keys/:keyId',
  endpoint(async (req) =>
    updateGeminiPoolKey(
      req,
      actor(req).id,
      z.string().uuid().parse(req.params.keyId),
      UpdateGeminiKeySchema.parse(req.body),
    ),
  ),
);

adminRouter.delete(
  '/ai/gemini-keys/:keyId',
  endpoint(async (req) => {
    const body = z
      .strictObject({ confirmPassword: z.string().min(1).max(72).optional() })
      .parse(req.body ?? {});
    return deleteGeminiPoolKey(
      req,
      actor(req).id,
      z.string().uuid().parse(req.params.keyId),
      body.confirmPassword,
    );
  }),
);

adminRouter.post(
  '/ai/gemini-keys/:keyId/:action',
  endpoint(async (req) => {
    const body = z
      .strictObject({ confirmPassword: z.string().min(1).max(72).optional() })
      .parse(req.body ?? {});
    return keyAction(
      req,
      actor(req).id,
      z.string().uuid().parse(req.params.keyId),
      z.enum(['ping', 'reset']).parse(req.params.action),
      body.confirmPassword,
    );
  }),
);
adminRouter.post(
  '/ai/gemini-keys/test-alert',
  endpoint(async (req) =>
    triggerTestGeminiAlert(actor(req).id, TestGeminiAlertSchema.parse(req.body ?? {})),
  ),
);
adminRouter.post(
  '/ai/checkpoints/retry',
  endpoint(async (req) =>
    adminRetryFailedAiCheckpoints(
      actor(req).id,
      AdminRetryCheckpointsSchema.parse(req.body ?? {}),
    ),
  ),
);

adminRouter.get(
  '/system-analytics',
  endpoint(async () => {
    const client = db();
    const [recentBillingEvents, sysHealth, redis, sourceHealth] = await Promise.all([
      client.billingEvent.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 30,
        select: {
          id: true,
          kind: true,
          description: true,
          delta: true,
          balance: true,
          createdAt: true,
          user: { select: { email: true, subscription: { select: { planCode: true } } } },
        },
      }),
      checkSystemHealth(),
      redisHealth().catch(() => ({ redisConnected: false, workersEnabled: false })),
      client.jobSource.groupBy({ by: ['healthStatus'], _count: true }),
    ]);

    return {
      maintenance:await client.maintenanceRun.findMany({where:{status:{not:'REPORT'}},orderBy:{startedAt:'desc'},take:5,select:{startedAt:true,status:true,summary:true}}),
systemHealth: {
        api: sysHealth.payload.checks.api.status,
        database: sysHealth.payload.checks.database.status,
        redisConnected: Boolean(redis.redisConnected),
        workersEnabled: Boolean(redis.workersEnabled),
      },
      sourceHealthSummary: Object.fromEntries(sourceHealth.map((s) => [s.healthStatus, s._count])),
      recentBillingEvents: recentBillingEvents.map((e) => ({
        id: e.id,
        email: e.user.email,
        planCode: e.user.subscription?.planCode ?? 'FREE',
        kind: e.kind,
        description: e.kind === 'ADMIN_ACCESS' ? 'Administrator access adjustment' : e.description,
        delta: e.delta,
        balance: e.balance,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }),
);

adminRouter.get(
  '/billing/reconciliation',
  endpoint(async () => {
    const [ledger, razorpay] = await Promise.all([
      getReconciliationReport(),
      getLatestRazorpayReconcile(),
    ]);
    return { ...ledger, razorpay };
  }),
);

// Runs the Razorpay comparison now. Report only: it changes no money, invoice or plan.
adminRouter.post(
  '/billing/reconciliation',
  limit(6),
  endpoint(async () => runRazorpayReconcileNow()),
);

adminRouter.get(
  '/billing/payments-mode',
  endpoint(async () => getPaymentsMode()),
);

adminRouter.get(
  '/billing/cost-per-user',
  endpoint(async (req) => {
    const query = z
      .strictObject({
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(req.query);
    return getAdminCostPerUserAnalytics(query.page, query.limit);
  }),
);

adminRouter.get(
  '/billing/coupons',
  endpoint(async () => listAdminCoupons()),
);

adminRouter.post(
  '/billing/coupons',
  endpoint(async (req) =>
    createAdminCoupon(actor(req).id, AdminCreateCouponSchema.parse(req.body)),
  ),
);

adminRouter.get(
  '/billing/prices',
  endpoint(async () => listAdminPlanPrices()),
);

adminRouter.patch(
  '/billing/prices',
  endpoint(async (req) =>
    updateAdminPlanPrice(actor(req).id, AdminUpdatePlanPriceSchema.parse(req.body)),
  ),
);

adminRouter.get(
  '/billing/refund-requests',
  endpoint(async (req) => {
    const query = z
      .strictObject({ status: z.string().trim().optional() })
      .parse(req.query);
    return adminListRefundRequests(query.status);
  }),
);

adminRouter.post(
  '/billing/refund-requests/:id/decide',
  endpoint(async (req) => {
    const id = z.string().uuid().parse(req.params.id);
    const body = AdminDecideRefundRequestSchema.parse(req.body);
    return adminDecideRefundRequest(actor(req).id, id, body);
  }),
);

adminRouter.get(
  '/metrics',
  endpoint(async () => getMetricsSnapshot()),
);

adminRouter.get(
  '/free-limits',
  endpoint(async () => getFreeLimitsReport(db())),
);

adminRouter.get(
  '/analytics/funnel',
  endpoint(async (req) => getAdminAnalyticsFunnel(Number(req.query.days ?? 30))),
);

adminRouter.get(
  '/analytics/retention',
  endpoint(async (req) => getAdminRetentionAnalytics(Number(req.query.weeks ?? 8))),
);
