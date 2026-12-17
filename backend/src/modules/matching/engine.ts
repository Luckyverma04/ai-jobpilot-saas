import type { Job } from '@prisma/client';
import { experienceInfo, fitsRole, indiaBased } from '../jobs/priority.js';
import { MatchEngineMode, MatchRecommendation, type ScoreBreakdownDto } from '@jobpilot/shared';
import type { Candidate } from './candidate.js';
import {
  canonicalSkillKey,
  detectRegionRestriction,
  isOffDomainTitle,
  isRemotePlace,
  isTechTitle,
  locationMatches,
  mentioned,
  parseRoleQuery,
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
> &
  Partial<Pick<Job, 'experienceLevel' | 'employmentType' | 'postedAt'>>;

const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

function evidenceFor(lines: string[], skill: string) {
  return lines.some(
    (line) =>
      skillMentioned(line, skill) &&
      !/\b(?:no|not|without|lack|never|unfamiliar)\b/i.test(line) &&
      !/\b(?:currently|still|just)\s+learning\b/i.test(line),
  );
}
export function recommendation(score: number) {
  if (score >= 80) return MatchRecommendation.STRONG_MATCH;
  if (score >= 65) return MatchRecommendation.GOOD_MATCH;
  if (score >= 45) return MatchRecommendation.PARTIAL_MATCH;
  return MatchRecommendation.LOW_MATCH;
}

const JUNK_TAGS = new Set([
  'remote',
  'hybrid',
  'onsite',
  'on-site',
  'on site',
  'full-time',
  'full time',
  'fulltime',
  'part-time',
  'part time',
  'contract',
  'contractor',
  'internship',
  'intern',
  'freelance',
  'permanent',
  'engineering',
  'software',
  'software engineering',
  'software development',
  'web development',
  'tech',
  'technology',
  'information technology',
  'computer science',
  'programming',
  'coding',
  'developer',
  'engineer',
  'senior',
  'junior',
  'mid',
  'mid-level',
  'entry',
  'entry-level',
  'lead',
  'staff',
  'principal',
  'saas',
  'b2b',
  'b2c',
  'startup',
  'fintech',
  'edtech',
  'healthtech',
  'ecommerce',
  'e-commerce',
  'worldwide',
  'anywhere',
  'global',
  'international',
  'usa',
  'us',
  'uk',
  'eu',
  'europe',
  'india',
  'apac',
  'emea',
  'other',
  'non tech',
  'non-tech',
  'operations',
  'marketing',
  'sales',
  'design',
  'product',
  'management',
  'benefits',
  'equity',
  'relocation',
  'visa',
  'all',
  'dev',
]);

const NOISY_REQUIREMENT_WORDS =
  /\b(years?|yrs?|experience|proficien\w*|knowledge|ability|must|using|with|in|of|required|skills?|strong|excellent|good|great|degree|bachelor|master|phd|mindset|ownership|passion|fast[- ]?paced|team|bonus|preferred|nice to have|plus|optional|equivalent|fluent|english)\b/i;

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
  'REST API',
  'Microservices',
  'C++',
  'C#',
  '.NET',
  'Golang',
  'Rust',
  'Ruby on Rails',
  'React Native',
  'Flutter',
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
  'Scikit-learn',
  'Hugging Face',
  'LangChain',
  'Machine Learning',
  'Deep Learning',
  'NLP',
  'Computer Vision',
  'Tailwind CSS',
  'CI/CD',
  'Figma',
  'Excel',
  'Tableau',
  'Power BI',
  'Salesforce',
  'Data Analysis',
  'Project Management',
  'Communication',
];

function isCleanSkillTag(raw: string): boolean {
  const cleaned = normalize(raw);
  if (!cleaned || cleaned.length < 2 || cleaned.length > 48) return false;
  if (JUNK_TAGS.has(cleaned)) return false;
  if (/^\d+$/.test(cleaned)) return false;
  if (cleaned.split(/\s+/).length > 4) return false;
  if (NOISY_REQUIREMENT_WORDS.test(cleaned)) return false;
  return true;
}

