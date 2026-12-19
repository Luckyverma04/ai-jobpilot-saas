import type { Request } from 'express';
import { z } from 'zod';
import { ActivityInput, ActivityReport, AdminFootprintReport } from '@jobpilot/shared';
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

export async function footprintReport(req: Request) {
  const { days, email, device } = z
    .strictObject({
      days: z.coerce.number().int().min(1).max(30).default(14),
      email: z.string().trim().max(254).optional(),
      device: z.enum(['all', 'desktop', 'mobile']).default('all'),
    })
    .parse(req.query);

  const now = new Date();
  const startUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1)),
  );
  const where = {
    createdAt: { gte: startUtc },
    ...(device !== 'all' ? { device } : {}),
    user: { deletedAt: null, ...(email ? { email: contains(email) } : {}) },
  };
  const table = db().workspaceActivity;

  try {
    const routesQ = table.groupBy({ by: ['route'], where, orderBy: { route: 'asc' }, _count: true });
    const actionsQ = table.groupBy({
      by: ['action'],
      where,
      orderBy: { action: 'asc' },
      _count: true,
    });
    const devicesQ = table.groupBy({
      by: ['device'],
      where,
      orderBy: { device: 'asc' },
      _count: true,
    });
    const [byRoute, byAction, byDevice, timelineRows] = await db().$transaction([
      routesQ,
      actionsQ,
      devicesQ,
      table.findMany({
        where,
        select: { userId: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }],
      }),
    ]);

    const dayBuckets = new Map<string, { events: number; users: Set<string> }>();
    for (let i = 0; i < days; i++) {
      const d = new Date(startUtc.getTime() + i * 86400000);
      dayBuckets.set(d.toISOString().slice(0, 10), { events: 0, users: new Set<string>() });
    }
    const allUsers = new Set<string>();
    for (const row of timelineRows) {
      allUsers.add(row.userId);
      const dayKey = row.createdAt.toISOString().slice(0, 10);
      const bucket = dayBuckets.get(dayKey);
      if (bucket) {
        bucket.events += 1;
        bucket.users.add(row.userId);
      }
    }

    const toSortedBuckets = (items: { label: string; count: number }[]) =>
      items.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

    return AdminFootprintReport.parse({
      available: true,
      days,
      totalEvents: timelineRows.length,
      activeUsers: allUsers.size,
      routes: toSortedBuckets(byRoute.map((r) => ({ label: r.route, count: r._count }))),
      actions: toSortedBuckets(byAction.map((r) => ({ label: r.action, count: r._count }))),
      devices: toSortedBuckets(byDevice.map((r) => ({ label: r.device, count: r._count }))),
      daily: Array.from(dayBuckets.entries()).map(([date, b]) => ({
        date,
        events: b.events,
        activeUsers: b.users.size,
      })),
    });
  } catch (e) {
    if (missing(e)) {
      return AdminFootprintReport.parse({
        available: false,
        days,
        totalEvents: 0,
        activeUsers: 0,
        routes: [],
        actions: [],
        devices: [],
        daily: [],
      });
    }
    throw e;
  }
}
