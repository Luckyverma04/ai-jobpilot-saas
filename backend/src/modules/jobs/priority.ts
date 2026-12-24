import {
  expandRoleTokens,
  isTechTitle,
  isOffDomainTitle,
  roleAligned,
  parseRoleQuery,
} from './relevance.js';
import {
  SEARCH_VERSION,
  dedupeKey,
  eligibilityTags,
  profileTags,
  riskFacts,
  salaryFacts,
} from './quality.js';
import { extractIndiaFields } from './indiaFields.js';

type Listing = {
  title: string;
  location?: string | null;
  experienceLevel?: string | null;
  requirements?: string[];
  description?: string;
};
/** Everything indexedFields() may read; all optional so older call sites keep working. */
export type IndexInput = Listing & {
  companyName?: string | null;
  applyUrl?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  employmentType?: string | null;
  skills?: string[];
};
const india =
  /\b(india|bengaluru|bangalore|blr|pune|mumbai|hyderabad|delhi|noida|gurgaon|gurugram|chennai|kolkata|ahmedabad|kochi|jaipur|indore|chandigarh|coimbatore|trivandrum|thiruvananthapuram|ncr)\b/i;
const spam =
  /\b(earn (?:cash|money|daily)|easy money|no investment|registration fee|whatsapp (?:now|only)|work from home typing|click here to apply|test job|dummy job)\b|https?:\/\/|^(?:n\/a|untitled|unknown|[\W\d_]+)$/i;
const techPlan = parseRoleQuery('Software Engineer');
const unrelated =
  /\b(market manager|support specialist|customer support|account executive|recruit(?:er|ing)|hr|sales|operations coordinator|content writer|human resources|marketing manager|talent acquisition)\b/i;
export function hiddenTitle(title: string) {
  return (
    spam.test(title.trim()) ||
    (unrelated.test(title) &&
      !/\b(developer|software engineer|sde|swe|full[- ]?stack|backend|frontend|data engineer|ai engineer|ml engineer|devops|programmer|architect)\b/i.test(
        title,
      )) ||
    isOffDomainTitle(title, 'Software Engineer', techPlan)
  );
}
export function indiaBased(place: string | null | undefined) {
  return india.test(place ?? '');
}
const families = [
  /\bfull[- ]?stack\b/i,
  /\bback[- ]?end\b/i,
  /\bfront[- ]?end\b/i,
  /\b(?:ai|ml|machine learning|artificial intelligence|genai|llm)\b/i,
  /\b(?:software|sde|swe|mts)\b/i,
];
export function fitsRole(title: string, role: string) {
  const family = families.find((r) => r.test(role));
  return family ? family.test(title) : roleAligned(title, role);
}
export function ranking(roles: string[]) {
  const tech = !roles.length || roles.some((role) => parseRoleQuery(role).isTech);
  return (job: Listing) => {
    if (tech ? hiddenTitle(job.title) : spam.test(job.title.trim())) return -1;
    const fit = roles.some((t) => fitsRole(job.title, t));
    return (fit ? 8 : isTechTitle(job.title) ? 4 : 0) + (indiaBased(job.location) ? 2 : 0);
  };
}
const levels: Record<string, number> = { ENTRY: 0, MID: 3, SENIOR: 5, LEAD: 6, EXECUTIVE: 8 };
export function experienceInfo(job: Listing) {
  const text = [job.title, ...(job.requirements ?? []), job.description ?? ''].join('\n');
  const pattern =
    /\b(\d{1,3}(?:\.\d+)?)\s*(?:(?:[-–—]|to)\s*(\d{1,3}(?:\.\d+)?))?\s*(\+)?\s*(years?|yrs?|months?|mos?)\b/gi;
  let best: { min: number; max: number | undefined; literal: string } | undefined;
  for (const match of text.matchAll(pattern)) {
    const start = match.index!,
      before = text.slice(Math.max(0, start - 30), start),
      after = text.slice(start + match[0].length, start + match[0].length + 80);
    if (
      /(?:optional|preferred|nice to have|bonus)\s*:?\s*$/i.test(before) ||
      /^[^.\n]{0,40}\b(?:optional|preferred|nice to have|old|ago|in business)\b/i.test(after)
    )
      continue;
    if (
      start >= job.title.length &&
      !match[2] &&
      !match[3] &&
      !/(?:experience|minimum|required|at least|exp)\s*(?:of|:|-)?\s*$/i.test(before) &&
      !/^\s*(?:of\s+)?(?:[\w-]+\s+){0,4}(?:experience|exp|developing|building|working|programming)\b/i.test(
        after,
      ) &&
      !/^\s+(?:in|with)\s+/i.test(after)
    )
      continue;
    const divisor = /^m/i.test(match[4]!) ? 12 : 1;
    const min = Number(match[1]) / divisor,
      max = match[2] ? Number(match[2]) / divisor : undefined;
    if (min > 40 || (max != null && (max < min || max > 45))) continue;
    if (!best || min > best.min) {
      const literal =
        divisor === 1 && match[2]
          ? match[1] + '–' + match[2] + (match[3] ?? '') + ' yrs'
          : match[0];
      best = { min, max, literal };
    }
    if (start < job.title.length) break;
  }
  const t = job.title;
  const min =
    best?.min ??
    (/\b(fresher|intern|graduate|entry[- ]level|trainee)\b/i.test(t) ||
    /\bno experience (?:required|needed)\b/i.test(text)
      ? 0
      : /\b(junior|jr|sde[- ]?i|sde[- ]?1)\b/i.test(t)
        ? 1
        : /\b(senior|sr|staff|principal|lead|sde[- ]?iii)\b/i.test(t)
          ? 5
          : /\b(mid|sde[- ]?ii)\b/i.test(t)
            ? 3
            : levels[job.experienceLevel ?? '']);
  if (min == null) return null;
  const band = min < 1 ? 'FRESHER' : min < 3 ? 'JUNIOR' : min < 5 ? 'MID' : 'SENIOR';
  const name = {
    FRESHER: 'Fresher',
    JUNIOR: 'Junior',
    MID: 'Mid',
    SENIOR: 'Senior',
  }[band];
  const label = best ? name + ' · ' + best.literal : name;
  return { min, max: best?.max, band, label };
}

