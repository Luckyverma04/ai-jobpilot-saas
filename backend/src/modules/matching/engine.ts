import type { Job } from '@prisma/client';
import { MatchEngineMode, MatchRecommendation } from '@jobpilot/shared';
import type { Candidate } from './candidate.js';
import {
  detectRegionRestriction,
  isOffDomainTitle,
  isRemotePlace,
  mentioned,
  roleAligned,
  skillMentioned,
} from '../jobs/relevance.js';
export { mentioned, roleAligned };

export type Posting = Pick<
  Job,
  | 'skills'
  | 'requirements'
  | 'title'
  | 'description'
  | 'salaryCurrency'
  | 'salaryMin'
  | 'salaryMax'
  | 'location'
>;
const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
function evidenceFor(lines: string[], skill: string) {
  return lines.some(
    (line) =>
      skillMentioned(line, skill) &&
      !/\b(?:no|not|without|lack|never|unfamiliar|learning)\b/i.test(line),
  );
}
export function recommendation(score: number) {
  if (score >= 80) return MatchRecommendation.STRONG_MATCH;
  if (score >= 65) return MatchRecommendation.GOOD_MATCH;
  if (score >= 45) return MatchRecommendation.PARTIAL_MATCH;
  return MatchRecommendation.LOW_MATCH;
}
// Only terms actually found in a posting become comparison targets.
const terms = [
  'JavaScript',
  'TypeScript',
  'Python',
  'Java',
  'React',
  'React.js',
  'Next.js',
  'Node.js',
  'Angular',
  'Vue',
  'FastAPI',
  'Express',
  'NestJS',
  'Django',
  'Flask',
  'Spring',
  'Spring Boot',
  'SQL',
  'PostgreSQL',
  'MySQL',
  'MongoDB',
  'Redis',
  'Kafka',
  'GraphQL',
  'C++',
  'C#',
  '.NET',
  'Golang',
  'Rust',
  'AWS',
  'Azure',
  'GCP',
  'Docker',
  'Kubernetes',
  'Terraform',
  'Git',
  'LLM',
  'RAG',
  'PyTorch',
  'TensorFlow',
  'LangChain',
  'Tailwind CSS',
  'CI/CD',
  'Figma',
  'Excel',
  'Tableau',
  'Power BI',
  'Salesforce',
  'Machine Learning',
  'Data Analysis',
  'Project Management',
  'Communication',
];
export function targets(job: Posting) {
  const labels = new Map<string, string>();
  function add(s: string) {
    if (s.trim() && !labels.has(normalize(s))) labels.set(normalize(s), s.trim());
  }
  job.skills.forEach(add);
  const lines = job.requirements
    .flatMap((s) => s.split(/\n|;/))
    .map((s) => s.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (/\b(?:not required|no experience|optional|nice to have)\b/i.test(line)) continue;
    if (
      line.length <= 70 &&
      line.split(/\s+/).length <= 5 &&
      !/\b(years?|yrs?|experience|proficien\w*|knowledge|ability|must|using|with|in|of|required|skills?)\b/i.test(
        line,
      )
    ) {
      line.split(/[,|]/).forEach(add);
    }
  }
  const requirements = lines.length
    ? lines
    : job.description
        .slice(0, 40000)
        .split(/\n|[.;]\s+/)
        .filter((s) =>
          /\b(required?|skills?|experience|proficien\w*|knowledge|expertise|familiarity)\b/i.test(
            s,
          ),
        );
  const text = requirements
    .filter((s) => !/\b(not required|no experience|optional|nice to have)\b/i.test(s))
    .join('\n');
  for (const term of terms)
    if (mentioned(text, term) && ![...labels.values()].some((s) => mentioned(s, term))) add(term);
  return [...labels.values()];
}
type Alignment = boolean | null;
function experience(candidate: Candidate, job: Posting): Alignment {
  if (candidate.years == null) return null;
  const text = job.requirements.length ? job.requirements.join('\n') : job.description;
  const values = [
    ...text.matchAll(
      /\b(\d{1,2})(?:\s*[-–]\s*\d{1,2})?\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:(?:overall|total|professional|work|industry|relevant|engineering|software|development)\s+){0,3}experience\b/gi,
    ),
  ]
    .filter(
      (m) =>
        !/(?:preferred|optional|in |with |using )/i.test(
          text.slice(m.index + m[0].length, m.index + m[0].length + 18),
        ),
    )
    .map((m) => Number(m[1]));
  return values.length ? candidate.years >= Math.max(...values) : null;
}
function location(candidate: Candidate, job: Posting): Alignment {
  const { locations, preferredCountries, remotePreference: mode } = candidate.preference;
  const place = job.location;
  if (!place || (!locations.length && !preferredCountries.length && mode === 'ANY')) return null;
  const restricted = detectRegionRestriction(place, job.description);
  const candidatePlaces = [
    ...locations,
    ...preferredCountries,
    ...(candidate.profileLocation ? [candidate.profileLocation] : []),
  ];
  if (restricted) {
    if (candidatePlaces.length) {
      const allowed = candidatePlaces.some((cp) =>
        restricted.aliases.some((alias) => mentioned(cp, alias) || mentioned(alias, cp)),
      );
      if (!allowed) return false;
    } else if (mode === 'REMOTE') {
      return null;
    }
  }
  const globalRemote =
    mode !== 'ONSITE' &&
    isRemotePlace(place) &&
    !restricted &&
    (/\b(worldwide|global|anywhere|international|work from anywhere)\b/i.test(place) ||
      /^\s*remote\s*$/i.test(place));
  const area = [locations, preferredCountries].every(
    (list) => !list.length || globalRemote || list.some((s) => mentioned(place, s)),
  );
  if (!area) return false;
  if (mode === 'ANY') return true;
  if (/\bhybrid\b/i.test(place)) return mode === 'HYBRID';
  if (/\bon[ -]?site\b/i.test(place)) return mode === 'ONSITE';
  if (isRemotePlace(place)) return mode === 'REMOTE';
  return null;
}
function salary(candidate: Candidate, job: Posting): Alignment {
  const { salaryMin: min, salaryMax: max, salaryCurrency } = candidate.preference;
  if (
    (min == null && max == null) ||
    !salaryCurrency ||
    !job.salaryCurrency ||
    salaryCurrency !== job.salaryCurrency
  )
    return null;
  if (/Pay interval:\s*(?:\d+\s*)?(?:hour|month|week|day)/i.test(job.description)) return null;
  if (min != null && job.salaryMax != null && job.salaryMax < min) return false;
  if (max != null && job.salaryMin != null && job.salaryMin > max) return false;
  if (
    (min != null && job.salaryMax == null && (job.salaryMin == null || job.salaryMin < min)) ||
    (max != null && job.salaryMin == null && (job.salaryMax == null || job.salaryMax > max))
  )
    return null;
  return true;
}
export function evaluate(candidate: Candidate, job: Posting) {
  const named = new Set(candidate.skills.map(normalize));
  const lines = candidate.evidence.flatMap((s) => s.split(/\n|[.;]\s+/));
  const matchedSkills: string[] = [],
    missingSkills: string[] = [];
  for (const skill of targets(job)) {
    const found =
      candidate.skills.some((c) => skillMentioned(c, skill)) ||
      named.has(normalize(skill)) ||
      evidenceFor(lines, skill);
    (found ? matchedSkills : missingSkills).push(skill);
  }
  const total = matchedSkills.length + missingSkills.length;
  const skillMatchPct = total ? Math.round((100 * matchedSkills.length) / total) : 0;
  const offDomain = candidate.titles.some((t) => isOffDomainTitle(job.title, t));
  const role = offDomain
    ? false
    : candidate.titles.length
      ? candidate.titles.some((t) => roleAligned(job.title, t))
      : null;
  const exp = experience(candidate, job),
    loc = location(candidate, job),
    pay = salary(candidate, job);
  const dimensions: [string, Alignment, number][] = [
    ['Role', role, 20],
    ['Experience', exp, 10],
    ['Location', loc, 10],
    ['Salary', pay, 5],
  ];
  let earned = (55 * skillMatchPct) / 100,
    weight = 55;
  for (const [, value, points] of dimensions) {
    if (value !== null || !total) weight += points;
    if (value) earned += points;
  }
  const rawScore = Math.round((100 * earned) / weight);
  const score = offDomain ? Math.min(25, rawScore) : rawScore;
  const explanation = [
    total
      ? matchedSkills.length + ' of ' + total + ' listed skills or requirements evidenced.'
      : 'No explicit skill comparison available.',
    ...dimensions.map(
      ([label, v]) => label + ': ' + (v === null ? 'unknown' : v ? 'aligned' : 'not aligned') + '.',
    ),
    ...(offDomain ? ['Off-domain role compared to target profile.'] : []),
  ].join(' ');
  return {
    score,
    skillMatchPct,
    matchedSkills,
    missingSkills,
    experienceMatch: exp === true,
    locationMatch: loc === true,
    salaryMatch: pay === true,
    explanation,
    recommendation: recommendation(score),
    engineMode: MatchEngineMode.DETERMINISTIC_FALLBACK,
  };
}
export type Evaluation = ReturnType<typeof evaluate>;
