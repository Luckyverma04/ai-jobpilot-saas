import type { UserOwned } from '@jobpilot/shared';
import { z } from 'zod';
import { AppError } from './AppError.js';

const ownerId = z.string().uuid();

export function assertOwnership<T extends UserOwned>(
  actorId: string | null | undefined,
  resource: T | null | undefined
): asserts resource is T {
  if (!ownerId.safeParse(actorId).success || !resource || resource.userId !== actorId) {
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }
}
