import type {
  GmailSyncTrigger,
  Prisma,
  RecruitmentCategory,
  RecruitmentSource,
} from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { serial } from '../applications/applications.service.js';
import { db } from '../auth/session.js';
import { publicUrl } from '../job-sources/http.js';
import { score } from '../matching/matching.service.js';
import {
  extractJobs,
  looksLikeAlert,
  parseSender,
  RECRUITMENT_QUERY,
  sendsForManyCompanies,
  triage,
  type ParsedJob,
  type Sender,
} from './emailParser.js';
import { GmailError, gmailClient, type GmailClient } from './gmailApi.js';
import { assertConnected, credential, markReauth, reauth } from './gmailOAuth.js';
import { roleFit } from './digest.js';
import { settingsOf } from './ingestion.service.js';
import { pageReader, resolveLink } from './jobLinks.js';
import { detailFields, GMAIL_SOURCE, OPEN_DAYS, saveJobs } from './saveJobs.js';

const DAY = 86400000;
/** One slice fits inside a 60 second serverless request. Longer scans continue in the next slice. */
const SLICE_MS = 38000;
const LEASE_MS = 90000;
/** Emails can arrive in the index late, so each run looks one day further back. Repeats are free. */
const OVERLAP_MS = DAY;
const PARALLEL_EMAILS = 4;
const PARALLEL_PAGES = 3;
const MAX_ATTEMPTS = 5;
const MATCH_BATCH = 50;

/** Emails and pages that can be worked on now. Those waiting for a retry are not counted. */
export const dueEmails = (userId: string, now: Date): Prisma.EmailMessageWhereInput => ({
  userId,
  status: 'PENDING',
  OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
});

async function claimRun(userId: string, trigger: GmailSyncTrigger, sourceId: string | null) {
  return serial(userId, async (tx) => {
    const now = new Date();
    const connection = await tx.gmailConnection.findUnique({
      where: { userId },
      select: { needsReauth: true, syncedThrough: true },
    });
    if (!connection || connection.needsReauth) throw reauth();
    if (sourceId && !(await tx.recruitmentSource.count({ where: { id: sourceId, userId } })))
      throw new AppError(404, 'NOT_FOUND', 'Company not found');
    const lease = { leaseUntil: new Date(+now + LEASE_MS) };
    const open = await tx.gmailSyncRun.findFirst({
      where: { userId, status: 'RUNNING' },
      orderBy: { startedAt: 'desc' },
    });
    if (open?.leaseUntil && open.leaseUntil > now)
      throw new AppError(409, 'SYNC_RUNNING', 'A synchronization is already running.');
    // An unfinished run continues where it stopped, whoever asks next.
    if (open && (trigger === 'SCHEDULED' || open.sourceId === sourceId))
      return tx.gmailSyncRun.update({ where: { id: open.id }, data: lease });
    if (open)
      await tx.gmailSyncRun.update({
        where: { id: open.id },
        data: {
          status: 'PARTIAL',
          errorCode: 'REPLACED',
          finishedAt: now,
          leaseUntil: null,
        },
      });
    // Starting a run by hand also gives failed emails another chance.
    if (trigger !== 'SCHEDULED')
      await tx.emailMessage.updateMany({
        where: {
          userId,
          OR: [
            { status: 'FAILED' },
            ...(sourceId ? [{ sourceId, status: 'IGNORED' as const }] : []),
          ],
        },
        data: {
          status: 'PENDING',
          attempts: 0,
          nextAttemptAt: null,
          errorCode: null,
        },
      });
    return tx.gmailSyncRun.create({
      data: {
        userId,
        sourceId,
        trigger: !sourceId && !connection.syncedThrough ? 'HISTORICAL' : trigger,
        startedAt: now,
        ...lease,
      },
    });
  });
}

type Run = Awaited<ReturnType<typeof claimRun>>;
type Counters = {
  emailsChecked: number;
  jobsAdded: number;
  duplicateCount: number;
  failedCount: number;
  /** Listed by an earlier, wider window but received before the lookback: skipped unread. */
  skippedOld: number;
};

/** Gmail sync never reads email older than this many days (EMAIL_SYNC_LOOKBACK_DAYS, default 7). */
export const lookbackDays = (historyDays: number) =>
  Math.max(1, Math.min(historyDays, env.EMAIL_SYNC_LOOKBACK_DAYS));

