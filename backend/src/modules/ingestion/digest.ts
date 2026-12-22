import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { recordAdminAudit } from '../ai/controlCenter.js';
import { serial } from '../applications/applications.service.js';
import { sendSystemEmail } from '../auth/mail.js';
import { db } from '../auth/session.js';
import { fitsRole, hiddenTitle } from '../jobs/priority.js';
import { isTechTitle } from '../jobs/relevance.js';
import { statedExperience } from './experience.js';
import { AUDIT_TARGET, settingsOf } from './ingestion.service.js';

const MAX_JOBS = 50;
const RECOMMENDED_SCORE = 75;
const UNKNOWN = 'not stated';

const select = {
  id: true,
  title: true,
  importedCompany: true,
  company: { select: { name: true } },
  location: true,
  applyUrl: true,
  fingerprint: true,
  skills: true,
  requirements: true,
  description: true,
  experienceLevel: true,
  applicationDeadline: true,
  createdAt: true,
} satisfies Prisma.JobSelect;

/** 2 for a chosen role, 1 for another software job when software roles were chosen, 0 to leave it out. */
export function roleFit(title: string, roles: string[]) {
  if (roles.some((role) => fitsRole(title, role))) return 2;
  const software = roles.some((role) => /\b(?:software|developer|sde|swe)\b/i.test(role));
  return software && isTechTitle(title) && !hiddenTitle(title) ? 1 : 0;
}
const one = (value: string) => value.replace(/\s+/g, ' ').trim();
const day = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  dateStyle: 'medium',
});
const plural = (count: number, word: string, many = word + 's') =>
  `${count} ${count === 1 ? word : many}`;

async function content(userId: string, roles: string[], since: Date | null) {
  const [jobs, sent, sources] = await Promise.all([
    db().job.findMany({
      where: { isExpired: false, emailReferences: { some: { userId } } },
      select: {
        ...select,
        matches: { where: { userId }, select: { score: true } },
        emailReferences: {
          where: { userId },
          orderBy: { confidence: 'desc' },
          take: 1,
          select: { source: { select: { companyName: true } } },
        },
      },
    }),
    db().jobAlertDelivery.findMany({
      where: { userId },
      select: { jobKey: true },
    }),
    db().recruitmentSource.findMany({
      where: {
        userId,
        category: 'CONFIRMED_ALERTS',
        ...(since ? { createdAt: { gt: since } } : {}),
      },
      select: { companyName: true },
      orderBy: { companyName: 'asc' },
    }),
  ]);
  const delivered = new Set(sent.map((row) => row.jobKey));
  const fresh = jobs.filter((job) => !delivered.has(job.fingerprint));
  // A chosen role is worth ten match points, so close calls favour what was asked for.
  const rank = (job: { fit: number; score: number | null }) => (job.score ?? 0) + job.fit * 10;
  const relevant = fresh
    .map((job) => ({ ...job, fit: roleFit(job.title, roles) }))
    .filter((job) => job.fit)
    .map((job) => ({
      ...job,
      company: job.importedCompany ?? job.company?.name ?? 'Company not stated',
      score: job.matches[0]?.score ?? null,
      source: job.emailReferences[0]?.source.companyName ?? 'Gmail',
    }))
    .sort((a, b) => rank(b) - rank(a) || +b.createdAt - +a.createdAt);
  return {
    jobs: relevant.slice(0, MAX_JOBS),
    waiting: Math.max(0, relevant.length - MAX_JOBS),
    other: fresh.length - relevant.length,
    sources: [...new Set(sources.map((row) => one(row.companyName)))],
  };
}
type Content = Awaited<ReturnType<typeof content>>;

