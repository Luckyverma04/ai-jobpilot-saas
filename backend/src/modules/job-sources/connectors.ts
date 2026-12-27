import { z } from 'zod';
import { DEFAULT_SEARCHES, type SearchQuery } from './searchTargets.js';
import { convert } from 'html-to-text';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type DiscoveryPlatform,
  type NormalizedJobInput,
  NormalizedJobInputSchema,
  PublicFeedItemSchema,
  EmploymentType,
  ExperienceLevel,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { DEFAULT_MAX_JSON_BYTES, readJson, readText, publicUrl, FeedError } from './http.js';

export type Source = {
  reserveRequest?: () => Promise<void>;
  name: string;
  baseUrl: string;
  type: DiscoveryPlatform;
  /** Keyword sources search each of these roles (from users' preferences) instead of a fixed one. */
  queries?: SearchQuery[];
};
const searchesFor = (s: Source) => (s.queries?.length ? s.queries : DEFAULT_SEARCHES);
/** Adds a batch, keeping the first copy of a job that several role searches returned. */
function addUnique(out: NormalizedJobInput[], seen: Set<string>, batch: NormalizedJobInput[]) {
  for (const item of batch) {
    if (seen.has(item.externalId)) continue;
    seen.add(item.externalId);
    out.push(item);
  }
}
export interface JobSourceConnector {
  url(board: string): string;
  normalize(payload: unknown, source: Source): NormalizedJobInput[];
  fetch(source: Source): Promise<NormalizedJobInput[]>;
}
const identifier = z.union([z.string().trim().min(1), z.number().int()]).transform(String);
const str = z.string().nullish();
const number = z.number().nullish();
const tags = z.array(z.string()).nullish();
const lines = (v: string) =>
  v
    .split(/\n+/)
    .map((x) => x.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean);
function plain(value: string | null | undefined) {
  if (!value) return '';
  const options = {
    wordwrap: false as const,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
    ],
  };
  const first = convert(value, options);
  return (/&lt;\/?[a-z]/i.test(value) ? convert(first, options) : first).trim();
}
function requirements(description: string) {
  const entries = lines(description);
  const start = entries.findIndex((s) =>
    /^(requirements|qualifications|what you.ll need|what we.re looking for|minimum qualifications|required skills)[: ]*$/i.test(
      s,
    ),
  );
  if (start < 0) return [];
  return entries
    .slice(start + 1)
    .join('\n')
    .split(/\n(?:benefits|responsibilities|about us|what we offer)\b/i)[0]!
    .split('\n')
    .filter(Boolean);
}
function skills(description: string) {
  const line = lines(description).find((s) => /^(?:skills|technologies|tech stack)\s*:/i.test(s));
  return (
    line
      ?.split(':')
      .slice(1)
      .join(':')
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean) ?? []
  );
}
function work(value: string | null | undefined) {
  const key = value?.replace(/[^a-z]/gi, '').toLowerCase();
  if (!key) return null;
  if (key === 'intern' || key === 'internship') return EmploymentType.INTERNSHIP;
  if (key === 'temporary' || key === 'temp') return null;
  if (key === 'fulltime' || key === 'permanent') return EmploymentType.FULL_TIME;
  if (key === 'parttime') return EmploymentType.PART_TIME;
  if (key === 'contractor') return EmploymentType.CONTRACT;
  return (
    Object.values(EmploymentType).find((v) => v.replace('_', '').toLowerCase() === key) ?? null
  );
}
function level(title: string) {
  if (/\b(vp|vice president|chief|cxo|head of|executive)\b/i.test(title))
    return ExperienceLevel.EXECUTIVE;
  if (/\b(lead|staff|principal|architect)\b/i.test(title)) return ExperienceLevel.LEAD;
  if (/\b(senior|sr\.?)\b/i.test(title)) return ExperienceLevel.SENIOR;
  if (/\bmid[- ]?level\b/i.test(title)) return ExperienceLevel.MID;
  if (/\b(entry[- ]?level|junior|jr\.?|intern|graduate|trainee|fresher)\b/i.test(title))
    return ExperienceLevel.ENTRY;
  return null;
}
function levelFromLabel(label: string | null | undefined): ExperienceLevel | null {
  if (!label) return null;
  const s = label.toLowerCase();
  if (/exec|director|vp|chief/.test(s)) return ExperienceLevel.EXECUTIVE;
  if (/lead|principal|staff/.test(s)) return ExperienceLevel.LEAD;
  if (/senior|sr/.test(s)) return ExperienceLevel.SENIOR;
  if (/mid|intermediate|associate/.test(s)) return ExperienceLevel.MID;
  if (/entry|junior|intern|beginner/.test(s)) return ExperienceLevel.ENTRY;
  return null;
}
export const normalizeKey = (v: string) =>
  v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
export const slug = (s: string) =>
  normalizeKey(s)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '') || normalizeKey(s);
