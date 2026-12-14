const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const escape = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, (c) => '\\' + c);
export function mentioned(text: string, term: string) {
  const needle = normalize(term);
  if (!needle) return false;
  return new RegExp('(?:^|[^\\p{L}\\p{N}+#])' + escape(needle) + '(?![\\p{L}\\p{N}+#])', 'u').test(
    normalize(text),
  );
}
const ROLE_STOP_WORDS = new Set([
  'engineer',
  'developer',
  'programmer',
  'specialist',
  'analyst',
  'consultant',
  'lead',
  'senior',
  'sr',
  'junior',
  'jr',
  'staff',
  'principal',
  'associate',
  'intern',
  'manager',
  'director',
  'architect',
  'head',
  'of',
  'and',
  'or',
  'the',
  'a',
  'an',
  'in',
  'for',
  'to',
  'at',
  'with',
  'i',
  'ii',
  'iii',
  'iv',
]);
export function roleAligned(jobTitle: string, candidateTitle: string) {
  if (mentioned(jobTitle, candidateTitle) || mentioned(candidateTitle, jobTitle)) return true;
  const tokens = (s: string) =>
    normalize(s)
      .split(/[^\p{L}\p{N}+#]+/u)
      .filter((w) => w.length >= 2 && !ROLE_STOP_WORDS.has(w));
  const wanted = tokens(candidateTitle);
  if (!wanted.length) return false;
  const actual = new Set(tokens(jobTitle));
  const hits = wanted.filter((w) => actual.has(w)).length;
  return hits >= Math.min(2, wanted.length) && hits * 2 >= wanted.length;
}

const GENERIC_MODIFIERS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'of',
  'in',
  'on',
  'for',
  'to',
  'at',
  'with',
  'by',
  'full',
  'stack',
  'time',
  'part',
  'remote',
  'hybrid',
  'onsite',
  'senior',
  'sr',
  'junior',
  'jr',
  'mid',
  'staff',
  'principal',
  'lead',
  'manager',
  'director',
  'head',
  'associate',
  'intern',
  'trainee',
  'entry',
  'level',
  'developer',
  'engineer',
  'programmer',
  'specialist',
  'analyst',
  'consultant',
  'architect',
  'i',
  'ii',
  'iii',
  'iv',
]);

const TECH_QUERY_MARKER =
  /\b(full[- ]?stack|fullstack|software|developer|engineer|frontend|front[- ]?end|backend|back[- ]?end|web|react|node\.?js|node|next\.?js|typescript|javascript|python|java|golang|rust|ruby|php|devops|sre|platform|cloud|aws|azure|gcp|kubernetes|docker|ai|ml|machine learning|llm|genai|data scientist|data engineer|mobile|ios|android|flutter|qa|sdet|automation|security|cyber)\b/i;

const TECH_TITLE_MARKER =
  /\b(full[- ]?stack|fullstack|software|developer|engineer|engineering|frontend|front[- ]?end|backend|back[- ]?end|web\s+dev|devops|sre|site reliability|platform|cloud|data\s+engineer|data\s+scientist|machine learning|ai\s+engineer|ml\s+engineer|mobile|ios|android|react|node|python|java|golang|typescript|programmer|coder|sdet|qa\s+engineer|tech\s+lead)\b/i;

export function isTechTitle(title: string): boolean {
  return TECH_TITLE_MARKER.test(title);
}

const OFF_DOMAIN_TITLE =
  /\b(sales|account executive|sdr|bdr|business development|marketing|social media|communications|public relations|pr manager|human resources|recruiter|talent acquisition|people operations|finance|accountant|accounting|bookkeeper|m&a|mergers|legal|counsel|attorney|paralegal|nurse|medical|clinical|physician|therapist|pharmacist|sap|erp|workday|salesforce admin|technician|technicien|maintenance|mechanic|janitor|custodian|driver|warehouse|logistics|supply chain|customer support|customer service|call center|retail|cashier|hospitality|chef|mitarbeiter|werkstudent|praktikant|sachbearbeiter|teamleiter|vertrieb|einkauf|buchhaltung|geschäftsführ|pflege|arzt|elektroniker|mechatroniker)\b/i;

