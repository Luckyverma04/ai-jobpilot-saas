import type { Notification } from '@prisma/client';
import type { NotificationListQuery, NotificationDto } from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { logger } from '../../config/logger.js';

// Run only after the triggering transaction commits. A failed insert cannot roll it back.
export function notify(userId: string, title: string, body: string) {
  void Promise.resolve()
    .then(() => db().notification.create({ data: { userId, title, body } }))
    .catch(() => logger.warn('Notification could not be saved'));
}
function dto(userId: string, row: Notification): NotificationDto {
  assertOwnership(userId, row);
  const { id, title, body, isRead, createdAt } = row;
  return { id, title, body, isRead, createdAt: createdAt.toISOString() };
}
export async function list(userId: string, { page, limit, unreadOnly }: NotificationListQuery) {
  const unread = { userId, isRead: false };
  const where = unreadOnly ? unread : { userId };
  const [rows, total, unreadCount] = await Promise.all([
    db().notification.findMany({
      where,
      take: limit,
      skip: (page - 1) * limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
    db().notification.count({ where }),
    db().notification.count({ where: unread }),
  ]);
  return { items: rows.map((row) => dto(userId, row)), total, unreadCount, page, limit };
}
export async function change(userId: string, id: string, remove = false) {
  const where = { userId, id };
  return db().$transaction(async (tx) => {
    const row = await tx.notification.findFirst({ where });
    assertOwnership(userId, row);
    if (remove) {
      await tx.notification.delete({ where });
      return { deleted: true };
    }
    return dto(userId, await tx.notification.update({ where, data: { isRead: true } }));
  });
}
export function readAll(userId: string) {
  return db().notification.updateMany({ where: { userId, isRead: false }, data: { isRead: true } });
}