function date(v: string | number | null | undefined) {
  if (v == null || v === '') return null;
  const parsed = new Date(v);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getUTCFullYear();
  if (year < 2000 || year > 2100) return null;
  return parsed.toISOString();
}
function parseSalaryAmount(v: string | number | null | undefined): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v <= 0) return null;
    return Math.min(2147483647, Math.round(v));
  }
  const cleaned = v.replace(/,/g, '').trim();
  const match = cleaned.match(/(\d+(?:\.\d+)?)\s*(k)?/i);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base <= 0) return null;
  const scaled = match[2] ? base * 1000 : base;
  return Math.min(2147483647, Math.round(scaled));
}
function parseCurrency(v: string | null | undefined): string | null {
  if (!v) return null;
  const trimmed = v.trim();
  if (/^[A-Za-z]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  if (trimmed.includes('$')) return 'USD';
  if (trimmed.includes('€')) return 'EUR';
  if (trimmed.includes('£')) return 'GBP';
  if (trimmed.includes('₹')) return 'INR';
  const iso = trimmed.match(/\b(USD|EUR|GBP|INR|CAD|AUD|SGD|CHF|JPY)\b/i);
  return iso ? iso[1]!.toUpperCase() : null;
}
function cleanText(v: string | null | undefined, maxLen = 500): string {
  if (!v) return '';
  return v.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
function cleanTags(list: (string | null | undefined)[] | undefined): string[] {
  if (!list?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const cleaned = cleanText(raw, 500);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 300) break;
  }
  return out;
}
function cleanRequirements(list: (string | null | undefined)[] | undefined): string[] {
  if (!list?.length) return [];
  const out: string[] = [];
  for (const raw of list) {
    const cleaned = raw?.normalize('NFKC').trim().slice(0, 4900);
    if (!cleaned) continue;
    out.push(cleaned);
    if (out.length >= 300) break;
  }
  return out;
}
type Posting = Partial<NormalizedJobInput> &
  Pick<NormalizedJobInput, 'externalId' | 'title' | 'jobUrl' | 'description'> & {
    workplace?: string | null;
  };
export function normalize(s: Source, row: Posting) {
  const title = cleanText(row.title, 500);
  if (!title) throw new FeedError('Missing job title');
  const externalId = cleanText(row.externalId, 500);
  if (!externalId) throw new FeedError('Missing external job ID');
  const companyName =
    cleanText(row.companyName || s.name, 500) || cleanText(s.name, 500) || 'Company';
  const mode = row.workplace?.toLowerCase().replace('-', '');
  const label =
    mode === 'remote' ? 'Remote' : mode === 'hybrid' ? 'Hybrid' : mode === 'onsite' ? 'Onsite' : '';
  const rawLocation = cleanText(row.location, 490);
  const location =
    cleanText(
      [rawLocation, label && !rawLocation.toLowerCase().includes(label.toLowerCase()) ? label : '']
        .filter(Boolean)
        .join(' · '),
      500,
    ) || null;
  const description = row.description.trim().slice(0, 500000);
  const safeJobUrl = publicUrl(row.jobUrl).href;
  let safeApplyUrl = safeJobUrl;
  if (row.applyUrl) {
    try {
      safeApplyUrl = publicUrl(row.applyUrl).href;
    } catch (err) {
      if (
        err instanceof AppError &&
        err.code === 'INVALID_SOURCE_URL' &&
        /^https:\/\//i.test(row.applyUrl)
      )
        throw err;
      safeApplyUrl = safeJobUrl;
    }
  }
  let salaryMin =
    row.salaryMin != null && Number.isFinite(row.salaryMin) && row.salaryMin >= 0
      ? Math.min(2147483647, Math.round(row.salaryMin))
      : null;
  let salaryMax =
    row.salaryMax != null && Number.isFinite(row.salaryMax) && row.salaryMax >= 0
      ? Math.min(2147483647, Math.round(row.salaryMax))
      : null;
  if (salaryMin != null && salaryMax != null && salaryMin > salaryMax) {
    [salaryMin, salaryMax] = [salaryMax, salaryMin];
  }
  const currency = parseCurrency(row.salaryCurrency);
  return NormalizedJobInputSchema.parse({
    externalId,
    title,
    companyName,
    companySlug: slug(companyName).slice(0, 500),
    location,
    salaryMin,
    salaryMax,
    salaryCurrency: currency,
    employmentType: row.employmentType ?? null,
    experienceLevel: row.experienceLevel ?? level(title),
    description,
    skills: cleanTags(row.skills ?? skills(description)),
    requirements: cleanRequirements(row.requirements ?? requirements(description)),
    postedAt: row.postedAt ?? null,
    jobUrl: safeJobUrl,
    applyUrl: safeApplyUrl,
    sourcePlatform: s.type,
    atsIdentifier: [
      'PUBLIC_FEED',
      'REMOTIVE',
      'ARBEITNOW',
      'ADZUNA_IN',
      'JOOBLE',
      'JSEARCH',
      'CAREERJET_IN',
      'THE_MUSE',
      'HIMALAYAS',
      'JOBICY',
      'REMOTEOK',
      'WEWORKREMOTELY',
      'HN_HIRING',
    ].includes(s.type)
      ? null
      : boardOf(s),
  });
}

const batchInvalidCounts = new WeakMap<NormalizedJobInput[], number>();
const partialBatchSet = new WeakSet<NormalizedJobInput[]>();

export function getBatchStats(jobs: NormalizedJobInput[]) {
  return {
    invalidCount: batchInvalidCounts.get(jobs) ?? 0,
    partial: partialBatchSet.has(jobs),
  };
}

function markBatchMeta(out: NormalizedJobInput[], invalidCount: number, partial = false) {
  batchInvalidCounts.set(out, invalidCount);
  if (partial) partialBatchSet.add(out);
  return out;
}

function collectValid<T>(
  items: T[],
  s: Source,
  build: (item: T) => NormalizedJobInput | null,
): NormalizedJobInput[] {
  const out: NormalizedJobInput[] = [];
  let skipped = 0;
  let securityError: AppError | null = null;
  for (const item of items) {
    try {
      const normalized = build(item);
      if (normalized) out.push(normalized);
      else skipped++;
    } catch (error) {
      skipped++;
      if (
        error instanceof AppError &&
        error.code === 'INVALID_SOURCE_URL' &&
        /https:\/\/(?:localhost|127\.|10\.|192\.168\.|169\.254\.|\[::1\])/i.test(
          JSON.stringify(item),
        )
      ) {
        securityError = error;
      }
    }
  }
  if (skipped > 0) {
    logger.warn(
      { source: s.name, type: s.type, skipped, accepted: out.length },
      'Skipped invalid job records during normalization',
    );
  }
  if (items.length > 0 && out.length === 0 && securityError) {
    throw securityError;
  }
  if (items.length && !out.length)
    throw new FeedError('No valid listings in source response. Existing jobs preserved.');
  return markBatchMeta(out, skipped);
}

abstract class Connector implements JobSourceConnector {
  abstract url(board: string): string;
  abstract normalize(payload: unknown, source: Source): NormalizedJobInput[];
  async fetch(s: Source) {
    return this.normalize(await readJson(s.baseUrl, AbortSignal.timeout(20000)), s);
  }
}

const greenhouseItem = z.object({
  id: identifier,
  title: z.string(),
  absolute_url: z.string(),
  content: str,
  company_name: str,
  first_published: str,
  updated_at: str,
  location: z.object({ name: str }).nullish(),
  departments: z.array(z.object({ name: str })).nullish(),
  metadata: z.array(z.object({ name: z.string(), value: z.unknown() })).nullish(),
  skills: tags,
});
const greenhouseEnvelope = z.object({
  jobs: z.array(z.unknown()),
  meta: z.object({ total: z.number().optional() }).optional(),
});
export class GreenhouseConnector extends Connector {
  url(board: string) {
    return 'https://boards-api.greenhouse.io/v1/boards/' + board + '/jobs?content=true';
  }
  normalize(input: unknown, s: Source) {
    const { jobs, meta } = greenhouseEnvelope.parse(input);
    if (meta?.total != null && meta.total !== jobs.length)
      throw new FeedError('Incomplete Greenhouse result');
    return collectValid(jobs, s, (raw) => {
      const parsed = greenhouseItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const department = j.departments
        ?.map((d) => d.name)
        .filter(Boolean)
        .join(', ');
      const metadata = (key: RegExp) => j.metadata?.find((m) => key.test(m.name))?.value;
      const skillList = metadata(/^skills$/i);
      const employment = metadata(/employment type|commitment/i);
      const extractedSkills =
        j.skills ??
        (Array.isArray(skillList)
          ? skillList.filter((v): v is string => typeof v === 'string')
          : typeof skillList === 'string'
            ? skillList
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean)
            : undefined);
      return normalize(s, {
        externalId: j.id,
        title: j.title,
        companyName: j.company_name,
        location: j.location?.name,
        description: [department ? 'Department: ' + department : '', plain(j.content)]
          .filter(Boolean)
          .join('\n\n'),
        skills: extractedSkills,
        employmentType: work(typeof employment === 'string' ? employment : null),
        jobUrl: j.absolute_url,
        postedAt: date(j.first_published ?? j.updated_at),
      });
    });
  }
}

const leverItem = z.object({
  id: identifier,
  text: z.string(),
  categories: z.object({ location: str, commitment: str }).nullish(),
  hostedUrl: z.string(),
  applyUrl: str,
  createdAt: z.union([z.number(), z.string()]).nullish(),
  workplaceType: str,
  descriptionPlain: str,
  description: str,
  additionalPlain: str,
  lists: z.array(z.object({ text: str, content: str })).nullish(),
  salaryRange: z.object({ min: number, max: number, currency: str, interval: str }).nullish(),
  skills: tags,
});
export class LeverConnector extends Connector {
  url(board: string) {
    return 'https://api.lever.co/v0/postings/' + board + '?mode=json';
  }
  normalize(input: unknown, s: Source) {
    const rawList = z.array(z.unknown()).parse(input);
    return collectValid(rawList, s, (raw) => {
      const parsed = leverItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const lists = j.lists ?? [];
      const salary = j.salaryRange;
      const description = [
        j.descriptionPlain || plain(j.description),
        ...lists.map((l) => [plain(l.text), plain(l.content)].join('\n')),
        j.additionalPlain,
        salary?.interval ? 'Pay interval: ' + salary.interval : null,
      ]
        .filter(Boolean)
        .join('\n\n');
      const req = lists
        .filter((l) => /require|qualif|skills|what you.ll need/i.test(l.text ?? ''))
        .flatMap((l) => lines(plain(l.content)));
      return normalize(s, {
        externalId: j.id,
        title: j.text,
        location: j.categories?.location,
        employmentType: work(j.categories?.commitment),
        workplace: j.workplaceType,
        salaryMin: salary?.min,
        salaryMax: salary?.max,
        salaryCurrency: salary?.currency,
        description,
        requirements: req.length ? req : undefined,
        skills: j.skills ?? undefined,
        jobUrl: j.hostedUrl,
        applyUrl: j.applyUrl ?? j.hostedUrl,
        postedAt: date(j.createdAt),
      });
    });
  }
  override async fetch(s: Source) {
    const signal = AbortSignal.timeout(25000),
      budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    const jobs: NormalizedJobInput[] = [];
    for (let page = 0; page < 50; page++) {
      if (page) await delay(350, undefined, { signal });
      const raw = await readJson(s.baseUrl + '&limit=100&skip=' + page * 100, signal, budget);
      const rawArr = z.array(z.unknown()).parse(raw);
      const batch = this.normalize(rawArr, s);
      jobs.push(...batch);
      if (rawArr.length < 100) return jobs;
    }
    throw new FeedError('Lever pagination limit reached');
  }
}

