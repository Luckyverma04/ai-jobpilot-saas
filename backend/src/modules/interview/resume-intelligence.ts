import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  ParsedResumeContentSchema,
  ResumeIntelligenceDtoSchema,
  type ParsedResumeContent,
  type ProjectExtractionDto,
  type ResumeIntelligenceDto,
  type SkillCategory,
  type SkillEvidenceType,
  type SkillProficiency,
  type StructuredProfileMetadataDto,
  type TechnologyEvidenceDto,
  type WorkHistoryEntryDto,
} from '@jobpilot/shared';
import { canonicalSkillKey, mentioned, skillMentioned } from '../jobs/relevance.js';
import { tenure } from '../matching/tenure.js';

export const INTELLIGENCE_PARSER_VERSION = 'intel-v1';
export const NORMALIZATION_VERSION = 'norm-v1';

const TAXONOMY: Record<string, { label: string; category: SkillCategory }> = {
  javascript: { label: 'JavaScript', category: 'LANGUAGE' },
  typescript: { label: 'TypeScript', category: 'LANGUAGE' },
  python: { label: 'Python', category: 'LANGUAGE' },
  java: { label: 'Java', category: 'LANGUAGE' },
  golang: { label: 'Go', category: 'LANGUAGE' },
  rust: { label: 'Rust', category: 'LANGUAGE' },
  'c++': { label: 'C++', category: 'LANGUAGE' },
  'c#': { label: 'C#', category: 'LANGUAGE' },
  sql: { label: 'SQL', category: 'LANGUAGE' },
  react: { label: 'React', category: 'FRAMEWORK' },
  'next.js': { label: 'Next.js', category: 'FRAMEWORK' },
  vue: { label: 'Vue', category: 'FRAMEWORK' },
  angular: { label: 'Angular', category: 'FRAMEWORK' },
  'node.js': { label: 'Node.js', category: 'FRAMEWORK' },
  express: { label: 'Express', category: 'FRAMEWORK' },
  nestjs: { label: 'NestJS', category: 'FRAMEWORK' },
  fastapi: { label: 'FastAPI', category: 'FRAMEWORK' },
  django: { label: 'Django', category: 'FRAMEWORK' },
  flask: { label: 'Flask', category: 'FRAMEWORK' },
  spring: { label: 'Spring Boot', category: 'FRAMEWORK' },
  '.net': { label: '.NET', category: 'FRAMEWORK' },
  'ruby on rails': { label: 'Ruby on Rails', category: 'FRAMEWORK' },
  'react native': { label: 'React Native', category: 'FRAMEWORK' },
  flutter: { label: 'Flutter', category: 'FRAMEWORK' },
  'tailwind css': { label: 'Tailwind CSS', category: 'FRAMEWORK' },
  pytorch: { label: 'PyTorch', category: 'FRAMEWORK' },
  tensorflow: { label: 'TensorFlow', category: 'FRAMEWORK' },
  'scikit-learn': { label: 'Scikit-learn', category: 'FRAMEWORK' },
  langchain: { label: 'LangChain', category: 'FRAMEWORK' },
  postgresql: { label: 'PostgreSQL', category: 'DATABASE' },
  mysql: { label: 'MySQL', category: 'DATABASE' },
  mongodb: { label: 'MongoDB', category: 'DATABASE' },
  redis: { label: 'Redis', category: 'DATABASE' },
  sqlite: { label: 'SQLite', category: 'DATABASE' },
  dynamodb: { label: 'DynamoDB', category: 'DATABASE' },
  elasticsearch: { label: 'Elasticsearch', category: 'DATABASE' },
  pgvector: { label: 'pgvector', category: 'DATABASE' },
  aws: { label: 'AWS', category: 'CLOUD' },
  azure: { label: 'Azure', category: 'CLOUD' },
  gcp: { label: 'GCP', category: 'CLOUD' },
  vercel: { label: 'Vercel', category: 'CLOUD' },
  cloudflare: { label: 'Cloudflare', category: 'CLOUD' },
  docker: { label: 'Docker', category: 'TOOL' },
  kubernetes: { label: 'Kubernetes', category: 'TOOL' },
  terraform: { label: 'Terraform', category: 'TOOL' },
  git: { label: 'Git', category: 'TOOL' },
  prisma: { label: 'Prisma', category: 'TOOL' },
  bullmq: { label: 'BullMQ', category: 'TOOL' },
  kafka: { label: 'Kafka', category: 'TOOL' },
  graphql: { label: 'GraphQL', category: 'CONCEPT' },
  rest: { label: 'REST API', category: 'CONCEPT' },
  microservices: { label: 'Microservices', category: 'CONCEPT' },
  'ci/cd': { label: 'CI/CD', category: 'TOOL' },
  playwright: { label: 'Playwright', category: 'TOOL' },
  vitest: { label: 'Vitest', category: 'TOOL' },
  jest: { label: 'Jest', category: 'TOOL' },
  llm: { label: 'LLM', category: 'CONCEPT' },
  rag: { label: 'RAG', category: 'CONCEPT' },
  nlp: { label: 'NLP', category: 'CONCEPT' },
  'machine learning': { label: 'Machine Learning', category: 'CONCEPT' },
  'deep learning': { label: 'Deep Learning', category: 'CONCEPT' },
};

