import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '../auth/session.js';
import { salaryFacts, type SalaryFacts } from './quality.js';

export type IndiaFieldsInput = {
  title?: string | null;
  location?: string | null;
  description?: string | null;
  requirements?: string[] | null;
  experienceLevel?: string | null;
  employmentType?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  salaryMinInrYearly?: number | null;
  salaryMaxInrYearly?: number | null;
  salaryPeriod?: string | null;
};

export type IndiaFieldsResult = SalaryFacts & {
  noticePeriodDays: number | null;
  fresherFriendly: boolean | null;
  campusDrive: boolean | null;
};

const MAX_INR_YEARLY = 2_000_000_000;
const MIN_INR_YEARLY = 30_000;

function joinJobText(input: IndiaFieldsInput | string): string {
  if (typeof input === 'string') return input.slice(0, 60_000);
  return [input.title ?? '', input.description ?? '', ...(input.requirements ?? [])]
    .join('\n')
    .slice(0, 60_000);
}

function plausibleYearlyInr(v: number | null): boolean {
  return v == null || (Number.isFinite(v) && v >= MIN_INR_YEARLY && v <= MAX_INR_YEARLY);
}

function makeSalaryFacts(
  period: 'YEAR' | 'MONTH',
  min: number | null,
  max: number | null,
): SalaryFacts | null {
  if (min == null && max == null) return null;
  const lo = min != null && max != null ? Math.min(min, max) : min;
  const hi = min != null && max != null ? Math.max(min, max) : max;
  const rLo = lo == null ? null : Math.round(lo);
  const rHi = hi == null ? null : Math.round(hi);
  if (!plausibleYearlyInr(rLo) || !plausibleYearlyInr(rHi)) return null;
  return {
    salaryPeriod: period,
    salaryMinInrYearly: rLo,
    salaryMaxInrYearly: rHi,
  };
}

/**
 * Pure INR CTC extractor that reuses `salaryFacts` and adds coverage for Indian phrasings
 * such as "CTC up to 12 L", "15k–25k per month" (without ₹), and "0.5 Cr".
 * Never overwrites non-empty INR yearly values.
 */
