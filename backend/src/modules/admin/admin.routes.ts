import { Router } from 'express';
import { z } from 'zod';
import {
  AccessSchema,
  AdminQuerySchema,
  AdminPageSchema,
  AdminOverviewSchema,
  type AccessDto,
  type AdminQuery,
} from '@jobpilot/shared';
import { actor, db, isAdmin, lock, requireAdmin, requireAuth } from '../auth/session.js';
import { event, plans, tier } from '../billing/ledger.js';
import { initialize } from '../job-preferences/preferences.service.js';
import { contains } from '../jobs/jobs.service.js';
import { endpoint } from '../../utils/endpoint.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
export { requireAdmin };
const forbidden = () => new AppError(403, 'ADMIN_ONLY', 'Administrator access required');
export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);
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
  const [total, rows] = await c.$transaction([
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
      const plan = p ? tier(p) : plans.FREE;
      const expired = p?.currentPeriodEnd && p.currentPeriodEnd <= new Date();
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
        dailyApplicationsUsed: u && u.dailyResetAt > new Date() ? u.dailyApplicationsUsed : 0,
        maxApplicationsPerDay: Math.min(
          j?.maxApplicationsPerDay ?? plan.maxDailyApplications,
          plan.maxDailyApplications,
        ),
        applicationCount: _count.applications,
      };
    },
  );
  return AdminPageSchema.parse({ total, page, limit, items });
}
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
                complimentary: q.planCode !== 'FREE',
                status: 'ACTIVE',
                dailyOverride: null,
              }
            : {}),
          ...(q.maxApplicationsPerDay !== undefined
            ? { dailyOverride: q.maxApplicationsPerDay }
            : {}),
        },
      });
      assertOwnership(userId, p);
      const plan = tier(p);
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
      if (q.planCode || q.maxApplicationsPerDay !== undefined)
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
      await event(
        tx,
        userId,
        'ADMIN_ACCESS',
        admin + ' ' + JSON.stringify(q),
        balance - u.aiCreditsRemaining,
        balance,
      );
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