export function targets(job: Posting) {
  const labels = new Map<string, string>();
  function add(s: string) {
    const trimmed = s.trim();
    if (!trimmed) return;
    const key = canonicalSkillKey(trimmed);
    if (!labels.has(key)) labels.set(key, trimmed);
  }

  for (const rawSkill of job.skills) {
    if (isCleanSkillTag(rawSkill)) add(rawSkill);
  }

  const lines = job.requirements
    .flatMap((s) => s.split(/\n|;/))
    .map((s) => s.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (/\b(?:not required|no experience|optional|nice to have|bonus|preferred)\b/i.test(line))
      continue;
    if (line.length <= 70 && line.split(/\s+/).length <= 5 && !NOISY_REQUIREMENT_WORDS.test(line)) {
      for (const token of line.split(/[,|]/)) {
        if (isCleanSkillTag(token)) add(token);
      }
    }
  }

  const reqText = [
    ...lines,
    ...job.description
      .slice(0, 40000)
      .split(/\n|[.;]\s+/)
      .filter((s) =>
        /\b(required?|skills?|experience|proficien\w*|knowledge|expertise|familiarity|stack|technologies)\b/i.test(
          s,
        ),
      ),
  ];
  const text = reqText
    .filter(
      (s) => !/\b(not required|no experience|optional|nice to have|bonus|preferred)\b/i.test(s),
    )
    .join('\n');
  for (const term of terms) {
    if (mentioned(text, term) && !labels.has(canonicalSkillKey(term))) add(term);
  }
  return [...labels.values()];
}

type Alignment = boolean | null;

function experience(
  candidate: Candidate,
  info: ReturnType<typeof experienceInfo>,
): { aligned: Alignment; score: number | null } {
  if (!info) return { aligned: null, score: null };
  const years = candidate.years,
    levels = candidate.preference.experienceLevels;
  const target = info.min < 3 ? 'ENTRY' : info.min < 5 ? 'MID' : 'SENIOR';
  const preferred =
    !levels.length ||
    levels.some((l) => l === target || (info.min >= 5 && (l === 'LEAD' || l === 'EXECUTIVE')));
  if (years != null) {
    if (years < info.min) return { aligned: false, score: years + 1 >= info.min ? 50 : 0 };
    if (info.max != null && years > info.max + 1) return { aligned: false, score: 45 };
    if (!preferred) return { aligned: false, score: 35 };
    return { aligned: true, score: 100 };
  }
  return levels.length
    ? { aligned: preferred, score: preferred ? 100 : 10 }
    : { aligned: null, score: null };
}

