import type { Prisma } from '@prisma/client';
import { hash } from '../auth/session.js';
import { targets } from '../matching/engine.js';
import { indexedFields } from '../jobs/priority.js';
import { normalize, normalizeKey } from '../job-sources/connectors.js';
import type { parsePosting } from '../jobs/postingPage.js';
import { DiscoveryPlatform, type EmploymentType } from '@jobpilot/shared';
import type { ParsedJob, Sender } from './emailParser.js';

/** Private jobs share one inactive source, which also marks them as mailbox data. */
export const GMAIL_SOURCE = {
  type: 'MANUAL_IMPORT' as const,
  baseUrl: 'https://gmail.invalid/',
};
/** Alerts announce a job once. After this long without another mention it is treated as closed. */
export const OPEN_DAYS = 60;
const DAY = 86400000;
const PENDING_DETAILS =
  'The email did not include a full description. Open the listing to read it.';

export const isOpen = (receivedAt: Date, deadline: Date | null, now: Date) =>
  now.getTime() - receivedAt.getTime() < OPEN_DAYS * DAY && !(deadline && deadline < now);

/** One identity per real opening. Equal titles alone never make two jobs the same. */
export function jobFingerprint(userId: string, job: ParsedJob, copy: number) {
  const url = new URL(job.url);
  const company = normalizeKey(job.companyName ?? '');
  const key = job.direct
    ? ['url', url.host + url.pathname + url.search]
    : job.externalJobId
      ? ['id', company, job.externalJobId.toLowerCase()]
      : // Hidden links change in every email, so only the wording can identify the job.
        ['text', company, normalizeKey(job.title), normalizeKey(job.location ?? ''), copy];
  return hash(JSON.stringify(['gmail', userId, ...key]));
}

/** An email often gives only a title, but "React Developer" already names a skill to compare. */
const titleSkills = (title: string) =>
  targets({
    title,
    description: 'Skills ' + title,
    skills: [],
    requirements: [],
    location: null,
    salaryCurrency: null,
    salaryMin: null,
    salaryMax: null,
  });

type Facts = Pick<ParsedJob, 'title' | 'companyName' | 'location' | 'url'> &
  Partial<Pick<ParsedJob, 'employmentType'>>;
/** Runs the existing normalizer, so matching sees these jobs like any other. */
function fields(job: Facts, description: string, externalId: string, requirements: string[] = []) {
  const { companyName, companySlug, sourcePlatform, applicationDeadline, postedAt, ...rest } =
    normalize(
      {
        type: 'PUBLIC_FEED',
        baseUrl: job.url,
        name: job.companyName ?? 'Unknown company',
      },
      {
        title: job.title,
        location: job.location,
        description,
        jobUrl: job.url,
        externalId,
        employmentType: (job.employmentType ?? undefined) as EmploymentType | undefined,
      },
    );
  void [companyName, companySlug, sourcePlatform, applicationDeadline, postedAt];
  const data = {
    ...rest,
    skills: [...new Set([...rest.skills, ...titleSkills(job.title)])],
    requirements: [...new Set([...requirements, ...rest.requirements])],
  };
  return {
    ...data,
    ...indexedFields({ ...data, companyName: job.companyName ?? '' }),
    dedupeKey: null, // private jobs are never merged into the shared catalog
  };
}

