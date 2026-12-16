import type { Request } from 'express';
import { z } from 'zod';
import { ActivityInput, ActivityReport } from '@jobpilot/shared';
import { actor, db } from '../auth/session.js';
import { contains } from '../jobs/jobs.service.js';
const cutoff = () => new Date(Date.now() - 30 * 86400000);
const missing = (e: unknown) => e instanceof Error && 'code' in e && e.code === 'P2021';
let nextCleanup = 0;
export async function recordActivity(req: Request) {
  const input = ActivityInput.parse(req.body);
  const device = /mobile|android|ipad/i.test(req.get('user-agent') ?? '') ? 'mobile' : 'desktop';
  const table = db().workspaceActivity;
  try {
    await table.create({ data: { userId: actor(req).id, ...input, device } });
    if (Date.now() > nextCleanup) {
      nextCleanup = Date.now() + 3600000;
      void table.deleteMany({ where: { createdAt: { lt: cutoff() } } }).catch(() => {
        nextCleanup = 0;
      });
    }
    return { recorded: true };
  } catch (e) {
    if (missing(e)) return { recorded: false };
    throw e;
  }
}
export async function activityReport(req: Request) {
  const { email, page } = z
    .strictObject({
      email: z.string().trim().max(254).optional(),
      page: z.coerce.number().int().min(1).max(100000).default(1),
    })
    .parse(req.query);
  const where = {
    createdAt: { gte: cutoff() },
    user: { deletedAt: null, ...(email ? { email: contains(email) } : {}) },
  };
  const table = db().workspaceActivity;
  try {
    const routes = table.groupBy({ by: ['route'], where, _count: true });
    const actions = table.groupBy({ by: ['action'], where, _count: true });
    const [items, byRoute, byAction] = await db().$transaction([
      table.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * 20,
        take: 20,
        select: {
          id: true,
          route: true,
          action: true,
          device: true,
          createdAt: true,
          user: { select: { email: true } },
        },
      }),
      routes,
      actions,
    ]);
    return ActivityReport.parse({
      available: true,
      total: byRoute.reduce((n, r) => n + r._count, 0),
      routes: Object.fromEntries(byRoute.map((r) => [r.route, r._count])),
      actions: Object.fromEntries(byAction.map((r) => [r.action, r._count])),
      items: items.map(({ user, createdAt, ...r }) => ({
        ...r,
        email: user.email,
        createdAt: createdAt.toISOString(),
      })),
    });
  } catch (e) {
    if (missing(e)) return { available: false, total: 0, routes: {}, actions: {}, items: [] };
    throw e;
  }
}
