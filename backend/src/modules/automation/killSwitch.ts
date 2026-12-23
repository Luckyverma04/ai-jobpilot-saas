import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

export const autoApplyOff = () =>
  new AppError(403, 'AUTO_APPLY_DISABLED', 'Automatic applying is turned off.');

// Every path that can drive the browser calls this before doing anything else.
export function assertAutoApply(): void {
  if (!env.ENABLE_AUTO_APPLY) throw autoApplyOff();
}

// What a stored submission mode means right now. The stored value is left untouched.
export const effectiveMode = <T extends string>(mode: T): T =>
  env.ENABLE_AUTO_APPLY ? mode : ('SEARCH_ONLY' as T);