const component = z.object({
  compensationType: str,
  currencyCode: str,
  minValue: number,
  maxValue: number,
  interval: str,
});
const ashbyItem = z.object({
  id: identifier,
  title: z.string(),
  location: str,
  isRemote: z.boolean().nullish(),
  isListed: z.boolean().optional(),
  workplaceType: str,
  employmentType: str,
  publishedAt: str,
  descriptionPlain: str,
  descriptionHtml: str,
  jobUrl: z.string(),
  applyUrl: str,
  skills: tags,
  compensation: z
    .object({
      summaryComponents: z.array(component).nullish(),
      compensationTierSummary: str,
      compensationTiers: z.array(z.object({ components: z.array(component).nullish() })).nullish(),
    })
    .nullish(),
});
export class AshbyConnector extends Connector {
  url(board: string) {
    return 'https://api.ashbyhq.com/posting-api/job-board/' + board + '?includeCompensation=true';
  }
  normalize(input: unknown, s: Source) {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(input);
    return collectValid(jobs, s, (raw) => {
      const parsed = ashbyItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      if (j.isListed === false) return null;
      const pay = j.compensation;
      const salary = (
        pay?.summaryComponents ??
        (pay?.compensationTiers?.length === 1 ? pay.compensationTiers[0]?.components : [])
      )?.find((c) => c.compensationType === 'Salary');
      return normalize(s, {
        externalId: j.id,
        title: j.title,
        location: j.location,
        workplace: j.workplaceType || (j.isRemote ? 'Remote' : null),
        employmentType: work(j.employmentType),
        postedAt: date(j.publishedAt),
        description: [
          j.descriptionPlain || plain(j.descriptionHtml),
          pay?.compensationTierSummary,
          salary?.interval ? 'Pay interval: ' + salary.interval : null,
        ]
          .filter(Boolean)
          .join('\n\n'),
        skills: j.skills ?? undefined,
        salaryMin: salary?.minValue,
        salaryMax: salary?.maxValue,
        salaryCurrency: salary?.currencyCode,
        jobUrl: j.jobUrl,
        applyUrl: j.applyUrl ?? j.jobUrl,
      });
    });
  }
}

const theMuseItem = z.object({
  id: identifier,
  name: z.string(),
  contents: str,
  publication_date: str,
  type: str,
  company: z.object({ name: str, short_name: str }).nullish(),
  locations: z.array(z.object({ name: str })).nullish(),
  levels: z.array(z.object({ name: str, short_name: str })).nullish(),
  categories: z.array(z.object({ name: str })).nullish(),
  tags: z.array(z.object({ name: str })).nullish(),
  refs: z.object({ landing_page: str }).nullish(),
});
const joobleItem = z.object({
  id: identifier.optional(),
  title: z.string(),
  location: str,
  company: str,
  salary: str,
  snippet: str,
  description: str,
  link: z.string(),
  updated: str,
  type: str,
});
/**
 * Says why a JSearch reply held no job list: the provider's own message (an unknown key, a plan
 * without this endpoint, a spent quota) or, failing that, the names of the fields it sent.
 */
export function jsearchProblem(input: unknown): string {
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const nested = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : {};
  const said = [record.message, nested.message, record.error, record.status].find(
    (v): v is string => typeof v === 'string' && v.trim().length > 0 && v !== 'OK',
  );
  if (said) return 'JSearch did not return jobs: ' + said.replace(/\s+/g, ' ').trim().slice(0, 160);
  const keys = Object.keys(record).slice(0, 8).join(', ');
  const data = record.data;
  const dataShape = data === undefined ? 'no data field' : Array.isArray(data) ? 'data list' : 'data is ' + typeof data +
    (data && typeof data === 'object' ? ' with ' + Object.keys(data).slice(0, 8).join(', ') : '');
  return 'JSearch replied in an unexpected format (' + (keys || 'empty reply') + '; ' + dataShape + ').';
}
const jsearchItem = z.object({
  job_id: identifier,
  job_title: z.string(),
  employer_name: str,
  job_description: str,
  job_apply_link: str,
  job_google_link: str,
  job_location: str,
  job_city: str,
  job_state: str,
  job_country: str,
  job_is_remote: z.boolean().nullish(),
  job_employment_type: str,
  job_min_salary: number,
  job_max_salary: number,
  job_salary_currency: str,
  job_salary_period: str,
  job_posted_at_datetime_utc: str,
  job_highlights: z
    .object({
      Qualifications: z.array(z.string()).nullish(),
      Responsibilities: z.array(z.string()).nullish(),
    })
    .nullish(),
  job_required_skills: tags,
});

function parseRangeString(text: string | null | undefined) {
  if (!text) return { min: null, max: null, currency: null };
  const currency = parseCurrency(text);
  const matches = [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k)?/gi)].map((m) =>
    parseSalaryAmount(m[0]),
  );
  const nums = matches.filter((n): n is number => n != null);
  return {
    min: nums[0] ?? null,
    max: nums[1] ?? nums[0] ?? null,
    currency,
  };
}

