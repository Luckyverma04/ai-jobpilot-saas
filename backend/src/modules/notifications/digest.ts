import { randomUUID } from 'node:crypto';
import { JobSearchQuerySchema } from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { db, lock } from '../auth/session.js';
import { sendSystemEmail } from '../auth/mail.js';
import { search } from '../jobs/jobs.service.js';
import { jobClusterKey, pickFreshestCanonical } from '../jobs/dedupe.js';
import { createOutcomeTapTokensTx } from '../applications/outcomes.js';
import { ensurePreference } from './preferences.js';

export type DigestSummary = {
  users: number;
  emails: number;
  notifications: number;
  skipped: number;
  failed: number;
};
/** Emails still allowed in this run. Maintenance shares one between the daily and weekly steps. */
export type EmailAllowance = { remaining: number };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DUE_AFTER = { DAILY: 23 * HOUR, WEEKLY: (7 * 24 - 1) * HOUR } as const;
const DEADLINE_WINDOW = 48 * HOUR;
const OUTCOME_DELAY = 7 * DAY;
const JOBS_PER_SEARCH = 10;
const WATCHED_PER_DIGEST = 10;
const MATCHES_PER_DIGEST = 5;
const FOLLOW_UPS_PER_USER = 10;
const FOLLOW_UPS_PER_RUN = 200;
const OUTCOME_PROMPTS_PER_USER = 5;
const eligible = { emailVerified: true, deletedAt: null, accountStatus: 'ACTIVE' } as const;
const one = (v: string) => v.replace(/\s+/g, ' ').trim();
const day = (d: Date) => d.toISOString().slice(0, 10);

const dueSearchWhere = (now: Date): Prisma.SavedSearchWhereInput => ({
  user: eligible,
  OR: (['DAILY', 'WEEKLY'] as const).map((frequency) => ({
    frequency,
    OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(now.getTime() - DUE_AFTER[frequency]) } }],
  })),
});

/**
 * Every user with anything pending, oldest work first, each listed once. Read once per run, so no
 * query has to carry a growing list of the users already handled.
 */