/** Queues every matching email first. The checkpoint moves only once the whole list is saved. */
async function queueEmails(
  gmail: GmailClient,
  run: Run,
  generation: string,
  windowDays: number,
  expired: () => boolean,
) {
  const { userId } = run;
  const connection = await db().gmailConnection.findFirst({
    where: { userId, generation },
    select: { syncedThrough: true },
  });
  if (!connection) throw reauth();
  const { syncedThrough } = connection;
  if (!run.sourceId && syncedThrough && syncedThrough >= run.startedAt) return true;
  const full = run.trigger === 'HISTORICAL' || run.sourceId || !syncedThrough;
  // Even an incremental run after a long pause never reaches past the lookback window.
  const since = Math.max(
    full ? 0 : +syncedThrough! - OVERLAP_MS,
    +run.startedAt - windowDays * DAY,
  );
  const source = run.sourceId
    ? await db().recruitmentSource.findFirst({
        where: { id: run.sourceId, userId },
        select: { senderEmail: true },
      })
    : null;
  if (run.sourceId && !source) return true;
  const q =
    `after:${Math.floor(since / 1000)} ` +
    (source ? 'from:' + source.senderEmail : RECRUITMENT_QUERY);
  let page: string | undefined;
  do {
    if (expired()) return false;
    const { ids, next } = await gmail.list(q, page);
    if (ids.length)
      await serial(userId, async (tx) => {
        await assertConnected(tx, userId, generation);
        await tx.emailMessage.createMany({
          // The real date replaces this one when the email is read.
          data: ids.map((gmailMessageId) => ({
            userId,
            gmailMessageId,
            receivedAt: run.startedAt,
          })),
          skipDuplicates: true,
        });
      });
    page = next;
  } while (page);
  if (!run.sourceId)
    await db().gmailConnection.updateMany({
      where: { userId, generation },
      data: { syncedThrough: run.startedAt },
    });
  return true;
}

const RANK: Record<RecruitmentCategory, number> = {
  REGISTRATION: 0,
  APPLICATION_UPDATES: 1,
  POSSIBLE: 2,
  CONFIRMED_ALERTS: 3,
};
const senderWhere = (userId: string, sender: Sender) => ({
  userId,
  senderEmail: sender.email,
  // Only a shared platform address stands for more than one company.
  ...(sendsForManyCompanies(sender.domain) ? { companyName: sender.companyName } : {}),
});
async function saveSource(
  tx: Prisma.TransactionClient,
  userId: string,
  sender: Sender,
  category: RecruitmentCategory,
  receivedAt: Date,
  jobs: ParsedJob[],
): Promise<RecruitmentSource> {
  const existing = await tx.recruitmentSource.findFirst({
    where: senderWhere(userId, sender),
  });
  const directLinks = jobs.length ? jobs.some((job) => job.direct) : null;
  if (!existing)
    return tx.recruitmentSource.create({
      data: {
        userId,
        companyName: sender.companyName,
        senderEmail: sender.email,
        senderDomain: sender.domain.slice(0, 255),
        category,
        directLinks,
        firstEmailAt: receivedAt,
        lastEmailAt: receivedAt,
        createdAt: new Date(),
      },
    });
  return tx.recruitmentSource.update({
    where: { id: existing.id },
    data: {
      // A group the administrator chose is never changed back.
      ...(!existing.reviewedAt && RANK[category] > RANK[existing.category] ? { category } : {}),
      ...(directLinks === null ? {} : { directLinks: directLinks || existing.directLinks }),
      firstEmailAt:
        !existing.firstEmailAt || receivedAt < existing.firstEmailAt
          ? receivedAt
          : existing.firstEmailAt,
      lastEmailAt:
        !existing.lastEmailAt || receivedAt > existing.lastEmailAt
          ? receivedAt
          : existing.lastEmailAt,
    },
  });
}

type Email = { id: string; gmailMessageId: string; attempts: number };
type Reading = {
  sender: Sender | null;
  receivedAt: Date;
  category: RecruitmentCategory | null;
  jobs: ParsedJob[];
  disabled?: boolean;
  tooOld?: boolean;
};

