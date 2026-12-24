/**
 * "Download my data". Every table that holds a user's rows is read from the Prisma model list, so a
 * new table with a userId column is exported without anyone having to remember it. Secrets are left
 * out of the query itself, not filtered afterwards.
 */
import { Prisma, type ResumeVersion } from '@prisma/client';
import { LEGAL } from '@jobpilot/shared';
import { logger } from '../../config/logger.js';
import { storage } from '../../services/storage/index.js';
import { db, active, denied } from '../auth/session.js';

/** Fields that never leave the server: credentials, digests, internal paths, other people's ids. */
export const EXPORT_EXCLUDED_PATTERNS: readonly RegExp[] = [/hash$/i, /token/i, /^encrypted/i];
export const EXPORT_EXCLUDED_FIELDS: readonly string[] = [
  'access', // GitHub and Gmail OAuth tokens
  'refresh',
  'digest', // OAuth state digests
  'generation', // internal credential version
  'keyFingerprint',
  'storageKey', // internal file paths
  'screenshotKey',
  'grantedByAdminId', // another person's id
  'decidedByAdminId',
  'approvedById',
];
export const isExportable = (field: string) =>
  !EXPORT_EXCLUDED_FIELDS.includes(field) && !EXPORT_EXCLUDED_PATTERNS.some((p) => p.test(field));

/** Tables that record the owner under another name than userId. */
export const EXPORT_OTHER_OWNERS: Record<string, readonly string[]> = {
  Job: ['importedById'], // jobs the user added; the shared catalogue is not personal data
  KnowledgeChunk: ['ownerId'], // the text of the user's library documents
  Referral: ['referrerUserId', 'refereeUserId'],
};

/** Every remaining table, with the reason it is not part of a user's export. */
export const EXPORT_SKIPPED: Record<string, string> = {
  User: 'exported separately as "user", from a fixed list of fields',
  Company: 'shared job catalogue',
  JobSource: 'shared job catalogue',
  AdminAuditEvent: "administrators' audit trail, which refers to other accounts",
  AiPersonalDataApproval: 'approval of AI providers, not data about a user',
  AiProviderConfig: 'service configuration',
  AiGlobalSettings: 'service configuration',
  GeminiApiKey: 'service credentials',
  AiProviderUsage: 'service usage counters',
  AiCostHold: 'service budget records',
  MaintenanceRun: 'service run history',
  SystemAlert: 'administrator alert cooldowns, not data about a user',
  EmailSendDaily: 'service email delivery counters, holds no user data',
  InvoiceSequence: 'invoice numbering',
  Coupon: 'shared discount codes; redemptions are exported',
  Cohort: 'shared campus cohort metadata; membership is exported separately',
  AnalyticsEvent: 'anonymous path telemetry with no user identifier',
  PlanPrice: 'admin-configured plan pricing catalog',
  AdminRecoveryCode: 'sign-in recovery codes; the export only says whether two-factor login is on',
};

/** A referral links two accounts, so only fields that say nothing about the other one. */
const REFERRAL_FIELDS = ['status', 'bonusCredits', 'createdAt', 'rewardedAt', 'reversedAt'];

const models = () => Prisma.dmmf.datamodel.models;

export function userOwnedModels(): string[] {
  return models()
    .filter((m) => m.fields.some((f) => f.name === 'userId' && f.kind === 'scalar'))
    .filter((m) => !(m.name in EXPORT_SKIPPED))
    .map((m) => m.name);
}

type Query = (args: object) => Promise<Record<string, unknown>[]>;
function read(model: string, userId: string) {
  const owners = EXPORT_OTHER_OWNERS[model] ?? ['userId'];
  const fields = models()
    .find((m) => m.name === model)!
    .fields.filter((f) => f.kind !== 'object' && isExportable(f.name))
    .map((f) => f.name)
    .filter((f) => model !== 'Referral' || REFERRAL_FIELDS.includes(f));
  const delegate = (db() as unknown as Record<string, { findMany: Query }>)[
    model[0]!.toLowerCase() + model.slice(1)
  ]!;
  return delegate.findMany({
    where: { OR: owners.map((owner) => ({ [owner]: userId })) },
    select: Object.fromEntries(fields.map((f) => [f, true])),
  });
}

const DOWNLOAD_SECONDS = 15 * 60;
/** Adds a short-lived link to each resume file when object storage can sign one. */
async function withDownloads(userId: string, rows: Record<string, unknown>[]) {
  const stored = await db().resumeVersion.findMany({ where: { userId } });
  const links = new Map(
    await Promise.all(
      stored.map(async (v: ResumeVersion) => {
        const link = await storage.sign(userId, v, DOWNLOAD_SECONDS).catch(() => undefined);
        // A local development link needs a signed-in request, so it is useless in a file.
        return [v.id, link && !link.local ? link.url : undefined] as const;
      }),
    ),
  );
  return rows.map((row) => {
    const url = links.get(String(row.id));
    return url
      ? { ...row, downloadUrl: url, downloadUrlExpiresInSeconds: DOWNLOAD_SECONDS }
      : { ...row, downloadNote: 'File not linked. Download it from the Resumes page.' };
  });
}

export async function exportedUser(userId: string) {
  const user = await db().user.findFirst({
    where: { id: userId, ...active },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      accountStatus: true,
      emailVerified: true,
      emailVerifiedAt: true,
      createdAt: true,
      updatedAt: true,
      totpEnabledAt: true,
    },
  });
  if (!user) throw denied();
  const { totpEnabledAt, ...rest } = user;
  return { ...rest, twoFactorEnabled: !!totpEnabledAt };
}

/** Writes the export one table at a time, so a large account is never one huge response body. */
export async function writeExport(userId: string, write: (chunk: string) => void) {
  const user = await exportedUser(userId);
  write(
    '{"exportedAt":' +
      JSON.stringify(new Date()) +
      ',"version":' +
      JSON.stringify(LEGAL.version) +
      ',"user":' +
      JSON.stringify(user) +
      ',"data":{',
  );
  const unavailable: string[] = [];
  let separator = '';
  for (const model of [...userOwnedModels(), ...Object.keys(EXPORT_OTHER_OWNERS)]) {
    let rows: Record<string, unknown>[];
    try {
      rows = await read(model, userId);
    } catch (error) {
      // A table or column whose migration is still pending is named, never silently dropped.
      const code = (error as { code?: string })?.code;
      if (code !== 'P2021' && code !== 'P2022') throw error;
      logger.warn({ model, code }, 'Data export skipped a table');
      unavailable.push(model);
      continue;
    }
    if (model === 'ResumeVersion') rows = await withDownloads(userId, rows);
    write(separator + JSON.stringify(model) + ':' + JSON.stringify(rows));
    separator = ',';
  }
  write('},"unavailable":' + JSON.stringify(unavailable) + '}');
}
