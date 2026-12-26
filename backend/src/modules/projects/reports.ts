import { z } from 'zod';
import {
  ConsistencySchema,
  KnowledgeGapsSchema,
  ProjectAnalysisSchema,
  type ConsistencyDto,
  type ProjectFactDto,
} from '@jobpilot/shared';
import { db, lock } from '../auth/session.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';

export function linkGuide(userId: string, id: string, projectRepositoryId: string | null) {
  return db().$transaction(async (tx) => {
    await lock(tx, userId);
    const guide = await tx.interviewProjectGuide.findFirst({
      where: { id, userId },
      select: { userId: true },
    });
    assertOwnership(userId, guide);
    if (projectRepositoryId) {
      const repo = await tx.projectRepository.findFirst({
        where: { userId, id: projectRepositoryId },
        select: { userId: true },
      });
      if (!repo) throw new AppError(404, 'REPOSITORY_NOT_CONNECTED', 'Repository not found');
      assertOwnership(userId, repo);
    }
    return tx.interviewProjectGuide.update({
      where: { id, userId },
      data: { projectRepositoryId },
      select: { projectRepositoryId: true },
    });
  });
}

const aliases = new Map(
  Object.entries({
    node: 'node.js',
    nodejs: 'node.js',
    'node js': 'node.js',
    postgres: 'postgresql',
    pg: 'postgresql',
    mongo: 'mongodb',
    ioredis: 'redis',
    reactjs: 'react',
    'react.js': 'react',
    next: 'next.js',
    nextjs: 'next.js',
    'express.js': 'express',
    expressjs: 'express',
    jsonwebtoken: 'jwt',
    'jwt authentication': 'jwt',
    js: 'javascript',
    ts: 'typescript',
    dockerfile: 'docker',
    '@prisma/client': 'prisma',
    'mongodb driver': 'mongodb',
    'postgresql driver (pg)': 'postgresql',
    'mysql driver (mysql2)': 'mysql',
    'kafka (kafkajs)': 'kafka',
    'rabbitmq (amqplib)': 'rabbitmq',
  }),
);
export function normalizeSkill(name: string) {
  const value = name.trim().toLowerCase().replace(/\s+/g, ' ');
  return aliases.get(value) ?? value;
}
export function technology(f: ProjectFactDto) {
  if (f.status !== 'IMPLEMENTED' || !f.evidence.length) return '';
  if (f.id === 'stack:node-runtime') return 'node.js';
  if (f.category === 'docker') return 'docker';
  if (f.id.startsWith('model:prisma:')) return 'prisma';
  if (f.label.startsWith('Mongoose model ')) return 'mongoose';
  if (f.category === 'queue' && f.label.startsWith('BullMQ queue ')) return 'bullmq';
  if (f.category === 'ci') return 'github actions';
  return ['stack', 'auth', 'queue', 'cache', 'testing'].includes(f.category) &&
    (f.detail.includes('declared') ||
      ['JWT authentication', 'Redis', 'Celery tasks'].includes(f.label))
    ? normalizeSkill(f.label)
    : '';
}
const resumeSchema = z.object({
  skills: z.array(z.object({ name: z.string() })).catch([]),
  projects: z.array(z.object({ technologies: z.array(z.string()).catch([]) })).catch([]),
});
type Item = ConsistencyDto['items'][number];
export async function consistency(userId: string) {
  const [profiles, resumes, repos] = await Promise.all([
    db().userSkill.findMany({
      where: { userId },
      select: { name: true },
      take: 300,
      orderBy: { name: 'asc' },
    }),
    db().resume.findMany({
      where: { userId, deletedAt: null },
      take: 20,
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      select: {
        title: true,
        activeVersion: { select: { parsedData: { select: { structuredData: true } } } },
      },
    }),
    db().projectRepository.findMany({
      where: { userId, status: 'READY' },
      take: 100,
      select: { id: true, owner: true, name: true, commitSha: true, analysis: true },
    }),
  ]);
  const items = new Map<string, Item>();
  const entry = (skill: string) => {
    const row: Item = items.get(skill) ?? {
      skill,
      claims: [],
      proofs: [],
      status: 'UNSUPPORTED_CLAIM',
    };
    items.set(skill, row);
    return row;
  };
  function claim(name: string, source: string) {
    const skill = normalizeSkill(name);
    if (!skill) return;
    const row = entry(skill);
    if (!row.claims.includes(source)) row.claims.push(source);
  }
  for (const { name } of profiles) claim(name, 'Profile skills');
  for (const resume of resumes) {
    const parsed = resumeSchema.safeParse(resume.activeVersion?.parsedData?.structuredData);
    if (!parsed.success) continue;
    for (const { name } of parsed.data.skills) claim(name, resume.title + ' / Skills');
    for (const project of parsed.data.projects)
      for (const name of project.technologies) claim(name, resume.title + ' / Projects');
  }
  for (const { analysis, id, ...repo } of repos) {
    for (const fact of ProjectAnalysisSchema.parse(analysis).facts) {
      const skill = technology(fact);
      if (!skill) continue;
      const row = entry(skill);
      if (!row.proofs.some((p) => p.repositoryId === id))
        row.proofs.push({ ...repo, repositoryId: id, evidence: fact.evidence[0]! });
      row.status = row.claims.length ? 'SUPPORTED' : 'UNCLAIMED_STRENGTH';
    }
  }
  return ConsistencySchema.parse({
    repositories: repos.length,
    items: [...items.values()].sort((a, b) => a.skill.localeCompare(b.skill)),
  });
}
// Free-form requirements are not themselves skills. Only count recognizable terms.
const requirementTerms =
  /\b(?:node(?:\.js|js)?|express(?:\.js)?|next\.js|react(?:\.js)?|typescript|javascript|postgres(?:ql)?|mongo(?:db)?|mysql|sql|redis|bullmq|jwt|prisma|docker|kubernetes|python|django|fastapi|java|spring boot|aws|azure|git(?:hub actions)?|graphql|rust|machine learning|terraform|kafka|angular|vue|go)\b/gi;