export class PublicJsonFeedConnector extends Connector {
  url(value: string) {
    return publicUrl(value).href;
  }
  private isMuseUrl(baseUrl: string) {
    return /^https:\/\/(?:www\.)?themuse\.com\/api\/public\/jobs/i.test(baseUrl);
  }
  private isJoobleUrl(baseUrl: string) {
    return /^https:\/\/(?:[a-z]{2}\.)?jooble\.org\/api/i.test(baseUrl);
  }
  private isJSearchUrl(baseUrl: string) {
    return /^https:\/\/(?:jsearch\.p\.rapidapi\.com|api\.openwebninja\.com\/jsearch)\//i.test(baseUrl);
  }
  private normalizeMuse(input: unknown, s: Source): NormalizedJobInput[] {
    const { results } = z.object({ results: z.array(z.unknown()) }).parse(input);
    return collectValid(results, s, (raw) => {
      const parsed = theMuseItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const link = j.refs?.landing_page;
      if (!link) return null;
      const loc =
        j.locations
          ?.map((l) => l.name)
          .filter(Boolean)
          .join(', ') || null;
      const lvl = j.levels?.[0]?.name ?? j.levels?.[0]?.short_name;
      const cats = j.categories?.map((c) => c.name).filter((v): v is string => !!v) ?? [];
      const tagNames = j.tags?.map((t) => t.name).filter((v): v is string => !!v) ?? [];
      return normalize(s, {
        externalId: j.id,
        title: plain(j.name),
        companyName: j.company?.name || s.name,
        location: loc,
        workplace: loc && /flexible\s*\/\s*remote|remote/i.test(loc) ? 'remote' : null,
        employmentType: work(j.type),
        experienceLevel: levelFromLabel(lvl) ?? level(j.name),
        description: plain(j.contents) || plain(j.name),
        skills: [...cats, ...tagNames],
        postedAt: date(j.publication_date),
        jobUrl: link,
        applyUrl: link,
      });
    });
  }
  private normalizeJooble(input: unknown, s: Source): NormalizedJobInput[] {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(input);
    return collectValid(jobs, s, (raw) => {
      const parsed = joobleItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const pay = parseRangeString(j.salary);
      return normalize(s, {
        externalId: j.id ?? j.link,
        title: plain(j.title),
        companyName: j.company || s.name,
        location: j.location || null,
        workplace: j.location && /\bremote\b/i.test(j.location) ? 'remote' : null,
        employmentType: work(j.type),
        description: plain(j.description || j.snippet || j.title),
        salaryMin: pay.min,
        salaryMax: pay.max,
        salaryCurrency: pay.currency,
        postedAt: date(j.updated),
        jobUrl: j.link,
        applyUrl: j.link,
      });
    });
  }
  private normalizeJSearch(input: unknown, s: Source): NormalizedJobInput[] {
    // The RapidAPI endpoint sends `data: [...]`; the direct search-v2 endpoint sends `data: { jobs: [...] }`.
    const shaped = z
      .object({ data: z.union([z.array(z.unknown()), z.object({ jobs: z.array(z.unknown()) }).passthrough()]) })
      .safeParse(input);
    if (!shaped.success) throw new FeedError(jsearchProblem(input));
    const data = Array.isArray(shaped.data.data) ? shaped.data.data : shaped.data.data.jobs;
    return collectValid(data, s, (raw) => {
      const parsed = jsearchItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const jobUrl = j.job_apply_link || j.job_google_link;
      if (!jobUrl) return null;
      const loc =
        j.job_location ||
        [j.job_city, j.job_state, j.job_country].filter(Boolean).join(', ') ||
        (j.job_is_remote ? 'Remote' : null);
      const periodNote = j.job_salary_period ? '\n\nPay interval: ' + j.job_salary_period : '';
      return normalize(s, {
        externalId: j.job_id,
        title: plain(j.job_title),
        companyName: j.employer_name || s.name,
        location: loc,
        workplace: j.job_is_remote ? 'remote' : null,
        employmentType: work(j.job_employment_type),
        description: (plain(j.job_description) || plain(j.job_title)) + periodNote,
        requirements: j.job_highlights?.Qualifications ?? undefined,
        skills: j.job_required_skills ?? undefined,
        salaryMin: j.job_min_salary,
        salaryMax: j.job_max_salary,
        salaryCurrency: j.job_salary_currency,
        postedAt: date(j.job_posted_at_datetime_utc),
        jobUrl,
        applyUrl: j.job_apply_link || jobUrl,
      });
    });
  }
  override async fetch(s: Source) {
    if (this.isMuseUrl(s.baseUrl)) {
      const signal = AbortSignal.timeout(25000);
      const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
      const out: NormalizedJobInput[] = [];
      const seen = new Set<string>();
      const base = new URL(s.baseUrl);
      const startPage = Number(base.searchParams.get('page') ?? 0) || 0;
      for (let offset = 0; offset < 5; offset++) {
        if (offset) await delay(300, undefined, { signal });
        const pageUrl = new URL(base.href);
        pageUrl.searchParams.set('page', String(startPage + offset));
        let payload: unknown;
        try {
          payload = await readJson(pageUrl.href, signal, budget);
        } catch (err) {
          if (out.length > 0) break;
          throw err;
        }
        const parsed = z
          .object({ page_count: z.number().optional(), results: z.array(z.unknown()) })
          .parse(payload);
        const batch = this.normalizeMuse(parsed, s);
        for (const item of batch) {
          if (!seen.has(item.externalId)) {
            seen.add(item.externalId);
            out.push(item);
          }
        }
        if (
          !parsed.results.length ||
          (parsed.page_count != null && startPage + offset + 1 >= parsed.page_count)
        )
          break;
      }
      return out;
    }

    if (this.isJoobleUrl(s.baseUrl)) {
      const inKey = env.JOOBLE_IN_API_KEY;
      const globalKey = env.JOOBLE_API_KEY;
      const useIndiaPortal = /^https:\/\/in\.jooble\.org\//i.test(s.baseUrl)
        ? Boolean(inKey || globalKey)
        : Boolean(inKey && !globalKey);
      const apiKey = useIndiaPortal ? (inKey || globalKey) : (globalKey || inKey);
      if (!apiKey) {
        logger.info({ source: s.name }, 'JOOBLE_IN_API_KEY / JOOBLE_API_KEY not configured; skipping Jooble sync');
        return [];
      }
      const signal = AbortSignal.timeout(25000);
      const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
      // Send each key to its own portal: the India key to in.jooble.org, the global key to jooble.org.
      const host = inKey && apiKey === inKey ? 'in.jooble.org' : 'jooble.org';
      const endpoint = `https://${host}/api/` + encodeURIComponent(apiKey);
      const queries = searchesFor(s).map(({ keywords, location }) => ({ keywords, location }));
      const out: NormalizedJobInput[] = [];
      const seen = new Set<string>();
      let partial = false;
      let totalInvalid = 0;
      for (const q of queries) {
        if (out.length) await delay(300, undefined, { signal });
        try {
          const payload = await readJson(endpoint, signal, budget, {
            retries: 0,
            beforeRequest: s.reserveRequest,
            method: 'POST',
            body: JSON.stringify({ ...q, page: 1, ResultOnPage: 50 }),
          });
          const batch = this.normalizeJooble(payload, s);
          totalInvalid += getBatchStats(batch).invalidCount;
          for (const item of batch) {
            if (!seen.has(item.externalId)) {
              seen.add(item.externalId);
              out.push(item);
            }
          }
        } catch (err) {
          if (out.length > 0) {
            partial = true;
            break;
          }
          throw err;
        }
      }
      return markBatchMeta(out, totalInvalid, partial);
    }

    if (this.isJSearchUrl(s.baseUrl)) {
      const directKey =
        env.OPENWEBNINJA_API_KEY ||
        (env.JSEARCH_API_KEY?.startsWith('ak_') ? env.JSEARCH_API_KEY : undefined);
      const rapidKey = directKey ? undefined : env.JSEARCH_API_KEY;
      if (!directKey && !rapidKey) {
        logger.info({ source: s.name }, 'JSEARCH_API_KEY / OPENWEBNINJA_API_KEY not configured; skipping JSearch sync');
        return [];
      }
      const signal = AbortSignal.timeout(25000);
      const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
      const targetUrl = directKey
        ? s.baseUrl.replace('https://jsearch.p.rapidapi.com/search', 'https://api.openwebninja.com/jsearch/search-v2')
        : s.baseUrl;
      if (new URL(targetUrl).hostname !== (directKey ? 'api.openwebninja.com' : 'jsearch.p.rapidapi.com'))
        throw new FeedError('JSearch credential and endpoint do not match');
      const headers: Record<string, string> = directKey
        ? { 'x-api-key': directKey }
        : { 'x-rapidapi-key': rapidKey!, 'x-rapidapi-host': 'jsearch.p.rapidapi.com' };
      const out: NormalizedJobInput[] = [];
      const seen = new Set<string>();
      let partial = false;
      let totalInvalid = 0;
      for (const [i, q] of searchesFor(s).entries()) {
        if (i > 0) await delay(300, undefined, { signal });
        const url = new URL(targetUrl);
        url.searchParams.set('query', `${q.keywords} in ${q.location}`);
        try {
          const payload = await readJson(url.href, signal, budget, { headers, retries: 0, beforeRequest: s.reserveRequest });
          const batch = this.normalizeJSearch(payload, s);
          totalInvalid += getBatchStats(batch).invalidCount;
          addUnique(out, seen, batch);
        } catch (err) {
          if (out.length > 0) {
            partial = true;
            break;
          }
          throw err;
        }
      }
      return markBatchMeta(out, totalInvalid, partial);
    }

    return super.fetch(s);
  }
  normalize(input: unknown, s: Source) {
    if (this.isMuseUrl(s.baseUrl)) return this.normalizeMuse(input, s);
    if (this.isJoobleUrl(s.baseUrl)) return this.normalizeJooble(input, s);
    if (this.isJSearchUrl(s.baseUrl)) return this.normalizeJSearch(input, s);
    const data = z
      .union([z.array(z.unknown()), z.object({ jobs: z.array(z.unknown()) }).strict()])
      .parse(input);
    const items = Array.isArray(data) ? data : data.jobs;
    return collectValid(items, s, (raw) => {
      const parsed = PublicFeedItemSchema.safeParse(raw);
      if (!parsed.success) return null;
      const { remote, ...j } = parsed.data;
      return normalize(s, {
        ...j,
        description: plain(j.description),
        workplace: remote ? 'Remote' : null,
      });
    });
  }
}

