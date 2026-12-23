const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => '\\' + c);
// A match run checks every skill alias against the same few hundred job texts, so the
// normalized text and the compiled pattern are each built once and reused.
function remember<V>(cache: Map<string, V>, max: number, key: string, make: () => V): V {
  let value = cache.get(key);
  if (value === undefined) {
    value = make();
    if (cache.size >= max) cache.delete(cache.keys().next().value as string);
    cache.set(key, value);
  }
  return value;
}
const normalizedTexts = new Map<string, string>();
const termPatterns = new Map<string, RegExp | null>();
export function mentioned(text: string, term: string) {
  const pattern = remember(termPatterns, 4000, term, () => {
    const needle = normalize(term);
    return needle
      ? new RegExp('(?:^|[^\\p{L}\\p{N}+#])' + escape(needle) + '(?![\\p{L}\\p{N}+#])', 'u')
      : null;
  });
  if (!pattern) return false;
  return pattern.test(remember(normalizedTexts, 1000, text, () => normalize(text)));
}
const SKILL_SYNONYM_GROUPS: string[][] = [
  ['node.js', 'node', 'nodejs'],
  ['react', 'react.js', 'reactjs'],
  ['next.js', 'next', 'nextjs'],
  ['vue', 'vue.js', 'vuejs'],
  ['angular', 'angularjs'],
  ['express', 'express.js', 'expressjs'],
  ['nestjs', 'nest.js'],
  ['postgresql', 'postgres', 'psql'],
  ['mongodb', 'mongo'],
  ['golang', 'go'],
  ['kubernetes', 'k8s'],
  ['docker', 'containers', 'containerization'],
  ['javascript', 'js'],
  ['typescript', 'ts'],
  ['c++', 'cpp'],
  ['c#', 'csharp', 'c-sharp'],
  ['.net', 'dotnet', 'asp.net'],
  ['spring', 'spring boot', 'springboot'],
  ['fastapi', 'fast api'],
  ['llm', 'llms', 'large language model', 'large language models'],
  ['rag', 'retrieval augmented generation', 'retrieval-augmented generation'],
  ['pytorch', 'torch'],
  ['tensorflow', 'tf'],
  ['scikit-learn', 'sklearn'],
  ['hugging face', 'huggingface', 'transformers'],
  ['langchain', 'lang chain'],
  ['graphql', 'graph ql'],
  ['rest', 'rest api', 'restful', 'restful apis'],
  ['microservices', 'micro-services'],
  ['kafka', 'apache kafka'],
  ['tailwind css', 'tailwind', 'tailwindcss'],
  ['machine learning', 'ml'],
  ['deep learning', 'dl'],
  ['artificial intelligence', 'ai', 'genai', 'generative ai', 'applied ai'],
  ['nlp', 'natural language processing'],
  ['computer vision', 'cv'],
  ['react native', 'react-native'],
  ['ruby on rails', 'rails', 'ror'],
  ['aws', 'amazon web services'],
  ['gcp', 'google cloud', 'google cloud platform'],
  ['azure', 'microsoft azure'],
  ['ci/cd', 'cicd', 'ci cd'],
];
const SKILL_ALIAS_MAP = new Map<string, string[]>();
for (const group of SKILL_SYNONYM_GROUPS) {
  for (const item of group) {
    SKILL_ALIAS_MAP.set(item, group);
  }
}
export function skillAliases(skill: string): string[] {
  const key = normalize(skill);
  const group = SKILL_ALIAS_MAP.get(key);
  return group ? [...new Set([skill, ...group])] : [skill];
}
export function canonicalSkillKey(skill: string): string {
  const key = normalize(skill);
  const group = SKILL_ALIAS_MAP.get(key);
  return group ? group[0]! : key;
}
export function skillMentioned(text: string, skill: string): boolean {
  return skillAliases(skill).some((alias) => mentioned(text, alias));
}

