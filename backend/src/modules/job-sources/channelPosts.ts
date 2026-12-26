import {
  CHANNEL_POSTS_MAX_LINKS,
  CHANNEL_POSTS_URL,
  type ChannelJobDto,
  type ChannelPreviewItemDto,
  ChannelPreviewResultSchema,
  ChannelPublishResultSchema,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { recordAdminAudit } from '../ai/controlCenter.js';
import { db, hash } from '../auth/session.js';
import { isLoginWalled, parsePosting } from '../jobs/postingPage.js';
import { indexedFields } from '../jobs/priority.js';
import { normalize, normalizeKey } from './connectors.js';
import { FeedError, publicUrl, readText } from './http.js';
import { fingerprint, ingest } from './ingest.js';

const LINK =
  /(?:https?:\/\/|www\.)[^\s<>"'`]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`]+/gi;
// Channel invites and social profiles are not job pages.
const SOCIAL =
  /(?:^|\.)(?:whatsapp\.com|wa\.me|t\.me|telegram\.(?:me|org|dog)|instagram\.com|facebook\.com|fb\.me|youtube\.com|youtu\.be|twitter\.com|x\.com|threads\.net)$/i;
const TRACKING = /^(?:utm_.*|fbclid|gclid|igshid|gh_src|lever-source)$/i;
const SECRET = /^(?:key|api_key|token|secret|password|signature|auth|access_token)$/i;
const CONCURRENCY = 5;
const LINK_TIMEOUT_MS = 9000;
const BATCH_TIMEOUT_MS = 40000;
const DAY = 86400000;

function cleanUrl(input: URL) {
  const url = new URL(input.href);
  url.hash = '';
  for (const key of Array.from(url.searchParams.keys()))
    if (TRACKING.test(key)) url.searchParams.delete(key);
  return url;
}
const hasSecret = (url: URL) => Array.from(url.searchParams.keys()).some((key) => SECRET.test(key));

/** Finds job links in pasted messages, keeping the message text that belongs to each one. */
export function extractLinks(text: string) {
  const links = new Map<string, { url: URL; postText: string }>();
  let ignored = 0;
  let from = 0;
  for (const match of text.matchAll(LINK)) {
    const raw = match[0].replace(/[.,;:!?)\]}*_~|]+$/, '');
    const postText = text.slice(from, match.index).trim().slice(-1500);
    from = match.index + match[0].length;
    let url: URL;
    try {
      url = cleanUrl(new URL(raw.replace(/^(?:http:\/\/|(?!https:\/\/))/i, 'https://')));
      publicUrl(url.href);
    } catch {
      ignored++;
      continue;
    }
    if (SOCIAL.test(url.hostname)) {
      ignored++;
      continue;
    }
    if (!links.has(url.href)) links.set(url.href, { url, postText });
  }
  const all = [...links.values()];
  return {
    links: all.slice(0, CHANNEL_POSTS_MAX_LINKS),
    ignored,
    omitted: Math.max(0, all.length - CHANNEL_POSTS_MAX_LINKS),
  };
}