export function familyTag(role: string) {
  const index = families.findIndex((pattern) => pattern.test(role));
  return index < 0 ? null : 'family:' + index;
}
export function searchFacts(job: Listing) {
  const tags = expandRoleTokens(job.title);
  families.forEach((pattern, index) => {
    if (pattern.test(job.title)) tags.push('family:' + index);
  });
  return {
    rank: spam.test(job.title.trim())
      ? -2
      : hiddenTitle(job.title)
        ? -1
        : isTechTitle(job.title)
          ? 4
          : 0,
    india: indiaBased(job.location),
    band: experienceInfo(job)?.band ?? null,
    tags,
  };
}
export function indexedFields(job: IndexInput) {
  const { rank, india, band, tags } = searchFacts(job);
  const eligibility = eligibilityTags({ ...job, band, india });
  const salary = salaryFacts(job);
  const { noticePeriodDays, fresherFriendly, campusDrive, ...indiaCtc } = extractIndiaFields({
    ...job,
    salaryPeriod: salary.salaryPeriod,
    salaryMinInrYearly: salary.salaryMinInrYearly,
    salaryMaxInrYearly: salary.salaryMaxInrYearly,
  });
  const risk = riskFacts({
    title: job.title,
    description: job.description,
    requirements: job.requirements,
    companyName: job.companyName,
    applyUrl: job.applyUrl,
    fresherOrIntern: eligibility.includes('fresher') || eligibility.includes('internship'),
    maxInrYearly: indiaCtc.salaryMaxInrYearly ?? indiaCtc.salaryMinInrYearly,
    indiaOrInr: india || (job.salaryCurrency ?? '').toUpperCase() === 'INR',
  });
  const personal = profileTags({
    skills: job.skills,
    band,
    location: job.location,
    companyName: job.companyName,
    familyTags: tags,
  });
  return {
    searchRank: rank,
    searchIndia: india,
    searchBand: band,
    searchTags: [...new Set([...tags, ...eligibility, ...personal])],
    ...risk,
    ...indiaCtc,
    noticePeriodDays,
    fresherFriendly,
    campusDrive,
    dedupeKey: dedupeKey(job),
    searchVersion: SEARCH_VERSION,
  };
}