const place = z.object({ city: str, region: str, country: str, remote: z.boolean().nullish() });
const address = (v: z.infer<typeof place> | null | undefined) =>
  [v?.city, v?.region, v?.country].filter(Boolean).join(', ');
const smartSection = z.object({ title: str, text: str }).nullish();
const smartItem = z.object({
  id: identifier,
  name: z.string(),
  releasedDate: str,
  company: z.object({ name: str }).optional(),
  location: place.nullish(),
  typeOfEmployment: z.object({ label: str }).nullish(),
  experienceLevel: z.object({ label: str }).nullish(),
  department: z.object({ label: str }).nullish(),
  function: z.object({ label: str }).nullish(),
  applyUrl: str,
  postingUrl: str,
  jobAd: z
    .object({
      sections: z
        .object({
          companyDescription: smartSection,
          jobDescription: smartSection,
          qualifications: smartSection,
          additionalInformation: smartSection,
        })
        .nullish(),
    })
    .nullish(),
});
const smartEnvelope = z.object({
  totalFound: z.number().int().optional(),
  content: z.array(z.unknown()),
});
export class SmartRecruitersConnector extends Connector {
  url(b: string) {
    return 'https://api.smartrecruiters.com/v1/companies/' + b + '/postings';
  }
  normalize(p: unknown, s: Source) {
    const { content } = smartEnvelope.parse(p);
    return collectValid(content, s, (raw) => {
      const parsed = smartItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const sections = j.jobAd?.sections;
      const jobDescText = plain(sections?.jobDescription?.text);
      const qualText = plain(sections?.qualifications?.text);
      const compText = plain(sections?.companyDescription?.text);
      const addText = plain(sections?.additionalInformation?.text);
      const deptLine = [j.department?.label, j.function?.label].filter(Boolean).join(' · ');
      const description =
        [
          deptLine ? 'Department: ' + deptLine : '',
          compText,
          jobDescText,
          qualText ? 'Qualifications:\n' + qualText : '',
          addText,
        ]
          .filter(Boolean)
          .join('\n\n') || [j.name, deptLine, address(j.location)].filter(Boolean).join(' · ');
      const reqs = qualText ? lines(qualText) : undefined;
      return normalize(s, {
        externalId: j.id,
        title: j.name,
        companyName: j.company?.name || s.name,
        description,
        requirements: reqs?.length ? reqs : undefined,
        location: address(j.location),
        workplace: j.location?.remote ? 'remote' : null,
        employmentType: work(j.typeOfEmployment?.label),
        experienceLevel: levelFromLabel(j.experienceLevel?.label) ?? level(j.name),
        postedAt: date(j.releasedDate),
        jobUrl:
          j.postingUrl ||
          'https://jobs.smartrecruiters.com/' + boardOf(s) + '/' + encodeURIComponent(j.id),
        applyUrl: j.applyUrl || undefined,
      });
    });
  }
  override async fetch(s: Source) {
    const rawItems: Record<string, unknown>[] = [];
    const signal = AbortSignal.timeout(30000);
    const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    while (rawItems.length < 300) {
      const page = smartEnvelope.parse(
        await readJson(s.baseUrl + '?limit=100&offset=' + rawItems.length, signal, budget),
      );
      for (const item of page.content) {
        if (item && typeof item === 'object') rawItems.push(item as Record<string, unknown>);
      }
      if (
        !page.content.length ||
        page.totalFound === undefined ||
        rawItems.length >= page.totalFound
      )
        break;
    }

    // Fetch posting detail JSON in bounded batches so descriptions & qualifications are populated.
    const enriched: Record<string, unknown>[] = [];
    const batchSize = 8;
    for (let i = 0; i < rawItems.length; i += batchSize) {
      if (signal.aborted) {
        enriched.push(...rawItems.slice(i));
        break;
      }
      const chunk = rawItems.slice(i, i + batchSize);
      const settled = await Promise.allSettled(
        chunk.map(async (item) => {
          const id = item.id != null ? String(item.id) : '';
          if (!id) return item;
          const detailUrl = s.baseUrl + '/' + encodeURIComponent(id);
          const detail = await readJson(detailUrl, AbortSignal.timeout(8000), {
            remaining: 512 * 1024,
          });
          return detail && typeof detail === 'object'
            ? { ...item, ...(detail as Record<string, unknown>) }
            : item;
        }),
      );
      for (let idx = 0; idx < chunk.length; idx++) {
        const res = settled[idx]!;
        enriched.push(res.status === 'fulfilled' ? res.value : chunk[idx]!);
      }
    }
    return this.normalize({ content: enriched }, s);
  }
}

const workableItem = z.object({
  shortcode: identifier,
  title: z.string(),
  url: str,
  shortlink: str,
  application_url: str,
  description: str,
  published_on: str,
  location: z.union([place, z.string()]).nullish(),
  employment_type: str,
});
export class WorkableConnector extends Connector {
  url(b: string) {
    return 'https://apply.workable.com/api/v1/widget/accounts/' + b;
  }
  normalize(p: unknown, s: Source) {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(p);
    return collectValid(jobs, s, (raw) => {
      const parsed = workableItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      return normalize(s, {
        externalId: j.shortcode,
        title: j.title,
        jobUrl:
          j.url ||
          j.shortlink ||
          j.application_url ||
          'https://apply.workable.com/' +
            boardOf(s) +
            '/j/' +
            encodeURIComponent(j.shortcode) +
            '/',
        applyUrl: j.application_url || undefined,
        description: plain(j.description),
        postedAt: date(j.published_on),
        location: typeof j.location === 'string' ? j.location : address(j.location),
        employmentType: work(j.employment_type),
      });
    });
  }
}

const listing = z.object({
  title: z.string(),
  description: z.string(),
  company_name: z.string(),
  url: z.string(),
  tags,
});
const remotiveItem = listing.extend({
  id: identifier,
  publication_date: str,
  candidate_required_location: str,
  job_type: str,
});
export class RemotiveConnector extends Connector {
  url() {
    return 'https://remotive.com/api/remote-jobs?category=software-dev';
  }
  normalize(p: unknown, s: Source) {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(p);
    return collectValid(jobs, s, (raw) => {
      const parsed = remotiveItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      return normalize(s, {
        externalId: j.id,
        title: j.title,
        companyName: j.company_name,
        description: plain(j.description),
        skills: j.tags ?? undefined,
        jobUrl: j.url,
        location: j.candidate_required_location,
        workplace: 'remote',
        employmentType: work(j.job_type),
        postedAt: date(j.publication_date),
      });
    });
  }
}

const arbeitnowItem = listing.extend({
  slug: identifier,
  created_at: number,
  location: str,
  remote: z.boolean(),
});
export class ArbeitnowConnector extends Connector {
  url() {
    return 'https://www.arbeitnow.com/api/job-board-api';
  }
  normalize(p: unknown, s: Source) {
    const { data } = z.object({ data: z.array(z.unknown()) }).parse(p);
    return collectValid(data, s, (raw) => {
      const parsed = arbeitnowItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      return normalize(s, {
        externalId: j.slug,
        title: j.title,
        companyName: j.company_name,
        description: plain(j.description),
        skills: j.tags ?? undefined,
        jobUrl: j.url,
        location: j.location,
        workplace: j.remote ? 'remote' : null,
        postedAt: date(j.created_at ? j.created_at * 1000 : null),
      });
    });
  }
  override async fetch(s: Source) {
    const signal = AbortSignal.timeout(25000);
    const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    const out: NormalizedJobInput[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= 6; page++) {
      if (page > 1) await delay(350, undefined, { signal });
      const pageUrl = s.baseUrl + (s.baseUrl.includes('?') ? '&' : '?') + 'page=' + page;
      let payload: unknown;
      try {
        payload = await readJson(pageUrl, signal, budget);
      } catch (err) {
        if (out.length > 0) break;
        throw err;
      }
      const envelope = z
        .object({
          data: z.array(z.unknown()),
          links: z.object({ next: z.string().nullish() }).optional(),
        })
        .parse(payload);
      const batch = this.normalize(envelope, s);
      for (const item of batch) {
        if (!seen.has(item.externalId)) {
          seen.add(item.externalId);
          out.push(item);
        }
      }
      if (!envelope.data.length || !envelope.links?.next) break;
    }
    return out;
  }
}