async function candidates(now: Date) {
  const outcomeCutoff = new Date(+now - OUTCOME_DELAY);
  const recentMatchFloor = new Date(+now - 7 * DAY);
  const [searches, followUps, deadlines, watchers, outcomeApps, matchedUsers] = await Promise.all([
    db().savedSearch.findMany({
      where: dueSearchWhere(now),
      orderBy: [{ lastRunAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      distinct: ['userId'],
      select: { userId: true },
    }),
    db().application.findMany({
      where: { nextFollowUpAt: { lte: now }, followUpNotifiedAt: null, user: eligible },
      orderBy: [{ nextFollowUpAt: 'asc' }, { id: 'asc' }],
      distinct: ['userId'],
      select: { userId: true },
    }),
    db().savedJob.findMany({
      where: {
        deadlineRemindedAt: null,
        user: eligible,
        job: { isExpired: false, applicationDeadline: { gt: now, lte: new Date(+now + DEADLINE_WINDOW) } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      distinct: ['userId'],
      select: { userId: true },
    }),
    // Followed companies that posted something since the user was last told about them.
    db().$queryRaw<{ userId: string }[]>`SELECT DISTINCT w."userId" FROM "CompanyWatch" w
 JOIN "User" u ON u.id=w."userId" AND u."emailVerified" AND u."deletedAt" IS NULL AND u."status"::text='ACTIVE'
 JOIN "Company" c ON c."normalizedName"=w."companyKey"
 JOIN "Job" j ON j."companyId"=c.id AND j."createdAt">coalesce(w."lastNotifiedAt",w."createdAt") AND j."createdAt"<=${now}
 WHERE NOT j."isExpired" AND j."duplicateOfId" IS NULL AND j."importedById" IS NULL`,
    db().application.findMany({
      where: {
        user: eligible,
        status: 'SUBMITTED',
        outcomeAskedAt: null,
        appliedAt: { not: null },
        OR: [{ appliedAt: { lte: outcomeCutoff } }, { nextFollowUpAt: { lte: now } }],
      },
      orderBy: [{ appliedAt: 'asc' }, { id: 'asc' }],
      distinct: ['userId'],
      select: { userId: true },
    }),
    db().jobMatch.findMany({
      where: {
        user: eligible,
        createdAt: { gt: recentMatchFloor, lte: now },
        score: { gte: 50 },
        job: {
          isExpired: false,
          duplicateOfId: null,
          AND: [{ OR: [{ riskLevel: null }, { riskLevel: { not: 'HIGH' } }] }],
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      distinct: ['userId'],
      select: { userId: true },
    }),
  ]);
  return new Set(
    [...searches, ...followUps, ...deadlines, ...watchers, ...outcomeApps, ...matchedUsers].map(
      (r) => r.userId,
    ),
  );
}

type Item = { title: string; company: string | null; extra?: string };
type OutcomePromptItem = {
  title: string;
  company: string | null;
  links: { interview: string; offer: string; rejected: string; noReply: string };
};
type Claim = {
  watches: { id: string; lastNotifiedAt: Date | null }[];
  searches: { id: string; lastRunAt: Date | null; lastNotifiedAt: Date | null }[];
  savedJobIds: string[];
  applicationIds: string[];
  outcomeAppIds: string[];
  outcomePromptGroupIds: string[];
  notificationIds: string[];
};
class Contended extends Error {}

function compose(
  link: string,
  unsubscribe: string,
  parts: {
    searches: { name: string; items: Item[] }[];
    deadlines: Item[];
    followUps: Item[];
    watched: Item[];
    topMatches: Item[];
    outcomes: OutcomePromptItem[];
  },
) {
  const line = (i: Item) =>
    '- ' +
    one(i.title) +
    (i.company ? ' · ' + one(i.company) : '') +
    (i.extra ? ' (' + i.extra + ')' : '');
  const out = ['Here is what changed in your AI JobPilot search.', ''];
  if (parts.topMatches.length)
    out.push('Top new matches:', ...parts.topMatches.map(line), '');
  for (const s of parts.searches) out.push('New for "' + one(s.name) + '":', ...s.items.map(line), '');
  if (parts.watched.length) out.push('New at companies you follow:', ...parts.watched.map(line), '');
  if (parts.deadlines.length) out.push('Closing within 48 hours:', ...parts.deadlines.map(line), '');
  if (parts.followUps.length) out.push('Follow-ups due:', ...parts.followUps.map(line), '');
  if (parts.outcomes.length) {
    out.push('Quick check-in (one-tap update):');
    for (const o of parts.outcomes) {
      const target = one(o.title) + (o.company ? ' at ' + one(o.company) : '');
      out.push(
        `Any update on ${target}?`,
        `  Interview: ${o.links.interview}`,
        `  Offer: ${o.links.offer}`,
        `  Rejected: ${o.links.rejected}`,
        `  No reply yet: ${o.links.noReply}`,
        '',
      );
    }
  }
  out.push('Open AI JobPilot: ' + link, '', 'Stop these emails: ' + unsubscribe);
  const jobs =
    parts.topMatches.length +
    parts.searches.reduce((n, s) => n + s.items.length, 0) +
    parts.watched.length;
  const bits = [
    jobs ? jobs + ' new job' + (jobs === 1 ? '' : 's') : '',
    parts.deadlines.length ? 'closing soon' : '',
    parts.followUps.length ? 'follow-up due' : '',
    parts.outcomes.length ? 'outcome check-in' : '',
  ].filter(Boolean);
  return { subject: 'AI JobPilot: ' + bits.join(', '), text: out.join('\n') };
}

async function release(userId: string, now: Date, claim: Claim) {
  await db().$transaction(async (tx) => {
    for (const s of claim.searches)
      await tx.savedSearch.updateMany({
        where: { id: s.id, userId, lastRunAt: now },
        data: { lastRunAt: s.lastRunAt, lastNotifiedAt: s.lastNotifiedAt },
      });
    for (const w of claim.watches)
      await tx.companyWatch.updateMany({
        where: { id: w.id, userId },
        data: { lastNotifiedAt: w.lastNotifiedAt },
      });
    await tx.savedJob.updateMany({
      where: { userId, id: { in: claim.savedJobIds } },
      data: { deadlineRemindedAt: null },
    });
    await tx.application.updateMany({
      where: { userId, id: { in: claim.applicationIds } },
      data: { followUpNotifiedAt: null },
    });
    if (claim.outcomeAppIds.length) {
      await tx.application.updateMany({
        where: { userId, id: { in: claim.outcomeAppIds }, outcomeAskedAt: now },
        data: { outcomeAskedAt: null },
      });
    }
    if (claim.outcomePromptGroupIds.length) {
      await tx.outcomeTapToken.deleteMany({
        where: { userId, promptGroupId: { in: claim.outcomePromptGroupIds } },
      });
    }
    await tx.notification.deleteMany({ where: { userId, id: { in: claim.notificationIds } } });
  });
}

/**
 * Sends at most one digest per user. State is claimed in one transaction (timestamps + in-app
 * notifications) BEFORE the email goes out, so a crash can never resend the same jobs; if the email
 * is not delivered the claim is rolled back and the user is retried on the next run.
 */
export async function runDigests(
  options: { now?: Date; deadline?: number; allowance?: EmailAllowance } = {},
): Promise<DigestSummary> {
  const now = options.now ?? new Date();
  const summary: DigestSummary = { users: 0, emails: 0, notifications: 0, skipped: 0, failed: 0 };
  const stop = () => options.deadline !== undefined && Date.now() >= options.deadline;
  const sentToday = await db().digestDelivery.count({
    where: { sentAt: { gte: new Date(+now - DAY) } },
  });
  const allowance = options.allowance ?? { remaining: env.DIGEST_MAX_EMAILS_PER_RUN };
  const capped = () =>
    allowance.remaining <= 0 ||
    sentToday + summary.emails >= env.DIGEST_MAX_EMAILS_PER_DAY;
  let followBudget = FOLLOW_UPS_PER_RUN;
  // Out of time: don't look for candidates at all. (An exhausted email allowance still lets users
  // who turned email off get their in-app notifications, so it is not checked here.)
  if (stop()) return summary;
  for (const userId of await candidates(now)) {
    if (stop()) return summary;
    try {
      const outcome: Outcome = await digestUser(userId, now, followBudget, capped);
      if (outcome === 'CAPPED') return summary;
      if (outcome === 'SKIPPED') summary.skipped++;
      else if (outcome === 'FAILED') summary.failed++;
      else {
        summary.users++;
        if (outcome.emailed) {
          summary.emails++;
          allowance.remaining--;
        }
        summary.notifications += outcome.notifications;
        followBudget -= outcome.followUps;
      }
    } catch (error) {
      summary.failed++;
      logger.warn({ userId, err: error instanceof Error ? error.name : 'unknown' }, 'Digest failed for user');
    }
  }
  return summary;
}

type Outcome = 'SKIPPED' | 'FAILED' | 'CAPPED' | { emailed: boolean; notifications: number; followUps: number };
async function digestUser(
  userId: string,
  now: Date,
  followBudget: number,
  capped: () => boolean,
): Promise<Outcome> {
  const user = await db().user.findFirst({
    where: { id: userId, ...eligible },
    select: { email: true },
  });
  if (!user) return 'SKIPPED' as const;

  const [due, lastDaily, jobPref] = await Promise.all([
    db().savedSearch.findMany({
      where: { ...dueSearchWhere(now), userId },
      orderBy: [{ lastRunAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: 10,
    }),
    db().digestDelivery.findFirst({
      where: { userId, kind: 'DAILY' },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
      select: { sentAt: true },
    }),
    db().jobPreference.findUnique({
      where: { userId },
      select: { minMatchScore: true },
    }),
  ]);
  const matchThreshold = jobPref?.minMatchScore ?? 70;
  const matchSince = lastDaily?.sentAt ?? new Date(0);

  const found: { id: string; name: string; items: Item[] }[] = [];
  const jobIds = new Set<string>();
  const clusterKeys = new Set<string>();
  for (const row of due) {
    const parsed = JobSearchQuerySchema.safeParse({
      ...(row.query as object),
      page: 1,
      limit: JOBS_PER_SEARCH,
      includeExpired: false,
    });
    if (!parsed.success) continue;
    const since = new Date(Math.max(+(row.lastNotifiedAt ?? 0), +row.createdAt));
    const page = await search(userId, parsed.data, { since, until: now });
    const items = page.items
      .filter((job) => {
        const key = jobClusterKey({
          id: job.id,
          title: job.title,
          location: job.location,
          companyName: job.companyName,
        });
        if (jobIds.has(job.id) || clusterKeys.has(key)) return false;
        jobIds.add(job.id);
        clusterKeys.add(key);
        return true;
      })
      .map((job) => ({ title: job.title, company: job.companyName }));
    if (items.length) found.push({ id: row.id, name: row.name, items });
  }

  // Batched query for canonical top new matches since last daily digest (never N+1), collapsed by cluster.
  const rawMatchRows = await db().jobMatch.findMany({
    where: {
      userId,
      createdAt: { gt: matchSince, lte: now },
      score: { gte: matchThreshold },
      job: {
        isExpired: false,
        duplicateOfId: null,
        AND: [{ OR: [{ riskLevel: null }, { riskLevel: { not: 'HIGH' } }] }],
        feedback: { none: { userId, kind: 'NOT_INTERESTED' } },
        applications: { none: { userId } },
      },
    },
    orderBy: [{ score: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    take: 25,
    select: {
      jobId: true,
      score: true,
      job: {
        select: {
          id: true,
          title: true,
          location: true,
          dedupeKey: true,
          duplicateOfId: true,
          postedAt: true,
          createdAt: true,
          importedCompany: true,
          company: { select: { name: true } },
        },
      },
    },
  });
  const matchRows = pickFreshestCanonical(rawMatchRows, (m) => m.job)
    .filter((m) => !jobIds.has(m.jobId) && !clusterKeys.has(jobClusterKey(m.job)))
    .slice(0, MATCHES_PER_DIGEST);
  for (const m of matchRows) {
    jobIds.add(m.jobId);
    clusterKeys.add(jobClusterKey(m.job));
  }

  // Followed companies: one batched query for every watch, never one per company or job.
  const watches = await db().companyWatch.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  const watched: Item[] = [];
  if (watches.length) {
    const since = new Map(watches.map((w) => [w.companyKey, w.lastNotifiedAt ?? w.createdAt]));
    const rows = await db().job.findMany({
      where: {
        importedById: null,
        isExpired: false,
        duplicateOfId: null,
        AND: [{ OR: [{ riskLevel: null }, { riskLevel: { not: 'HIGH' } }] }],
        createdAt: { gt: new Date(Math.min(...[...since.values()].map(Number))), lte: now },
        company: { normalizedName: { in: [...since.keys()] } },
        feedback: { none: { userId, kind: 'NOT_INTERESTED' } },
        reports: { none: { userId } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 60,
      select: {
        id: true,
        title: true,
        location: true,
        dedupeKey: true,
        duplicateOfId: true,
        postedAt: true,
        createdAt: true,
        company: { select: { name: true, normalizedName: true } },
      },
    });
    for (const job of pickFreshestCanonical(rows, (r) => r)) {
      if (watched.length >= WATCHED_PER_DIGEST) break;
      const key = jobClusterKey(job);
      if (
        jobIds.has(job.id) ||
        clusterKeys.has(key) ||
        job.createdAt <= since.get(job.company!.normalizedName)!
      )
        continue;
      jobIds.add(job.id);
      clusterKeys.add(key);
      watched.push({ title: job.title, company: job.company!.name });
    }
  }
  const savedJobs = await db().savedJob.findMany({
    where: {
      userId,
      deadlineRemindedAt: null,
      job: { isExpired: false, applicationDeadline: { gt: now, lte: new Date(+now + DEADLINE_WINDOW) } },
    },
    orderBy: { createdAt: 'asc' },
    take: 20,
    select: {
      id: true,
      job: {
        select: {
          title: true,
          importedCompany: true,
          applicationDeadline: true,
          company: { select: { name: true } },
        },
      },
    },
  });
  const outcomeCutoff = new Date(+now - OUTCOME_DELAY);
  const [applications, outcomeApps] = await Promise.all([
    db().application.findMany({
      where: { userId, nextFollowUpAt: { lte: now }, followUpNotifiedAt: null },
      orderBy: [{ nextFollowUpAt: 'asc' }, { id: 'asc' }],
      take: Math.max(0, Math.min(FOLLOW_UPS_PER_USER, followBudget)),
      select: {
        id: true,
        job: { select: { title: true, importedCompany: true, company: { select: { name: true } } } },
      },
    }),
    db().application.findMany({
      where: {
        userId,
        status: 'SUBMITTED',
        outcomeAskedAt: null,
        appliedAt: { not: null },
        OR: [{ appliedAt: { lte: outcomeCutoff } }, { nextFollowUpAt: { lte: now } }],
      },
      orderBy: [{ appliedAt: 'asc' }, { id: 'asc' }],
      take: OUTCOME_PROMPTS_PER_USER,
      select: {
        id: true,
        job: { select: { title: true, importedCompany: true, company: { select: { name: true } } } },
      },
    }),
  ]);
  const name = (j: { importedCompany: string | null; company: { name: string } | null }) =>
    j.importedCompany ?? j.company?.name ?? null;
  const topMatches: Item[] = matchRows.map((m) => ({
    title: m.job.title,
    company: name(m.job),
    extra: `${m.score}% match`,
  }));
  const deadlines: Item[] = savedJobs.map((s) => ({
    title: s.job.title,
    company: name(s.job),
    extra: 'closes ' + day(s.job.applicationDeadline!),
  }));
  const followUps: Item[] = applications.map((a) => ({ title: a.job.title, company: name(a.job) }));
  const hasDiscovery =
    found.length > 0 || deadlines.length > 0 || watched.length > 0 || topMatches.length > 0;
  const hasOutcomePrompts = outcomeApps.length > 0;
  if (!hasDiscovery && !followUps.length && !hasOutcomePrompts) {
    // Nothing new: remember the check so the search is not re-run until it is due again.
    if (due.length)
      await db().savedSearch.updateMany({
        where: { userId, id: { in: due.map((d) => d.id) } },
        data: { lastRunAt: now },
      });
    return 'SKIPPED' as const;
  }
  const pref = await ensurePreference(userId);
  const wantsEmail =
    (pref.digestEmail && hasDiscovery) ||
    (pref.followUpEmail && (followUps.length > 0 || hasOutcomePrompts));
  if (wantsEmail && capped()) return 'CAPPED' as const;

  const claim: Claim = {
    watches: watches.map((w) => ({ id: w.id, lastNotifiedAt: w.lastNotifiedAt })),
    searches: due.map((d) => ({ id: d.id, lastRunAt: d.lastRunAt, lastNotifiedAt: d.lastNotifiedAt })),
    savedJobIds: savedJobs.map((s) => s.id),
    applicationIds: applications.map((a) => a.id),
    outcomeAppIds: outcomeApps.map((a) => a.id),
    outcomePromptGroupIds: [],
    notificationIds: [],
  };
  const total =
    found.reduce((n, s) => n + s.items.length, 0) + watched.length + topMatches.length;
  const notices: { id: string; title: string; body: string }[] = [];
  if (hasDiscovery) {
    const bits = [
      total
        ? total +
          ' new job' +
          (total === 1 ? '' : 's') +
          (topMatches.length ? ' including top matches' : '') +
          (watched.length ? ' for your saved searches and followed companies' : '')
        : '',
      deadlines.length ? deadlines.length + ' saved job' + (deadlines.length === 1 ? '' : 's') + ' closing within 48 hours' : '',
    ].filter(Boolean);
    notices.push({ id: randomUUID(), title: 'Your job digest', body: bits.join('; ') + '.' });
  }
  for (const a of applications)
    notices.push({
      id: randomUUID(),
      title: 'Follow-up due',
      body: 'Time to follow up on ' + one(a.job.title) + (name(a.job) ? ' at ' + one(name(a.job)!) : '') + '.',
    });
  for (const a of outcomeApps) {
    const companyName = name(a.job);
    notices.push({
      id: randomUUID(),
      title: 'Application outcome check',
      body:
        'Any update on ' +
        one(a.job.title) +
        (companyName ? ' at ' + one(companyName) : '') +
        '?',
    });
  }
  claim.notificationIds = notices.map((n) => n.id);
  const notified = new Set(found.map((f) => f.id));
  const base = env.APP_BASE_URL.replace(/\/$/, '');
  const outcomeEmailItems: OutcomePromptItem[] = [];
  try {
    await db().$transaction(
      async (tx) => {
        await lock(tx, userId);
        for (const s of due) {
          const result = await tx.savedSearch.updateMany({
            where: { id: s.id, userId, lastRunAt: s.lastRunAt, lastNotifiedAt: s.lastNotifiedAt },
            data: { lastRunAt: now, ...(notified.has(s.id) ? { lastNotifiedAt: now } : {}) },
          });
          if (result.count !== 1) throw new Contended();
        }
        const reminded = await tx.savedJob.updateMany({
          where: { userId, id: { in: claim.savedJobIds }, deadlineRemindedAt: null },
          data: { deadlineRemindedAt: now },
        });
        const followed = await tx.application.updateMany({
          where: {
            userId,
            id: { in: claim.applicationIds },
            followUpNotifiedAt: null,
            nextFollowUpAt: { lte: now },
          },
          data: { followUpNotifiedAt: now },
        });
        const asked = await tx.application.updateMany({
          where: {
            userId,
            id: { in: claim.outcomeAppIds },
            outcomeAskedAt: null,
            status: 'SUBMITTED',
          },
          data: { outcomeAskedAt: now },
        });
        if (
          reminded.count !== claim.savedJobIds.length ||
          followed.count !== claim.applicationIds.length ||
          asked.count !== claim.outcomeAppIds.length
        )
          throw new Contended();
        if (wantsEmail && pref.followUpEmail && outcomeApps.length) {
          for (const a of outcomeApps) {
            const groupId = randomUUID();
            claim.outcomePromptGroupIds.push(groupId);
            const rawTokens = await createOutcomeTapTokensTx(tx, {
              userId,
              applicationId: a.id,
              promptGroupId: groupId,
              now,
            });
            const tapUrl = (tok: string) =>
              base + '/api/v1/applications/outcome-tap?ot=' + encodeURIComponent(tok);
            outcomeEmailItems.push({
              title: a.job.title,
              company: name(a.job),
              links: {
                interview: tapUrl(rawTokens.INTERVIEW),
                offer: tapUrl(rawTokens.OFFER),
                rejected: tapUrl(rawTokens.REJECTED),
                noReply: tapUrl(rawTokens.NO_REPLY),
              },
            });
          }
        }
        if (watches.length)
          await tx.companyWatch.updateMany({
            where: { userId, id: { in: watches.map((w) => w.id) } },
            data: { lastNotifiedAt: now },
          });
        await tx.notification.createMany({ data: notices.map((n) => ({ ...n, userId })) });
      },
      { timeout: 20000 },
    );
  } catch (error) {
    // Something changed concurrently; leave everything untouched and try again next run.
    if (error instanceof Contended) return 'SKIPPED' as const;
    throw error;
  }
  const result = { emailed: false, notifications: notices.length, followUps: applications.length };
  if (!wantsEmail) return result;

  const mail = compose(
    base + (found.length || deadlines.length || watched.length || topMatches.length ? '/jobs' : '/applications'),
    // `t` rather than `token`: system mail redacts any `token=` value.
    base + '/api/v1/notifications/unsubscribe?t=' + pref.unsubscribeToken,
    {
      searches: pref.digestEmail ? found : [],
      deadlines: pref.digestEmail ? deadlines : [],
      followUps: pref.followUpEmail ? followUps : [],
      watched: pref.digestEmail ? watched : [],
      topMatches: pref.digestEmail ? topMatches : [],
      outcomes: pref.followUpEmail ? outcomeEmailItems : [],
    },
  );
  let delivered = false;
  try {
    delivered = (
      await sendSystemEmail({
        to: user.email,
        subject: mail.subject,
        text: mail.text,
        respectDailyCap: true,
      })
    ).delivered;
  } catch {
    logger.warn({ userId }, 'Digest email failed');
  }
  if (!delivered) {
    await release(userId, now, claim);
    return 'FAILED' as const;
  }
  await db().digestDelivery.create({ data: { userId, jobCount: total, kind: 'DAILY' } });
  return { ...result, emailed: true };
}
