import type { CompanyWatchDto, CompanyWatchListDto } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';
import { getPoolForUser } from '../billing/entitlements.js';
import { normalizeKey } from '../job-sources/connectors.js';

export async function watchLimit(userId: string) {
  return (await getPoolForUser(userId)) === 'PREMIUM' ? env.WATCHLIST_PAID : env.WATCHLIST_FREE;
}
const present = (userId: string, row: { userId: string; companyKey: string; displayName: string; createdAt: Date }): CompanyWatchDto => {
  assertOwnership(userId, row);
  return { companyKey: row.companyKey, displayName: row.displayName, createdAt: row.createdAt.toISOString() };
};
function keyOf(raw: string) {
  const key = normalizeKey(raw);
  if (!key || key.length > 160) throw new AppError(400, 'INVALID_COMPANY', 'Provide a company name');
  return key;
}
export async function listWatched(userId: string): Promise<CompanyWatchListDto> {
  const [rows, limit] = await Promise.all([
    db().companyWatch.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 1000,
    }),
    watchLimit(userId),
  ]);
  return { items: rows.map((row) => present(userId, row)), used: rows.length, limit };
}
export async function watchCompany(userId: string, rawKey: string, displayName?: string) {
  const companyKey = keyOf(rawKey);
  const limit = await watchLimit(userId);
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const existing = await tx.companyWatch.findUnique({
        where: { userId_companyKey: { userId, companyKey } },
      });
      if (existing) return present(userId, existing);
      if ((await tx.companyWatch.count({ where: { userId } })) >= limit)
        throw new AppError(
          409,
          'WATCHLIST_LIMIT',
          `You can follow up to ${limit} companies on your plan. Unfollow one first.`,
        );
      const company = displayName
        ? null
        : await tx.company.findUnique({ where: { normalizedName: companyKey }, select: { name: true } });
      return present(
        userId,
        await tx.companyWatch.create({
          data: { userId, companyKey, displayName: displayName ?? company?.name ?? rawKey.trim().slice(0, 160) },
        }),
      );
    },
    { timeout: 15000 },
  );
}
export async function unwatchCompany(userId: string, rawKey: string) {
  const { count } = await db().companyWatch.deleteMany({ where: { userId, companyKey: keyOf(rawKey) } });
  return { removed: count > 0 };
}