export function extractIndiaCtc(job: IndiaFieldsInput): SalaryFacts {
  if (job.salaryMinInrYearly != null || job.salaryMaxInrYearly != null) {
    return {
      salaryPeriod:
        (job.salaryPeriod as SalaryFacts['salaryPeriod']) ?? 'YEAR',
      salaryMinInrYearly: job.salaryMinInrYearly ?? null,
      salaryMaxInrYearly: job.salaryMaxInrYearly ?? null,
    };
  }

  const base = salaryFacts(job);
  const text = joinJobText(job);

  // Explicit "CTC up to X LPA/lakhs/L" phrasing needs max-only semantics when single bound is "up to".
  const upToMatch =
    /\b(?:ctc|salary|package|compensation|pay)?\s*(?:of|:|-)?\s*(?:up\s*to|upto|max(?:imum)?(?:\s+of)?)\s*(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:\.\d{1,2})?)\s*(lpa|l\.p\.a\.?|lakhs?|lacs?|l)\b/i.exec(
      text,
    );
  if (upToMatch) {
    const val = Number(upToMatch[1]) * 100_000;
    const facts = makeSalaryFacts('YEAR', null, val);
    if (facts) return facts;
  }

  if (base.salaryMinInrYearly != null || base.salaryMaxInrYearly != null) {
    return base;
  }

  // 1. Crore notation: "0.5 Cr", "₹0.5–1 Cr", "1.2 crore"
  const crMatch =
    /(?:(?:₹|rs\.?|inr)\s*)?(\d{1,2}(?:\.\d{1,2})?)\s*(?:(?:-|–|—|to)\s*(?:₹|rs\.?|inr)?\s*(\d{1,2}(?:\.\d{1,2})?))?\s*(cr|crores?)\b/i.exec(
      text,
    );
  if (crMatch) {
    const start = crMatch.index ?? 0;
    const before = text.slice(Math.max(0, start - 30), start);
    const hasCurrencyOrCue =
      /(?:₹|rs\.?|inr|\b(?:ctc|salary|package|compensation|pay|remuneration|lpa)\b)/i.test(before) ||
      /(?:₹|rs\.?|inr)/i.test(crMatch[0]);
    const a = Number(crMatch[1]) * 10_000_000;
    const b = crMatch[2] ? Number(crMatch[2]) * 10_000_000 : null;
    const isUpTo = /\b(?:up\s*to|upto|max(?:imum)?)\s*$/i.test(before);
    // Allow standalone "0.5 Cr" when reasonable comp range (0.1 Cr .. 10 Cr), avoid random counts.
    if ((a >= 1_000_000 && a <= 100_000_000) || hasCurrencyOrCue) {
      const facts =
        b != null
          ? makeSalaryFacts('YEAR', a, b)
          : isUpTo
            ? makeSalaryFacts('YEAR', null, a)
            : makeSalaryFacts('YEAR', a, a);
      if (facts) return facts;
    }
  }

  // 2. Shorthand "L" with CTC/salary/currency/per annum cue: "CTC 6-8 L", "Salary 10 L p.a."
  const shortLMatch =
    /\b(\d{1,3}(?:\.\d{1,2})?)\s*(?:(?:-|–|—|to)\s*(\d{1,3}(?:\.\d{1,2})?))?\s*l(?:\.p\.a\.?)?\b/gi;
  for (const m of text.matchAll(shortLMatch)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 40), start);
    const after = text.slice(start + m[0].length, start + m[0].length + 30);
    if (
      !/(?:\b(?:ctc|salary|package|compensation|pay)\b|₹|rs\.?|inr)/i.test(before) &&
      !/^\s*(?:per\s*annum|p\.?a\.?|pa|yearly|annum)\b/i.test(after)
    ) {
      continue;
    }
    const a = Number(m[1]) * 100_000;
    const b = m[2] ? Number(m[2]) * 100_000 : null;
    const isUpTo = /\b(?:up\s*to|upto|max(?:imum)?)\s*$/i.test(before);
    const facts =
      b != null
        ? makeSalaryFacts('YEAR', a, b)
        : isUpTo
          ? makeSalaryFacts('YEAR', null, a)
          : makeSalaryFacts('YEAR', a, a);
    if (facts) return facts;
  }

  // 3. Monthly k-notation or plain INR monthly without currency symbol: "15k–25k per month", "18k/month"
  const monthlyK =
    /(?:(?:₹|rs\.?|inr)\s*)?(\d{1,3}(?:\.\d+)?)\s*(k)\s*(?:(?:-|–|—|to)\s*(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:\.\d+)?)\s*(k)?)?\s*(?:per|\/|p\.?m\.?|each|a)?\s*(?:months?|mo|pm)\b/gi;
  for (const m of text.matchAll(monthlyK)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 15), start);
    if (/[$€£]|\b(?:usd|eur|gbp|aud|cad|sgd)\b/i.test(before)) continue;
    const a = Number(m[1]) * 1000 * 12;
    const b = m[3] ? Number(m[3]) * 1000 * 12 : null;
    const facts = b != null ? makeSalaryFacts('MONTH', a, b) : makeSalaryFacts('MONTH', a, a);
    if (facts) return facts;
  }

  // 4. Plain INR numbers per month with salary/stipend cue: "Stipend 15,000 - 25,000 per month"
  const monthlyPlain =
    /\b(\d[\d,]{3,})(?:\s*(?:-|–|—|to)\s*(\d[\d,]{3,}))?\s*(?:per|\/|a)?\s*(?:months?|mo|p\.m\.)\b/gi;
  for (const m of text.matchAll(monthlyPlain)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 40), start);
    if (/[$€£]|\b(?:usd|eur|gbp|aud|cad|sgd)\b/i.test(before)) continue;
    if (!/\b(?:salary|ctc|stipend|pay|compensation|package|remuneration)\b|₹|rs\.?|inr/i.test(before)) {
      continue;
    }
    const rawA = Number(m[1]!.replace(/,/g, ''));
    const rawB = m[2] ? Number(m[2].replace(/,/g, '')) : null;
    if (rawA < 1000) continue;
    const a = rawA * 12;
    const b = rawB != null ? rawB * 12 : null;
    const facts = b != null ? makeSalaryFacts('MONTH', a, b) : makeSalaryFacts('MONTH', a, a);
    if (facts) return facts;
  }

  return base;
}