/** Reads the headers first and opens the body only when they look like a job alert. */
async function readEmail(
  gmail: GmailClient,
  userId: string,
  email: Email,
  signal: AbortSignal,
  cutoff: number,
): Promise<Reading> {
  const headers = await gmail.headers(email.gmailMessageId);
  const { receivedAt, subject } = headers;
  // Outside the lookback window: stop before downloading or parsing the body.
  if (+receivedAt < cutoff) return { sender: null, receivedAt, category: null, jobs: [], tooOld: true };
  const sender = parseSender(headers);
  if (!sender) return { sender: null, receivedAt, category: null, jobs: [] };
  const kind = triage(sender, subject);
  if (kind === 'IGNORE') return { sender: null, receivedAt, category: null, jobs: [] };
  const known = await db().recruitmentSource.findFirst({
    where: senderWhere(userId, sender),
    select: { enabled: true },
  });
  if (known && !known.enabled)
    return { sender, receivedAt, category: null, jobs: [], disabled: true };
  if (kind !== 'OPEN') return { sender, receivedAt, category: kind, jobs: [] };
  const found = extractJobs(await gmail.body(email.gmailMessageId), sender, receivedAt);
  const jobs: ParsedJob[] = [];
  for (let i = 0; i < found.length; i += 5)
    jobs.push(
      ...(await Promise.all(found.slice(i, i + 5).map((job) => resolveLink(job, sender, signal)))),
    );
  const usable = jobs.filter((job) => {
    try {
      return !!publicUrl(job.url);
    } catch {
      return false; // private hosts, other ports or credentials in the link
    }
  });
  if (usable.length) return { sender, receivedAt, category: 'CONFIRMED_ALERTS', jobs: usable };
  return {
    sender: looksLikeAlert(sender, subject) ? sender : null,
    receivedAt,
    category: 'POSSIBLE',
    jobs: [],
  };
}

async function saveEmail(
  userId: string,
  generation: string,
  email: Email,
  reading: Reading,
  counters: Counters,
) {
  const { sender, receivedAt, category, jobs, disabled, tooOld } = reading;
  if (tooOld) {
    await db().emailMessage.updateMany({
      where: { id: email.id, userId },
      data: { receivedAt, status: 'IGNORED', errorCode: 'OUTSIDE_WINDOW', nextAttemptAt: null },
    });
    counters.skippedOld++;
    return;
  }
  const saved = await serial(userId, async (tx) => {
    await assertConnected(tx, userId, generation);
    const source =
      sender &&
      (disabled
        ? await tx.recruitmentSource.findFirst({
            where: senderWhere(userId, sender),
          })
        : await saveSource(tx, userId, sender, category!, receivedAt, jobs));
    const result =
      source && !disabled
        ? await saveJobs(tx, jobs, {
            userId,
            sender: sender!,
            sourceId: source.id,
            emailMessageId: email.id,
            receivedAt,
            now: new Date(),
          })
        : { added: 0, duplicates: 0 };
    await tx.emailMessage.updateMany({
      where: { id: email.id, userId },
      data: {
        sourceId: source?.id ?? null,
        receivedAt,
        isJobAlert: jobs.length > 0,
        status: source && !disabled ? 'PROCESSED' : 'IGNORED',
        nextAttemptAt: null,
        errorCode: null,
      },
    });
    return result;
  });
  counters.emailsChecked++;
  counters.jobsAdded += saved.added;
  counters.duplicateCount += saved.duplicates;
}

async function failEmail(email: Email, code: string, counters: Counters) {
  const attempts = email.attempts + 1;
  const final = attempts >= MAX_ATTEMPTS;
  if (final) counters.failedCount++;
  await db().emailMessage.updateMany({
    where: { id: email.id },
    data: {
      attempts,
      errorCode: code,
      status: final ? 'FAILED' : 'PENDING',
      nextAttemptAt: final
        ? null
        : new Date(Date.now() + 2 ** attempts * 5 * 60000 * (1 + Math.random() / 4)),
    },
  });
}

class SlowDown extends Error {}
async function readEmails(
  gmail: GmailClient,
  run: Run,
  generation: string,
  counters: Counters,
  signal: AbortSignal,
  expired: () => boolean,
  cutoff: number,
) {
  while (!expired()) {
    const batch = await db().emailMessage.findMany({
      where: dueEmails(run.userId, new Date()),
      // Gmail IDs grow over time, so this reads the newest alerts first.
      orderBy: { gmailMessageId: 'desc' },
      take: PARALLEL_EMAILS,
      select: { id: true, gmailMessageId: true, attempts: true },
    });
    if (!batch.length) return;
    const read = await Promise.allSettled(
      batch.map((email) => readEmail(gmail, run.userId, email, signal, cutoff)),
    );
    let stop: unknown;
    for (const [i, result] of read.entries()) {
      const email = batch[i]!;
      if (result.status === 'fulfilled') {
        try {
          await saveEmail(run.userId, generation, email, result.value, counters);
        } catch (error) {
          if (error instanceof AppError) throw error;
          logger.warn(
            { code: (error as { code?: string })?.code },
            'Recruitment email could not be saved',
          );
          await failEmail(email, 'SAVE_FAILED', counters);
        }
        continue;
      }
      const error: unknown = result.reason;
      if (error instanceof GmailError && error.kind === 'NOT_FOUND')
        await db().emailMessage.updateMany({
          where: { id: email.id },
          data: { status: 'IGNORED', errorCode: 'DELETED' },
        });
      else if (error instanceof GmailError && error.kind === 'RATE') stop ??= new SlowDown();
      else if (error instanceof GmailError && error.kind !== 'TEMPORARY') stop = error;
      // Running out of time is not the email's fault, so it does not use up an attempt.
      else if (!signal.aborted)
        await failEmail(
          email,
          error instanceof GmailError ? 'GMAIL_UNAVAILABLE' : 'UNREADABLE',
          counters,
        );
    }
    if (stop) throw stop;
  }
}

