import type { PrismaClient, StorageDeletionTask } from '@prisma/client';
import { logger } from '../../config/logger.js';
import { discardAll } from '../../modules/automation/screenshots.js';
import { storage } from './index.js';

// A successful delete can safely be repeated if the process dies before acknowledging it.
async function removeObject(task: StorageDeletionTask) {
  const { userId, resumeId, versionId, fileType, storageKey } = task;
  if (storageKey === null) return discardAll(userId);
  if (!resumeId || !versionId || !fileType) throw new Error('Invalid storage task');
  await storage.remove(userId, {
    resumeId,
    id: versionId,
    userId,
    fileType,
    storageKey,
  });
}

export async function drainStorage(db: PrismaClient, userId?: string) {
  const tasks = db.storageDeletionTask;
  const rows = await tasks.findMany({
    where: { userId, dueAt: { lte: new Date() } },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
    take: userId ? 8 : 50,
  });
  let removed = 0,
    failed = 0;
  // Bounded parallelism. Claim by attempt number before making any external call.
  for (let i = 0; i < rows.length; i += 4) {
    await Promise.all(
      rows.slice(i, i + 4).map(async (row) => {
        const claim = await tasks.updateMany({
          where: {
            id: row.id,
            attempts: row.attempts,
            dueAt: { lte: new Date() },
          },
          data: {
            attempts: { increment: 1 },
            dueAt: new Date(Date.now() + 120000),
          },
        });
        if (!claim.count) return;
        const where = { id: row.id, attempts: row.attempts + 1 };
        try {
          await removeObject(row);
          await tasks.deleteMany({ where });
          removed++;
        } catch {
          failed++;
          const delay = Math.min(86400, 60 * 2 ** Math.min(row.attempts, 11));
          await tasks.updateMany({
            where,
            data: { dueAt: new Date(Date.now() + delay * 1000) },
          });
          logger.warn({ taskId: row.id, attempt: where.attempts }, 'Storage removal deferred');
        }
      }),
    );
  }
  return { removed, failed };
}

export async function afterCommit(db: PrismaClient, userId: string) {
  try {
    await drainStorage(db, userId);
  } catch {
    // The user transaction already committed. The maintenance runner can retry.
    logger.warn('Storage cleanup deferred');
  }
}