/** Reads labelled lines such as "*Role:* Backend Engineer" from a channel message. */
function hints(postText: string) {
  // Nearest line first: the label closest to the link describes it best.
  const lines = postText
    .split('\n')
    .map((line) => line.replace(/[*_~`]/g, '').trim())
    .reverse();
  const find = (label: RegExp, max: number) => {
    for (const line of lines) {
      const value = line.match(label)?.[1]?.trim();
      if (value) return value.slice(0, max);
    }
    return '';
  };
  return {
    title: find(/^\W*(?:job\s+)?(?:role|position|title|profile|designation)\s*[:\-–]+\s*(.+)$/iu, 240),
    companyName: find(/^\W*company(?:\s+name)?\s*[:\-–]+\s*(.+)$/iu, 160),
    location: find(/^\W*(?:job\s+)?location\s*[:\-–]+\s*(.+)$/iu, 240),
  };
}

function isoDate(value: string | null, endOfDay = false) {
  if (!value) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
  const date = new Date(dateOnly && endOfDay ? value.trim() + 'T23:59:59Z' : value);
  const year = date.getUTCFullYear();
  return year >= 2000 && year <= 2100 ? date.toISOString() : null;
}

async function readLink(
  link: { url: URL; postText: string },
  batch: AbortSignal,
): Promise<ChannelPreviewItemDto> {
  const hint = hints(link.postText);
  let url = link.url;
  const item = (
    status: ChannelPreviewItemDto['status'],
    message: string | null,
    fields: Partial<ChannelPreviewItemDto> = {},
  ): ChannelPreviewItemDto => ({
    title: hint.title,
    companyName: hint.companyName,
    location: hint.location || null,
    description: '',
    postedAt: null,
    applicationDeadline: null,
    riskLevel: null,
    riskReasons: [],
    ...fields,
    status,
    message,
    postText: link.postText,
    applyUrl: url.href,
  });
  const walled = 'This site does not allow automatic reading. Add the details yourself.';
  if (isLoginWalled(url)) return item('NEEDS_DETAILS', walled);
  if (hasSecret(url))
    return item('NEEDS_DETAILS', 'This link contains an access token. Use the public job link.');
  let html: string;
  try {
    html = await readText(
      url.href,
      AbortSignal.any([batch, AbortSignal.timeout(LINK_TIMEOUT_MS)]),
      3 * 1024 * 1024,
      true,
      (target) => {
        url = cleanUrl(target);
        // Stop before the request, so a short link cannot lead us into a blocked site.
        if (isLoginWalled(url) || SOCIAL.test(url.hostname) || hasSecret(url))
          throw new FeedError('Redirect target is not allowed');
      },
    );
  } catch {
    return item(
      'NEEDS_DETAILS',
      isLoginWalled(url) ? walled : 'The page could not be read. Open it and add the details.',
    );
  }
  const page = parsePosting(html, url);
  const postedAt = isoDate(page.datePosted);
  const applicationDeadline = isoDate(page.validThrough, true);
  const fields = {
    title: page.structured ? page.title : hint.title || page.title,
    companyName: page.structured ? page.companyName : hint.companyName || page.companyName,
    location: page.location ?? (hint.location || null),
    description: page.description.slice(0, 30000),
    postedAt: postedAt && Date.parse(postedAt) <= Date.now() + DAY ? postedAt : null,
    applicationDeadline,
  };
  if (applicationDeadline && Date.parse(applicationDeadline) < Date.now())
    return item('CLOSED', 'The closing date has passed.', fields);
  return page.structured
    ? item('READY', null, fields)
    : item('NEEDS_DETAILS', 'The page has no standard job data. Check every field.', fields);
}

function toJob(job: ChannelJobDto) {
  const url = cleanUrl(new URL(job.applyUrl));
  if (hasSecret(url))
    throw new AppError(400, 'PRIVATE_URL', 'Use public links without access tokens');
  const applyUrl = publicUrl(url.href).href;
  return {
    ...normalize(
      { type: 'PUBLIC_FEED', baseUrl: CHANNEL_POSTS_URL, name: job.companyName },
      {
        // The title is part of the identity because one careers page can list several roles.
        externalId: hash(JSON.stringify([applyUrl, normalizeKey(job.title)])),
        title: job.title,
        companyName: job.companyName,
        location: job.location,
        description: job.description,
        jobUrl: applyUrl,
        postedAt: job.postedAt,
      },
    ),
    applicationDeadline: job.applicationDeadline,
  };
}

export async function previewChannelPosts(text: string) {
  const { links, ignored, omitted } = extractLinks(text);
  if (!links.length)
    throw new AppError(400, 'NO_JOB_LINKS', 'No job links found in the pasted messages');
  const batch = AbortSignal.timeout(BATCH_TIMEOUT_MS);
  const read: ChannelPreviewItemDto[] = [];
  for (let i = 0; i < links.length; i += CONCURRENCY)
    read.push(
      ...(await Promise.all(links.slice(i, i + CONCURRENCY).map((link) => readLink(link, batch)))),
    );
  // Two short links can lead to the same page.
  const items = [...new Map(read.map((item) => [item.applyUrl, item])).values()];
  const facts = items.map((item) => {
    if (!item.title || !item.companyName) return null;
    try {
      const job = toJob({ ...item, description: item.description || item.postText });
      return { fingerprint: fingerprint(job), ...indexedFields(job) };
    } catch {
      return null; // unusable link or title: the admin has to correct it before publishing
    }
  });
  const keys = facts.flatMap((fact) => fact?.dedupeKey ?? []);
  const existing = await db().job.findMany({
    where: {
      importedById: null,
      OR: [
        { applyUrl: { in: items.map((item) => item.applyUrl) } },
        { fingerprint: { in: facts.flatMap((fact) => fact?.fingerprint ?? []) } },
        { dedupeKey: { in: keys }, isExpired: false },
      ],
    },
    select: { applyUrl: true, fingerprint: true, dedupeKey: true, isExpired: true, title: true },
  });
  return ChannelPreviewResultSchema.parse({
    ignoredLinks: ignored,
    omittedLinks: omitted,
    items: items.map((item, i) => {
      const fact = facts[i];
      const risk = { riskLevel: fact?.riskLevel ?? null, riskReasons: fact?.riskReasons ?? [] };
      const exact = existing.filter(
        (job) =>
          job.fingerprint === fact?.fingerprint ||
          (job.applyUrl === item.applyUrl && normalizeKey(job.title) === normalizeKey(item.title)),
      );
      if (item.status === 'CLOSED') return { ...item, ...risk };
      if (exact.some((job) => !job.isExpired))
        return { ...item, ...risk, status: 'DUPLICATE', message: 'Already in the job listings.' };
      if (exact.length)
        return { ...item, ...risk, status: 'CLOSED', message: 'This job was listed before and has closed. Check that it is open again.' };
      if (fact?.dedupeKey && existing.some((job) => job.dedupeKey === fact.dedupeKey))
        return {
          ...item,
          ...risk,
          status: 'DUPLICATE',
          message: 'A job with the same company, title and city is already listed.',
        };
      return { ...item, ...risk };
    }),
  });
}

export async function publishChannelJobs(adminUserId: string, input: ChannelJobDto[]) {
  const now = Date.now();
  const open = input
    .map(toJob)
    .filter((job) => !job.applicationDeadline || Date.parse(job.applicationDeadline) >= now);
  const key = { type: 'PUBLIC_FEED' as const, baseUrl: CHANNEL_POSTS_URL };
  const source = await db().jobSource.upsert({
    where: { type_baseUrl: key },
    // Inactive on purpose: the sync jobs must never try to fetch it.
    create: { ...key, name: 'Channel posts', isActive: false, healthStatus: 'UNCHECKED' },
    update: {},
  });
  // Another source already reported these as closed, so a repost must not reopen them.
  const closed = new Set(
    (
      await db().job.findMany({
        where: {
          fingerprint: { in: open.map(fingerprint) },
          isExpired: true,
          sourceId: { not: source.id },
        },
        select: { fingerprint: true },
      })
    ).map((job) => job.fingerprint),
  );
  const jobs = open.filter((job) => !closed.has(fingerprint(job)));
  let added = 0;
  let refreshed = 0;
  if (jobs.length) {
    const result = await ingest(source, jobs, { allowExpiration: false, reviewed: true }).catch(
      (error: unknown) => {
        if (error instanceof FeedError)
          throw new AppError(409, 'PUBLISH_BUSY', 'Another import just finished. Please try again.');
        throw error;
      },
    );
    added = result.createdCount;
    refreshed = result.updatedCount;
  }
  const summary = { added, refreshed, skipped: input.length - added - refreshed };
  await recordAdminAudit({
    adminUserId,
    action: 'CHANNEL_JOBS_PUBLISHED',
    targetType: 'JobSource',
    targetId: source.id,
    summary: `Channel posts: ${added} added, ${refreshed} refreshed, ${summary.skipped} skipped`,
    metadata: summary,
  });
  return ChannelPublishResultSchema.parse(summary);
}