const LOCATION_SYNONYM_GROUPS: string[][] = [
  ['bengaluru', 'bangalore', 'blr'],
  ['mumbai', 'bombay'],
  ['gurugram', 'gurgaon'],
  ['new delhi', 'delhi', 'delhi ncr', 'ncr'],
  ['chennai', 'madras'],
  ['kolkata', 'calcutta'],
  ['united states', 'usa', 'us', 'u.s.', 'united states of america'],
  ['united kingdom', 'uk', 'britain', 'great britain'],
];
const LOCATION_ALIAS_MAP = new Map<string, string[]>();
for (const group of LOCATION_SYNONYM_GROUPS) {
  for (const item of group) {
    LOCATION_ALIAS_MAP.set(item, group);
  }
}
export function locationAliases(term: string): string[] {
  const key = normalize(term);
  const group = LOCATION_ALIAS_MAP.get(key);
  return group ? [...new Set([term.trim(), ...group])] : [term.trim()];
}
export function locationMatches(place: string, target: string): boolean {
  return locationAliases(target).some((alias) => mentioned(place, alias));
}

export const isRemotePlace = (place: string) =>
  /\b(remote|work from anywhere|wfa|distributed)\b/i.test(place) &&
  !/\b(non[- ]|not )remote\b/i.test(place);

const MULTI_REGION_OR_GLOBAL =
  /\b(worldwide|global|anywhere|international|work from anywhere|india|apac|emea|latam|europe|uk|united kingdom|canada|australia|singapore|germany)\b/i;