const LEARNING_CUE =
  /\b(?:currently|still|just|actively|presently|now)?\s*(?:learning|beginner|exploring|studying|novice|basics?\s+of|intro(?:duction)?\s+to|familiarizing)\b/i;
const ACTION_CUE =
  /\b(?:built|designed|implemented|developed|architected|deployed|optimized|scaled|created|engineered|integrated|maintained|used|automated)\b/i;
const INTERNSHIP_CUE = /\bintern(?:ship)?\b/i;
const CHALLENGE_CUE =
  /\b(?:challenge|bottleneck|race condition|deadlock|latency|timeout|fallback|rate limit|idempoten|retry|memory|scale|consistency|outage|concurrent|security)\b/i;
const OUTCOME_CUE =
  /\b(?:reduced|improved|increased|cut|boosted|achieved|served|processed|saved|handled|latency|throughput)\b|\d+\s*(?:%|ms|x|users|requests|req\/s|rps)\b/i;

function categorizeSkill(rawName: string): { label: string; canonicalKey: string; category: SkillCategory } {
  const key = canonicalSkillKey(rawName);
  const spec = TAXONOMY[key];
  if (spec) {
    return { label: spec.label, canonicalKey: key, category: spec.category };
  }
  return { label: rawName.trim(), canonicalKey: key, category: 'OTHER' };
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + '…';
}

function deriveProjectTopics(stack: string[], text: string): string[] {
  const topics = new Set<string>();
  const joined = `${stack.join(' ')} ${text}`.toLowerCase();
  if (joined.includes('redis')) {
    topics.add('Redis caching, key TTL & fallback when unavailable');
  }
  if (joined.includes('postgres') || joined.includes('prisma') || joined.includes('sql')) {
    topics.add('PostgreSQL indexing, transactions & query performance');
  }
  if (joined.includes('bullmq') || joined.includes('kafka') || joined.includes('queue')) {
    topics.add('Asynchronous job retries, deduplication & idempotency');
  }
  if (joined.includes('react') || joined.includes('next')) {
    topics.add('Component state management, caching & rendering performance');
  }
  if (joined.includes('node') || joined.includes('express') || joined.includes('fastapi')) {
    topics.add('API validation, auth middleware & error handling');
  }
  if (joined.includes('docker') || joined.includes('kubernetes') || joined.includes('aws')) {
    topics.add('Container packaging, deployment & observability');
  }
  if (joined.includes('llm') || joined.includes('rag') || joined.includes('vector')) {
    topics.add('RAG chunking, prompt-injection defense & grounding');
  }
  if (topics.size === 0) {
    for (const item of stack.slice(0, 4)) {
      topics.add(`${item} design choices & trade-offs`);
    }
  }
  return [...topics].slice(0, 10);
}

