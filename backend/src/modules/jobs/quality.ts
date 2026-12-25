import { createHash } from 'node:crypto';
import { env } from '../../config/env.js';

/** Bump to make `npm run jobs:index` (and the lazy backfill) re-index every row indexed earlier. */
export const SEARCH_VERSION = 3;

const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------------------------
const cityAliases: [RegExp, string][] = [
  [/\b(?:bengaluru|bangalore|blr)\b/, 'bengaluru'],
  [/\b(?:gurgaon|gurugram)\b/, 'gurugram'],
  [/\b(?:bombay|mumbai)\b/, 'mumbai'],
  [/\b(?:new delhi|delhi)\b/, 'delhi'],
  [/\b(?:madras|chennai)\b/, 'chennai'],
  [/\b(?:calcutta|kolkata)\b/, 'kolkata'],
  [/\b(?:trivandrum|thiruvananthapuram)\b/, 'thiruvananthapuram'],
];
export function isRemoteLocation(location: string | null | undefined) {
  const l = location ?? '';
  return /\bremote\b/i.test(l) && !/hybrid|on-?site|not remote|non-remote/i.test(l);
}
export function locationKey(location: string | null | undefined) {
  if (isRemoteLocation(location)) return 'remote';
  const l = norm(location ?? '');
  for (const [pattern, city] of cityAliases) if (pattern.test(l)) return city;
  return l
    .split(/[,;/|(]/)[0]!
    .replace(/[^\p{L}\p{N} ]+/gu, '')
    .trim();
}
export function titleKey(title: string) {
  return norm(title)
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/[^\p{L}\p{N}+# ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/** Cross-source identity of a posting: company + title + city/remote. Never includes a URL. */
export function dedupeKey(job: { companyName?: string | null; title: string; location?: string | null }) {
  const company = norm(job.companyName ?? '');
  if (!company) return null;
  return createHash('sha256')
    .update(JSON.stringify([company, titleKey(job.title), locationKey(job.location)]))
    .digest('hex');
}
export const DEDUPE_WINDOW_MS = 45 * DAY;
const trusted = new Set([
  'GREENHOUSE',
  'LEVER',
  'ASHBY',
  'SMARTRECRUITERS',
  'WORKABLE',
  'RECRUITEE',
  'CAREER_PAGE',
]);
export const sourceTrust = (platform: string) => (trusted.has(platform) ? 0 : 1);
export type DedupeMember = {
  id: string;
  sourcePlatform: string;
  postedAt: Date | null;
  createdAt: Date;
  isExpired: boolean;
};
const when = (m: DedupeMember) => (m.postedAt ?? m.createdAt).getTime();
/**
 * Groups rows sharing one dedupeKey into windows of at most 45 days and picks a canonical per window:
 * live over expired, then the most trusted source, then the oldest posting. Returns id -> canonical id
 * (null for the canonical itself).
 */
export function chooseCanonicals(members: DedupeMember[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const sorted = [...members].sort((a, b) => when(a) - when(b) || a.id.localeCompare(b.id));
  let cluster: DedupeMember[] = [];
  const flush = () => {
    if (!cluster.length) return;
    const live = cluster.filter((m) => !m.isExpired);
    const pool = live.length ? live : cluster;
    const best = [...pool].sort(
      (a, b) =>
        sourceTrust(a.sourcePlatform) - sourceTrust(b.sourcePlatform) ||
        when(a) - when(b) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    )[0]!;
    for (const m of cluster) out.set(m.id, m.id === best.id ? null : best.id);
    cluster = [];
  };
  for (const m of sorted) {
    if (cluster.length && when(m) - when(cluster[0]!) > DEDUPE_WINDOW_MS) flush();
    cluster.push(m);
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------
// Salary normalization
// ---------------------------------------------------------------------------------------------
export type SalaryPeriod = 'YEAR' | 'MONTH' | 'HOUR' | 'UNKNOWN';
export type SalaryFacts = {
  salaryPeriod: SalaryPeriod | null;
  salaryMinInrYearly: number | null;
  salaryMaxInrYearly: number | null;
};
/** Rates are read at call time so tests and operators can override them through the environment. */
export function fxToInr(currency: string | null | undefined): number | null {
  switch ((currency ?? 'INR').toUpperCase()) {
    case 'INR':
      return 1;
    case 'USD':
      return env.SALARY_FX_USD;
    case 'EUR':
      return env.SALARY_FX_EUR;
    case 'GBP':
      return env.SALARY_FX_GBP;
    case 'AUD':
      return env.SALARY_FX_AUD;
    case 'CAD':
      return env.SALARY_FX_CAD;
    case 'SGD':
      return env.SALARY_FX_SGD;
    case 'AED':
      return env.SALARY_FX_AED;
    default:
      return null;
  }
}
const HOURS_PER_YEAR = 2080;
const MAX_INT = 2_000_000_000;
const periodFactor = { YEAR: 1, MONTH: 12, HOUR: HOURS_PER_YEAR } as const;
type Period = keyof typeof periodFactor;
const currencySymbols: Record<string, string> = {
  '₹': 'INR',
  rs: 'INR',
  inr: 'INR',
  $: 'USD',
  usd: 'USD',
  '€': 'EUR',
  eur: 'EUR',
  '£': 'GBP',
  gbp: 'GBP',
};
const cur = '(?:₹|(?<![a-z])(?:rs\\.?|inr|usd|eur|gbp)|\\$|€|£)';
const num = '\\d[\\d,]*(?:\\.\\d+)?';
const amount = (raw: string) => Number(raw.replace(/,/g, ''));
function periodAfter(text: string): Period | null {
  const t = text.slice(0, 40);
  if (/^\s*(?:per|\/|a|an|each)\s*(?:hour|hr)\b|^\s*(?:hourly|p\.h\.)/i.test(t)) return 'HOUR';
  if (/^\s*(?:per|\/|a|each)\s*(?:month|mo)\b|^\s*(?:monthly|p\.m\.)/i.test(t)) return 'MONTH';
  if (/^\s*(?:per|\/|a|each)\s*(?:annum|year|yr)\b|^\s*(?:annually|yearly|p\.a\.)/i.test(t))
    return 'YEAR';
  return null;
}
function inferPeriod(currency: string, max: number): Period {
  if (currency === 'INR') return max < 1000 ? 'HOUR' : max < 100_000 ? 'MONTH' : 'YEAR';
  return max < 300 ? 'HOUR' : max < 15_000 ? 'MONTH' : 'YEAR';
}
function finish(
  currency: string,
  min: number | null,
  max: number | null,
  period: Period,
): SalaryFacts | null {
  const fx = fxToInr(currency);
  if (!fx || (min == null && max == null)) return null;
  const factor = periodFactor[period] * fx;
  const yearly = (v: number | null) => (v == null ? null : Math.round(v * factor));
  let lo = yearly(min),
    hi = yearly(max);
  if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
  // Reject implausible results (parsing noise) instead of showing a misleading figure.
  const ok = (v: number | null) => v == null || (v >= 10_000 && v <= MAX_INT);
  if (!ok(lo) || !ok(hi)) return null;
  return { salaryPeriod: period, salaryMinInrYearly: lo, salaryMaxInrYearly: hi };
}
const none: SalaryFacts = { salaryPeriod: null, salaryMinInrYearly: null, salaryMaxInrYearly: null };
const unknown: SalaryFacts = {
  salaryPeriod: 'UNKNOWN',
  salaryMinInrYearly: null,
  salaryMaxInrYearly: null,
};
const cue = /\b(?:salary|ctc|compensation|pay|stipend|package|earn|remuneration|wage|rate|income)\b/i;
function parseText(text: string): SalaryFacts | null {
  // 1. Indian lakh notation: "12-18 LPA", "₹8 lakh", "3.5 lakhs per annum".
  const lakh = new RegExp(
    `(?:${cur})?\\s*(\\d{1,3}(?:\\.\\d{1,2})?)\\s*(?:(?:-|–|—|to)\\s*(?:${cur})?\\s*(\\d{1,3}(?:\\.\\d{1,2})?))?\\s*(lpa|l\\.p\\.a\\.?|lakhs?|lacs?)\\b`,
    'i',
  ).exec(text);
  if (lakh) {
    const a = Number(lakh[1]) * 100_000,
      b = lakh[2] ? Number(lakh[2]) * 100_000 : null;
    const period: Period = periodAfter(text.slice(lakh.index + lakh[0].length)) === 'MONTH' ? 'MONTH' : 'YEAR';
    const facts = finish('INR', b == null ? a : Math.min(a, b), b == null ? a : Math.max(a, b), period);
    if (facts) return facts;
  }
  // 2. Currency-marked amounts with an optional range, "k" suffix and period.
  const money = new RegExp(
    `(${cur})\\s*(${num})\\s*(k)?(?:\\s*(?:-|–|—|to)\\s*(?:${cur})?\\s*(${num})\\s*(k)?)?`,
    'gi',
  );
  for (const m of text.matchAll(money)) {
    const after = text.slice(m.index! + m[0].length);
    if (/^\s*(?:million|billion|mn\b|bn\b|m\b|cr\b|crore)/i.test(after)) continue;
    const before = text.slice(Math.max(0, m.index! - 80), m.index!);
    const period = periodAfter(after);
    if (!period && !cue.test(before) && !cue.test(after.slice(0, 30))) continue;
    const currency = currencySymbols[m[1]!.toLowerCase().replace(/\.$/, '')] ?? 'INR';
    const a = amount(m[2]!) * (m[3] ? 1000 : 1);
    const b = m[4] ? amount(m[4]) * (m[5] || (m[3] && amount(m[4]) < 1000) ? 1000 : 1) : null;
    const hi = Math.max(a, b ?? a);
    const facts = finish(currency, b == null ? a : Math.min(a, b), hi, period ?? inferPeriod(currency, hi));
    if (facts) return facts;
  }
  // 3. "CTC: 600000" without a currency marker.
  const ctc = new RegExp(`\\bctc\\b\\s*(?:of|:|-|is)?\\s*(${num})`, 'i').exec(text);
  if (ctc) {
    const v = amount(ctc[1]!);
    const period = periodAfter(text.slice(ctc.index + ctc[0].length)) ?? 'YEAR';
    const facts = finish('INR', v, v, period);
    if (facts) return facts;
  }
  return null;
}
/** Structured pay fields first, then the free text of the posting. */
export function salaryFacts(job: {
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  description?: string | null;
  title?: string | null;
}): SalaryFacts {
  const text = ((job.title ?? '') + '\n' + (job.description ?? '')).slice(0, 60_000);
  const min = job.salaryMin ?? null,
    max = job.salaryMax ?? null;
  if ((min != null && min > 0) || (max != null && max > 0)) {
    const currency = (job.salaryCurrency ?? 'INR').toUpperCase();
    const interval = /Pay interval:\s*([^\n]+)/i.exec(text)?.[1] ?? '';
    const hint: Period | null = /hour|hr/i.test(interval)
      ? 'HOUR'
      : /month/i.test(interval)
        ? 'MONTH'
        : /year|annum|annual/i.test(interval)
          ? 'YEAR'
          : null;
    const top = Math.max(min ?? 0, max ?? 0);
    return (
      finish(
        currency,
        min && min > 0 ? min : null,
        max && max > 0 ? max : null,
        hint ?? inferPeriod(currency, top),
      ) ?? unknown
    );
  }
  return parseText(text) ?? none;
}
export function lpaLabel(minYearly: number | null, maxYearly: number | null) {
  const fmt = (v: number) => {
    const lakhs = v / 100_000;
    return lakhs >= 100
      ? String(Number((lakhs / 100).toFixed(1))) + ' Cr'
      : String(Number(lakhs.toFixed(lakhs < 10 ? 1 : 0)));
  };
  if (minYearly == null && maxYearly == null) return '';
  const lo = minYearly ?? maxYearly!,
    hi = maxYearly ?? minYearly!;
  const unit = hi / 100_000 >= 100 ? '' : ' LPA';
  return fmt(lo) === fmt(hi) ? '₹' + fmt(hi) + unit : '₹' + fmt(lo) + '–' + fmt(hi) + unit;
}
export function salaryNormalized(row: {
  salaryMinInrYearly?: number | null;
  salaryMaxInrYearly?: number | null;
}) {
  const min = row.salaryMinInrYearly ?? null,
    max = row.salaryMaxInrYearly ?? null;
  if (min == null && max == null) return null;
  return { minInrYearly: min, maxInrYearly: max, approx: true as const, label: lpaLabel(min, max) };
}

// ---------------------------------------------------------------------------------------------
// Risk
// ---------------------------------------------------------------------------------------------
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export const REPORTED_REASON = 'Reported as a scam by several users';
const fee =
  /\b(?:registration|security|joining|training|processing|refundable|application|kit|laptop|id[- ]card|verification|onboarding)\s*(?:fee|fees|deposit|charges?|amount|payment)\b|\b(?:pay|deposit|transfer)\s+(?:a\s+)?(?:small\s+)?(?:fee|amount|₹\s*[\d,]+|rs\.?\s*[\d,]+|inr\s*[\d,]+)\s+(?:to|for|as|before)\b[^.\n]{0,40}\b(?:register|registration|training|deposit|kit|joining|confirm|activate|slot)/i;
const messaging =
  /\b(?:whats\s?app|telegram|wa\.me|t\.me)\b[^.\n]{0,40}(?:\+?\d[\d\s-]{7,}|only|now|number|contact|apply|message|dm|chat)|\b(?:contact|message|apply|send|dm|reach|text|ping)\b[^.\n]{0,40}\b(?:whats\s?app|telegram)\b/i;
const spamPhrases =
  /\b(?:earn (?:cash|money|daily|(?:up to )?(?:₹|rs\.?)\s*[\d,]+\s*(?:\/|per|a)\s*(?:day|week))|easy money|no investment|guaranteed (?:income|salary|job|placement)|100% (?:job )?(?:guarantee|placement)|work from home typing|unlimited earning|get rich|copy[- ]paste job|data entry (?:job )?from home|part[- ]time online (?:job|work)|like and (?:subscribe|share))\b/i;
const freeMail =
  /[\w.+-]+@(?:gmail|googlemail|yahoo|ymail|outlook|hotmail|live|rediffmail|aol|proton|protonmail|icloud)\.[a-z.]{2,}/i;
const shorteners = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'cutt.ly',
  'rb.gy',
  'shorturl.at',
  'tiny.cc',
  'buff.ly',
  'rebrand.ly',
  'bl.ink',
  's.id',
  't.ly',
]);
const placeholderCompany =
  /^(?:confidential|n\/a|na|none|not disclosed|undisclosed|unknown|company|hiring|anonymous|-+)$/i;
export const RISK_REASONS = {
  fee: 'Asks for a fee, deposit or payment',
  messaging: 'Asks you to contact via WhatsApp or Telegram',
  spam: 'Uses spam-style earning promises',
  pay: 'Pay looks unrealistic for a fresher or intern role',
  freeMail: 'Applications go to a free email address',
  shortener: 'Apply link is a shortened URL',
  company: 'Company name is missing or hidden',
} as const;
/** HIGH needs at least two strong signals; weak signals alone never go above MEDIUM. */
export function riskFacts(job: {
  title: string;
  description?: string | null;
  requirements?: string[] | null;
  companyName?: string | null;
  applyUrl?: string | null;
  fresherOrIntern?: boolean;
  maxInrYearly?: number | null;
  indiaOrInr?: boolean;
}): { riskLevel: RiskLevel; riskReasons: string[] } {
  const text = [job.title, job.description ?? '', ...(job.requirements ?? [])]
    .join('\n')
    .slice(0, 60_000);
  const strong: string[] = [],
    weak: string[] = [];
  let host = '';
  try {
    host = new URL(job.applyUrl ?? '').hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    /* ignore malformed apply URLs */
  }
  if (fee.test(text)) strong.push(RISK_REASONS.fee);
  if (messaging.test(text) || ['wa.me', 't.me', 'api.whatsapp.com'].includes(host))
    strong.push(RISK_REASONS.messaging);
  if (spamPhrases.test(text)) strong.push(RISK_REASONS.spam);
  if (job.fresherOrIntern && job.indiaOrInr && (job.maxInrYearly ?? 0) >= 3_000_000)
    strong.push(RISK_REASONS.pay);
  if (freeMail.test(text)) weak.push(RISK_REASONS.freeMail);
  if (shorteners.has(host)) weak.push(RISK_REASONS.shortener);
  const company = (job.companyName ?? '').trim();
  if (!company || placeholderCompany.test(company)) weak.push(RISK_REASONS.company);
  const riskLevel: RiskLevel =
    strong.length >= 2 ? 'HIGH' : strong.length === 1 || weak.length >= 2 ? 'MEDIUM' : 'LOW';
  return { riskLevel, riskReasons: [...strong, ...weak] };
}

// ---------------------------------------------------------------------------------------------
// Eligibility tags
// ---------------------------------------------------------------------------------------------
const usOnly =
  /\b(?:us|usa|u\.s\.a?\.?|united states)[- ]?(?:only|based|residents?|citizens?)\b|\bmust (?:reside|live|be (?:located|based|a resident)) in (?:the )?(?:us|usa|u\.s\.|united states)\b|\bauthori[sz]ed to work in (?:the )?(?:us|usa|united states)\b|\bremote\s*[-–—(,:]\s*(?:us|usa|u\.s\.|united states)\b|\(\s*(?:us|usa|united states)\s*(?:only)?\s*\)/i;
const euOnly =
  /\b(?:eu|europe|european|emea|uk|united kingdom)[- ]?(?:only|based|residents?|citizens?)\b|\bmust (?:reside|live|be (?:located|based|a resident)) in (?:the )?(?:eu|europe|european union|uk|united kingdom|germany|france|netherlands|spain|ireland)\b|\bauthori[sz]ed to work in (?:the )?(?:eu|european union|uk|united kingdom)\b|\bremote\s*[-–—(,:]\s*(?:eu|europe|emea|uk|united kingdom|germany|france|netherlands|spain|ireland|poland|portugal)\b/i;
const noVisa =
  /\b(?:no|not|without|unable to|cannot|can'?t|do(?:es)? not|don'?t|won'?t|will not)\b[^.\n]{0,20}\b(?:sponsor(?:ship)?|visas?)\b/i;
const visaYes =
  /\bvisa sponsorship\b|\b(?:we|company) (?:can |will |do |does )?sponsor (?:work )?visas?\b|\bsponsor(?:s|ship)? (?:is )?(?:available|provided|offered)\b|\brelocation (?:and|&|\+) visa\b/i;
export function eligibilityTags(job: {
  title: string;
  location?: string | null;
  description?: string | null;
  requirements?: string[] | null;
  employmentType?: string | null;
  band?: string | null;
  india?: boolean;
}): string[] {
  const text = [job.title, job.location ?? '', job.description ?? '', ...(job.requirements ?? [])]
    .join('\n')
    .slice(0, 60_000);
  const tags: string[] = [];
  const intern = job.employmentType === 'INTERNSHIP' || /\bintern(?:ship)?s?\b/i.test(job.title);
  if (
    job.band === 'FRESHER' ||
    /\b(?:freshers?|entry[- ]level|new grads?|recent graduates?|campus hire|graduate trainee|0\s*(?:-|–|to)\s*1\s*years?|no experience (?:required|needed))\b/i.test(
      text,
    )
  )
    tags.push('fresher');
  if (intern) tags.push('internship');
  const years = new Set<string>();
  for (const m of text.matchAll(
    /\b(?:batch|class|passing[- ]?out|pass(?:ed)?[- ]?out|graduat(?:ing|es?|ion)(?: year)?)\b[^.\n]{0,40}?\b(20[2-3]\d)(?:\s*(?:,|and|&|\/|-|–)\s*(20[2-3]\d))?/gi,
  ))
    for (const y of [m[1], m[2]]) if (y) years.add(y);
  for (const m of text.matchAll(/\b(20[2-3]\d)\s*(?:batch|graduates?|pass(?:ing|ed)?[- ]?outs?)\b/gi))
    years.add(m[1]!);
  for (const y of [...years].sort().slice(0, 3)) tags.push('batch:' + y);
  const remote = isRemoteLocation(job.location) || /\bfully remote\b|\bwork from home\b/i.test(job.title);
  if (remote && (job.india || /\b(?:india|pan[- ]india)\b/i.test(text.slice(0, 2000))))
    tags.push('remote-india');
  if (remote && !job.india) {
    if (usOnly.test(text)) tags.push('remote-us-only');
    else if (euOnly.test(text)) tags.push('remote-eu-only');
  }
  if (visaYes.test(text) && !noVisa.test(text)) tags.push('visa-sponsorship');
  if (
    /\b(?:bachelor'?s?|master'?s?|b\.?tech|m\.?tech|b\.?e\.?|b\.?sc|degree)\b[^.\n]{0,60}\b(?:required|mandatory|must)\b|\b(?:requires?|required|must (?:have|hold)|minimum)\b[^.\n]{0,30}\b(?:bachelor'?s?|master'?s?|b\.?tech|degree)\b/i.test(
      text,
    ) &&
    !/\bor equivalent (?:experience|practical)\b/i.test(text)
  )
    tags.push('degree-required');
  return tags;
}

// ---------------------------------------------------------------------------------------------
// Personalization tags (stored in searchTags with a namespace prefix)
// ---------------------------------------------------------------------------------------------
export const PROFILE_TAG = /^(?:skill|family|band|city|company):/;
export function profileTags(job: {
  skills?: string[] | null;
  band?: string | null;
  location?: string | null;
  companyName?: string | null;
  familyTags: string[];
}) {
  const tags = new Set<string>(job.familyTags.filter((t) => t.startsWith('family:')));
  for (const skill of (job.skills ?? []).slice(0, 10)) {
    const s = norm(skill);
    if (s && s.length <= 40) tags.add('skill:' + s);
  }
  if (job.band) tags.add('band:' + job.band);
  const city = locationKey(job.location);
  if (city && city.length <= 40) tags.add('city:' + city);
  const company = norm(job.companyName ?? '');
  if (company) tags.add('company:' + company);
  return [...tags];
}
export function tagLabel(tag: string) {
  const [kind, ...rest] = tag.split(':');
  const value = rest.join(':');
  if (kind === 'family') {
    const names = ['Full-stack', 'Backend', 'Frontend', 'AI / ML', 'Software engineering'];
    return names[Number(value)] ?? 'Similar roles';
  }
  if (kind === 'band')
    return (
      ({ FRESHER: 'Fresher', JUNIOR: 'Junior', MID: 'Mid-level', SENIOR: 'Senior' } as Record<
        string,
        string
      >)[value] ?? value
    );
  if (kind === 'city')
    return value === 'remote' ? 'Remote' : value.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  return value;
}

// ---------------------------------------------------------------------------------------------
// Freshness
// ---------------------------------------------------------------------------------------------
export type FreshnessValue = 'NEW' | 'CLOSING_SOON' | 'STALE' | null;
export function freshness(
  job: {
    postedAt?: Date | null;
    lastSeenAt?: Date | null;
    applicationDeadline?: Date | null;
    isExpired?: boolean;
  },
  now = new Date(),
): FreshnessValue {
  if (job.isExpired) return null;
  const t = now.getTime();
  const deadline = job.applicationDeadline?.getTime();
  if (deadline != null && deadline > t && deadline - t <= 7 * DAY) return 'CLOSING_SOON';
  const age = job.postedAt ? t - job.postedAt.getTime() : null;
  if (age != null && age >= 0 && age < 3 * DAY) return 'NEW';
  // A source that listed the job this week says it is still open, however long ago it was posted.
  // Without that signal (email or channel imports), an old posting may be stale.
  const lastSeen = job.lastSeenAt?.getTime();
  if (lastSeen != null ? t - lastSeen > 7 * DAY : age != null && age > 30 * DAY) return 'STALE';
  return null;
}