export const adzunaMissing = 'Adzuna India needs ADZUNA_APP_ID and ADZUNA_APP_KEY.';
const labelSchema = z.object({ display_name: z.string() });
const adzunaItem = z.object({
  id: identifier,
  title: z.string(),
  description: z.string(),
  company: labelSchema,
  location: labelSchema,
  redirect_url: z.string(),
  created: str,
  salary_min: number,
  salary_max: number,
});
export class AdzunaIndiaConnector extends Connector {
  url() {
    return 'https://api.adzuna.com/v1/api/jobs/in/search/1';
  }
  override async fetch(s: Source) {
    if (!env.ADZUNA_APP_ID || !env.ADZUNA_APP_KEY) throw new FeedError(adzunaMissing);
    const signal = AbortSignal.timeout(25000);
    const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    const out: NormalizedJobInput[] = [];
    const seen = new Set<string>();
    const queries = searchesFor(s);
    // Several roles share the quota, so each gets one page; a single role may use more.
    const maxPages = queries.length > 1 ? 1 : Math.max(1, Math.min(3, env.ADZUNA_MAX_PAGES));
    let partial = false;
    search: for (const [i, q] of queries.entries()) {
      for (let page = 1; page <= maxPages; page++) {
        if (i > 0 || page > 1) await delay(300, undefined, { signal });
        const url = new URL('https://api.adzuna.com/v1/api/jobs/in/search/' + page);
        const remote = q.location === 'Remote';
        url.search = new URLSearchParams({
          app_id: env.ADZUNA_APP_ID,
          app_key: env.ADZUNA_APP_KEY,
          what: remote ? q.keywords + ' remote' : q.keywords,
          ...(remote || /^india$/i.test(q.location) ? {} : { where: q.location }),
          results_per_page: '50',
        }).toString();
        try {
          const batch = this.normalize(await readJson(url.href, signal, budget, { retries: 0, beforeRequest: s.reserveRequest }), s);
          addUnique(out, seen, batch);
          if (batch.length < 50) break;
        } catch (err) {
          if (out.length > 0) {
            partial = true;
            break search;
          }
          throw err;
        }
      }
    }
    return partial ? markBatchMeta(out, getBatchStats(out).invalidCount, true) : out;
  }
  normalize(p: unknown, s: Source) {
    const { results } = z.object({ results: z.array(z.unknown()) }).parse(p);
    return collectValid(results, s, (raw) => {
      const parsed = adzunaItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      return normalize(s, {
        externalId: j.id,
        title: plain(j.title),
        companyName: j.company.display_name,
        description: plain(j.description),
        jobUrl: j.redirect_url,
        location: j.location.display_name,
        salaryMin: j.salary_min,
        salaryMax: j.salary_max,
        salaryCurrency: j.salary_min != null || j.salary_max != null ? 'INR' : null,
        postedAt: date(j.created),
      });
    });
  }
}

const decodeXml = (v: string) =>
  v
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
const xmlTag = (item: string, tag: string) => {
  const m = item.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? decodeXml(m[1]!) : '';
};

const himalayasItem = z.object({
  guid: str,
  id: identifier.optional(),
  title: z.string(),
  companyName: str,
  description: str,
  excerpt: str,
  applicationLink: str,
  categories: tags,
  parentCategories: tags,
  locationRestrictions: z.array(z.string()).nullish(),
  employmentType: str,
  seniority: z.array(z.string()).nullish(),
  pubDate: z.union([z.number(), z.string()]).nullish(),
  minSalary: number,
  maxSalary: number,
  currency: str,
});
export class HimalayasConnector extends Connector {
  url() {
    return 'https://himalayas.app/jobs/api?limit=50';
  }
  normalize(p: unknown, s: Source) {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(p);
    return collectValid(jobs, s, (raw) => {
      const parsed = himalayasItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const jobUrl = j.applicationLink || j.guid || 'https://himalayas.app/jobs';
      const locs = j.locationRestrictions?.map((l) => l.trim()).filter(Boolean) ?? [];
      return normalize(s, {
        externalId: j.id || j.guid || jobUrl,
        title: plain(j.title),
        companyName: j.companyName || s.name,
        description: plain(j.description || j.excerpt || j.title),
        jobUrl,
        applyUrl: j.applicationLink || jobUrl,
        location: locs.length ? locs.slice(0, 12).join(', ') : 'Worldwide',
        workplace: 'remote',
        employmentType: work(j.employmentType),
        experienceLevel: levelFromLabel(j.seniority?.[0]) ?? level(j.title),
        skills: [...(j.categories ?? []), ...(j.parentCategories ?? [])],
        salaryMin: j.minSalary == null ? null : Math.floor(j.minSalary),
        salaryMax: j.maxSalary == null ? null : Math.ceil(j.maxSalary),
        salaryCurrency: j.currency,
        postedAt: date(
          typeof j.pubDate === 'number' && j.pubDate < 1e12 ? j.pubDate * 1000 : j.pubDate,
        ),
      });
    });
  }
  override async fetch(s: Source) {
    const signal = AbortSignal.timeout(25000);
    const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    const out: NormalizedJobInput[] = [];
    const seen = new Set<string>();
    const base = new URL(s.baseUrl);
    const pageSize = 20;
    let offset = 0;
    let totalInvalid = 0;
    let partial = false;
    const headers = env.HIMALAYAS_API_KEY
      ? { Authorization: `Bearer ${env.HIMALAYAS_API_KEY}` }
      : undefined;
    for (let page = 0; page < 12; page++) {
      if (page) await delay(300, undefined, { signal });
      const pageUrl = new URL(base.href);
      pageUrl.searchParams.set('limit', String(pageSize));
      pageUrl.searchParams.set('offset', String(offset));
      let payload: unknown;
      try {
        payload = await readJson(pageUrl.href, signal, budget, headers ? { headers } : undefined);
      } catch (err) {
        if (out.length > 0) {
          partial = true;
          break;
        }
        throw err;
      }
      const envelope = z
        .object({
          totalCount: z.number().optional(),
          jobs: z.array(z.unknown()),
        })
        .parse(payload);
      const batch = this.normalize(envelope, s);
      totalInvalid += getBatchStats(batch).invalidCount;
      let added = 0;
      for (const item of batch) {
        if (!seen.has(item.externalId)) {
          seen.add(item.externalId);
          out.push(item);
          added++;
        }
      }
      offset += envelope.jobs.length;
      if (
        !envelope.jobs.length ||
        added === 0 ||
        (envelope.totalCount != null && offset >= envelope.totalCount)
      )
        break;
    }
    return markBatchMeta(out, totalInvalid, partial);
  }
}