function deriveArchitectureEvidence(stack: string[], text: string): string[] {
  const items: string[] = [];
  const lower = `${stack.join(' ')} ${text}`.toLowerCase();
  if (/\b(?:rest|api|express|fastapi|graphql|trpc)\b/.test(lower)) {
    items.push('Service API / endpoint layer');
  }
  if (/\b(?:postgres|mysql|mongodb|prisma|sqlalchemy|database|schema)\b/.test(lower)) {
    items.push('Persistent database modeling');
  }
  if (/\b(?:redis|cache|bullmq|kafka|queue|worker)\b/.test(lower)) {
    items.push('Caching / asynchronous queue processing');
  }
  if (/\b(?:jwt|oauth|auth|rbac|session|encryption|aes)\b/.test(lower)) {
    items.push('Authentication, authorization, or security boundary');
  }
  if (/\b(?:rag|pgvector|vector|embedding|chunk)\b/.test(lower)) {
    items.push('Retrieval / chunk-based knowledge indexing');
  }
  return items.slice(0, 8);
}

function extractRawSectionLines(rawText: string, headingRegex: RegExp): string[] {
  const lines = rawText.split(/\r?\n/);
  const stopRegex =
    /^(?:summary|profile|skills|technical skills|experience|work experience|employment|projects|education|certifications|achievements|awards|honors|publications)\s*:?$/i;
  let active = false;
  const collected: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (headingRegex.test(line)) {
      active = true;
      continue;
    }
    if (active && stopRegex.test(line)) {
      break;
    }
    if (active) collected.push(line.replace(/^[•*-]\s*/, '').trim());
  }
  return collected.filter(Boolean);
}

function extractRawProjects(rawText: string): Array<{
  name: string;
  description: string | null;
  technologies: string[];
}> {
  const lines = extractRawSectionLines(rawText, /^(?:key\s+|academic\s+|personal\s+)?projects\s*:?$/i);
  if (!lines.length) return [];

  const blocks: Array<{ name: string; lines: string[] }> = [];
  for (const line of lines) {
    const pipeMatch = /^([^|—–-]{2,80}?)\s*(?:\||—|–|-\s+)\s*(.+)$/.exec(line);
    if (pipeMatch && blocks.length < 10) {
      blocks.push({ name: pipeMatch[1]!.trim(), lines: [pipeMatch[2]!.trim()] });
    } else if (blocks.length === 0) {
      blocks.push({ name: clip(line, 80), lines: [line] });
    } else {
      blocks[blocks.length - 1]!.lines.push(line);
    }
  }

  return blocks.slice(0, 10).map((b) => {
    const body = b.lines.join(' ');
    const tech = Object.values(TAXONOMY)
      .filter((t) => skillMentioned(body, t.label))
      .map((t) => t.label);
    return {
      name: b.name,
      description: body || null,
      technologies: tech,
    };
  });
}

function extractRawLearningLines(rawText: string): string[] {
  return rawText
    .split(/\r?\n|[.;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && LEARNING_CUE.test(s));
}

export function buildIntelligenceInputHash(params: {
  targetRole: string;
  resumeId: string | null;
  resumeVersionId: string | null;
  resumeVersionUpdatedAt: Date | null;
  userEdited: boolean;
  parsedData: ParsedResumeContent | null;
  rawTextHash: string | null;
  profileSummary: string | null;
  userSkills: Array<{ name: string; proficiency: string | null; years: number | null }>;
  experienceCount: number;
  educationCount: number;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        INTELLIGENCE_PARSER_VERSION,
        NORMALIZATION_VERSION,
        params.targetRole.trim().toLowerCase(),
        params.resumeId,
        params.resumeVersionId,
        params.resumeVersionUpdatedAt?.toISOString() ?? null,
        params.userEdited,
        params.parsedData,
        params.rawTextHash,
        params.profileSummary,
        params.userSkills,
        params.experienceCount,
        params.educationCount,
      ]),
    )
    .digest('hex');
}