function location(
  candidate: Candidate,
  job: Posting,
): { aligned: Alignment; score: number | null } {
  const { locations, preferredCountries, remotePreference: mode } = candidate.preference;
  const place = job.location;
  if (!place || (!locations.length && !preferredCountries.length && mode === 'ANY'))
    return { aligned: null, score: null };

  const restricted = detectRegionRestriction(place, job.description);
  const candidatePlaces = [
    ...locations,
    ...preferredCountries,
    ...(candidate.profileLocation ? [candidate.profileLocation] : []),
  ];
  if (restricted) {
    if (candidatePlaces.length) {
      const allowed = candidatePlaces.some(
        (cp) =>
          (restricted.key === 'IN' && indiaBased(cp)) ||
          restricted.aliases.some(
            (alias) => locationMatches(cp, alias) || locationMatches(alias, cp),
          ),
      );
      if (!allowed) return { aligned: false, score: 0 };
    } else if (mode === 'REMOTE') {
      return { aligned: null, score: null };
    }
  }

  const globalRemote =
    mode !== 'ONSITE' &&
    isRemotePlace(place) &&
    !restricted &&
    (/\b(worldwide|global|anywhere|international|work from anywhere|distributed)\b/i.test(place) ||
      /^\s*remote\s*$/i.test(place));

  const locHit =
    !locations.length ||
    globalRemote ||
    locations.some(
      (s) =>
        locationMatches(place, s) ||
        (s.toLowerCase() === 'india' && indiaBased(place)) ||
        (indiaBased(s) && isRemotePlace(place) && /\bindia\b/i.test(place)),
    );
  const countryHit =
    !preferredCountries.length ||
    globalRemote ||
    preferredCountries.some(
      (s) => locationMatches(place, s) || (s.toLowerCase() === 'india' && indiaBased(place)),
    );

  if (locations.length && preferredCountries.length) {
    if (!locHit && !countryHit) return { aligned: false, score: 0 };
    if (!locHit && countryHit) {
      // Same preferred country (or remote within country), different city — partial match, not rejection
      if (mode === 'REMOTE' && isRemotePlace(place)) return { aligned: true, score: 90 };
      return { aligned: null, score: 70 };
    }
  } else if (!locHit || !countryHit) {
    return { aligned: false, score: 0 };
  }

  if (mode === 'ANY') return { aligned: true, score: 100 };
  if (/\bhybrid\b/i.test(place))
    return { aligned: mode === 'HYBRID', score: mode === 'HYBRID' ? 100 : 40 };
  if (/\bon[ -]?site\b/i.test(place))
    return { aligned: mode === 'ONSITE', score: mode === 'ONSITE' ? 100 : 30 };
  if (isRemotePlace(place))
    return { aligned: mode === 'REMOTE', score: mode === 'REMOTE' ? 100 : 50 };
  return { aligned: null, score: null };
}

function salary(candidate: Candidate, job: Posting): { aligned: Alignment; score: number | null } {
  const { salaryMin: min, salaryMax: max, salaryCurrency } = candidate.preference;
  if (
    (min == null && max == null) ||
    !salaryCurrency ||
    !job.salaryCurrency ||
    salaryCurrency !== job.salaryCurrency
  )
    return { aligned: null, score: null };
  if (/Pay interval:\s*(?:\d+\s*)?(?:hour|month|week|day)/i.test(job.description))
    return { aligned: null, score: null };
  if (min != null && job.salaryMax != null && job.salaryMax < min)
    return { aligned: false, score: 20 };
  if (max != null && job.salaryMin != null && job.salaryMin > max)
    return { aligned: false, score: 40 };
  if (
    (min != null && job.salaryMax == null && (job.salaryMin == null || job.salaryMin < min)) ||
    (max != null && job.salaryMin == null && (job.salaryMax == null || job.salaryMax > max))
  )
    return { aligned: null, score: null };
  return { aligned: true, score: 100 };
}

export function recency(job: Posting): {
  ratio: number | null;
  score: number | null;
  label: string | null;
} {
  if (!job.postedAt) return { ratio: null, score: null, label: null };
  const ageDays = Math.max(0, (Date.now() - new Date(job.postedAt).getTime()) / 86400000);
  if (ageDays <= 7) return { ratio: 1, score: 100, label: 'Posted within the last 7 days' };
  if (ageDays <= 21) return { ratio: 0.8, score: 80, label: 'Posted within the last 3 weeks' };
  if (ageDays <= 45) return { ratio: 0.55, score: 55, label: 'Posted within the last 45 days' };
  return { ratio: 0.25, score: 25, label: null };
}