const jobicyItem = z.object({
  id: identifier,
  url: z.string(),
  jobTitle: z.string(),
  companyName: str,
  jobIndustry: z.union([z.string(), z.array(z.string())]).nullish(),
  jobType: z.union([z.string(), z.array(z.string())]).nullish(),
  jobLevel: str,
  jobGeo: str,
  jobDescription: str,
  jobExcerpt: str,
  pubDate: str,
  annualSalaryMin: z.union([z.number(), z.string()]).nullish(),
  annualSalaryMax: z.union([z.number(), z.string()]).nullish(),
  salaryMin: z.union([z.number(), z.string()]).nullish(),
  salaryMax: z.union([z.number(), z.string()]).nullish(),
  salaryCurrency: str,
});
export class JobicyConnector extends Connector {
  url() {
    return 'https://jobicy.com/api/v2/remote-jobs?count=100&tag=dev';
  }
  normalize(p: unknown, s: Source) {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(p);
    return collectValid(jobs, s, (raw) => {
      const parsed = jobicyItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const kind = Array.isArray(j.jobType) ? j.jobType[0] : j.jobType;
      const min = parseSalaryAmount(j.annualSalaryMin ?? j.salaryMin);
      const max = parseSalaryAmount(j.annualSalaryMax ?? j.salaryMax);
      const rawCurrency =
        j.salaryCurrency ||
        (typeof j.annualSalaryMin === 'string' ? j.annualSalaryMin : null) ||
        (typeof j.salaryMin === 'string' ? j.salaryMin : null);
      const industries = Array.isArray(j.jobIndustry)
        ? j.jobIndustry
        : j.jobIndustry
          ? [j.jobIndustry]
          : [];
      return normalize(s, {
        externalId: j.id,
        title: plain(j.jobTitle),
        companyName: j.companyName || s.name,
        description: [
          industries.length ? 'Industry: ' + industries.map((v) => plain(v)).join(', ') : '',
          plain(j.jobDescription || j.jobExcerpt || j.jobTitle),
        ]
          .filter(Boolean)
          .join('\n\n'),
        jobUrl: j.url,
        location: j.jobGeo || 'Anywhere',
        workplace: 'remote',
        employmentType: work(kind),
        experienceLevel: levelFromLabel(j.jobLevel) ?? level(j.jobTitle),
        postedAt: date(j.pubDate),
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min != null || max != null ? parseCurrency(rawCurrency) : null,
      });
    });
  }
}

export class RemoteOkConnector extends Connector {
  url() {
    return 'https://remoteok.com/api';
  }
  normalize(p: unknown, s: Source) {
    const rawItems = z.array(z.record(z.string(), z.unknown())).parse(p);
    const entrySchema = z.object({
      id: identifier,
      slug: str,
      date: str,
      epoch: z.union([z.number(), z.string()]).nullish(),
      company: str,
      position: z.string().min(1),
      tags: tags,
      description: str,
      location: str,
      apply_url: str,
      url: str,
      salary_min: number,
      salary_max: number,
    });
    return collectValid(
      rawItems.filter((raw) => Boolean(raw.position && raw.id)),
      s,
      (raw) => {
        const parsed = entrySchema.safeParse(raw);
        if (!parsed.success) return null;
        const j = parsed.data;
        const link = j.url?.startsWith('http')
          ? j.url
          : j.url?.startsWith('/')
            ? 'https://remoteok.com' + j.url
            : 'https://remoteok.com/remote-jobs/' + (j.slug || j.id);
        const min = j.salary_min && j.salary_min > 0 ? Math.round(j.salary_min) : null;
        const max = j.salary_max && j.salary_max >= (min ?? 0) ? Math.round(j.salary_max) : null;
        return normalize(s, {
          externalId: j.id,
          title: plain(j.position),
          companyName: j.company || s.name,
          description: plain(j.description || j.position),
          skills: j.tags?.slice(0, 15) ?? undefined,
          location: j.location || 'Worldwide',
          workplace: 'remote',
          jobUrl: link,
          applyUrl: j.apply_url && /^https:\/\//i.test(j.apply_url) ? j.apply_url : link,
          salaryMin: min,
          salaryMax: max,
          salaryCurrency: min != null || max != null ? 'USD' : null,
          postedAt: date(j.date),
        });
      },
    );
  }
}