const REGION_RESTRICTIONS: {
  key: string;
  explicitPattern: RegExp;
  placeOnlyPattern: RegExp;
  aliases: string[];
}[] = [
  {
    key: 'US',
    explicitPattern:
      /(?<!\bnot\s)(?<!\bnon[- ])\b(?:(?:us|u\.s\.|usa|united states)\s+(?:only|residents?\s+only|based\s+only|citizens?\s+only)|remote\s*[-–/|,():]*\s*(?:us|u\.s\.|usa|united states)\s+only|must\s+(?:reside|be\s+located|be\s+based)\s+in\s+(?:the\s+)?(?:us|u\.s\.|usa|united states))\b/i,
    placeOnlyPattern:
      /^\s*(?:remote\s*[-–/|,():]*\s*(?:us|u\.s\.|usa|united states)|(?:us|u\.s\.|usa|united states)\s*[-–/|,():]*\s*remote)\s*$/i,
    aliases: ['us', 'u.s.', 'usa', 'united states', 'united states of america'],
  },
  {
    key: 'EU',
    explicitPattern:
      /\b(?:remote\s*[-–/|,():]*\s*(?:eu|europe|emea)\s+only|(?:eu|europe|emea)\s+only|must\s+(?:reside|be\s+located|be\s+based)\s+in\s+(?:the\s+)?(?:eu|europe|emea))\b/i,
    placeOnlyPattern:
      /^\s*(?:remote\s*[-–/|,():]*\s*(?:eu|europe|emea)|(?:eu|europe|emea)\s*[-–/|,():]*\s*remote)\s*$/i,
    aliases: [
      'eu',
      'europe',
      'emea',
      'germany',
      'france',
      'netherlands',
      'spain',
      'poland',
      'ireland',
    ],
  },
  {
    key: 'UK',
    explicitPattern:
      /\b(?:remote\s*[-–/|,():]*\s*(?:uk|united kingdom)\s+only|(?:uk|united kingdom)\s+only|must\s+(?:reside|be\s+located|be\s+based)\s+in\s+(?:the\s+)?(?:uk|united kingdom))\b/i,
    placeOnlyPattern:
      /^\s*(?:remote\s*[-–/|,():]*\s*(?:uk|united kingdom)|(?:uk|united kingdom)\s*[-–/|,():]*\s*remote)\s*$/i,
    aliases: ['uk', 'united kingdom', 'england', 'london', 'britain'],
  },
  {
    key: 'CA',
    explicitPattern:
      /\b(?:remote\s*[-–/|,():]*\s*canada\s+only|canada\s+only|must\s+(?:reside|be\s+located|be\s+based)\s+in\s+canada)\b/i,
    placeOnlyPattern: /^\s*(?:remote\s*[-–/|,():]*\s*canada|canada\s*[-–/|,():]*\s*remote)\s*$/i,
    aliases: ['ca', 'canada', 'toronto', 'vancouver', 'montreal'],
  },
  {
    key: 'IN',
    explicitPattern:
      /\b(?:remote\s*[-–/|,():]*\s*india\s+only|india\s+only|must\s+(?:reside|be\s+located|be\s+based)\s+in\s+india)\b/i,
    placeOnlyPattern: /^\s*(?:remote\s*[-–/|,():]*\s*india|india\s*[-–/|,():]*\s*remote)\s*$/i,
    aliases: [
      'in',
      'india',
      'delhi ncr',
      'ncr',
      'bengaluru',
      'bangalore',
      'pune',
      'hyderabad',
      'mumbai',
      'delhi',
      'noida',
      'gurgaon',
      'gurugram',
      'chennai',
    ],
  },
];
export function detectRegionRestriction(place: string, description = '') {
  const cleanPlace = place.trim();
  const sample = cleanPlace + '\n' + description.slice(0, 2000);
  for (const entry of REGION_RESTRICTIONS) {
    if (entry.explicitPattern.test(sample)) {
      if (
        entry.key === 'US' &&
        MULTI_REGION_OR_GLOBAL.test(cleanPlace) &&
        !/\b(?:us|u\.s\.|usa|united states)\s+only\b/i.test(cleanPlace)
      ) {
        continue;
      }
      return entry;
    }
    if (cleanPlace && entry.placeOnlyPattern.test(cleanPlace)) {
      return entry;
    }
  }
  return null;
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
  '1',
  '2',
  '3',
  'sde1',
  'sde2',
  'sde3',
]);
const ROLE_TOKEN_SYNONYMS: Record<string, string[]> = {
  sde: ['software'],
  swe: ['software'],
  mts: ['software'],
  fullstack: ['full', 'stack'],
  frontend: ['front', 'end'],
  backend: ['back', 'end'],
  ml: ['machine', 'learning'],
  genai: ['ai'],
  llm: ['ai'],
  k8s: ['kubernetes'],
  sre: ['devops'],
  sdet: ['qa'],
};
export function expandRoleTokens(s: string) {
  const raw = normalize(s)
    .replace(/\bfull[- ]?stack\b/g, 'full stack')
    .replace(/\bfront[- ]?end\b/g, 'front end')
    .replace(/\bback[- ]?end\b/g, 'back end')
    .replace(/\bai\s*\/\s*ml\b/g, 'ai machine learning')
    .replace(/\bsde\s*[-–]?\s*(?:i{1,3}|1|2|3)\b/g, 'software')
    .replace(/\bswe\s*[-–]?\s*(?:i{1,3}|1|2|3)\b/g, 'software')
    .split(/[^\p{L}\p{N}+#]+/u)
    .flatMap((w) => ROLE_TOKEN_SYNONYMS[w] ?? [w])
    .filter((w) => w.length >= 2 && !ROLE_STOP_WORDS.has(w));
  return [...new Set(raw)];
}
export function roleAligned(jobTitle: string, candidateTitle: string) {
  if (mentioned(jobTitle, candidateTitle) || mentioned(candidateTitle, jobTitle)) return true;
  const wanted = expandRoleTokens(candidateTitle);
  if (!wanted.length) return false;
  const actual = new Set(expandRoleTokens(jobTitle));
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
  /\b(sde|swe|mts|full[- ]?stack|fullstack|software|developer|engineer|frontend|front[- ]?end|backend|back[- ]?end|web|react|node\.?js|nodejs|node|next\.?js|nextjs|typescript|javascript|python|java|golang|go|rust|ruby|php|devops|sre|platform|cloud|aws|azure|gcp|kubernetes|k8s|docker|fastapi|spring|kafka|graphql|postgres|postgresql|llm|rag|pytorch|langchain|ai|ml|machine learning|applied ai|genai|data scientist|data engineer|mobile|ios|android|flutter|qa|sdet|automation|security|cyber)\b/i;

const TECH_TITLE_MARKER =
  /\b(sde|swe|mts|member of technical staff|full[- ]?stack|fullstack|software|developer|engineer|engineering|frontend|front[- ]?end|backend|back[- ]?end|web\s+dev|devops|sre|site reliability|platform|cloud|data\s+engineer|data\s+scientist|machine learning|applied\s+ai|ai\s+engineer|ml\s+engineer|ai\/ml|mobile|ios|android|react|node|next\.?js|fastapi|spring|kafka|graphql|llm|rag|pytorch|langchain|python|java|golang|typescript|kubernetes|k8s|programmer|coder|sdet|qa\s+engineer|tech\s+lead|product\s+engineer|solutions\s+architect|security\s+engineer)\b/i;

export function isTechTitle(title: string): boolean {
  return TECH_TITLE_MARKER.test(title);
}

const OFF_DOMAIN_TITLE =
  /\b(market manager|support specialist|hr|operations coordinator|content writer|sales|account executive|sdr|bdr|business development|marketing|social media|communications|public relations|pr manager|human resources|recruiter|talent acquisition|people operations|finance|accountant|accounting|bookkeeper|m&a|mergers|legal|counsel|attorney|paralegal|nurse|medical|clinical|physician|therapist|pharmacist|sap|erp|workday|salesforce admin|technician|technicien|maintenance|mechanic|janitor|custodian|driver|warehouse|logistics|supply chain|customer support|customer service|call center|retail|cashier|hospitality|chef|mitarbeiter|werkstudent|praktikant|sachbearbeiter|teamleiter|vertrieb|einkauf|buchhaltung|geschäftsführ|pflege|arzt|elektroniker|mechatroniker)\b/i;

const NON_TECH_OVERRIDE_TITLE =
  /\b(sap|sales\s+engineer|field\s+service|maintenance|mechanic|technician|technicien|werkstudent|praktikant|mitarbeiter|customer\s+support\s+engineer)\b/i;

const NON_ENGLISH_TITLE =
  /(?:\((?:m\/w\/d|w\/m\/d|m\/f\/d|d\/f\/m|h\/f|f\/h)\)|\b(?:m\/w\/d|w\/m\/d|h\/f|f\/h|entwickler|berater|mitarbeiter|werkstudent|praktikant|technicien|développeur|ingénieur|recherche|gesucht)\b)/i;

const NON_ENGLISH_TEXT =
  /(?:^|[^\p{L}])(?:und|für|mit|bei|oder|wir suchen|stellenanzeige|unser team|deine aufgaben|dein profil|nous recherchons|temps plein|poste basé|votre profil|vos missions|buscamos|con experiencia)(?![\p{L}])/giu;

const NON_ASCII_QUERY = /[^\x20-\x7E]/;

const COMPOUNDS: {
  pattern: RegExp;
  variants: string[];
  titleAliases: string[];
  skills: string[];
}[] = [
  {
    pattern: /\bfull[- ]?stack|fullstack|mern|mean\b/i,
    variants: ['full stack', 'full-stack', 'fullstack'],
    titleAliases: [
      'software engineer',
      'software developer',
      'web developer',
      'product engineer',
      'sde',
      'swe',
    ],
    skills: [
      'typescript',
      'javascript',
      'react',
      'node.js',
      'next.js',
      'python',
      'postgresql',
      'graphql',
    ],
  },
  {
    pattern: /\bfront[- ]?end|frontend\b/i,
    variants: ['frontend', 'front-end', 'front end'],
    titleAliases: ['ui engineer', 'web developer', 'react developer'],
    skills: ['react', 'next.js', 'typescript', 'javascript', 'vue', 'angular', 'tailwind css'],
  },
  {
    pattern: /\bback[- ]?end|backend\b/i,
    variants: ['backend', 'back-end', 'back end'],
    titleAliases: ['api engineer', 'platform engineer', 'systems engineer', 'software engineer'],
    skills: [
      'node.js',
      'python',
      'fastapi',
      'java',
      'spring',
      'golang',
      'postgresql',
      'kafka',
      'graphql',
      'redis',
      'docker',
    ],
  },
  {
    pattern: /\b(software|sde|swe|mts|member of technical staff)\b/i,
    variants: [
      'software engineer',
      'software developer',
      'software engineering',
      'software development engineer',
      'sde',
      'swe',
    ],
    titleAliases: ['full stack', 'full-stack', 'backend', 'frontend', 'product engineer'],
    skills: ['typescript', 'javascript', 'python', 'java', 'spring', 'golang', 'postgresql', 'git'],
  },
  {
    pattern: /\b(?:ai|ml|machine learning|applied ai|ai\/ml|llm|rag|pytorch|langchain|genai)\b/i,
    variants: [
      'machine learning',
      'ai engineer',
      'ml engineer',
      'applied ai',
      'ai/ml',
      'llm',
      'rag',
      'generative ai',
    ],
    titleAliases: ['data scientist', 'applied scientist', 'mlops', 'research engineer'],
    skills: [
      'python',
      'pytorch',
      'tensorflow',
      'langchain',
      'llm',
      'rag',
      'fastapi',
      'machine learning',
    ],
  },
  {
    pattern: /\bdata\s+engineer|analytics\s+engineer|etl\b/i,
    variants: ['data engineer', 'analytics engineer'],
    titleAliases: ['big data engineer', 'etl developer', 'data platform engineer'],
    skills: ['python', 'sql', 'postgresql', 'kafka', 'aws', 'docker'],
  },
  {
    pattern: /\bdevops|sre|platform|k8s|kubernetes\b/i,
    variants: ['devops', 'sre', 'site reliability', 'platform engineer'],
    titleAliases: ['infrastructure engineer', 'cloud engineer'],
    skills: ['kubernetes', 'docker', 'terraform', 'aws', 'gcp', 'azure', 'kafka'],
  },
  {
    pattern: /\bqa|sdet|test automation\b/i,
    variants: ['qa engineer', 'sdet', 'quality assurance', 'test automation'],
    titleAliases: ['automation engineer', 'software engineer in test'],
    skills: ['typescript', 'javascript', 'python', 'ci/cd'],
  },
];

const REGION_BOOST =
  /\b(remote|worldwide|global|anywhere|india|delhi ncr|ncr|bengaluru|bangalore|pune|hyderabad|mumbai|delhi|noida|gurgaon|gurugram|chennai)\b/i;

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

export function isOffDomainTitle(
  jobTitle: string,
  roleQuery: string,
  plan = parseRoleQuery(roleQuery),
): boolean {
  if (!plan.isTech) return false;
  // Tech/engineering roles inside finance, logistics, sales-tech, etc. are still tech roles!
  if (isTechTitle(jobTitle) && !NON_TECH_OVERRIDE_TITLE.test(jobTitle)) {
    return false;
  }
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

  const offDomain = isOffDomainTitle(job.title, roleQuery, plan);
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
  for (const hint of [...new Set([...plan.specificTokens, ...plan.skillHints])]) {
    if (skillsLower.some((s) => skillMentioned(s, hint)) || skillMentioned(combined, hint)) {
      skillMatches++;
    }
  }
  score += Math.min(30, skillMatches * 5);

  const restricted = job.location ? detectRegionRestriction(job.location, job.description) : null;
  if (job.location && REGION_BOOST.test(job.location) && (!restricted || restricted.key === 'IN'))
    score += 10;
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