const negatedNoticeContext = /\b(?:no|not|without|reject(?:ing)?|won'?t\s+accept|do\s+not\s+accept)\s+(?:looking\s+for\s+)?$/i;
const unrelatedDurationContext =
  /\b(?:reply|respond|response|feedback|review|refund|valid|expires?|expiry|trial|warranty|ship(?:ping)?|deliver(?:y)?|money[- ]?back)\s*(?:within|in|of|under|for)?\s*$/i;

/**
 * Extracts maximum allowed / preferred notice period in days (0 = immediate joiner),
 * or null when not stated. Never fabricates a value.
 */
export function extractNoticePeriodDays(input: IndiaFieldsInput | string): number | null {
  const text = joinJobText(input);
  if (!text.trim()) return null;

  const candidates: number[] = [];

  // Immediate joiner cues
  for (const m of text.matchAll(
    /\b(?:immediate\s+joiner(?:s)?|immediate\s+joining|join(?:ing)?\s+immediately|immediate\s+availability|immediate\s+notice|0\s*days?\s*notice)\b/gi,
  )) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 35), m.index ?? 0);
    if (!negatedNoticeContext.test(before)) candidates.push(0);
  }

  // Days in notice / joining context: "notice period up to 30 days", "30 days notice", "joining within 15 days"
  const dayPatterns = [
    /\b(?:notice(?:\s+period)?|join(?:ing)?(?:\s+within|\s+in)?|availability)\s*(?:of|is|:|-|up\s*to|upto|under|within|less\s+than|max(?:imum)?|<=|≤)?\s*(?:\d+\s*(?:-|–|—|to)\s*)?(\d{1,3})\s*days?\b(?!\s*(?:a|per|in\s+a|\/)\s*week\b)/gi,
    /\b(\d{1,3})\s*days?\s*(?:or\s+less\s+)?(?:notice(?:\s+period)?|joining(?:\s+time)?)\b/gi,
  ];
  for (const re of dayPatterns) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const before = text.slice(Math.max(0, start - 35), start);
      if (negatedNoticeContext.test(before)) continue;
      const days = Number(m[1]);
      if (days >= 0 && days <= 180) candidates.push(days);
    }
  }

  // Compact comparator phrasing like "≤ 15 days" or "<= 15 days"
  for (const m of text.matchAll(/(?:<=|≤)\s*(\d{1,3})\s*days?\b/gi)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 40), start);
    if (negatedNoticeContext.test(before) || unrelatedDurationContext.test(before)) continue;
    const days = Number(m[1]);
    if (days >= 0 && days <= 180) candidates.push(days);
  }

  // Weeks phrasing: "joining within 2 weeks" -> 14, "2 weeks notice" -> 14
  const weekPatterns = [
    /\b(?:notice(?:\s+period)?|join(?:ing)?(?:\s+within|\s+in)?|availability)\s*(?:of|is|:|-|up\s*to|upto|under|within|less\s+than|max(?:imum)?|<=|≤)?\s*(?:\d+\s*(?:-|–|—|to)\s*)?(\d{1,2})\s*weeks?\b(?!\s*(?:a|per|in\s+a|\/)\s*month\b)/gi,
    /\b(\d{1,2})\s*weeks?\s*(?:notice(?:\s+period)?)\b/gi,
  ];
  for (const re of weekPatterns) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const before = text.slice(Math.max(0, start - 35), start);
      if (negatedNoticeContext.test(before)) continue;
      const days = Number(m[1]) * 7;
      if (days >= 0 && days <= 180) candidates.push(days);
    }
  }

  // Months phrasing: "1 month notice", "notice period up to 2 months"
  const monthPatterns = [
    /\b(?:notice(?:\s+period)?|join(?:ing)?(?:\s+within|\s+in)?)\s*(?:of|is|:|-|up\s*to|upto|under|within|less\s+than|max(?:imum)?|<=|≤)?\s*(?:\d+\s*(?:-|–|—|to)\s*)?(\d{1,2})\s*months?\b/gi,
    /\b(\d{1,2})\s*months?\s*(?:notice(?:\s+period)?)\b/gi,
  ];
  for (const re of monthPatterns) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const before = text.slice(Math.max(0, start - 35), start);
      if (negatedNoticeContext.test(before)) continue;
      const days = Number(m[1]) * 30;
      if (days >= 0 && days <= 180) candidates.push(days);
    }
  }

  if (candidates.length > 0) {
    // Upper bound among stated notice limits (e.g. "Immediate joiner or notice up to 30 days" -> 30; pure "Immediate joiner" -> 0)
    return Math.max(...candidates);
  }

  // "serving notice" without a specific number means short remaining notice (treated as 15 days).
  if (/\b(?:currently\s+)?serving\s+notice(?:\s+period)?\b/i.test(text)) {
    return 15;
  }

  return null;
}

