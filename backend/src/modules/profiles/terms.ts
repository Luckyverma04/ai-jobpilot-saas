/**
 * Acceptance of the Terms and Privacy Policy, kept in its own table so that sign-in and every
 * other User read keep working while the migration is still pending.
 */
import { LEGAL } from '@jobpilot/shared';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { db } from '../auth/session.js';

const pending = (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === 'P2021';

export async function recordTerms(userId: string, version: string) {
  const data = { version, acceptedAt: new Date() };
  await db().userTermsAcceptance.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}

/** Undefined when it cannot be checked, so nobody is asked to accept what cannot be saved. */
export async function termsAccepted(userId: string): Promise<boolean | undefined> {
  try {
    const row = await db().userTermsAcceptance.findUnique({ where: { userId } });
    return row?.version === LEGAL.version;
  } catch {
    logger.warn('Terms acceptance could not be read');
    return undefined;
  }
}

export async function acceptTerms(userId: string, version: string) {
  if (version !== LEGAL.version)
    throw new AppError(
      409,
      'TERMS_VERSION_CHANGED',
      'The Terms have changed. Refresh the page and review them again.',
    );
  try {
    await recordTerms(userId, version);
  } catch (error) {
    if (pending(error))
      throw new AppError(503, 'MIGRATION_PENDING', 'Terms acceptance is not available yet.');
    throw error;
  }
  return { termsAccepted: true };
}