export interface ExtractIntelligenceInput {
  targetRole: string;
  resumeTitle: string | null;
  resumeVersionNumber: number | null;
  parsedData: ParsedResumeContent | null;
  extractedText: string | null;
  userEdited: boolean;
  profileSummary: string | null;
  profileTitles: string[];
  profileYearsOfExperience: number | null;
  userSkills: Array<{ name: string; proficiency: string | null; years: number | null }>;
  dbExperience: Array<{
    company: string;
    title: string;
    description: string | null;
    startDate: Date;
    endDate: Date | null;
    current: boolean;
  }>;
  dbEducation: Array<{
    institution: string;
    degree: string | null;
    fieldOfStudy: string | null;
    startDate: Date;
    endDate: Date | null;
    current: boolean;
  }>;
}

export function extractResumeIntelligence(input: ExtractIntelligenceInput): {
  metadata: StructuredProfileMetadataDto;
  intelligence: ResumeIntelligenceDto;
} {
  const parsed = input.parsedData;
  const rawText = !input.userEdited ? (input.extractedText ?? '') : '';

  const targetRoles = [
    ...new Set(
      [input.targetRole, ...input.profileTitles, parsed?.basics.summary ? '' : '']
        .map((r) => r.trim())
        .filter((r) => r.length >= 2),
    ),
  ].slice(0, 10);

  const rawLearningLines = extractRawLearningLines(
    [
      parsed?.basics.summary ?? '',
      input.profileSummary ?? '',
      rawText,
      ...(parsed?.skills.map((s) => `${s.name} ${s.proficiency ?? ''}`) ?? []),
    ].join('\n'),
  );

  // Merge work history cleanly, distinguishing internships from standard employment
  const mergedWork: WorkHistoryEntryDto[] = [];
  const seenWork = new Set<string>();
  const allRoles = [
    ...(parsed?.experience.map((e) => ({
      company: e.company,
      title: e.title,
      startDate: e.startDate ?? null,
      endDate: e.endDate ?? null,
      current: e.current ?? null,
      bullets: e.bullets ?? [],
    })) ?? []),
    ...input.dbExperience.map((e) => ({
      company: e.company,
      title: e.title,
      startDate: e.startDate,
      endDate: e.endDate,
      current: e.current,
      bullets: e.description ? [e.description] : [],
    })),
  ];

  const { history: tenureHistory, months: totalMonths } = tenure(
    allRoles.map((r) => ({
      company: r.company,
      title: r.title,
      startDate: r.startDate,
      endDate: r.endDate,
      current: r.current,
    })),
  );

  allRoles.forEach((role, idx) => {
    const key = `${role.company.toLowerCase()}::${role.title.toLowerCase()}`;
    if (seenWork.has(key)) return;
    seenWork.add(key);
    const startLabel =
      role.startDate instanceof Date ? role.startDate.toISOString().slice(0, 7) : role.startDate;
    const endLabel = role.current
      ? 'Present'
      : role.endDate instanceof Date
        ? role.endDate.toISOString().slice(0, 7)
        : role.endDate;
    const period = startLabel ? `${startLabel} – ${endLabel || 'Present'}` : null;
    const isInternship = INTERNSHIP_CUE.test(role.title) || INTERNSHIP_CUE.test(role.company);
    mergedWork.push({
      company: clip(role.company, 180),
      title: clip(role.title, 180),
      period: period ? clip(period, 120) : null,
      durationMonths: tenureHistory[idx]?.months ?? null,
      isInternship,
      bullets: role.bullets.slice(0, 20).map((b) => clip(b, 400)),
    });
  });

  const internships = mergedWork.filter((w) => w.isInternship).slice(0, 20);
  const employmentHistory = mergedWork.filter((w) => !w.isInternship).slice(0, 40);

  // Build project list from parsed resume or fallback raw section
  const sourceProjects =
    parsed?.projects.length
      ? parsed.projects
      : extractRawProjects(rawText);

  const projects: ProjectExtractionDto[] = sourceProjects.slice(0, 30).map((proj, index) => {
    const desc = proj.description?.trim() ?? '';
    const sentences = desc
      .split(/(?<=[.!?])\s+|\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const stackSet = new Map<string, string>();
    for (const t of proj.technologies) {
      const cat = categorizeSkill(t);
      if (!stackSet.has(cat.canonicalKey)) stackSet.set(cat.canonicalKey, cat.label);
    }
    if (desc) {
      for (const spec of Object.values(TAXONOMY)) {
        if (skillMentioned(desc, spec.label)) {
          const k = canonicalSkillKey(spec.label);
          if (!stackSet.has(k)) stackSet.set(k, spec.label);
        }
      }
    }
    const technicalStack = [...stackSet.values()].slice(0, 30);
    const contributionSentence = sentences.find((s) => ACTION_CUE.test(s));
    const technicalChallenges = sentences.filter((s) => CHALLENGE_CUE.test(s)).map((s) => clip(s, 300)).slice(0, 15);
    const statedOutcomes = sentences.filter((s) => OUTCOME_CUE.test(s)).map((s) => clip(s, 300)).slice(0, 15);
    const architectureEvidence = deriveArchitectureEvidence(technicalStack, desc);
    const possibleInterviewTopics = deriveProjectTopics(technicalStack, desc);

    const missingImplementationDetails: string[] = [];
    if (!statedOutcomes.length) {
      missingImplementationDetails.push('Missing quantified performance, latency, or user impact metrics');
    }
    if (!technicalChallenges.length) {
      missingImplementationDetails.push('Technical challenges, edge cases, and failure handling not detailed');
    }
    if (!contributionSentence) {
      missingImplementationDetails.push('Individual ownership vs architecture contribution not explicitly described');
    }

    const slug = proj.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);

    return {
      id: `proj-${index + 1}-${slug || 'item'}`,
      title: clip(proj.name, 180),
      purpose: sentences[0] ? clip(sentences[0], 600) : 'Purpose not explicitly detailed in resume.',
      technicalStack,
      candidateContribution: contributionSentence
        ? clip(contributionSentence, 600)
        : 'Individual contribution not explicitly detailed in resume.',
      architectureEvidence,
      technicalChallenges,
      statedOutcomes,
      possibleInterviewTopics,
      missingImplementationDetails: missingImplementationDetails.slice(0, 15),
      evidenceSource: 'RESUME',
    };
  });

  // Collect all candidate skills cleanly without duplicating aliases
  const skillEvidenceMap = new Map<string, TechnologyEvidenceDto>();

  const considerSkill = (
    rawName: string,
    source: 'RESUME' | 'PROFILE',
    explicitProficiency?: string | null,
  ) => {
    const trimmed = rawName.trim();
    if (!trimmed || trimmed.length > 100) return;
    const { label, canonicalKey, category } = categorizeSkill(trimmed);

    const learningInText =
      Boolean(explicitProficiency && LEARNING_CUE.test(explicitProficiency)) ||
      rawLearningLines.some((line) => skillMentioned(line, label) || mentioned(line, trimmed));

    let evidenceType: SkillEvidenceType = 'SELF_REPORTED';
    let evidence = `Listed in ${source === 'RESUME' ? 'resume skills' : 'profile skills'}: ${label}`;
    let proficiency: SkillProficiency = learningInText ? 'LEARNING' : 'UNVERIFIED';
    let confidence = 0.65;

    // Inspect project & work evidence (strictly overridden to LEARNING if candidate marked it learning)
    const projMatch = projects.find(
      (p) =>
        p.technicalStack.some((t) => canonicalSkillKey(t) === canonicalKey) ||
        skillMentioned(`${p.title} ${p.purpose} ${p.candidateContribution}`, label),
    );
    const workMatch = mergedWork.find((w) =>
      skillMentioned(`${w.title} ${w.bullets.join(' ')}`, label),
    );
    const certMatch = parsed?.certifications.find((c) => skillMentioned(`${c.name} ${c.issuer ?? ''}`, label));
    const summaryText = parsed?.basics.summary || input.profileSummary || '';
    const summaryMatch = summaryText && skillMentioned(summaryText, label);

    if (projMatch) {
      evidenceType = 'PROJECT';
      evidence = clip(`Referenced in project "${projMatch.title}": ${projMatch.purpose}`, 350);
      confidence = 0.85;
      proficiency = learningInText
        ? 'LEARNING'
        : ACTION_CUE.test(projMatch.candidateContribution)
          ? 'DEMONSTRATED'
          : 'PRACTICED';
    } else if (workMatch) {
      evidenceType = 'EXPERIENCE';
      evidence = clip(
        `Used during ${workMatch.title} at ${workMatch.company}${workMatch.bullets[0] ? `: ${workMatch.bullets[0]}` : ''}`,
        350,
      );
      confidence = 0.9;
      proficiency = learningInText ? 'LEARNING' : 'DEMONSTRATED';
    } else if (certMatch) {
      evidenceType = 'CERTIFICATION';
      evidence = clip(`Referenced in certification: ${certMatch.name}`, 350);
      confidence = 0.8;
      proficiency = learningInText ? 'LEARNING' : 'PRACTICED';
    } else if (summaryMatch) {
      evidenceType = 'SUMMARY';
      evidence = clip(`Mentioned in summary: ${summaryText}`, 350);
      confidence = 0.72;
      proficiency = learningInText ? 'LEARNING' : 'UNVERIFIED';
    }

    if (learningInText) {
      const learningLine = rawLearningLines.find((l) => skillMentioned(l, label));
      if (learningLine) {
        evidence = clip(`Listed as learning/beginner: ${learningLine}`, 350);
      }
      confidence = Math.min(confidence, 0.75);
      proficiency = 'LEARNING';
    }

    const existing = skillEvidenceMap.get(canonicalKey);
    if (!existing || confidence > existing.confidence) {
      skillEvidenceMap.set(canonicalKey, {
        name: label,
        canonicalKey,
        category,
        evidenceType,
        evidence,
        proficiency,
        confidence,
        source,
        isLearningOnly: proficiency === 'LEARNING',
      });
    }
  };

  for (const s of parsed?.skills ?? []) considerSkill(s.name, 'RESUME', s.proficiency);
  for (const p of projects) {
    for (const t of p.technicalStack) considerSkill(t, 'RESUME', null);
  }
  for (const c of parsed?.certifications ?? []) {
    const certText = `${c.name} ${c.issuer ?? ''}`;
    for (const spec of Object.values(TAXONOMY)) {
      if (skillMentioned(certText, spec.label)) considerSkill(spec.label, 'RESUME', null);
    }
  }
  for (const w of mergedWork) {
    const workText = `${w.title} ${w.bullets.join(' ')}`;
    for (const spec of Object.values(TAXONOMY)) {
      if (skillMentioned(workText, spec.label)) considerSkill(spec.label, 'RESUME', null);
    }
  }
  for (const s of input.userSkills) considerSkill(s.name, 'PROFILE', s.proficiency);

  const technologyEvidence = [...skillEvidenceMap.values()].slice(0, 120);

  const byCategory = (cat: SkillCategory) =>
    technologyEvidence
      .filter((t) => t.category === cat)
      .map((t) => t.name)
      .slice(0, cat === 'DATABASE' || cat === 'CLOUD' ? 30 : 40);

  const categorizedSkills = {
    languages: byCategory('LANGUAGE'),
    frameworks: byCategory('FRAMEWORK'),
    databases: byCategory('DATABASE'),
    cloudPlatforms: byCategory('CLOUD'),
    tools: byCategory('TOOL'),
    other: [
      ...technologyEvidence
        .filter((t) => t.category === 'CONCEPT' || t.category === 'OTHER')
        .map((t) => t.name),
    ].slice(0, 40),
  };

  const education = [
    ...(parsed?.education.map((e) => ({
      institution: clip(e.institution, 180),
      degree: e.degree ? clip(e.degree, 180) : null,
      fieldOfStudy: e.fieldOfStudy ? clip(e.fieldOfStudy, 180) : null,
      period: e.startDate ? clip(`${e.startDate}${e.endDate ? ` – ${e.endDate}` : ''}`, 120) : null,
    })) ?? []),
    ...(!parsed?.education.length
      ? input.dbEducation.map((e) => ({
          institution: clip(e.institution, 180),
          degree: e.degree ? clip(e.degree, 180) : null,
          fieldOfStudy: e.fieldOfStudy ? clip(e.fieldOfStudy, 180) : null,
          period: `${e.startDate.toISOString().slice(0, 7)} – ${e.current ? 'Present' : e.endDate?.toISOString().slice(0, 7) ?? ''}`,
        }))
      : []),
  ].slice(0, 30);

  const certifications = (parsed?.certifications ?? []).slice(0, 30).map((c) => ({
    name: clip(c.name, 200),
    issuer: c.issuer ? clip(c.issuer, 180) : null,
    issueDate: c.issueDate ? clip(c.issueDate, 60) : null,
  }));

  const rawAchievementLines = rawText
    ? extractRawSectionLines(rawText, /^(?:achievements|honors|awards|accomplishments)\s*:?$/i)
    : [];
  const bulletOutcomes = mergedWork
    .flatMap((w) => w.bullets)
    .filter((b) => OUTCOME_CUE.test(b));
  const achievements = [...new Set([...rawAchievementLines, ...bulletOutcomes])]
    .map((a) => clip(a, 400))
    .slice(0, 30);

  const relevantExperienceMonths =
    totalMonths != null
      ? totalMonths
      : parsed?.totalYearsExperience != null
        ? Math.round(parsed.totalYearsExperience * 12)
        : input.profileYearsOfExperience != null
          ? Math.round(input.profileYearsOfExperience * 12)
          : null;

  const professionalSummary =
    parsed?.basics.summary?.trim() || input.profileSummary?.trim() || null;

  const intelligence = ResumeIntelligenceDtoSchema.parse({
    parserVersion: INTELLIGENCE_PARSER_VERSION,
    normalizationVersion: NORMALIZATION_VERSION,
    analysisMode: 'DETERMINISTIC_REUSE',
    analyzedAt: new Date().toISOString(),
    targetRoles: targetRoles.length ? targetRoles : [input.targetRole.trim()],
    professionalSummary: professionalSummary ? clip(professionalSummary, 2000) : null,
    categorizedSkills,
    technologyEvidence,
    education,
    certifications,
    employmentHistory,
    internships,
    relevantExperienceMonths,
    achievements,
    projects,
  });

  const metadata: StructuredProfileMetadataDto = {
    resumeTitle: input.resumeTitle,
    resumeVersionNumber: input.resumeVersionNumber,
    hasParsedResume: Boolean(parsed),
    skillCount: technologyEvidence.length,
    highlightedSkills: technologyEvidence.slice(0, 25).map((t) => t.name),
  };

  return { metadata, intelligence };
}

export function packStructuredProfileJson(
  metadata: StructuredProfileMetadataDto,
  intelligence?: ResumeIntelligenceDto,
): Prisma.InputJsonObject {
  return {
    ...metadata,
    ...(intelligence ? { intelligence } : {}),
  } as unknown as Prisma.InputJsonObject;
}