const NON_ENGLISH_TITLE =
  /(?:\((?:m\/w\/d|w\/m\/d|m\/f\/d|d\/f\/m|h\/f|f\/h)\)|\b(?:m\/w\/d|w\/m\/d|h\/f|f\/h|entwickler|berater|mitarbeiter|werkstudent|praktikant|technicien|développeur|ingénieur|recherche|gesucht)\b)/i;

const NON_ENGLISH_TEXT =
  /(?:^|[^\p{L}])(?:und|für|mit|bei|oder|wir suchen|stellenanzeige|unser team|deine aufgaben|dein profil|nous recherchons|temps plein|poste basé|votre profil|vos missions|buscamos|con experiencia)(?![\p{L}])/giu;

const NON_ASCII_QUERY = /[^\x20-\x7E]/;

const COMPOUNDS: { pattern: RegExp; variants: string[]; titleAliases: string[]; skills: string[] }[] = [
  {
    pattern: /\bfull[- ]?stack|fullstack\b/i,
    variants: ['full stack', 'full-stack', 'fullstack'],
    titleAliases: ['software engineer', 'software developer', 'web developer', 'product engineer'],
    skills: ['typescript', 'javascript', 'react', 'node.js', 'next.js', 'python', 'sql', 'postgresql'],
  },
  {
    pattern: /\bfront[- ]?end|frontend\b/i,
    variants: ['frontend', 'front-end', 'front end'],
    titleAliases: ['ui engineer', 'web developer', 'react developer'],
    skills: ['react', 'typescript', 'javascript', 'vue', 'angular', 'css', 'html'],
  },
  {
    pattern: /\bback[- ]?end|backend\b/i,
    variants: ['backend', 'back-end', 'back end'],
    titleAliases: ['api engineer', 'platform engineer', 'systems engineer'],
    skills: ['node.js', 'python', 'java', 'golang', 'postgresql', 'sql', 'redis', 'docker'],
  },
  {
    pattern: /\bsoftware\b/i,
    variants: ['software engineer', 'software developer', 'software engineering'],
    titleAliases: ['full stack', 'full-stack', 'backend', 'frontend'],
    skills: ['typescript', 'javascript', 'python', 'java', 'golang', 'sql', 'git'],
  },
  {
    pattern: /\b(?:ai|ml|machine learning|llm|genai)\b/i,
    variants: ['machine learning', 'ai engineer', 'ml engineer', 'llm', 'generative ai'],
    titleAliases: ['data scientist', 'applied scientist', 'mlops'],
    skills: ['python', 'pytorch', 'tensorflow', 'llm', 'machine learning'],
  },
  {
    pattern: /\bdevops|sre|platform\b/i,
    variants: ['devops', 'sre', 'site reliability', 'platform engineer'],
    titleAliases: ['infrastructure engineer', 'cloud engineer'],
    skills: ['kubernetes', 'docker', 'terraform', 'aws', 'gcp', 'azure'],
  },
];

const REGION_BOOST =
  /\b(remote|worldwide|global|anywhere|india|bengaluru|bangalore|pune|hyderabad|mumbai|delhi|noida|gurgaon|gurugram|chennai)\b/i;

export interface RoleQueryPlan {
  raw: string;
  isTech: boolean;
  isEnglish: boolean;
  compounds: string[];
  specificTokens: string[];
  titleTerms: string[];
  skillHints: string[];
}

export function parseRoleQuery(role: string): RoleQueryPlan {
  const raw = role.trim();
  const isTech = TECH_QUERY_MARKER.test(raw);
  const isEnglish = !NON_ASCII_QUERY.test(raw) && !NON_ENGLISH_TITLE.test(raw);
  const compounds: string[] = [];
  const titleAliases: string[] = [];
  const skillHints: string[] = [];

  for (const entry of COMPOUNDS) {
    if (entry.pattern.test(raw)) {
      compounds.push(...entry.variants);
      titleAliases.push(...entry.titleAliases);
      skillHints.push(...entry.skills);
    }
  }

  const rawTokens = raw
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.-]+/u)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => t.length >= 2 && !GENERIC_MODIFIERS.has(t));

  const specificTokens = [...new Set(rawTokens)];
  const titleTerms = [
    ...new Set([raw, ...compounds, ...specificTokens, ...(compounds.length ? titleAliases : [])]),
  ].filter((t) => t.trim().length >= 2);

  return {
    raw,
    isTech,
    isEnglish,
    compounds: [...new Set(compounds)],
    specificTokens,
    titleTerms,
    skillHints: [...new Set(skillHints)],
  };
}

