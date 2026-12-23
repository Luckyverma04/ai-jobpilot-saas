import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));
beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort()) {
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
}, 60000);
afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);
const api = request(createApp());
const auth = '/api/v1/auth/';

const password = 'test-only-password';
const signup = (email: string) =>
  api
    .post(auth + 'signup')
    .send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);

import { env } from '../src/config/env.js';
import { recommendation, mentioned, evaluate } from '../src/modules/matching/engine.js';
import {
  JobMatchSchema,
  MatchPageSchema,
  MatchSummarySchema,
  QuickSearchResultSchema,
} from '@jobpilot/shared';
import { docx } from './resumeFixtures.js';
import { allowPersonalAi, removeProvider } from './aiPrivacyHarness.js';
import { CURRENT_AI_CONSENT_VERSION } from '../src/modules/ai/privacy.js';
const completion = vi.hoisted(() => vi.fn());
vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: completion } };
  },
}));
it('uses inclusive bands, distinguishes related tokens, and handles regex chars, synonyms and remote restrictions', () => {
  expect([44, 45, 65, 80].map(recommendation)).toEqual([
    'LOW_MATCH',
    'PARTIAL_MATCH',
    'GOOD_MATCH',
    'STRONG_MATCH',
  ]);
  expect(mentioned('JavaScript', 'Java')).toBe(false);
  expect(mentioned('C++', 'C')).toBe(false);
  expect(mentioned('using c{helper', 'c{')).toBe(false);
  expect(mentioned('c{', 'c{')).toBe(true);
  const byYears = (description: string) =>
    evaluate(
      {
        skills: ['Node', 'Postgres', 'Go', 'K8s', 'Next.js', 'FastAPI', 'LLM', 'RAG'],
        evidence: [],
        titles: ['Backend Engineer'],
        years: 3,
        profileLocation: 'Bengaluru, India',
        resumeVersionId: null,
        preference: {
          jobTitles: ['Backend Engineer'],
          locations: [],
          preferredCountries: ['India'],
          remotePreference: 'REMOTE',
          employmentTypes: [],
          experienceLevels: [],
          minMatchScore: 70,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          includedCompanies: [],
          excludedCompanies: [],
          includedKeywords: [],
          excludedKeywords: [],
          maxApplicationsPerDay: 10,
          searchSchedule: 'MANUAL',
          defaultResumeId: null,
          submissionMode: 'SEARCH_ONLY',
          automationState: 'STOPPED',
        },
      },
      {
        title: 'Backend Engineer',
        description:
          description +
          ' Required: Node.js, PostgreSQL, Golang, Kubernetes, Next.js, FastAPI, LLM, RAG',
        location: 'Remote - US only',
        skills: [
          'Node.js',
          'PostgreSQL',
          'Golang',
          'Kubernetes',
          'Next.js',
          'FastAPI',
          'LLM',
          'RAG',
        ],
        requirements: [],
        salaryCurrency: null,
        salaryMin: null,
        salaryMax: null,
      },
    );
  const synResult = byYears('');
  const aligned = byYears('3–5 yrs of experience.');
  expect(byYears('18–36 months of experience').scoreBreakdown.experience).toBe(100);
  expect(byYears('5–7 years of experience').scoreBreakdown.experience).toBe(0);
  expect(aligned.explanation).toContain('Work history: 3 yr.');
  const senior = byYears('7-8+ yrs experience.');
  expect(aligned.score).toBeGreaterThan(senior.score);
  expect(senior.scoreBreakdown.experience).toBe(0);
  expect(synResult.skillMatchPct).toBe(100);
  expect(synResult.locationMatch).toBe(false);

  // Fixes: "learning" in evidence, Bengaluru/Bangalore synonyms, multi-region Remote - US, India,
  // tech roles inside finance/logistics domains, junk tag filtering, and whyMatched/scoreBreakdown.
  const mlFinanceResult = evaluate(
    {
      skills: ['Python', 'PyTorch', 'TypeScript'],
      evidence: ['Built Machine Learning and Deep Learning pipelines with FastAPI and Docker.'],
      titles: ['Applied AI Engineer', 'SDE'],
      years: 4,
      profileLocation: 'Bangalore, India',
      resumeVersionId: null,
      preference: {
        jobTitles: ['Applied AI Engineer'],
        locations: ['Bangalore'],
        preferredCountries: ['India'],
        remotePreference: 'REMOTE',
        employmentTypes: [],
        experienceLevels: [],
        minMatchScore: 65,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        includedCompanies: [],
        excludedCompanies: [],
        includedKeywords: [],
        excludedKeywords: [],
        maxApplicationsPerDay: 10,
        searchSchedule: 'MANUAL',
        defaultResumeId: null,
        submissionMode: 'SEARCH_ONLY',
        automationState: 'STOPPED',
      },
    },
    {
      title: 'Senior ML Engineer - Finance & Logistics Platform',
      description: 'Required: Machine Learning, Python, PyTorch, FastAPI, Docker.',
      location: 'Remote - US, India (Bengaluru)',
      skills: ['Machine Learning', 'Python', 'FastAPI', 'Remote', 'Full-time', 'SaaS', 'Worldwide'],
      requirements: [],
      salaryCurrency: null,
      salaryMin: null,
      salaryMax: null,
      postedAt: new Date(),
    },
  );
  expect(mlFinanceResult.matchedSkills).toEqual(
    expect.arrayContaining(['Machine Learning', 'Python', 'FastAPI', 'PyTorch', 'Docker']),
  );
  expect(mlFinanceResult.missingSkills).toEqual([]);
  expect(mlFinanceResult.locationMatch).toBe(true);
  expect(mlFinanceResult.score).toBeGreaterThanOrEqual(80);
  expect(mlFinanceResult.whyMatched.length).toBeGreaterThanOrEqual(2);
  expect(mlFinanceResult.scoreBreakdown.skills).toBe(100);
});
it('returns 200 summary with 0 jobs/preferences after resume upload and supports quick-search role matching', async () => {
  const fresh = await signup('fresh-summary@example.org');
  const other = await signup('other-summary@example.org');
  const token = 'Bearer ' + fresh.body.data.accessToken;
  const otherToken = 'Bearer ' + other.body.data.accessToken;
  await api
    .post('/api/v1/jobs/quick-search')
    .set('Authorization', token)
    .send({ role: 'Backend Engineer', autoMatch: true })
    .expect(403);
  await db.user.updateMany({
    where: { id: { in: [fresh.body.data.user.id, other.body.data.user.id] } },
    data: { emailVerified: true },
  });
  const uploaded = await api
    .post('/api/v1/resumes')
    .set('Authorization', token)
    .field('title', 'Full Stack developer')
    .field('isDefault', 'false')
    .attach('file', await docx(), {
      filename: 'full-stack-developer.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    .expect(201);
  const resumeId = uploaded.body.data.id;
  expect(
    (await api.get('/api/v1/jobs/workflow').set('Authorization', token).expect(200)).body.data,
  ).toMatchObject({
    profile: true,
    resume: true,
  });
  const emptySummary = MatchSummarySchema.parse(
    (await api.get('/api/v1/matches/summary').set('Authorization', token).expect(200)).body.data,
  );
  expect(emptySummary).toMatchObject({
    totalMatched: 0,
    strongMatchCount: 0,
    goodMatchCount: 0,
    averageScore: 0,
    availableJobs: 0,
    hasCandidateEvidence: true,
  });
  const emptyFeed = MatchPageSchema.parse(
    (await api.get('/api/v1/matches').set('Authorization', token).expect(200)).body.data,
  );
  expect(emptyFeed.items).toEqual([]);
  await api.post('/api/v1/jobs/quick-search').send({ role: 'Full Stack developer' }).expect(401);
  await api
    .post('/api/v1/jobs/quick-search')
    .set('Authorization', otherToken)
    .send({ role: 'Full Stack developer', resumeId })
    .expect(404);
  const seededSource = await db.jobSource.create({
    data: {
      type: 'GREENHOUSE',
      name: 'Curated Quick Fixture',
      baseUrl: 'https://boards-api.greenhouse.io/v1/boards/fixture/jobs?content=true',
      lastSyncedAt: new Date(),
    },
  });
  await db.job.createMany({
    data: Array.from({ length: 5 }, (_, i) => ({
      sourceId: seededSource.id,
      sourcePlatform: 'GREENHOUSE',
      title: i === 0 ? 'Senior Full Stack Engineer' : 'Operations Coordinator ' + i,
      description: i === 0 ? 'Required skills: TypeScript, React, Node.js' : 'Operations support',
      location: 'Remote',
      skills: i === 0 ? ['TypeScript'] : ['Excel'],
      externalId: 'quick-' + i,
      fingerprint: 'quick-fp-' + i,
      jobUrl: 'https://example.org/quick/' + i,
      applyUrl: 'https://example.org/quick/' + i + '/apply',
    })),
  });
  await db.experience.create({
    data: {
      userId: fresh.body.data.user.id,
      company: 'Fixture',
      title: 'Full Stack Developer',
      startDate: new Date('2023-01-01'),
      endDate: new Date('2024-06-30'),
    },
  });
  const searched = QuickSearchResultSchema.parse(
    (
      await api
        .post('/api/v1/jobs/quick-search')
        .set('Authorization', token)
        .send({ role: 'Full Stack developer', autoMatch: true })
        .expect(200)
    ).body.data,
  );
  expect(searched.discoveredCount).toBeGreaterThanOrEqual(1);
  expect(searched.topJobs[0]?.title).toBe('Senior Full Stack Engineer');
  expect(searched.matchedJobsCount).toBeGreaterThanOrEqual(1);
  const afterSummary = MatchSummarySchema.parse(
    (await api.get('/api/v1/matches/summary').set('Authorization', token).expect(200)).body.data,
  );
  expect(afterSummary.totalMatched).toBeGreaterThanOrEqual(1);
  const page = MatchPageSchema.parse(
    (await api.get('/api/v1/matches?limit=6').set('Authorization', token).expect(200)).body.data,
  );
  expect(page.total).toBe(afterSummary.totalMatched);
  expect(page.minScore).toBe(0);
  expect(page.items[0]?.explanation).toContain('Work history: 1 yr 6 mo.');
  expect(page.items[0]?.scoreBreakdown?.experience).toBe(0);
  await api
    .delete('/api/v1/resumes/' + resumeId)
    .set('Authorization', token)
    .expect(200);
  await db.job.deleteMany({ where: { sourceId: seededSource.id } });
  await db.jobSource.delete({ where: { id: seededSource.id } });
}, 60000);
it('filters out off-domain and non-English postings when searching or matching Full Stack developer', async () => {
  const user = await signup('fullstack-filter@example.org');
  await db.user.update({ where: { id: user.body.data.user.id }, data: { emailVerified: true } });
  const token = 'Bearer ' + user.body.data.accessToken;
  const baseUrl = 'https://www.arbeitnow.com/api/job-board-api';
  const source = await db.jobSource.upsert({
    where: { type_baseUrl: { type: 'ARBEITNOW', baseUrl } },
    create: {
      type: 'ARBEITNOW',
      name: 'Mixed Board Fixture',
      baseUrl,
      lastSyncedAt: new Date(),
    },
    update: { lastSyncedAt: new Date() },
  });
  const postings = [
    {
      title: 'Senior Full Stack Engineer',
      description: 'Build web applications with TypeScript, React, and Node.js. Full-time remote.',
      location: 'Remote',
      skills: ['TypeScript', 'React', 'Node.js'],
    },
    {
      title: 'Full-Stack Developer',
      description: 'JavaScript, PostgreSQL, and React development for global users.',
      location: 'Bengaluru, India · Remote',
      skills: ['JavaScript', 'PostgreSQL', 'React'],
    },
    {
      title: 'SAP Team Lead',
      description: 'Full-time SAP ERP rollout with full benefits and vendor coordination.',
      location: 'Munich',
      skills: ['SAP'],
    },
    {
      title: 'Communications Manager',
      description: 'Full stack of internal communications initiatives.',
      location: 'London',
      skills: ['Communications'],
    },
    {
      title: 'Technicien de maintenance (H/F)',
      description:
        'Nous recherchons un technicien pour la maintenance industrielle en CDI temps plein.',
      location: 'Lyon',
      skills: [],
    },
    {
      title: 'Werkstudent Social Media (m/w/d)',
      description: 'Wir suchen dich für unser Team und deine Aufgaben im Social Media Marketing.',
      location: 'Berlin',
      skills: [],
    },
    {
      title: 'M&A Analyst',
      description: 'Financial modeling and mergers support.',
      location: 'Frankfurt',
      skills: ['Excel'],
    },
  ];
  await db.job.createMany({
    data: postings.map((p, i) => ({
      ...p,
      sourceId: source.id,
      sourcePlatform: 'ARBEITNOW',
      externalId: 'mix-' + i,
      fingerprint: 'mix-fp-' + i,
      jobUrl: 'https://example.org/mix/' + i,
      applyUrl: 'https://example.org/mix/' + i + '/apply',
    })),
  });
  try {
    const searched = QuickSearchResultSchema.parse(
      (
        await api
          .post('/api/v1/jobs/quick-search')
          .set('Authorization', token)
          .send({ role: 'Full Stack developer', autoMatch: true })
          .expect(200)
      ).body.data,
    );
    expect(searched.topJobs.map((j) => j.title).sort()).toEqual([
      'Full-Stack Developer',
      'Senior Full Stack Engineer',
    ]);
    expect(searched.matchedJobsCount).toBe(2);

    const jobsListing = (
      await api
        .get('/api/v1/jobs?q=' + encodeURIComponent('Full Stack developer'))
        .set('Authorization', token)
        .expect(200)
    ).body.data;
    expect(jobsListing.items.map((j: { title: string }) => j.title).sort()).toEqual([
      'Full-Stack Developer',
      'Senior Full Stack Engineer',
    ]);

    const unmatched = QuickSearchResultSchema.parse(
      (
        await api
          .post('/api/v1/jobs/quick-search')
          .set('Authorization', token)
          .send({ role: 'Quantum Robotics Engineer', autoMatch: true })
          .expect(200)
      ).body.data,
    );
    expect(unmatched.matchedJobsCount).toBe(0);
    expect(unmatched.syncWarnings[0]).toMatch(/No exact "Quantum Robotics Engineer" roles matched/);

    const offDomainEval = evaluate(
      {
        skills: ['TypeScript', 'React'],
        evidence: ['Full Stack developer'],
        titles: ['Full Stack developer'],
        years: 3,
        resumeVersionId: null,
        preference: {
          jobTitles: ['Full Stack developer'],
          locations: [],
          preferredCountries: [],
          remotePreference: 'ANY',
          employmentTypes: [],
          experienceLevels: [],
          minMatchScore: 70,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          includedCompanies: [],
          excludedCompanies: [],
          includedKeywords: [],
          excludedKeywords: [],
          maxApplicationsPerDay: 10,
          searchSchedule: 'MANUAL',
          defaultResumeId: null,
          submissionMode: 'SEARCH_ONLY',
          automationState: 'STOPPED',
        },
      },
      {
        title: 'SAP Team Lead',
        description: 'SAP ERP coordination',
        location: 'Munich',
        skills: [],
        requirements: [],
        salaryCurrency: null,
        salaryMin: null,
        salaryMax: null,
      },
    );
    expect(offDomainEval.score).toBeLessThanOrEqual(25);
    expect(offDomainEval.explanation).toContain('Off-domain role');
  } finally {
    await db.job.deleteMany({ where: { sourceId: source.id, externalId: { startsWith: 'mix-' } } });
  }
}, 60000);
it('stores only allowlisted footprints under the authenticated user and restricts reports', async () => {
  const owner = await signup('activity@example.org');
  const token = 'Bearer ' + owner.body.data.accessToken;
  const url = '/api/v1/activity',
    report = '/api/v1/admin/activity';
  const event = { action: 'visit', route: '/jobs' };
  await api.post(url).send(event).expect(401);
  await db.user.update({where:{email:'activity@example.org'},data:{emailVerified:true}});
  await api
    .post(url)
    .set('Authorization', token)
    .send({ ...event, token: 'redacted' })
    .expect(400);
  await api
    .post(url)
    .set('Authorization', token)
    .send({ ...event, route: '/jobs?secret=x' })
    .expect(400);
  await api.post(url).set('Authorization', token).send(event).expect(200);
  await api.get(report).set('Authorization', token).expect(403);
  const previous = env.ADMIN_EMAILS;
  try {
    env.ADMIN_EMAILS = ['activity@example.org'];
    await db.user.update({where:{email:'activity@example.org'},data:{emailVerified:false}});
    await api.get(report).set('Authorization', token).expect(403);
    await db.user.update({ where: { id: owner.body.data.user.id }, data: { emailVerified: true } });
    const data = (
      await api
        .get(report + '?email=activity')
        .set('Authorization', token)
        .expect(200)
    ).body.data;
    expect(data).toMatchObject({
      available: true,
      total: 1,
      routes: { '/jobs': 1 },
      actions: { visit: 1 },
    });
    expect(data.items[0].email).toBe('activity@example.org');
    expect(
      (
        await api
          .get(report + '?email=unrelated')
          .set('Authorization', token)
          .expect(200)
      ).body.data.total,
    ).toBe(0);
  } finally {
    env.ADMIN_EMAILS = previous;
  }
});
it('isolates the feed, scores, saved state and verified model charges', async () => {
  const a = await signup('a@example.org');
  const userId = a.body.data.user.id;
  const A = 'Bearer ' + a.body.data.accessToken;
  const B = 'Bearer ' + (await signup('b@example.org')).body.data.accessToken;
  await db.user.update({where:{email:'b@example.org'},data:{emailVerified:true}});
  // The second user's summary reports AI availability, which needs their own consent.
  await db.userAiConsent.create({
    data: {
      user: { connect: { email: 'b@example.org' } },
      consentedAt: new Date(),
      version: CURRENT_AI_CONSENT_VERSION,
    },
  });
  const url = 'https://example.org/job';
  const source = await db.jobSource.create({
    data: { type: 'GREENHOUSE', name: 'Board', baseUrl: url },
  });
  const job = await db.job.create({
    data: {
      sourceId: source.id,
      sourcePlatform: 'GREENHOUSE',
      title: 'Engineer',
      description: '',
      location: 'Remote',
      skills: ['SQL', 'Java'],
      externalId: '1',
      fingerprint: 'test',
      jobUrl: url,
      applyUrl: url,
    },
  });
  await db.userSkill.createMany({ data: ['sql', 'JavaScript'].map((name) => ({ userId, name })) });
  const path = '/api/v1/matches';
  const item = path + '/' + job.id;
  const score = (body = {}) =>
    api
      .post(path + '/score')
      .set('Authorization', A)
      .send(body);
  const detail = async () =>
    JobMatchSchema.parse((await api.get(item).set('Authorization', A).expect(200)).body.data);
  await api.get(path).expect(401);
  await score().expect(403);
  const coach = () => api.post('/api/v1/coach').set('Authorization', A).send({ topic: 'skills' });
  await coach().expect(403);
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  expect((await score({ userId })).status).toBeGreaterThanOrEqual(400);
  expect((await score().expect(200)).body.data.computed).toBe(1);
  expect(await detail()).toMatchObject({
    userId,
    score: 50,
    skillMatchPct: 50,
    matchedSkills: ['SQL'],
    missingSkills: ['Java'],
    recommendation: 'PARTIAL_MATCH',
    engineMode: 'DETERMINISTIC_FALLBACK',
  });
  expect(completion).not.toHaveBeenCalled();
  expect((await coach().expect(200)).body.data).toMatchObject({ mode: 'local', jobId: job.id });
  expect((await score().expect(200)).body.data.reused).toBe(1);
  await api.get(item).set('Authorization', B).expect(404);
  await api.delete(item).set('Authorization', B).expect(404);
  const summary = async (token: string) =>
    MatchSummarySchema.parse(
      (
        await api
          .get(path + '/summary')
          .set('Authorization', token)
          .expect(200)
      ).body.data,
    );
  const before = await summary(B);
  expect(before.totalMatched).toBe(0);
  await api
    .post('/api/v1/jobs/' + job.id + '/save')
    .set('Authorization', A)
    .expect(200);
  const page = await api
    .get(path + '?remoteOnly=true&savedOnly=true&minScore=0&search=Engineer&sort=SALARY_DESC')
    .set('Authorization', A)
    .expect(200);
  expect(MatchPageSchema.parse(page.body.data).items[0]?.isSaved).toBe(true);
  const key = env.OPENAI_API_KEY;
  const prevPaid = env.ENABLE_PAID_AI_PROVIDERS;
  const prevBudget = env.OPENAI_DAILY_BUDGET;
  try {
    env.OPENAI_API_KEY = 'mock';
    // Personal data: consent plus an approved stored credential.
    await allowPersonalAi(db, [userId], 'openai', { key: 'mock' });
    env.ENABLE_PAID_AI_PROVIDERS = true;
    env.OPENAI_DAILY_BUDGET = 20;
    const response = (strength: string) => ({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: JSON.stringify({ reviews: [{ index: 0, strength, gap: 'Java' }] }) },
        },
      ],
    });
    completion.mockResolvedValueOnce(response('Python')).mockResolvedValueOnce(response('SQL'));
    expect((await score().expect(200)).body.data.creditsUsed).toBe(0);
    expect((await detail()).explanation).not.toContain('Python');
    await score({ forceRecalculate: true }).expect(429); // FREE limit: 3 match runs/day
    await db.subscription.update({ where: { userId }, data: { planCode: 'PRO' } });
    const credits = (await summary(A)).creditsRemaining;
    expect((await score({ forceRecalculate: true }).expect(200)).body.data.creditsUsed).toBe(1);
    expect(await detail()).toMatchObject({ engineMode: 'AI_STRUCTURED', score: 50 });
    expect((await summary(A)).creditsRemaining).toBe(credits - 1);
    completion.mockRejectedValueOnce(new Error('quota'));
    expect((await coach().expect(200)).body.data.mode).toBe('local');
    expect((await summary(A)).creditsRemaining).toBe(credits - 1);
    completion.mockResolvedValueOnce({
      choices: [
        { finish_reason: 'stop', message: { content: JSON.stringify({ index: 0, focus: 'gap' }) } },
      ],
    });
    const plan = (await coach().expect(200)).body.data;
    expect(plan.mode).toBe('guided');
    expect(plan.steps.join(' ')).toContain('Java');
    expect((await summary(A)).creditsRemaining).toBe(credits - 2);
    expect(await summary(B)).toEqual({ ...before, aiEnabled: true });
  } finally {
    env.OPENAI_API_KEY = key;
    await removeProvider(db, 'openai');
    env.ENABLE_PAID_AI_PROVIDERS = prevPaid;
    env.OPENAI_DAILY_BUDGET = prevBudget;
  }
  await db.job.update({
    where: { id: job.id },
    data: { postedAt: new Date(Date.now() - 10 * 86400000) },
  });
  await score().expect(200);
  expect((await detail()).scoreBreakdown.recency).toBe(80);
  await api.delete(item).set('Authorization', A).expect(200);
  await api.get(item).set('Authorization', A).expect(404);
}, 60000);