const fresherNegative =
  /\b(?:not\s+(?:open\s+|suitable\s+|meant\s+)?for\s+freshers?|no\s+freshers?(?:\s+please|\s+allowed|\s+eligible)?|freshers?\s+(?:need\s+not|should\s+not|do\s+not|don'?t|cannot|can'?t|are\s+not)\s+(?:apply|eligible)|freshers?\s+not\s+(?:eligible|accepted|allowed)|experienced\s+(?:candidates?|professionals?|developers?|engineers?)\s+only)\b/i;

const fresherPositive =
  /\b(?:freshers?|fresher[- ]friendly|graduate\s+(?:engineer\s+)?trainee|campus\s+hire|entry[- ]level|new\s+grads?|recent\s+graduates?|no\s+(?:prior\s+)?experience\s+(?:required|needed)|0\s*(?:-|–|—|to)\s*[12]\s*(?:years?|yrs?)|(?:202[2-9](?:\s*[/,&-]\s*202[2-9])*\s*(?:batch|graduates?|pass(?:ing|ed)[- ]?outs?))|(?:(?:batch|class)\s*(?:of\s*)?202[2-9]))\b/i;

/**
 * Extracts explicit fresher friendliness. Leaves unknown postings as `null`;
 * returns `false` only when the posting explicitly excludes freshers.
 */
export function extractFresherFriendly(input: IndiaFieldsInput | string): boolean | null {
  const text = joinJobText(input);
  if (!text.trim()) return null;

  const withoutNegated = text.replace(new RegExp(fresherNegative.source, 'gi'), ' ');
  const hasExplicitNegative = fresherNegative.test(text);
  const hasPositive = fresherPositive.test(withoutNegated);

  if (hasExplicitNegative && !hasPositive) return false;
  if (hasPositive && !hasExplicitNegative) return true;
  if (hasExplicitNegative && hasPositive) {
    // Explicit "not for freshers" in title or requirements wins unless a positive non-fresher cue contradicts it.
    return /\b(?:freshers?\s+welcome|open\s+(?:for|to)\s+freshers?)\b/i.test(withoutNegated)
      ? true
      : false;
  }
  return null;
}

const campusNegative = /\bnot\s+a\s+(?:off[- ]?|on[- ]?)?campus\s+(?:hiring|recruitment\s+)?drive\b/i;
const campusPositive =
  /\b(?:(?:off|on)[- ]?campus(?:\s+(?:hiring|recruitment|placement))?\s+drive|campus\s+(?:hiring|recruitment|placement)?\s*drive)\b/i;

/** Extracts explicit campus/off-campus drive signal; leaves unknown as `null`. */
export function extractCampusDrive(input: IndiaFieldsInput | string): boolean | null {
  const text = joinJobText(input);
  if (!text.trim()) return null;
  if (campusNegative.test(text)) return false;
  if (campusPositive.test(text)) return true;
  return null;
}

export function extractIndiaFields(job: IndiaFieldsInput): IndiaFieldsResult {
  const ctc = extractIndiaCtc(job);
  return {
    ...ctc,
    noticePeriodDays: extractNoticePeriodDays(job),
    fresherFriendly: extractFresherFriendly(job),
    campusDrive: extractCampusDrive(job),
  };
}

export type BackfillIndiaBatchResult = {
  scanned: number;
  updated: number;
  last: string | null;
  hasMore: boolean;
};

/**
 * Cursor-based, idempotent backfill pass for India job fields.
 * Only fills NULL columns; never overwrites populated salary or India attributes.
 */