const unread = (userId: string): Prisma.JobWhereInput => ({
  importedById: userId,
  isExpired: false,
  source: GMAIL_SOURCE,
  emailReferences: {
    some: { userId, detailsCheckedAt: null },
    none: { userId, detailsCheckedAt: { not: null } },
  },
});
/** Reads public career pages for relevant open jobs only, where the site allows it. */
async function readPages(
  userId: string,
  generation: string,
  roles: string[],
  signal: AbortSignal,
  expired: () => boolean,
) {
  const read = pageReader(signal);
  while (!expired()) {
    const jobs = await db().job.findMany({
      where: unread(userId),
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
      take: PARALLEL_PAGES * 4,
      select: {
        id: true,
        title: true,
        importedCompany: true,
        location: true,
        jobUrl: true,
        externalId: true,
        requirements: true,
      },
    });
    if (!jobs.length) return;
    for (let i = 0; i < jobs.length && !expired(); i += PARALLEL_PAGES)
      await Promise.all(
        jobs.slice(i, i + PARALLEL_PAGES).map(async (job) => {
          const result = roleFit(job.title, roles)
            ? await read(job.jobUrl)
            : ({ kind: 'SKIPPED' } as const);
          if (result.kind === 'RETRY') return;
          await serial(userId, async (tx) => {
            await assertConnected(tx, userId, generation);
            const now = new Date();
            await tx.jobEmailReference.updateMany({
              where: { userId, jobId: job.id },
              data: {
                detailsCheckedAt: now,
                ...(result.kind === 'LOGIN' ? { loginRequired: true } : {}),
              },
            });
            if (result.kind === 'DETAILS')
              await tx.job.updateMany({
                where: { id: job.id, importedById: userId },
                data: detailFields(job, result.page, now),
              });
            else if (result.kind === 'CLOSED')
              await tx.job.updateMany({
                where: { id: job.id, importedById: userId },
                data: { isExpired: true, expiresAt: now },
              });
          });
        }),
      );
    if (signal.aborted) return;
  }
}

/** Uses the existing matching engine, without a notification per batch: the digest reports new jobs. It scores mailbox jobs by rules only. False: time ran out. */
async function matchJobs(userId: string, expired: () => boolean) {
  while (!expired()) {
    const jobs = await db().job.findMany({
      where: {
        importedById: userId,
        isExpired: false,
        source: GMAIL_SOURCE,
        matches: { none: { userId } },
      },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
      take: MATCH_BATCH,
      select: { id: true },
    });
    if (!jobs.length) return true;
    try {
      const jobIds = jobs.map((job) => job.id);
      await score(userId, { jobIds, forceRecalculate: false }, { skipRunCount: true, quiet: true });
      if (
        !(await db().jobMatch.count({
          where: { userId, jobId: { in: jobIds } },
        }))
      )
        return true;
    } catch (error) {
      // Unscored jobs are picked up by the next run, for example once a resume is uploaded.
      logger.warn(
        { code: error instanceof AppError ? error.code : undefined },
        'Gmail job matching postponed',
      );
      return true;
    }
  }
  return false;
}

