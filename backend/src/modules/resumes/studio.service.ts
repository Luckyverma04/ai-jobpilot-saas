import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  AtsSchema,
  DerivedSchema,
  StudioListSchema,
  ProjectAnalysisSchema,
  SavedSearchQuerySchema,
  type DerivedInput,
  type DerivedPatch,
  type ResumeSource,
  type AtsReport,
  type StudioLine,
  type MovedKeyword,
  type StudioDiff,
} from '@jobpilot/shared';
import type { Job, Prisma } from '@prisma/client';
import { db } from '../auth/session.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { catalog } from '../jobs/jobs.service.js';
import { targets } from '../matching/engine.js';
import { skillMentioned, canonicalSkillKey } from '../jobs/relevance.js';
import { technology, consistency, normalizeSkill } from '../projects/reports.js';
import { getPoolForUser } from '../billing/entitlements.js';
import { AI_CREDIT_COSTS } from '../billing/ledger.js';
import { aiRoute, privacyReasonOf } from '../ai/privacy.js';
import { serialized, owned, version, type VersionKey } from './resume.service.js';
import { score, parseLines, diff, improve, bullet } from './ats.js';
import { draft, rewrite, validateAccepted, rephrase } from './tailoring.js';

const json = (data: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(data));
const missing = () => new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
const keyOf = (s: string) => canonicalSkillKey(normalizeSkill(s));
async function jobFor(userId: string, id: string, tx: Prisma.TransactionClient = db()) {
  const job = await tx.job.findFirst({
    where: { id, ...catalog(userId) },
    include: { company: { select: { name: true } } },
  });
  if (!job) throw missing();
  return job;
}
export function jobTerms(job: Job) {
  const preferred = /\b(?:preferred|nice to have|bonus|optional)\b/i;
  const extra = [...job.requirements, ...job.description.split(/\n|[.;]\s+/)]
    .filter((s) => preferred.test(s))
    .map((s) =>
      s
        .replace(preferred, '')
        .replace(/^[\s:–-]+|[\s:–-]+$/g, '')
        .trim(),
    );
  const optional = targets({ ...job, skills: [], requirements: extra, description: '' });
  const keys = new Set(optional.map(keyOf));
  return [...new Map([...targets(job), ...optional].map((s) => [keyOf(s), s])).values()].map(
    (skill) => ({
      skill,
      priority: keys.has(keyOf(skill)) ? ('preferred' as const) : ('required' as const),
    }),
  );
}
async function evidence(
  tx: Prisma.TransactionClient,
  userId: string,
  id: string,
  skills: string[],
) {
  const sources = new Map<string, ResumeSource>();
  if (!skills.length) return sources;
  const profiles = await tx.userSkill.findMany({ where: { userId }, orderBy: { id: 'asc' } });
  for (const row of profiles)
    sources.set(keyOf(row.name), {
      sourceType: 'PROFILE',
      sourceId: row.id,
      quote: row.name + (row.proficiency ? ' (' + row.proficiency + ')' : ''),
    });
  const repos = await tx.projectRepository.findMany({
    where: { userId, status: 'READY' },
    orderBy: { id: 'asc' },
    select: { id: true, analysis: true, owner: true, name: true, commitSha: true },
  });
  for (const repo of repos) {
    const parsed = ProjectAnalysisSchema.safeParse(repo.analysis);
    if (!parsed.success) continue;
    for (const fact of parsed.data.facts) {
      const tech = technology(fact),
        cite = fact.evidence[0];
      if (!tech || !cite || sources.has(keyOf(tech))) continue;
      sources.set(keyOf(tech), {
        sourceType: 'REPOSITORY',
        sourceId: repo.id,
        quote: fact.label,
        factId: fact.id,
        citation:
          repo.owner +
          '/' +
          repo.name +
          '@' +
          repo.commitSha +
          ' ' +
          cite.path +
          ':' +
          cite.startLine,
      });
    }
  }
  const remaining = skills.filter((s) => !sources.has(keyOf(s)));
  if (remaining.length) {
    const others = await tx.resumeVersion.findMany({
      where: { userId, id: { not: id }, resume: { userId, deletedAt: null } },
      select: { id: true, extractedText: true },
      orderBy: { id: 'asc' },
    });
    for (const other of others) {
      const lines = other.extractedText
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => x.length <= 300 && !x.includes('@'));
      for (const skill of remaining) {
        if (sources.has(keyOf(skill)) || !skillMentioned(other.extractedText, skill)) continue;
        const quote = lines.find(
          (x) => skillMentioned(x, skill) && !/\b(no|not|never|without|lack|missing)\b/i.test(x),
        );
        if (quote) sources.set(keyOf(skill), { sourceType: 'RESUME', sourceId: other.id, quote });
      }
    }
  }
  return sources;
}
function classify(text: string, job: Job): AtsReport['keywords'] {
  const lines = parseLines(text, '');
  const context = lines
    .filter(
      (l) => !(/skills|technologies/i.test(l.section) || /^(?:technical )?skills:/i.test(l.text)),
    )
    .map((l) => l.text)
    .join('\n');
  return jobTerms(job).map((term) => ({
    ...term,
    status: !skillMentioned(text, term.skill)
      ? 'missing'
      : skillMentioned(context, term.skill)
        ? 'present'
        : 'weak',
  }));
}
async function inputs(key: VersionKey, jobId?: string, tx: Prisma.TransactionClient = db()) {
  const base = await version(key, tx);
  const job = jobId ? await jobFor(key.userId, jobId, tx) : null;
  const keywords = job ? classify(base.extractedText, job) : [];
  const absent = keywords.filter((k) => k.status === 'missing');
  const sources = await evidence(
    tx,
    key.userId,
    key.id,
    absent.map((k) => k.skill),
  );
  for (const k of absent) {
    const proof = sources.get(keyOf(k.skill));
    if (proof) k.evidence = proof;
  }
  return { base, keywords };
}
export async function analyze(key: VersionKey, jobId?: string) {
  const { base, keywords } = await inputs(key, jobId);
  const inputHash = createHash('sha256')
    .update(JSON.stringify(['ats-v1', base.extractedText, base.layoutFlags, jobId, keywords]))
    .digest('hex');
  const unique = { userId: key.userId, resumeVersionId: key.id, inputHash };
  const where = { userId_resumeVersionId_inputHash: unique };
  const cached = await db().resumeAnalysis.findUnique({ where });
  if (cached) return AtsSchema.parse(cached.report);
  const report = score(base.extractedText, keywords, base.layoutFlags);
  await db().resumeAnalysis.upsert({
    where,
    create: { ...unique, jobId, score: report.score, report: json(report) },
    update: { score: report.score },
  });
  return report;
}
async function policy(userId: string, tx?: Prisma.TransactionClient) {
  const paid = (await getPoolForUser(userId, tx)) === 'PREMIUM';
  return { paid, limit: paid ? env.RESUME_DERIVED_PAID || null : env.RESUME_DERIVED_FREE };
}
export async function tailor(key: VersionKey, jobId: string, useAi: boolean) {
  const { base, keywords } = await inputs(key, jobId);
  const result = draft(parseLines(base.extractedText, key.id), keywords);
  const candidate = result.lines.find((l) => bullet.test(l.text) && rephrase(l.text) !== l.text);
  if (candidate && useAi && (await policy(key.userId)).paid) {
    const text = await rewrite(key.userId, 'AI_RESUME_TAILOR', candidate.text);
    if (text) {
      candidate.text = text;
      result.aiUsed = true;
    }
  }
  return result;
}
export async function improveLine(userId: string, id: string, text: string, useAi: boolean) {
  const row = await db().resumeVersion.findFirst({
    where: { id, userId, resume: { userId, deletedAt: null } },
  });
  assertOwnership(userId, row);
  if (!parseLines(row.extractedText, id).some((l) => l.text === text))
    throw new AppError(422, 'INVALID_EVIDENCE', 'Select an original resume line.');
  const result = improve(text);
  const suggestion =
    useAi && (await policy(userId)).paid ? await rewrite(userId, 'AI_BULLET_REWRITE', text) : null;
  return { ...result, suggestion: suggestion ?? result.suggestion, aiUsed: !!suggestion };
}
const join = (lines: StudioLine[]) => lines.map((l) => l.text).join('\n');
export function save(userId: string, resumeId: string, input: z.infer<typeof DerivedInput>) {
  return serialized(userId, async (tx) => {
    const { baseVersionId: id, acceptedLines, jobId, label, templateId } = input;
    const { base, keywords } = await inputs({ userId, resumeId, id }, jobId, tx);
    const { limit } = await policy(userId, tx);
    if (limit !== null && (await tx.resumeDerivedVersion.count({ where: { userId } })) >= limit)
      throw new AppError(
        403,
        'DERIVED_LIMIT',
        'Version limit reached. Delete a draft or upgrade your plan.',
      );
    validateAccepted(draft(parseLines(base.extractedText, id), keywords), acceptedLines);
    const text = join(acceptedLines);
    const atsScore = score(
      text,
      jobId ? classify(text, await jobFor(userId, jobId, tx)) : [],
    ).score;
    return DerivedSchema.parse(
      await tx.resumeDerivedVersion.create({
        data: {
          userId,
          resumeVersionId: id,
          jobId,
          label,
          templateId,
          atsScore,
          content: json(acceptedLines),
        },
      }),
    );
  });
}
export async function listDerived(userId: string, resumeId: string) {
  await owned(db(), userId, resumeId);
  const { paid, limit } = await policy(userId);
  const route = paid ? await aiRoute(userId, 'PERSONAL', { freeOnly: true }) : null;
  const privacyReason = route ? privacyReasonOf(route) : null;
  const versions = await db().resumeDerivedVersion.findMany({
    where: { userId, base: { userId, resumeId } },
    select: {
      id: true,
      label: true,
      templateId: true,
      jobId: true,
      resumeVersionId: true,
      atsScore: true,
    },
    orderBy: { createdAt: 'desc' },
  });
  return StudioListSchema.parse({
    versions,
    limit,
    used: await db().resumeDerivedVersion.count({ where: { userId } }),
    aiAvailable: !!route?.allowed,
    ...(privacyReason ? { privacyReason } : {}),
    cost: AI_CREDIT_COSTS.AI_RESUME_TAILOR,
  });
}
export async function derived(userId: string, id: string, tx: Prisma.TransactionClient = db()) {
  const row = await tx.resumeDerivedVersion.findFirst({
    where: { id, userId, base: { userId, resume: { deletedAt: null, userId } } },
  });
  assertOwnership(userId, row);
  return DerivedSchema.parse(row);
}
export function change(userId: string, id: string, data?: Partial<z.infer<typeof DerivedPatch>>) {
  return serialized(userId, async (tx) => {
    await derived(userId, id, tx);
    if (data)
      return DerivedSchema.parse(
        await tx.resumeDerivedVersion.update({ where: { id, userId }, data }),
      );
    await tx.resumeDerivedVersion.delete({ where: { id, userId } });
    return { ok: true };
  });
}
export function link(userId: string, id: string, applicationId: string) {
  return serialized(userId, async (tx) => {
    const row = await derived(userId, id, tx);
    const result = await tx.application.updateMany({
      where: { id: applicationId, userId, jobId: row.jobId ?? undefined },
      data: { derivedOwnerId: userId, derivedResumeVersionId: id },
    });
    if (!result.count) throw missing();
    return { ok: true };
  });
}
async function resolve(userId: string, value: string) {
  const [, kind, raw] = /^(?:(version|derived):)?([^:]+)$/.exec(value) ?? [];
  const id = z.string().uuid().parse(raw);
  if (kind !== 'version') {
    const row = await db().resumeDerivedVersion.findFirst({
      where: { userId, id, base: { userId, resume: { deletedAt: null, userId } } },
    });
    if (row)
      return { lines: DerivedSchema.parse(row).content, flags: [] as string[], jobId: row.jobId };
    if (kind) throw missing();
  }
  const row = await db().resumeVersion.findFirst({
    where: { id, userId, resume: { deletedAt: null, userId } },
  });
  assertOwnership(userId, row);
  return { lines: parseLines(row.extractedText, id), flags: row.layoutFlags, jobId: null };
}
function buildComparison(
  first: { lines: StudioLine[]; flags: string[] },
  second: { lines: StudioLine[]; flags: string[] },
  job: (Job & { company: { name: string } | null }) | null,
): StudioDiff {
  const evaluate = (row: { lines: StudioLine[]; flags: string[] }) =>
    score(join(row.lines), job ? classify(join(row.lines), job) : [], row.flags);
  const beforeEval = evaluate(first);
  const afterEval = evaluate(second);
  const delta = afterEval.score - beforeEval.score;
  const sections = diff(first.lines, second.lines);

  const beforeMap = new Map(beforeEval.keywords.map((k) => [keyOf(k.skill), k]));
  const movedKeywords: MovedKeyword[] = [];
  for (const k of afterEval.keywords) {
    const prev = beforeMap.get(keyOf(k.skill));
    if (!prev) continue;
    if (
      (prev.status === 'missing' && (k.status === 'present' || k.status === 'weak')) ||
      (prev.status === 'weak' && k.status === 'present')
    ) {
      movedKeywords.push({
        skill: k.skill,
        priority: k.priority,
        from: prev.status,
        to: k.status,
      });
    }
  }

  const reasons: string[] = [];
  const toPresent = movedKeywords.filter((m) => m.to === 'present');
  if (toPresent.length > 0) {
    const sample = toPresent
      .slice(0, 4)
      .map((m) => m.skill)
      .join(', ');
    reasons.push(
      `Moved ${toPresent.length} job keyword${toPresent.length > 1 ? 's' : ''} (${sample}) into evidenced resume content.`,
    );
  }
  const toWeak = movedKeywords.filter((m) => m.to === 'weak');
  if (toWeak.length > 0 && toPresent.length === 0) {
    reasons.push(
      `Added ${toWeak.map((m) => m.skill).slice(0, 3).join(', ')} to resume terms; reinforce with project bullets for full credit.`,
    );
  }
  if (sections.some((s) => s.change === 'moved')) {
    reasons.push('Reordered sections so job-relevant experience appears earlier.');
  }
  if (
    afterEval.subScores.keywords !== null &&
    beforeEval.subScores.keywords !== null &&
    afterEval.subScores.keywords > beforeEval.subScores.keywords
  ) {
    reasons.push(
      `Keyword coverage improved from ${beforeEval.subScores.keywords} to ${afterEval.subScores.keywords}.`,
    );
  }
  if (afterEval.subScores.impact > beforeEval.subScores.impact) {
    reasons.push(
      `Impact score rose by +${afterEval.subScores.impact - beforeEval.subScores.impact} pts with stronger wording.`,
    );
  }
  if (afterEval.subScores.structure > beforeEval.subScores.structure) {
    reasons.push(
      `Structure score rose by +${afterEval.subScores.structure - beforeEval.subScores.structure} pts.`,
    );
  }
  if (afterEval.subScores.hygiene > beforeEval.subScores.hygiene) {
    reasons.push(
      `Formatting/hygiene score rose by +${afterEval.subScores.hygiene - beforeEval.subScores.hygiene} pts.`,
    );
  }
  if (reasons.length === 0) {
    reasons.push(
      delta > 0
        ? `ATS score increased by +${delta} points overall.`
        : delta < 0
          ? `ATS score shifted by ${delta} points based on selected edits.`
          : 'No net ATS score change across the compared versions.',
    );
  }

  const matchedSkillsTop3 = [...afterEval.keywords]
    .filter((k) => k.status === 'present')
    .sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'required' ? -1 : 1))
    .slice(0, 3)
    .map((k) => k.skill);

  return {
    before: beforeEval.score,
    after: afterEval.score,
    delta,
    beforeSubScores: beforeEval.subScores,
    afterSubScores: afterEval.subScores,
    movedKeywords,
    reasons,
    jobTitle: job?.title ?? null,
    companyName: job?.company?.name ?? job?.importedCompany ?? null,
    matchedSkillsTop3,
    sections,
  };
}