const ideas = new Map(
  Object.entries({
    redis: 'Build a cache with expiry and test cache misses.',
    docker: 'Package a small API with a health check.',
    postgresql: 'Compare query plans before and after indexing a task list.',
    react: 'Build an accessible job filter with loading and empty states.',
    bullmq: 'Build a retryable task queue and test duplicate delivery.',
    jwt: 'Build a local demo that rejects expired tokens.',
  }),
);
export async function gaps(userId: string) {
  const jobs = {
    select: { job: { select: { id: true, skills: true, requirements: true } } },
    take: 50,
    where: { userId, job: { OR: [{ importedById: null }, { importedById: userId }] } },
  };
  const [saved, applications, matches, inventory] = await Promise.all([
    db().savedJob.findMany({ ...jobs, orderBy: { createdAt: 'desc' } }),
    db().application.findMany({ ...jobs, orderBy: { createdAt: 'desc' } }),
    db().jobMatch.findMany({ ...jobs, orderBy: { score: 'desc' } }),
    consistency(userId),
  ]);
  const unique = new Map([...saved, ...applications, ...matches].map(({ job }) => [job.id, job]));
  const counts = new Map<string, number>();
  for (const job of unique.values()) {
    const skills = new Set(
      [...job.skills, ...job.requirements.flatMap((s) => s.match(requirementTerms) ?? [])].map(
        normalizeSkill,
      ),
    );
    for (const skill of skills) if (skill) counts.set(skill, (counts.get(skill) ?? 0) + 1);
  }
  const known = new Map(inventory.items.map((item) => [item.skill, item]));
  const ranked = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return KnowledgeGapsSchema.parse({
    jobs: unique.size,
    gaps: ranked
      .filter(([s]) => !known.has(s))
      .slice(0, 10)
      .map(([skill, count]) => ({
        skill,
        count,
        actions: [
          'Study the core concepts of ' + skill + '.',
          'Explain a failure case and test your solution.',
        ],
        suggestion:
          ideas.get(skill) ?? 'Build a small demo using ' + skill + ' and document the decisions.',
      })),
    strengths: ranked
      .filter(([s]) => known.has(s))
      .slice(0, 10)
      .map(([skill, count]) => ({ ...known.get(skill), count })),
  });
}