export class WeWorkRemotelyConnector extends Connector {
  url() {
    return 'https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss';
  }
  override async fetch(s: Source) {
    return this.normalize(
      await readText(s.baseUrl, AbortSignal.timeout(20000), 12 * 1024 * 1024),
      s,
    );
  }
  normalize(p: unknown, s: Source) {
    const xml = z.string().parse(p);
    const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
    return collectValid(items.slice(0, 150), s, (match) => {
      const body = match[1]!;
      const rawTitle = plain(xmlTag(body, 'title'));
      const link = xmlTag(body, 'link') || xmlTag(body, 'guid');
      if (!rawTitle || !/^https:\/\//i.test(link)) return null;
      const splitAt = rawTitle.indexOf(': ');
      const companyName = splitAt > 0 ? rawTitle.slice(0, splitAt).trim() : s.name;
      const title = splitAt > 0 ? rawTitle.slice(splitAt + 2).trim() : rawTitle;
      const region = plain(xmlTag(body, 'region')) || 'Anywhere';
      const pub = xmlTag(body, 'pubDate');
      const postedAt = date(pub);
      return normalize(s, {
        externalId: xmlTag(body, 'guid') || link,
        title,
        companyName,
        description: plain(xmlTag(body, 'description')) || title,
        location: region,
        workplace: 'remote',
        jobUrl: link,
        postedAt,
      });
    });
  }
}

export class HackerNewsHiringConnector extends Connector {
  url() {
    return 'https://hacker-news.firebaseio.com/v0/user/whoishiring.json';
  }
  override async fetch(s: Source) {
    const signal = AbortSignal.timeout(25000),
      budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    const user = z
      .object({ submitted: z.array(z.number().int()) })
      .parse(await readJson(s.baseUrl, signal));
    let kids: number[] = [];
    for (const storyId of user.submitted.slice(0, 6)) {
      const story = z
        .object({ title: str, kids: z.array(z.number().int()).optional() })
        .parse(
          await readJson(
            'https://hacker-news.firebaseio.com/v0/item/' + storyId + '.json',
            signal,
            budget,
          ),
        );
      if (/who is hiring/i.test(story.title ?? '') && story.kids?.length) {
        kids = story.kids.slice(0, 60);
        break;
      }
    }
    const settled: PromiseSettledResult<unknown>[] = [];
    for (let start = 0; start < kids.length; start += 8)
      settled.push(
        ...(await Promise.allSettled(
          kids
            .slice(start, start + 8)
            .map((id) =>
              readJson(
                'https://hacker-news.firebaseio.com/v0/item/' + id + '.json',
                signal,
                budget,
              ),
            ),
        )),
      );
    if (!settled.some((r) => r.status === 'fulfilled'))
      throw new FeedError('Hiring thread unavailable');
    const comments = settled
      .filter((r): r is PromiseFulfilledResult<unknown> => r.status === 'fulfilled')
      .map((r) => r.value);
    return this.normalize({ comments }, s);
  }
  normalize(p: unknown, s: Source) {
    const row = z.object({
      id: identifier,
      text: str,
      time: number,
      deleted: z.boolean().optional(),
      dead: z.boolean().optional(),
    });
    const { comments } = z.object({ comments: z.array(z.unknown()) }).parse(p);
    return collectValid(comments, s, (raw) => {
      const parsed = row.safeParse(raw);
      if (!parsed.success || parsed.data.deleted || parsed.data.dead || !parsed.data.text)
        return null;
      const body = plain(parsed.data.text);
      if (body.length < 25) return null;
      const firstLine = body.split(/\r?\n/)[0]?.trim() ?? '';
      const parts = firstLine.split(/\s*\|\s*/).filter(Boolean);
      const companyName = parts[0]?.slice(0, 120) || 'HN Hiring';
      const title =
        parts.find((part, idx) => idx > 0 && part.length <= 120 && !/^remote$/i.test(part)) ??
        'Software Engineer';
      const location =
        parts
          .slice(1)
          .find((part) =>
            /remote|india|us|eu|uk|london|berlin|san francisco|bengaluru|bangalore|ny/i.test(part),
          ) ?? (/\bremote\b/i.test(firstLine) ? 'Remote' : null);
      const hnUrl = 'https://news.ycombinator.com/item?id=' + parsed.data.id;
      const urlMatch = parsed.data.text.match(/https:\/\/[^\s"'<>]+/i)?.[0];
      let applyUrl = hnUrl;
      if (urlMatch) {
        try {
          applyUrl = publicUrl(urlMatch).href;
        } catch {
          applyUrl = hnUrl;
        }
      }
      return normalize(s, {
        externalId: parsed.data.id,
        title,
        companyName,
        description: body,
        location,
        workplace: /\bremote\b/i.test(firstLine) ? 'remote' : null,
        jobUrl: hnUrl,
        applyUrl,
        postedAt: date(parsed.data.time ? parsed.data.time * 1000 : null),
      });
    });
  }
}

const recruiteeLocation = z.object({ city: str, country: str });
const recruiteeItem = z.object({
  id: identifier,
  title: z.string(),
  description: str,
  requirements: str,
  location: z.union([recruiteeLocation, z.string()]).nullish(),
  city: str,
  country: str,
  remote: z.union([z.boolean(), z.string()]).nullish(),
  employment_type_code: str,
  experience_code: str,
  url: str,
  apply_url: str,
  careers_url: str,
  published_at: str,
  tags,
});
export class RecruiteeConnector extends Connector {
  url(board: string) {
    return 'https://' + board + '.recruitee.com/api/offers/';
  }
  normalize(p: unknown, s: Source) {
    const parsedEnvelope = z
      .object({
        company: z.object({ name: str }).nullish(),
        offers: z.array(z.unknown()),
      })
      .parse(p);
    return collectValid(parsedEnvelope.offers, s, (raw) => {
      const parsed = recruiteeItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const jobUrl = j.url || j.careers_url || j.apply_url;
      if (!jobUrl) return null;
      const loc =
        typeof j.location === 'string'
          ? j.location
          : [j.location?.city ?? j.city, j.location?.country ?? j.country].filter(Boolean).join(', ') || null;
      const remoteFlag =
        j.remote === true || (typeof j.remote === 'string' && /^(true|yes|remote|hybrid)$/i.test(j.remote));
      const reqText = plain(j.requirements);
      return normalize(s, {
        externalId: j.id,
        title: plain(j.title),
        companyName: parsedEnvelope.company?.name || s.name,
        description: [plain(j.description), reqText ? 'Requirements:\n' + reqText : '']
          .filter(Boolean)
          .join('\n\n') || plain(j.title),
        requirements: reqText ? lines(reqText) : undefined,
        skills: j.tags ?? undefined,
        location: loc,
        workplace: remoteFlag ? 'remote' : null,
        employmentType: work(j.employment_type_code),
        experienceLevel: levelFromLabel(j.experience_code) ?? level(j.title),
        jobUrl,
        applyUrl: j.apply_url || jobUrl,
        postedAt: date(j.published_at),
      });
    });
  }
}

export class TheMuseConnector extends PublicJsonFeedConnector {
  override url() {
    return 'https://www.themuse.com/api/public/jobs?category=Software%20Engineering&page=0';
  }
}

export class JoobleConnector extends PublicJsonFeedConnector {
  override url() {
    return 'https://in.jooble.org/api';
  }
}

export class JSearchConnector extends PublicJsonFeedConnector {
  override url() {
    return 'https://jsearch.p.rapidapi.com/search?num_pages=1&country=in&query=software%20engineer%20India%20OR%20Bengaluru%20OR%20Hyderabad%20OR%20Pune%20OR%20Remote';
  }
}

export const careerjetMissing = 'Careerjet India needs CAREERJET_API_KEY.';
const careerjetItem = z.object({
  title: z.string(),
  url: z.string(),
  company: str,
  locations: str,
  description: str,
  date: str,
  salary: str,
  salary_min: number,
  salary_max: number,
  salary_currency_code: str,
});
export class CareerjetIndiaConnector extends Connector {
  url() {
    return 'https://search.api.careerjet.net/v4/query?locale_code=en_IN&keywords=software%20engineer&location=India';
  }
  override async fetch(s: Source) {
    if (!env.CAREERJET_API_KEY) throw new FeedError(careerjetMissing);
    const signal = AbortSignal.timeout(25000);
    const budget = { remaining: DEFAULT_MAX_JSON_BYTES };
    const auth = Buffer.from(`${env.CAREERJET_API_KEY}:`).toString('base64');
    // Careerjet has no remote location; the word in the query finds remote listings.
    const queries = searchesFor(s).map(({ keywords, location }) =>
      location === 'Remote' ? { keywords: keywords + ' remote', location: 'India' } : { keywords, location },
    );
    const out: NormalizedJobInput[] = [];
    const seen = new Set<string>();
    let totalInvalid = 0;
    let partial = false;
    for (const q of queries) {
      if (out.length) await delay(300, undefined, { signal });
      const u = new URL('https://search.api.careerjet.net/v4/query');
      u.search = new URLSearchParams({
        locale_code: 'en_IN',
        keywords: q.keywords,
        location: q.location,
        page: '1',
        page_size: '50',
        user_ip: '127.0.0.1',
        user_agent: 'AI-JobPilot/1.0',
      }).toString();
      try {
        const payload = await readJson(u.href, signal, budget, {
          headers: {
            Authorization: `Basic ${auth}`,
            Referer: env.CAREERJET_REFERER || env.APP_BASE_URL,
          },
        });
        const batch = this.normalize(payload, s);
        totalInvalid += getBatchStats(batch).invalidCount;
        for (const item of batch) {
          if (!seen.has(item.externalId)) {
            seen.add(item.externalId);
            out.push(item);
          }
        }
      } catch (err) {
        if (out.length > 0) {
          partial = true;
          break;
        }
        throw err;
      }
    }
    return markBatchMeta(out, totalInvalid, partial);
  }
  normalize(p: unknown, s: Source) {
    const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(p);
    return collectValid(jobs, s, (raw) => {
      const parsed = careerjetItem.safeParse(raw);
      if (!parsed.success) return null;
      const j = parsed.data;
      const pay = parseRangeString(j.salary);
      return normalize(s, {
        externalId: j.url,
        title: plain(j.title),
        companyName: j.company || s.name,
        description: plain(j.description || j.title),
        location: j.locations || 'India',
        workplace: j.locations && /\bremote\b/i.test(j.locations) ? 'remote' : null,
        salaryMin: j.salary_min ?? pay.min,
        salaryMax: j.salary_max ?? pay.max,
        salaryCurrency: j.salary_currency_code ?? pay.currency ?? (j.salary_min ? 'INR' : null),
        postedAt: date(j.date),
        jobUrl: j.url,
        applyUrl: j.url,
      });
    });
  }
}

export const registry: Record<DiscoveryPlatform, JobSourceConnector> = {
  SMARTRECRUITERS: new SmartRecruitersConnector(),
  WORKABLE: new WorkableConnector(),
  RECRUITEE: new RecruiteeConnector(),
  REMOTIVE: new RemotiveConnector(),
  ARBEITNOW: new ArbeitnowConnector(),
  ADZUNA_IN: new AdzunaIndiaConnector(),
  JOOBLE: new JoobleConnector(),
  JSEARCH: new JSearchConnector(),
  CAREERJET_IN: new CareerjetIndiaConnector(),
  THE_MUSE: new TheMuseConnector(),
  HIMALAYAS: new HimalayasConnector(),
  JOBICY: new JobicyConnector(),
  REMOTEOK: new RemoteOkConnector(),
  WEWORKREMOTELY: new WeWorkRemotelyConnector(),
  HN_HIRING: new HackerNewsHiringConnector(),
  GREENHOUSE: new GreenhouseConnector(),
  LEVER: new LeverConnector(),
  ASHBY: new AshbyConnector(),
  PUBLIC_FEED: new PublicJsonFeedConnector(),
};
export function boardOf(s: Source) {
  if (s.type === 'RECRUITEE') {
    return new URL(s.baseUrl).hostname.split('.')[0] ?? '';
  }
  const parts = new URL(s.baseUrl).pathname.split('/').filter(Boolean);
  return parts.at(['GREENHOUSE', 'SMARTRECRUITERS'].includes(s.type) ? -2 : -1) ?? '';
}