export type SaveContext = {
  userId: string;
  sender: Sender;
  sourceId: string;
  emailMessageId: string;
  receivedAt: Date;
  now: Date;
};
export async function saveJobs(tx: Prisma.TransactionClient, jobs: ParsedJob[], ctx: SaveContext) {
  if (!jobs.length) return { added: 0, duplicates: 0 };
  const { userId, receivedAt, now } = ctx;
  const catalog = await tx.jobSource.upsert({
    where: { type_baseUrl: GMAIL_SOURCE },
    create: { ...GMAIL_SOURCE, name: 'Gmail job alerts', isActive: false },
    update: {},
  });
  const copies = new Map<string, number>();
  const rows = jobs.map((job) => {
    const text = JSON.stringify(
      [job.companyName, job.title, job.location].map((v) => normalizeKey(v ?? '')),
    );
    const copy = copies.get(text) ?? 0;
    copies.set(text, copy + 1);
    return { job, fingerprint: jobFingerprint(userId, job, copy) };
  });
  const direct = rows.filter(({ job }) => job.direct).map(({ job }) => job.url);
  const [mine, shared] = await Promise.all([
    tx.job.findMany({
      where: {
        importedById: userId,
        fingerprint: { in: rows.map((row) => row.fingerprint) },
      },
      select: {
        id: true,
        fingerprint: true,
        lastSeenAt: true,
        applicationDeadline: true,
      },
    }),
    // The exact page may already be listed by one of the existing job providers.
    tx.job.findMany({
      where: {
        importedById: null,
        isExpired: false,
        sourcePlatform: { in: DiscoveryPlatform.options },
        OR: [{ jobUrl: { in: direct } }, { applyUrl: { in: direct } }],
      },
      select: { id: true, jobUrl: true, applyUrl: true },
    }),
  ]);
  const known = new Map(mine.map((row) => [row.fingerprint, row]));
  let added = 0;
  let duplicates = 0;
  for (const { job, fingerprint } of rows) {
    const existing = known.get(fingerprint);
    let jobId =
      existing?.id ?? shared.find((row) => row.jobUrl === job.url || row.applyUrl === job.url)?.id;
    if (jobId) {
      duplicates++;
      if (existing && receivedAt > (existing.lastSeenAt ?? new Date(0)))
        await tx.job.update({
          where: { id: jobId },
          data: {
            lastSeenAt: receivedAt,
            ...(isOpen(receivedAt, job.deadline ?? existing.applicationDeadline, now)
              ? { isExpired: false, expiresAt: null }
              : {}),
          },
        });
    } else {
      const open = isOpen(receivedAt, job.deadline, now);
      const created = await tx.job.create({
        data: {
          ...fields(
            job,
            [
              job.title,
              job.experience && 'Experience: ' + job.experience,
              job.skills.length && 'Skills: ' + job.skills.join(', '),
              job.salary && 'Salary: ' + job.salary,
              PENDING_DETAILS,
            ]
              .filter(Boolean)
              .join('\n'),
            fingerprint,
            job.experience ? ['Experience: ' + job.experience] : [],
          ),
          fingerprint,
          sourceId: catalog.id,
          sourcePlatform: GMAIL_SOURCE.type,
          importedById: userId,
          importedCompany: job.companyName,
          // The email date is when we heard of the job, not when the employer posted it.
          postedAt: null,
          lastSeenAt: receivedAt,
          applicationDeadline: job.deadline,
          deadlineSource: job.deadline ? 'PARSED' : null,
          isExpired: !open,
          expiresAt: open ? null : now,
        },
        select: { id: true, lastSeenAt: true, applicationDeadline: true },
      });
      jobId = created.id;
      known.set(fingerprint, { ...created, fingerprint });
      added++;
    }
    await tx.jobEmailReference.createMany({
      data: {
        userId,
        jobId,
        sourceId: ctx.sourceId,
        emailMessageId: ctx.emailMessageId,
        externalJobId: job.externalJobId?.slice(0, 160) ?? null,
        confidence: job.confidence,
      },
      skipDuplicates: true,
    });
  }
  return { added, duplicates };
}

const validDate = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100 ? date : null;
};
/** The career page's own job data replaces the short note taken from the email. */
export function detailFields(
  job: {
    title: string;
    importedCompany: string | null;
    location: string | null;
    jobUrl: string;
    externalId: string;
    requirements: string[];
  },
  page: ReturnType<typeof parsePosting>,
  now: Date,
) {
  const posted = validDate(page.datePosted);
  const deadline = validDate(page.validThrough);
  const facts = {
    title: job.title,
    companyName: job.importedCompany,
    location: job.location ?? page.location,
    url: job.jobUrl,
  };
  return {
    ...fields(
      facts,
      page.description.slice(0, 60000),
      job.externalId,
      job.requirements.filter((line) => line.startsWith('Experience: ')),
    ),
    postedAt: posted && posted <= new Date(now.getTime() + DAY) ? posted : null,
    ...(deadline
      ? {
          applicationDeadline: deadline,
          deadlineSource: 'SOURCE',
          ...(deadline < now ? { isExpired: true, expiresAt: now } : {}),
        }
      : {}),
  };
}