function compose({ jobs, waiting, other, sources }: Content) {
  const page = env.APP_BASE_URL.replace(/\/$/, '') + '/admin/ingestion';
  const companies = new Map<string, Content['jobs']>();
  for (const job of jobs)
    companies.set(one(job.company), [...(companies.get(one(job.company)) ?? []), job]);
  const best = jobs.filter((job) => (job.score ?? 0) >= RECOMMENDED_SCORE).slice(0, 5);
  const lines = [
    `${plural(jobs.length, 'new job')} for your preferred roles, from ${plural(companies.size, 'company', 'companies')}.`,
    '',
  ];
  if (best.length)
    lines.push(
      'BEST MATCHES',
      ...best.map(
        (job) => `- ${one(job.title)}, ${one(job.company)} (${Math.round(job.score!)}% match)`,
      ),
      '',
    );
  for (const [company, rows] of companies) {
    lines.push(company.toUpperCase());
    for (const job of rows)
      lines.push(
        `- ${one(job.title)}`,
        `  Location: ${job.location ? one(job.location) : UNKNOWN}`,
        `  Experience: ${statedExperience(job) ?? UNKNOWN}`,
        `  Skills: ${job.skills.length ? job.skills.slice(0, 8).map(one).join(', ') : UNKNOWN}`,
        `  Resume match: ${job.score === null ? 'not scored yet' : Math.round(job.score) + '%'}`,
        `  Apply by: ${job.applicationDeadline ? day.format(job.applicationDeadline) : UNKNOWN}`,
        `  Found in: ${one(job.source)} email`,
        `  Apply: ${job.applyUrl}`,
      );
    lines.push('');
  }
  if (sources.length)
    lines.push('NEW COMPANIES SENDING JOB ALERTS', ...sources.map((name) => '- ' + name), '');
  if (waiting)
    lines.push(`${plural(waiting, 'more matching job')} will follow in the next digest.`);
  if (other)
    lines.push(`${plural(other, 'other job')} outside your preferred roles: ${page}?tab=jobs`);
  lines.push(`Change or stop this email: ${page}?tab=notifications`);
  return {
    subject: jobs.length
      ? `Weekly job digest: ${plural(jobs.length, 'new job')} from ${plural(companies.size, 'company', 'companies')}`
      : `Weekly job digest: ${plural(sources.length, 'new company', 'new companies')} found`,
    text: lines.join('\n'),
  };
}

export type DigestResult = {
  status: 'SENT' | 'NOTHING_NEW' | 'FAILED' | 'BUSY';
  jobs: number;
};
/** Reserves the jobs before sending, so an overlapping run can never send the same job twice. */
export async function sendJobDigest(userId: string, now = new Date()): Promise<DigestResult> {
  const settings = await settingsOf(userId);
  const user = await db().user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true },
  });
  const row = await db().ingestionSettings.findUnique({
    where: { userId },
    select: { lastDigestAt: true },
  });
  const previous = row?.lastDigestAt ?? null;
  const found = await content(userId, settings.digestRoles, previous);
  const keys = found.jobs.map((job) => job.fingerprint);
  const claimed = await serial(userId, async (tx) => {
    await tx.ingestionSettings.createMany({
      data: { ...settings, userId },
      skipDuplicates: true,
    });
    const won = await tx.ingestionSettings.updateMany({
      where: { userId, lastDigestAt: previous },
      data: { lastDigestAt: now },
    });
    if (won.count)
      await tx.jobAlertDelivery.createMany({
        data: keys.map((jobKey) => ({ userId, jobKey, sentAt: now })),
      });
    return won.count > 0;
  });
  if (!claimed) return { status: 'BUSY', jobs: 0 };
  if (!keys.length && !found.sources.length) return { status: 'NOTHING_NEW', jobs: 0 };
  const mail = compose(found);
  let delivered = false;
  try {
    ({ delivered } = await sendSystemEmail({
      to: settings.digestRecipient ?? user.email,
      ...mail,
    }));
  } catch {
    logger.warn('Job digest email failed');
  }
  if (!delivered)
    await serial(userId, async (tx) => {
      await tx.jobAlertDelivery.deleteMany({
        where: { userId, jobKey: { in: keys }, sentAt: now },
      });
      await tx.ingestionSettings.updateMany({
        where: { userId, lastDigestAt: now },
        data: { lastDigestAt: previous },
      });
    });
  await recordAdminAudit({
    adminUserId: userId,
    action: delivered ? 'JOB_DIGEST_SENT' : 'JOB_DIGEST_FAILED',
    targetType: AUDIT_TARGET,
    targetId: userId,
    summary: delivered
      ? `Job digest sent with ${plural(keys.length, 'job')}`
      : 'Job digest could not be sent. It will be tried again at the next check.',
    metadata: { jobs: keys.length },
  });
  return { status: delivered ? 'SENT' : 'FAILED', jobs: keys.length };
}