/** Runs one slice. `remaining` above zero means the same call should be made again. */
export async function syncGmail(
  userId: string,
  options: {
    trigger: GmailSyncTrigger;
    sourceId?: string | null;
    sliceMs?: number;
  },
) {
  const until = Date.now() + (options.sliceMs ?? SLICE_MS);
  const expired = () => Date.now() >= until;
  const run = await claimRun(userId, options.trigger, options.sourceId ?? null);
  const counters: Counters = {
    emailsChecked: 0,
    jobsAdded: 0,
    duplicateCount: 0,
    failedCount: 0,
    skippedOld: 0,
  };
  // Leaves a few seconds to save the last results before the request itself is cut off.
  const signal = AbortSignal.timeout(Math.max(1000, until - Date.now() + 5000));
  let generation = '';
  let errorCode: string | null = null;
  let retryInSeconds = 0;
  let listed = false;
  let matched = false;
  let windowDays = env.EMAIL_SYNC_LOOKBACK_DAYS;
  try {
    const settings = await settingsOf(userId);
    windowDays = lookbackDays(settings.historyDays);
    const cutoff = +run.startedAt - windowDays * DAY;
    const readMailbox = async (renew: boolean) => {
      const access = await credential(userId, renew);
      generation = access.generation;
      const gmail = gmailClient(access.token, signal);
      listed = await queueEmails(gmail, run, generation, windowDays, expired);
      await readEmails(gmail, run, generation, counters, signal, expired, cutoff);
    };
    try {
      await readMailbox(false);
    } catch (error) {
      if (!(error instanceof GmailError) || error.kind !== 'AUTH') throw error;
      // Google can withdraw an access token early. A fresh one settles whether the grant still works.
      await readMailbox(true);
    }
    await readPages(userId, generation, settings.digestRoles, signal, expired);
    matched = await matchJobs(userId, expired);
  } catch (error) {
    if (error instanceof SlowDown || (error instanceof GmailError && error.kind === 'RATE'))
      retryInSeconds = 60;
    else if (error instanceof GmailError) {
      if (error.kind === 'AUTH') await markReauth(userId, generation);
      errorCode =
        { AUTH: 'GMAIL_REAUTHORIZE', DENIED: 'GMAIL_ACCESS_DENIED' }[error.kind as string] ??
        'GMAIL_UNAVAILABLE';
    } else if (error instanceof AppError) errorCode = error.code;
    else {
      logger.error({ code: (error as { code?: string })?.code }, 'Gmail synchronization failed');
      errorCode = 'SYNC_FAILED';
    }
  }
  const now = new Date();
  const [emails, pages] = await Promise.all([
    db().emailMessage.count({ where: dueEmails(userId, now) }),
    db().job.count({ where: unread(userId) }),
  ]);
  const remaining = errorCode ? 0 : emails + pages + (listed ? 0 : 1) + (matched ? 0 : 1);
  const failed = run.failedCount + counters.failedCount;
  const status = errorCode ? 'FAILED' : remaining ? 'RUNNING' : failed ? 'PARTIAL' : 'SUCCEEDED';
  const finished = await db().gmailSyncRun.updateMany({
    // A disconnect, or a newer run, may have closed this one meanwhile.
    where: { id: run.id, status: 'RUNNING', leaseUntil: run.leaseUntil },
    data: {
      status,
      errorCode,
      leaseUntil: null,
      finishedAt: remaining ? null : now,
      emailsChecked: { increment: counters.emailsChecked },
      jobsAdded: { increment: counters.jobsAdded },
      duplicateCount: { increment: counters.duplicateCount },
      failedCount: { increment: counters.failedCount },
    },
  });
  logger.info(
    {
      lookbackDays: windowDays,
      emailsSynced: counters.emailsChecked,
      skippedOutsideWindow: counters.skippedOld,
      jobsAdded: counters.jobsAdded,
      status,
    },
    `Gmail sync: ${counters.emailsChecked} email(s) within the last ${windowDays} day(s)`,
  );
  if (finished.count && (status === 'SUCCEEDED' || status === 'PARTIAL'))
    await db().recruitmentSource.updateMany({
      where: {
        userId,
        enabled: true,
        ...(run.sourceId ? { id: run.sourceId } : {}),
      },
      data: { lastSyncedAt: now },
    });
  return {
    status: finished.count ? status : ('FAILED' as const),
    errorCode: finished.count ? errorCode : 'DISCONNECTED',
    remaining,
    retryInSeconds,
    emailsChecked: run.emailsChecked + counters.emailsChecked,
    jobsAdded: run.jobsAdded + counters.jobsAdded,
  };
}

/** Email references reach their limit; jobs and companies stay. Old alerts stop counting as open. */
export async function applyRetention(userId: string, now = new Date()) {
  const { retentionDays } = await settingsOf(userId);
  await db().emailMessage.deleteMany({
    where: {
      userId,
      status: { not: 'PENDING' },
      receivedAt: { lt: new Date(+now - retentionDays * DAY) },
    },
  });
  await db().job.updateMany({
    where: {
      importedById: userId,
      source: GMAIL_SOURCE,
      isExpired: false,
      lastSeenAt: { lt: new Date(+now - OPEN_DAYS * DAY) },
    },
    data: { isExpired: true, expiresAt: now },
  });
}
