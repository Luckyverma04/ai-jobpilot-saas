/**
 * Privacy classes and the single routing decision for AI work.
 * PUBLIC and GENERIC payloads follow the normal provider rules. PERSONAL payloads need an
 * admin-approved provider or key with recorded data terms AND the user's current consent.
 * Anything missing, unknown or unreadable fails closed.
 */
import { PRIVACY_FALLBACK_MESSAGE, type AiPrivacyReason, type AiVendor } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { getPrismaClient } from '../../config/prisma.js';
import { AppError } from '../../utils/AppError.js';
import {
  isCoolingDown,
  isProviderConfigured,
  isProviderPersonalEligible,
  loadRuntimeAiConfig,
} from './provider.js';

export type AiDataClass = 'PUBLIC' | 'GENERIC' | 'PERSONAL';

/** Vendors that can never receive personal data, whatever the database says. */
export const PERSONAL_NEVER: readonly AiVendor[] = ['openrouter', 'deepseek', 'mistral'];

export const CURRENT_AI_CONSENT_VERSION = '2026-12-v1';

export interface AiRouteDecision {
  allowed: boolean;
  reason?: AiPrivacyReason | 'AI_UNAVAILABLE';
}

/** Unknown or missing classes are treated as PERSONAL. */
export function normalizeDataClass(value: unknown): AiDataClass {
  return value === 'PUBLIC' || value === 'GENERIC' ? value : 'PERSONAL';
}

export function isPersonalEligible(
  vendor: AiVendor,
  approval: { approved: boolean; termsRef?: string | null },
): boolean {
  return (
    !PERSONAL_NEVER.includes(vendor) &&
    approval.approved === true &&
    typeof approval.termsRef === 'string' &&
    approval.termsRef.trim().length > 0
  );
}

export function privacyReasonOf(decision: AiRouteDecision): AiPrivacyReason | null {
  return !decision.allowed && decision.reason && decision.reason !== 'AI_UNAVAILABLE'
    ? decision.reason
    : null;
}

export function privacyFailure(reason: AiPrivacyReason) {
  return { errorKind: 'PRIVACY_BLOCKED' as const, reason, message: PRIVACY_FALLBACK_MESSAGE };
}

export async function hasCurrentConsent(userId: string): Promise<boolean> {
  const db = getPrismaClient();
  if (!db) throw new Error('Consent store unavailable');
  const row = await db.userAiConsent.findUnique({ where: { userId } });
  return row?.version === CURRENT_AI_CONSENT_VERSION;
}

/** Why a PERSONAL call may not proceed on consent grounds, or null when consent is in place. */
export async function consentBlock(userId: string | undefined): Promise<AiPrivacyReason | null> {
  if (!userId) return 'NO_USER';
  try {
    return (await hasCurrentConsent(userId)) ? null : 'CONSENT_REQUIRED';
  } catch {
    return 'PRIVACY_CONFIG_UNAVAILABLE';
  }
}

/** Whether at least one provider or key could serve this class for this user right now. */
export async function aiRoute(
  userId: string | undefined,
  dataClass: AiDataClass,
  options: { freeOnly?: boolean } = {},
): Promise<AiRouteDecision> {
  const unavailable: AiRouteDecision = { allowed: false, reason: 'AI_UNAVAILABLE' };
  const personal = normalizeDataClass(dataClass) === 'PERSONAL';
  try {
    if (env.AI_PROVIDER === 'deterministic') return unavailable;
    // Preflight and status checks use the short-lived shared cache (approval changes bump the
    // config version, which every instance checks). The actual dispatch in structuredWithMeta
    // re-reads approvals, so a revocation still applies before any personal data is sent.
    const config = await loadRuntimeAiConfig();
    if (personal && config.unavailable)
      return { allowed: false, reason: 'PRIVACY_CONFIG_UNAVAILABLE' };
    if (config.emergencyDisableExternalAi) return unavailable;
    let list = config.providers.filter(
      (p) => isProviderConfigured(p, config, options.freeOnly) && p.dailyRequestBudget > 0,
    );
    if (!list.length) return unavailable;
    if (personal) {
      const blocked = await consentBlock(userId);
      if (blocked) return { allowed: false, reason: blocked };
      list = list.filter((p) => isProviderPersonalEligible(p, config.failoverEnabled));
      if (!list.length) return { allowed: false, reason: 'NO_APPROVED_PROVIDER' };
    }
    return list.some((p) => !isCoolingDown(p)) ? { allowed: true } : unavailable;
  } catch {
    return { allowed: false, reason: 'PRIVACY_CONFIG_UNAVAILABLE' };
  }
}

/** True when some approved provider could serve personal data, ignoring any user's consent. */
export async function personalAiAvailable(): Promise<boolean> {
  try {
    if (env.AI_PROVIDER === 'deterministic') return false;
    const config = await loadRuntimeAiConfig();
    if (config.unavailable || config.emergencyDisableExternalAi) return false;
    return config.providers.some(
      (p) =>
        isProviderConfigured(p, config) &&
        p.dailyRequestBudget > 0 &&
        isProviderPersonalEligible(p, config.failoverEnabled),
    );
  } catch {
    return false;
  }
}

/** The privacy reason currently affecting this user's personal AI features, if any. */
export async function currentPrivacyReason(userId: string): Promise<AiPrivacyReason | null> {
  return privacyReasonOf(await aiRoute(userId, 'PERSONAL'));
}

/**
 * A GENERIC payload holds only short structural values: no long text, no identifiers,
 * and only keys the caller listed. Anything else must be handled as PERSONAL.
 */
export function assertGeneric(payload: unknown, allowedKeys: readonly string[]): boolean {
  let leaves = 0;
  const visit = (value: unknown): boolean => {
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) < 10000;
    if (typeof value === 'string')
      return ++leaves <= 60 && value.length <= 80 && !/@|http|www\.|\d{5}/i.test(value);
    if (Array.isArray(value)) return value.every(visit);
    if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
      return Object.entries(value as Record<string, unknown>).every(
        ([key, item]) => allowedKeys.includes(key) && (item === undefined || visit(item)),
      );
    return false;
  };
  return visit(payload);
}

/** What the signed-in user is told. Availability is a yes/no with no provider detail. */
export async function privacyStatus(userId: string) {
  const row = await getPrismaClient()
    ?.userAiConsent.findUnique({ where: { userId } })
    .catch(() => null);
  const current = row?.version === CURRENT_AI_CONSENT_VERSION;
  return {
    consented: current,
    consentVersion: row?.version ?? null,
    currentVersion: CURRENT_AI_CONSENT_VERSION,
    personalAiAvailable: await personalAiAvailable(),
  };
}

export async function setAiConsent(userId: string, consent: boolean) {
  const db = getPrismaClient();
  if (!db) throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database is not available.');
  const data = { consentedAt: new Date(), version: CURRENT_AI_CONSENT_VERSION };
  try {
    if (consent)
      await db.userAiConsent.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });
    else await db.userAiConsent.deleteMany({ where: { userId } });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'P2021')
      throw new AppError(503, 'MIGRATION_PENDING', 'AI privacy settings are not available yet.');
    throw err;
  }
  return privacyStatus(userId);
}