export async function compare(userId: string, a: string, b: string, explicitJobId?: string) {
  const first = await resolve(userId, a),
    second = await resolve(userId, b);
  const jobId = explicitJobId ?? second.jobId ?? first.jobId;
  const job = jobId ? await jobFor(userId, jobId) : null;
  return buildComparison(first, second, job);
}

export async function compareDraft(
  key: VersionKey,
  acceptedLines: StudioLine[],
  jobId?: string,
) {
  const base = await version(key);
  const job = jobId ? await jobFor(key.userId, jobId) : null;
  const original = parseLines(base.extractedText, base.id);
  return buildComparison(
    { lines: original, flags: base.layoutFlags },
    // The draft is the same uploaded CV, so keep its layout flags: the delta reflects text only.
    { lines: acceptedLines, flags: base.layoutFlags },
    job,
  );
}
export async function plan(userId: string, resumeId: string, jobId?: string, versionId?: string) {
  const resume = await owned(db(), userId, resumeId);
  const id = versionId ?? resume.activeVersionId;
  if (!id) throw missing();
  const [report, code, search, feedback] = await Promise.all([
    analyze({ userId, resumeId, id }, jobId),
    consistency(userId),
    db().savedSearch.findFirst({ where: { userId }, orderBy: { updatedAt: 'desc' } }),
    db().jobFeedback.findFirst({
      where: { userId, kind: 'INTERESTED', job: catalog(userId) },
      include: { job: { select: { title: true } } },
      orderBy: { updatedAt: 'desc' },
    }),
  ]);
  const query = SavedSearchQuerySchema.safeParse(search?.query).data;
  const role = query?.role || query?.q || feedback?.job.title || resume.targetRole;
  const proof = code.items.find((x) => x.status === 'UNCLAIMED_STRENGTH');
  const issues = report.issues.sort((a, b) => b.points - a.points);
  return [
    ...new Set(
      [
        issues[0]?.suggestion,
        report.keywords.some((k) => k.evidence)
          ? 'Review evidence for ' +
            report.keywords
              .filter((k) => k.evidence)
              .map((k) => k.skill)
              .slice(0, 3)
              .join(', ')
          : null,
        proof ? 'Review repository proof for ' + proof.skill + ' before adding it.' : null,
        role ? 'Prioritize verified examples relevant to ' + role + '.' : null,
        ...issues.map((i) => i.suggestion),
        'Check dates and links before exporting.',
      ].filter(Boolean),
    ),
  ].slice(0, 5);
}