export function isOffDomainTitle(jobTitle: string, roleQuery: string): boolean {
  const plan = parseRoleQuery(roleQuery);
  if (!plan.isTech) return false;
  // Allow explicitly requested terms through if the user specifically asked for them.
  const titleMatchesQuery =
    plan.compounds.some((c) => jobTitle.toLowerCase().includes(c)) ||
    plan.specificTokens.some((t) => jobTitle.toLowerCase().includes(t));
  if (titleMatchesQuery && !OFF_DOMAIN_TITLE.test(jobTitle)) return false;
  const offMatch = jobTitle.match(OFF_DOMAIN_TITLE);
  if (!offMatch) return false;
  const matchedWord = offMatch[0].trim().toLowerCase();
  return !roleQuery.toLowerCase().includes(matchedWord);
}

export function isNonEnglishPosting(title: string, description: string): boolean {
  if (NON_ENGLISH_TITLE.test(title)) return true;
  const hits = (title + ' ' + description.slice(0, 1000)).match(NON_ENGLISH_TEXT);
  return (hits?.length ?? 0) >= 2;
}

export interface JobCandidateFields {
  title: string;
  description: string;
  location: string | null;
  skills: string[];
  requirements?: string[];
}

export interface RoleScoreResult {
  score: number;
  relevant: boolean;
  offDomain: boolean;
  nonEnglish: boolean;
}

export function evaluateRoleRelevance(job: JobCandidateFields, roleQuery: string): RoleScoreResult {
  const plan = parseRoleQuery(roleQuery);
  const titleLower = job.title.toLowerCase();
  const descLower = job.description.toLowerCase();
  const skillsLower = job.skills.map((s) => s.toLowerCase());
  const combined = titleLower + ' ' + skillsLower.join(' ') + ' ' + descLower.slice(0, 4000);

  const offDomain = isOffDomainTitle(job.title, roleQuery);
  const nonEnglish = plan.isEnglish && isNonEnglishPosting(job.title, job.description);

  let score = 0;
  const exactTitle =
    titleLower.includes(plan.raw.toLowerCase()) ||
    plan.compounds.some((c) => titleLower.includes(c));
  const alignedTitle = roleAligned(job.title, plan.raw);
  const specificTitleHits = plan.specificTokens.filter((t) => titleLower.includes(t)).length;
  const aliasTitleHit = plan.titleTerms.some((t) => titleLower.includes(t.toLowerCase()));
  const techTitle = plan.isTech && TECH_TITLE_MARKER.test(job.title);

  if (exactTitle) score += 100;
  else if (alignedTitle) score += 75;
  else if (specificTitleHits > 0) score += 50 + specificTitleHits * 10;
  else if (aliasTitleHit) score += 45;
  else if (techTitle) score += 20;

  let skillMatches = 0;
  for (const hint of [...plan.specificTokens, ...plan.skillHints]) {
    if (skillsLower.some((s) => s.includes(hint)) || combined.includes(hint)) {
      skillMatches++;
    }
  }
  score += Math.min(30, skillMatches * 5);

  if (job.location && REGION_BOOST.test(job.location)) score += 10;
  if (offDomain) score -= 200;
  if (nonEnglish) score -= 80;

  let relevant = false;
  if (!offDomain && !nonEnglish) {
    if (plan.isTech) {
      relevant =
        exactTitle ||
        alignedTitle ||
        specificTitleHits > 0 ||
        aliasTitleHit ||
        (techTitle && skillMatches >= 2);
    } else {
      relevant =
        exactTitle ||
        alignedTitle ||
        specificTitleHits > 0 ||
        plan.specificTokens.some((t) => combined.includes(t));
    }
  }

  return { score, relevant, offDomain, nonEnglish };
}

export function roleSearchWhere<T>(
  role: string,
  byTitle: (term: string) => T,
  byKeyword: (term: string) => T,
): T[] {
  const plan = parseRoleQuery(role);
  return [
    ...plan.titleTerms.map((t) => byTitle(t)),
    ...plan.compounds.map((c) => byKeyword(c)),
    ...plan.specificTokens.map((t) => byKeyword(t)),
    ...(plan.isTech ? [byTitle('engineer'), byTitle('developer'), byTitle('software')] : []),
  ];
}
