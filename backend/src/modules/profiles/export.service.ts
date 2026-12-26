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

type Row = Record<string, unknown>;
type Query = (args: object) => Promise<Row[]>;

/** Rows held in memory and sent as one chunk. */
export const EXPORT_PAGE_SIZE = 500;
/** Resume links signed at the same time. */
export const EXPORT_SIGN_CONCURRENCY = 4;
/** What signing a resume link needs; only the exportable ones reach the file. */
const SIGNING_FIELDS = ['id', 'userId', 'resumeId', 'storageKey', 'fileType', 'mimeType'];

/** The columns that put a table's rows in one fixed order. */
function keyFields(model: Prisma.DMMF.Model): readonly string[] {
  if (model.primaryKey) return model.primaryKey.fields;
  const id = model.fields.find((f) => f.isId);
  return id ? [id.name] : model.uniqueFields[0]!;
}

/**
 * Yields a user's rows of one table a page at a time, in primary key order. Each page starts after
 * the last key read, so a row deleted while the download runs cannot cut the rest off.
 */
async function* pages(name: string, userId: string) {
  const model = models().find((m) => m.name === name)!;
  const owners = EXPORT_OTHER_OWNERS[name] ?? ['userId'];
  const fields = model.fields
    .filter((f) => f.kind !== 'object' && isExportable(f.name))
    .map((f) => f.name)
    .filter((f) => name !== 'Referral' || REFERRAL_FIELDS.includes(f));
  const keys = keyFields(model);
  // Read for paging or signing, then removed before the row is written.
  const hidden = [...keys, ...(name === 'ResumeVersion' ? SIGNING_FIELDS : [])].filter(
    (f) => !fields.includes(f),
  );
  const delegate = (db() as unknown as Record<string, { findMany: Query }>)[
    name[0]!.toLowerCase() + name.slice(1)
  ]!;
  const owned = { OR: owners.map((owner) => ({ [owner]: userId })) };
  let last: Row | undefined;
  do {
    const after = last && {
      OR: keys.map((key, i) => ({
        ...Object.fromEntries(keys.slice(0, i).map((k) => [k, last![k]])),
        [key]: { gt: last![key] },
      })),
    };
    const read = await delegate.findMany({
      where: after ? { AND: [owned, after] } : owned,
      orderBy: keys.map((k) => ({ [k]: 'asc' })),
      take: EXPORT_PAGE_SIZE,
      select: Object.fromEntries([...fields, ...hidden].map((f) => [f, true])),
    });
    last = read.length === EXPORT_PAGE_SIZE ? read[read.length - 1] : undefined;
    const signed = name === 'ResumeVersion' ? await withDownloads(userId, read) : read;
    yield signed.map((row) => {
      const out = { ...row };
      for (const field of hidden) delete out[field];
      return out;
    });
  } while (last);
}

const DOWNLOAD_SECONDS = 15 * 60;
/** Adds a short-lived link to each resume file when object storage can sign one. */
async function withDownloads(userId: string, rows: Row[]) {
  const out: Row[] = [];
  for (let i = 0; i < rows.length; i += EXPORT_SIGN_CONCURRENCY) {
    const batch = rows.slice(i, i + EXPORT_SIGN_CONCURRENCY).map(async (row) => {
      const link = await storage
        .sign(userId, row as unknown as ResumeVersion, DOWNLOAD_SECONDS)
        .catch(() => undefined);
      // A local development link needs a signed-in request, so it is useless in a file.
      return link && !link.local
        ? { ...row, downloadUrl: link.url, downloadUrlExpiresInSeconds: DOWNLOAD_SECONDS }
        : { ...row, downloadNote: 'File not linked. Download it from the Resumes page.' };
    });
    out.push(...(await Promise.all(batch)));
  }
  return out;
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

/**
 * Writes the export a page at a time, so a large account is never held in memory or sent as one
 * huge chunk. Nothing more is read until `write` resolves; a rejection stops the export.
 */
export async function writeExport(userId: string, write: (chunk: string) => void | Promise<void>) {
  const user = await exportedUser(userId);
  await write(
    '{"exportedAt":' +
      JSON.stringify(new Date()) +
      ',"version":' +
      JSON.stringify(LEGAL.version) +
      ',"user":' +
      JSON.stringify(user) +
      ',"data":{',
  );
  const unavailable: string[] = [];
  let unlinked = 0;
  let separator = '';
  for (const model of [...userOwnedModels(), ...Object.keys(EXPORT_OTHER_OWNERS)]) {
    const reader = pages(model, userId);
    let page: IteratorResult<Row[]>;
    try {
      page = await reader.next();
    } catch (error) {
      // A table or column whose migration is still pending is named, never silently dropped.
      const code = (error as { code?: string })?.code;
      if (code !== 'P2021' && code !== 'P2022') throw error;
      logger.warn({ model, code }, 'Data export skipped a table');
      unavailable.push(model);
      continue;
    }
    let opening = separator + JSON.stringify(model) + ':[';
    let comma = '';
    while (!page.done) {
      const rows = page.value;
      if (model === 'ResumeVersion') unlinked += rows.filter((row) => !row.downloadUrl).length;
      await write(opening + (rows.length ? comma : '') + rows.map((r) => JSON.stringify(r)).join(','));
      opening = '';
      if (rows.length) comma = ',';
      page = await reader.next();
    }
    await write(']');
    separator = ',';
  }
  const warnings: string[] = [];
  if (unavailable.length)
    warnings.push('Your download is missing: ' + unavailable.join(', ') + '.');
  if (unlinked)
    warnings.push(
      unlinked === 1
        ? '1 resume file is not linked; download it from Resumes.'
        : unlinked + ' resume files are not linked; download them from Resumes.',
    );
  // Keep these two last: the web page reads only the end of the file to find them.
  await write(
    '},"unavailable":' +
      JSON.stringify(unavailable) +
      ',"warnings":' +
      JSON.stringify(warnings) +
      '}',
  );
}