function roleFit(
  candidate: Candidate,
  job: Posting,
): {
  aligned: Alignment;
  ratio: number | null;
  score: number | null;
  matchedTitle: string | null;
} {
  if (!candidate.titles.length)
    return { aligned: null, ratio: null, score: null, matchedTitle: null };
  const offDomain =
    candidate.titles.length > 0 && candidate.titles.every((t) => isOffDomainTitle(job.title, t));
  if (offDomain) return { aligned: false, ratio: 0, score: 0, matchedTitle: null };

  let bestRatio = 0;
  let bestTitle: string | null = null;
  for (const targetTitle of candidate.titles) {
    if (fitsRole(job.title, targetTitle) || roleAligned(job.title, targetTitle)) {
      return { aligned: true, ratio: 1, score: 100, matchedTitle: targetTitle };
    }
    const plan = parseRoleQuery(targetTitle);
    const titleLower = job.title.toLowerCase();
    const tokenHit = plan.specificTokens.some((tok) => titleLower.includes(tok));
    const aliasHit = plan.titleTerms.some((term) => titleLower.includes(term.toLowerCase()));
    if (tokenHit || aliasHit) {
      if (0.7 > bestRatio) {
        bestRatio = 0.7;
        bestTitle = targetTitle;
      }
    } else if (plan.isTech && isTechTitle(job.title) && 0.4 > bestRatio) {
      bestRatio = 0.4;
      bestTitle = targetTitle;
    }
  }
  if (bestRatio >= 0.65)
    return {
      aligned: true,
      ratio: bestRatio,
      score: Math.round(bestRatio * 100),
      matchedTitle: bestTitle,
    };
  if (bestRatio > 0)
    return {
      aligned: false,
      ratio: bestRatio,
      score: Math.round(bestRatio * 100),
      matchedTitle: bestTitle,
    };
  return { aligned: false, ratio: 0, score: 0, matchedTitle: null };
}

