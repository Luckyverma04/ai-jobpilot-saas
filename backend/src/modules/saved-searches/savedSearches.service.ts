import type { SavedSearch } from '@prisma/client';
import {
  maxSavedSearches,
  SavedSearchQuerySchema,
  type SavedSearchDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, lock } from '../auth/session.js';

type CreateInput = {
  name: string;
  query: z.infer<typeof SavedSearchQuerySchema>;
  frequency: 'NONE' | 'DAILY' | 'WEEKLY';
};
export function dto(userId: string, row: SavedSearch): SavedSearchDto {
  assertOwnership(userId, row);
  return {
    id: row.id,
    name: row.name,
    // Re-parse so rows written by older code still satisfy the current filter schema.
    query: SavedSearchQuerySchema.parse(row.query),
    frequency: row.frequency,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastNotifiedAt: row.lastNotifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
const missing = () => new AppError(404, 'SAVED_SEARCH_NOT_FOUND', 'Saved search not found');
export async function list(userId: string) {
  const rows = await db().savedSearch.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: maxSavedSearches,
  });
  return rows.map((row) => dto(userId, row));
}
export async function create(userId: string, input: CreateInput) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      if ((await tx.savedSearch.count({ where: { userId } })) >= maxSavedSearches)
        throw new AppError(409, 'SAVED_SEARCH_LIMIT', 'You can keep up to 10 saved searches');
      return dto(userId, await tx.savedSearch.create({ data: { userId, ...input } }));
    },
    { timeout: 15000 },
  );
}
export async function update(userId: string, id: string, input: Partial<CreateInput>) {
  return db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      const current = await tx.savedSearch.findFirst({ where: { id, userId } });
      if (!current) throw missing();
      return dto(userId, await tx.savedSearch.update({ where: { id }, data: input }));
    },
    { timeout: 15000 },
  );
}
export async function remove(userId: string, id: string) {
  const { count } = await db().savedSearch.deleteMany({ where: { id, userId } });
  if (!count) throw missing();
  return { deleted: true };
}