export async function backfillIndiaFieldsBatch(options: {
  after?: string | null;
  limit?: number;
  client?: PrismaClient;
} = {}): Promise<BackfillIndiaBatchResult> {
  const client = options.client ?? db();
  const take = Math.max(1, Math.min(500, options.limit ?? 200));
  const after = options.after ?? null;

  const rows = await client.$queryRaw<
    {
      id: string;
      title: string;
      description: string;
      requirements: string[];
      experienceLevel: string | null;
      employmentType: string | null;
      salaryMin: number | null;
      salaryMax: number | null;
      salaryCurrency: string | null;
      salaryMinInrYearly: number | null;
      salaryMaxInrYearly: number | null;
      salaryPeriod: string | null;
      noticePeriodDays: number | null;
      fresherFriendly: boolean | null;
      campusDrive: boolean | null;
    }[]
  >`SELECT id, title, description, requirements, "experienceLevel"::text, "employmentType"::text,
      "salaryMin", "salaryMax", "salaryCurrency",
      "salaryMinInrYearly", "salaryMaxInrYearly", "salaryPeriod",
      "noticePeriodDays", "fresherFriendly", "campusDrive"
    FROM "Job"
    WHERE (${after}::uuid IS NULL OR id > ${after}::uuid)
    ORDER BY id ASC
    LIMIT ${take}`;

  if (!rows.length) {
    return { scanned: 0, updated: 0, last: after, hasMore: false };
  }

  let updated = 0;
  for (const row of rows) {
    const extracted = extractIndiaFields(row);
    const data: Prisma.JobUpdateManyMutationInput = {};
    if (row.noticePeriodDays == null && extracted.noticePeriodDays != null) {
      data.noticePeriodDays = extracted.noticePeriodDays;
    }
    if (row.fresherFriendly == null && extracted.fresherFriendly != null) {
      data.fresherFriendly = extracted.fresherFriendly;
    }
    if (row.campusDrive == null && extracted.campusDrive != null) {
      data.campusDrive = extracted.campusDrive;
    }
    const salaryEmpty = row.salaryMinInrYearly == null && row.salaryMaxInrYearly == null;
    if (
      salaryEmpty &&
      (extracted.salaryMinInrYearly != null || extracted.salaryMaxInrYearly != null)
    ) {
      data.salaryPeriod = extracted.salaryPeriod;
      data.salaryMinInrYearly = extracted.salaryMinInrYearly;
      data.salaryMaxInrYearly = extracted.salaryMaxInrYearly;
    }
    if (Object.keys(data).length > 0) {
      const res = await client.job.updateMany({ where: { id: row.id }, data });
      updated += res.count;
    }
  }

  return {
    scanned: rows.length,
    updated,
    last: rows.at(-1)!.id,
    hasMore: rows.length === take,
  };
}

/**
 * Resumable maintenance wrapper with a per-run row cap and optional deadline.
 * Returns `nextCursor` (`null` once caught up) so maintenance runs resume cleanly.
 */
export async function runIndiaFieldsBackfill(options: {
  after?: string | null;
  maxRows?: number;
  batchSize?: number;
  deadline?: number;
  client?: PrismaClient;
} = {}): Promise<{ scanned: number; updated: number; done: boolean; nextCursor: string | null }> {
  const client = options.client ?? db();
  const maxRows = Math.max(1, Math.min(2000, options.maxRows ?? 400));
  const batchSize = Math.max(1, Math.min(200, options.batchSize ?? 200));

  let after: string | null =
    typeof options.after === 'string' && /^[0-9a-f-]{36}$/i.test(options.after)
      ? options.after
      : null;

  let totalScanned = 0;
  let totalUpdated = 0;
  let hasMore = true;

  while (totalScanned < maxRows) {
    if (options.deadline !== undefined && Date.now() >= options.deadline) break;
    const take = Math.min(batchSize, maxRows - totalScanned);
    const page = await backfillIndiaFieldsBatch({ after, limit: take, client });
    totalScanned += page.scanned;
    totalUpdated += page.updated;
    after = page.last;
    hasMore = page.hasMore;
    if (!page.hasMore || page.scanned === 0) break;
  }

  return {
    scanned: totalScanned,
    updated: totalUpdated,
    done: !hasMore,
    nextCursor: hasMore ? after : null,
  };
}