export function evaluate(candidate: Candidate, job: Posting) {
  const named = new Set(candidate.skills.map(normalize));
  const lines = candidate.evidence.flatMap((s) => s.split(/\n|[.;]\s+/));
  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  for (const skill of targets(job)) {
    const found =
      candidate.skills.some((c) => skillMentioned(c, skill)) ||
      named.has(normalize(skill)) ||
      evidenceFor(lines, skill);
    (found ? matchedSkills : missingSkills).push(skill);
  }
  const total = matchedSkills.length + missingSkills.length;
  const skillMatchPct = total ? Math.round((100 * matchedSkills.length) / total) : 0;
  const offDomain =
    candidate.titles.length > 0 && candidate.titles.every((t) => isOffDomainTitle(job.title, t));
  const roleRes = roleFit(candidate, job);
  const requirement = experienceInfo(job);
  const expRes = experience(candidate, requirement);
  const months = candidate.years == null ? null : Math.round(candidate.years * 12);
  const duration =
    months == null
      ? null
      : [
          months >= 12 ? Math.floor(months / 12) + ' yr' : '',
          months % 12 || !months ? (months % 12) + ' mo' : '',
        ]
          .filter(Boolean)
          .join(' ');
  const background =
    duration ?? (candidate.workHistory?.length ? 'Dates unavailable' : 'No duration recorded');
  const locRes = location(candidate, job);
  const payRes = salary(candidate, job);
  const recRes = recency(job);

  const empPref = candidate.preference.employmentTypes;
  const empAligned: Alignment =
    !empPref.length || !job.employmentType
      ? null
      : empPref.some((e) => String(e) === String(job.employmentType));

  const dimensions: {
    label: string;
    aligned: Alignment;
    ratio: number | null;
    points: number;
  }[] = [
    { label: 'Role', aligned: roleRes.aligned, ratio: roleRes.ratio, points: 28 },
    {
      label: 'Experience',
      aligned: expRes.aligned,
      ratio: expRes.score != null ? expRes.score / 100 : null,
      points: expRes.score == null ? 10 : 28,
    },
    {
      label: 'Location',
      aligned: locRes.aligned,
      ratio: locRes.score != null ? locRes.score / 100 : null,
      points: 16,
    },
    {
      label: 'Salary',
      aligned: payRes.aligned,
      ratio: payRes.score != null ? payRes.score / 100 : null,
      points: 5,
    },
    {
      label: 'Recency',
      aligned: recRes.ratio != null ? recRes.ratio >= 0.5 : null,
      ratio: recRes.ratio,
      points: 10,
    },
  ];

  // If no explicit skill targets were found on the job, avoid over-penalizing missing job metadata.
  const skillWeight = total > 0 ? 56 : 20;
  let earned = (skillWeight * skillMatchPct) / 100;
  let weight = skillWeight;
  for (const dim of dimensions) {
    if (dim.ratio !== null || (!total && dim.label !== 'Recency')) {
      weight += dim.points;
      earned += dim.points * (dim.ratio ?? 0);
    }
  }
  if (empAligned !== null) {
    weight += 5;
    if (empAligned) earned += 5;
  }

  const rawScore = weight > 0 ? Math.round((100 * earned) / weight) : 0;
  const score = Math.max(
    0,
    Math.min(
      expRes.score != null && expRes.score <= 10 ? 55 : 100,
      offDomain
        ? Math.min(25, rawScore)
        : Math.min(
            rawScore,
            locRes.score === 0 ? 60 : 100,
            roleRes.score != null && roleRes.score <= 40 ? 64 : 100,
          ),
    ),
  );

  const whyMatched: string[] = [];
  if (total > 0 && matchedSkills.length > 0) {
    whyMatched.push(
      `Matched ${matchedSkills.length} of ${total} skills (${skillMatchPct}%): ${matchedSkills.slice(0, 5).join(', ')}${matchedSkills.length > 5 ? ` +${matchedSkills.length - 5} more` : ''}`,
    );
  }
  if (roleRes.aligned && roleRes.matchedTitle) {
    whyMatched.push(`Title aligns with target role "${roleRes.matchedTitle}"`);
  } else if (roleRes.ratio != null && roleRes.ratio >= 0.4 && roleRes.matchedTitle) {
    whyMatched.push(`Related engineering role to "${roleRes.matchedTitle}"`);
  }
  if (locRes.aligned) {
    whyMatched.push(`Location & work mode aligned (${job.location || 'Remote'})`);
  }
  if (expRes.aligned) {
    whyMatched.push('Experience level matches your background');
  }
  if (payRes.aligned) {
    whyMatched.push('Compensation fits your target range');
  }
  if (recRes.label) {
    whyMatched.push(recRes.label);
  }
  if (empAligned) {
    whyMatched.push(`Employment type matches (${job.employmentType})`);
  }
  if (offDomain) {
    whyMatched.push('Off-domain role compared to target profile');
  }

  const scoreBreakdown: ScoreBreakdownDto = {
    skills: skillMatchPct,
    role: roleRes.score,
    experience: expRes.score,
    location: locRes.score,
    salary: payRes.score,
    recency: recRes.score,
  };

  const explanation = [
    total
      ? matchedSkills.length + ' of ' + total + ' listed skills or requirements evidenced.'
      : 'No explicit skill comparison available.',
    'Work history: ' + background + '.',
    ...(requirement ? [] : ['Experience requirement not listed.']),
    ...dimensions
      .filter((d) => d.label !== 'Experience' || d.aligned !== null)
      .filter((d) => d.label !== 'Recency' || d.aligned !== null)
      .map(
        (d) =>
          d.label +
          ': ' +
          (d.aligned === null ? 'unknown' : d.aligned ? 'aligned' : 'not aligned') +
          (d.ratio == null ? '' : ' (' + Math.round(100 * d.ratio) + '%)') +
          '.',
      ),
    ...(offDomain ? ['Off-domain role compared to target profile.'] : []),
  ].join(' ');

  return {
    score,
    skillMatchPct,
    matchedSkills,
    missingSkills,
    experienceMatch: expRes.aligned === true,
    locationMatch: locRes.aligned === true,
    salaryMatch: payRes.aligned === true,
    explanation,
    whyMatched,
    scoreBreakdown,
    recommendation: recommendation(score),
    engineMode: MatchEngineMode.DETERMINISTIC_FALLBACK,
  };
}
export type Evaluation = ReturnType<typeof evaluate>;
