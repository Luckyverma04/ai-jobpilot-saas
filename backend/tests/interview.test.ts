import { settings } from '../src/modules/interview/controls.js';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  InterviewDashboardResponseSchema,
  InterviewFeaturesSchema,
  resumeMime,
} from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { clearAiProviderCooldownsForTests } from '../src/modules/ai/provider.js';
import { resetMemoryAiUsageForTests } from '../src/modules/ai/budget.js';
import { docx } from './resumeFixtures.js';
import { allowPersonalAi } from './aiPrivacyHarness.js';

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
const password = 'test-only-password';
const signup = (email: string) =>
  api.post('/api/v1/auth/signup').send({ email, fullName: 'Interview User', password, acceptedTerms: true, termsVersion: '2026-12-v1' }).expect(201);

beforeEach(() => {
  env.ENABLE_INTERVIEW_PREP = false;
});

it('blocks unauthenticated requests and enforces feature flag gating', async () => {
  await api.get('/api/v1/interview/features').expect(401);
  await api.get('/api/v1/interview/dashboard').expect(401);
  await api.post('/api/v1/interview/profile').send({ targetRole: 'Backend Engineer' }).expect(401);

  const user = (await signup('gated@example.org')).body.data;
  const token = 'Bearer ' + user.accessToken;
  await db.user.update({ where: { id: user.user.id }, data: { emailVerified: true } });

  // Feature flags endpoint returns 200 even when disabled so navigation hides safely
  const featRes = await api.get('/api/v1/interview/features').set('Authorization', token).expect(200);
  const feat = InterviewFeaturesSchema.parse(featRes.body.data);
  expect(feat.prepEnabled).toBe(false);

  // Disabled processing endpoints consistently return 403
  await api.get('/api/v1/interview/dashboard').set('Authorization', token).expect(403);
  await api.get('/api/v1/interview/profile').set('Authorization', token).expect(403);
  await api
    .post('/api/v1/interview/profile')
    .set('Authorization', token)
    .send({ targetRole: 'Backend Engineer' })
    .expect(403);
  await api
    .patch('/api/v1/interview/profile/' + randomUUID())
    .set('Authorization', token)
    .send({ targetRole: 'Updated' })
    .expect(403);
  await api.delete('/api/v1/interview/profile/' + randomUUID()).set('Authorization', token).expect(403);
  await api.get('/api/v1/interview/question-sets').set('Authorization', token).expect(403);
  await api.get('/api/v1/interview/sessions').set('Authorization', token).expect(403);
});

it('requires verified email, handles empty state, CRUD, validation, resume deletion, and strict isolation without AI or credit spend', async () => {
  const prevEnable = env.ENABLE_INTERVIEW_PREP;
  const fetchSpy = vi.fn(() => {
    throw new Error('External fetch must never run during Phase 1 interview foundation');
  });
  vi.stubGlobal('fetch', fetchSpy);

  env.ENABLE_INTERVIEW_PREP = true;
  try {
    const userA = (await signup('int-a@example.org')).body.data;
    const userB = (await signup('int-b@example.org')).body.data;
    const tokenA = 'Bearer ' + userA.accessToken;
    const tokenB = 'Bearer ' + userB.accessToken;
    const idA = userA.user.id as string;
    const idB = userB.user.id as string;

    // Unverified user blocked (403)
    await api.get('/api/v1/interview/dashboard').set('Authorization', tokenA).expect(403);
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ targetRole: 'Backend Engineer' })
      .expect(403);

    await db.user.updateMany({
      where: { id: { in: [idA, idB] } },
      data: { emailVerified: true },
    });

    // Empty dashboard with zero fabricated stats
    const emptyDash = InterviewDashboardResponseSchema.parse(
      (await api.get('/api/v1/interview/dashboard').set('Authorization', tokenA).expect(200)).body
        .data,
    );
    expect(emptyDash.features.prepEnabled).toBe(true);
    expect(emptyDash.profiles).toEqual([]);
    expect(emptyDash.resumes).toEqual([]);
    expect(emptyDash.stats).toEqual({
      profileCount: 0,
      questionSetCount: 0,
      sessionCount: 0,
      completedSessionCount: 0,
    });

    // Upload resumes for A and B
    const file = await docx();
    const resA = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenA)
        .field('title', 'Backend Resume')
        .field('isDefault', 'true')
        .attach('file', file, { filename: 'resume.docx', contentType: resumeMime.DOCX })
        .expect(201)
    ).body.data;
    const resB = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenB)
        .field('title', 'Other User Resume')
        .field('isDefault', 'true')
        .attach('file', file, { filename: 'resume.docx', contentType: resumeMime.DOCX })
        .expect(201)
    ).body.data;

    // Cross-user & invalid resume IDs blocked (404 / 400)
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ resumeId: 'not-a-uuid', targetRole: 'Backend Engineer' })
      .expect(400);
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ resumeId: randomUUID(), targetRole: 'Backend Engineer' })
      .expect(404);
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ resumeId: resB.id, targetRole: 'Backend Engineer' })
      .expect(404);

    // Invalid language, difficulty, and forbidden trusted fields rejected (400)
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ targetRole: 'Backend Engineer', preferredLanguage: 'FRENCH' })
      .expect(400);
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ targetRole: 'Backend Engineer', preferredDifficulty: 'EXPERT' })
      .expect(400);
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ targetRole: 'Backend Engineer', userId: idB, score: 100 })
      .expect(400);

    // Valid creation + duplicate prevention (409)
    const createdRes = await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({
        resumeId: resA.id,
        targetRole: 'Backend Engineer',
        preferredLanguage: 'HINGLISH',
        preferredDifficulty: 'INTERMEDIATE',
        experienceLevel: 'MID',
      })
      .expect(201);
    const profileA = createdRes.body.data;
    expect(profileA.resumeId).toBe(resA.id);
    expect(profileA.resumeVersionId).toBe(resA.activeVersionId);
    expect(profileA.preferredLanguage).toBe('HINGLISH');

    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({
        resumeId: resA.id,
        targetRole: '  backend engineer ',
        preferredLanguage: 'HINGLISH',
        preferredDifficulty: 'INTERMEDIATE',
        experienceLevel: 'MID',
      })
      .expect(409);

    // Cross-user read / update / delete blocked (404)
    expect(
      (await api.get('/api/v1/interview/profile').set('Authorization', tokenB).expect(200)).body.data
        .profiles,
    ).toEqual([]);
    await api
      .patch('/api/v1/interview/profile/' + profileA.id)
      .set('Authorization', tokenB)
      .send({ targetRole: 'Hijacked Role' })
      .expect(404);
    await api
      .delete('/api/v1/interview/profile/' + profileA.id)
      .set('Authorization', tokenB)
      .expect(404);

    // Valid update
    const updated = (
      await api
        .patch('/api/v1/interview/profile/' + profileA.id)
        .set('Authorization', tokenA)
        .send({ targetRole: 'Staff Backend Engineer', preferredDifficulty: 'ADVANCED' })
        .expect(200)
    ).body.data;
    expect(updated.targetRole).toBe('Staff Backend Engineer');
    expect(updated.preferredDifficulty).toBe('ADVANCED');

    // Database composite ownership constraint blocks cross-user references
    await expect(
      db.interviewSession.create({
        data: {
          userId: idB,
          interviewProfileId: profileA.id,
        },
      }),
    ).rejects.toThrow();

    // Seed sessions & question sets to test pagination and isolation
    const qSetA = await db.interviewQuestionSet.create({
      data: {
        userId: idA,
        interviewProfileId: profileA.id,
        title: 'Node & Postgres Prep',
        category: 'TECHNICAL',
        difficulty: 'INTERMEDIATE',
        inputHash: 'hash-1',
      },
    });
    const qSetA2 = await db.interviewQuestionSet.create({
      data: {
        userId: idA,
        interviewProfileId: profileA.id,
        title: 'System Design Basics',
        category: 'SYSTEM_DESIGN',
        difficulty: 'ADVANCED',
        inputHash: 'hash-2',
      },
    });
    await db.interviewQuestionSet.create({
      data: {
        userId: idB,
        title: 'User B Private Set',
        category: 'HR',
        difficulty: 'BEGINNER',
        inputHash: 'hash-b',
      },
    });

    const sessionA1 = await db.interviewSession.create({
      data: { userId: idA, questionSetId: qSetA.id, interviewProfileId: profileA.id, status: 'IN_PROGRESS' },
    });
    await db.interviewSession.create({
      data: { userId: idA, questionSetId: qSetA2.id, interviewProfileId: profileA.id, status: 'COMPLETED' },
    });
    await db.interviewSession.create({
      data: { userId: idB, status: 'CREATED' },
    });

    // Pagination & cross-user session isolation
    const pagedSets = (
      await api
        .get('/api/v1/interview/question-sets?page=1&limit=1')
        .set('Authorization', tokenA)
        .expect(200)
    ).body.data;
    expect(pagedSets.items).toHaveLength(1);
    expect(pagedSets.total).toBe(2);
    expect(pagedSets.hasMore).toBe(true);

    const pagedSessions = (
      await api
        .get('/api/v1/interview/sessions?page=2&limit=1')
        .set('Authorization', tokenA)
        .expect(200)
    ).body.data;
    expect(pagedSessions.items).toHaveLength(1);
    expect(pagedSessions.total).toBe(2);
    expect(pagedSessions.hasMore).toBe(false);

    await api
      .get('/api/v1/interview/sessions/' + sessionA1.id)
      .set('Authorization', tokenB)
      .expect(404);
    await api
      .get('/api/v1/interview/sessions/' + sessionA1.id)
      .set('Authorization', tokenA)
      .expect(200);

    // Deleting referenced resume preserves interview profile and sets resumeId = null
    await api.delete('/api/v1/resumes/' + resA.id).set('Authorization', tokenA).expect(200);
    await api
      .post('/api/v1/interview/profile')
      .set('Authorization', tokenA)
      .send({ resumeId: resA.id, targetRole: 'Deleted Resume Test' })
      .expect(404);
    const profilesAfterResumeDelete = (
      await api.get('/api/v1/interview/profile').set('Authorization', tokenA).expect(200)
    ).body.data.profiles;
    expect(profilesAfterResumeDelete).toHaveLength(1);
    expect(profilesAfterResumeDelete[0].resumeId).toBeNull();

    // Deleting profile detaches historical sessions cleanly instead of erasing history
    await api.delete('/api/v1/interview/profile/' + profileA.id).set('Authorization', tokenA).expect(200);
    const remainingSessions = (
      await api.get('/api/v1/interview/sessions').set('Authorization', tokenA).expect(200)
    ).body.data;
    expect(remainingSessions.total).toBe(2);

    // Privacy-safe activity recorded without leaking sensitive text
    const activities = await db.workspaceActivity.findMany({ where: { userId: idA, route: '/interview' } });
    expect(activities.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'INTERVIEW_DASHBOARD_VIEWED',
        'INTERVIEW_PROFILE_CREATED',
        'INTERVIEW_PROFILE_UPDATED',
        'INTERVIEW_PROFILE_DELETED',
      ]),
    );

    // Zero AI calls and zero user AI credits deducted (3 untouched)
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(3);
  } finally {
    env.ENABLE_INTERVIEW_PREP = prevEnable;
    vi.unstubAllGlobals();
  }
});

it('supports serverless entry import cleanly', async () => {
  const mod = await import('../../api/index.mjs');
  expect(typeof mod.default).toBe('function');
  const h = await request(mod.default).get('/health');
  expect(h.status).toBe(200);
});

it('extracts categorized evidence, projects, learning skills, internships, caches by hash, and keeps user corrections separate (Phase 2)', async () => {
  const prevEnable = env.ENABLE_INTERVIEW_PREP;
  const fetchSpy = vi.fn(() => {
    throw new Error('External fetch must never run during deterministic Phase 2 intelligence extraction');
  });
  vi.stubGlobal('fetch', fetchSpy);
  env.ENABLE_INTERVIEW_PREP = true;

  try {
    const userA = (await signup('intel-a@example.org')).body.data;
    const userB = (await signup('intel-b@example.org')).body.data;
    const tokenA = 'Bearer ' + userA.accessToken;
    const tokenB = 'Bearer ' + userB.accessToken;
    const idA = userA.user.id as string;
    const idB = userB.user.id as string;

    await db.user.updateMany({
      where: { id: { in: [idA, idB] } },
      data: { emailVerified: true },
    });

    const file = await docx();
    const resA = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenA)
        .field('title', 'Full Stack Resume')
        .field('isDefault', 'true')
        .attach('file', file, { filename: 'resume.docx', contentType: resumeMime.DOCX })
        .expect(201)
    ).body.data;

    await api
      .put(`/api/v1/resumes/${resA.id}/versions/${resA.activeVersionId}/parsed-data`)
      .set('Authorization', tokenA)
      .send({
        structuredData: {
          basics: {
            fullName: 'Priya Nair',
            email: 'intel-a@example.org',
            phone: null,
            location: 'Bengaluru, India',
            linkedinUrl: null,
            githubUrl: null,
            portfolioUrl: null,
            summary: 'Backend developer experienced in Node.js and PostgreSQL; currently learning Kubernetes.',
          },
          skills: [
            { name: 'TypeScript', category: 'Language', proficiency: null, yearsOfExperience: null },
            { name: 'Redis', category: 'Database', proficiency: null, yearsOfExperience: null },
            { name: 'Kubernetes', category: 'Tool', proficiency: 'Currently learning', yearsOfExperience: null },
          ],
          experience: [
            {
              company: 'Acme Pay',
              title: 'Software Engineer',
              location: 'Bengaluru',
              startDate: '2024-01',
              endDate: null,
              current: true,
              bullets: ['Built distributed API endpoints using TypeScript and PostgreSQL, reduced latency by 35%.'],
            },
            {
              company: 'Startup Labs',
              title: 'Backend Engineering Intern',
              location: 'Remote',
              startDate: '2023-05',
              endDate: '2023-08',
              current: false,
              bullets: ['Implemented webhook retry worker.'],
            },
          ],
          education: [
            {
              institution: 'NIT Karnataka',
              degree: 'B.Tech',
              fieldOfStudy: 'Computer Science',
              startDate: '2019-08',
              endDate: '2023-05',
              current: false,
              grade: null,
            },
          ],
          projects: [
            {
              name: 'RateGuard Gateway',
              description:
                'Used Redis for distributed rate limiting and PostgreSQL audit logs. Handled race conditions via atomic Lua/transactions.',
              technologies: ['Redis', 'PostgreSQL', 'Node.js'],
              url: null,
            },
          ],
          certifications: [
            { name: 'AWS Certified Cloud Practitioner', issuer: 'AWS', issueDate: '2024-02', credentialId: null },
          ],
          totalYearsExperience: 1.5,
        },
      })
      .expect(200);

    const profileA = (
      await api
        .post('/api/v1/interview/profile')
        .set('Authorization', tokenA)
        .send({ resumeId: resA.id, targetRole: 'Backend Engineer' })
        .expect(201)
    ).body.data;

    // Initial analysis runs deterministically & extracts categorized evidence + projects + internships
    const firstRun = (
      await api
        .post('/api/v1/interview/profile/analyze')
        .set('Authorization', tokenA)
        .send({ profileId: profileA.id })
        .expect(200)
    ).body.data;

    expect(firstRun.cached).toBe(false);
    const intel = firstRun.profile.intelligence;
    expect(intel).toBeTruthy();
    expect(intel.categorizedSkills.languages).toContain('TypeScript');
    expect(intel.categorizedSkills.databases).toEqual(expect.arrayContaining(['Redis', 'PostgreSQL']));
    expect(intel.categorizedSkills.cloudPlatforms).toContain('AWS');

    // Redis has PROJECT evidence, Kubernetes is strictly marked LEARNING (not experienced!)
    const redisEv = intel.technologyEvidence.find((t: { canonicalKey: string }) => t.canonicalKey === 'redis');
    expect(redisEv.evidenceType).toBe('PROJECT');
    expect(redisEv.proficiency).toBe('DEMONSTRATED');

    const k8sEv = intel.technologyEvidence.find((t: { canonicalKey: string }) => t.canonicalKey === 'kubernetes');
    expect(k8sEv.proficiency).toBe('LEARNING');
    expect(k8sEv.isLearningOnly).toBe(true);

    // Internships separated from regular employment & projects extracted with interview topics
    expect(intel.employmentHistory).toHaveLength(1);
    expect(intel.internships).toHaveLength(1);
    expect(intel.projects).toHaveLength(1);
    expect(intel.projects[0].title).toBe('RateGuard Gateway');
    expect(intel.projects[0].possibleInterviewTopics.length).toBeGreaterThan(0);
    expect(intel.achievements.some((a: string) => a.includes('35%'))).toBe(true);

    // Re-running on unchanged resume reuses cached analysis
    const secondRun = (
      await api
        .post('/api/v1/interview/profile/analyze')
        .set('Authorization', tokenA)
        .send({ profileId: profileA.id })
        .expect(200)
    ).body.data;
    expect(secondRun.cached).toBe(true);

    // Force refresh recomputes explicitly
    const forcedRun = (
      await api
        .post('/api/v1/interview/profile/analyze')
        .set('Authorization', tokenA)
        .send({ profileId: profileA.id, forceRefresh: true })
        .expect(200)
    ).body.data;
    expect(forcedRun.cached).toBe(false);

    // User corrections saved separately without overwriting original resume evidence
    const corrected = (
      await api
        .patch(`/api/v1/interview/profile/${profileA.id}/corrections`)
        .set('Authorization', tokenA)
        .send({
          professionalSummary: 'Edited summary emphasizing distributed systems.',
          learningSkillKeys: ['aws'],
          removedSkillKeys: [],
          addedSkills: [{ name: 'GraphQL', category: 'CONCEPT', proficiency: 'PRACTICED' }],
        })
        .expect(200)
    ).body.data;

    expect(corrected.userCorrections.professionalSummary).toBe('Edited summary emphasizing distributed systems.');
    expect(corrected.userCorrections.learningSkillKeys).toEqual(['aws']);
    // Original extracted intelligence remains untouched!
    expect(corrected.intelligence.professionalSummary).toContain('Backend developer experienced');

    // Cross-user analyze & corrections blocked (404)
    await api
      .post('/api/v1/interview/profile/analyze')
      .set('Authorization', tokenB)
      .send({ profileId: profileA.id })
      .expect(404);
    await api
      .patch(`/api/v1/interview/profile/${profileA.id}/corrections`)
      .set('Authorization', tokenB)
      .send({ professionalSummary: 'Hijacked' })
      .expect(404);

    // Privacy-safe activity & zero external AI calls / credit charges
    const activities = await db.workspaceActivity.findMany({ where: { userId: idA, route: '/interview' } });
    expect(activities.map((a) => a.action)).toEqual(
      expect.arrayContaining(['INTERVIEW_PROFILE_ANALYZED', 'INTERVIEW_CORRECTIONS_SAVED']),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(3);
  } finally {
    env.ENABLE_INTERVIEW_PREP = prevEnable;
    vi.unstubAllGlobals();
  }
});

it('generates grounded deterministic & AI-batched questions, caches by tenant hash, enforces cross-user isolation, and falls back safely without charging credits', async () => {
  const prevEnable = env.ENABLE_INTERVIEW_PREP;
  const prevAi = env.ENABLE_INTERVIEW_AI;
  const prevGeminiKey = env.GEMINI_API_KEY;
  const prevPriority = env.AI_PROVIDER_PRIORITY;
  const prevDailyBatches = env.INTERVIEW_FREE_AI_BATCHES_PER_DAY;
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_AI = false;

  try {
    const userA = (await signup('qgen-a@example.org')).body.data;
    const userB = (await signup('qgen-b@example.org')).body.data;
    const idA = userA.user.id;
    // This multi-scenario fixture exceeds the default free allowance.
    const policy=settings(); policy.FREE.questions=100;
    await db.adminAuditEvent.create({data:{adminUserId:idA,action:'INTERVIEW_POLICY',targetType:'INTERVIEW',targetId:'global',summary:'fixture allowances',metadata:policy}});
    const idB = userB.user.id;
    await db.user.updateMany({
      where: { id: { in: [idA, idB] } },
      data: { emailVerified: true },
    });
    const tokenA = `Bearer ${userA.accessToken}`;
    const tokenB = `Bearer ${userB.accessToken}`;

    const fileA = await docx();
    const resA = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenA)
        .field('title', 'Arjun Backend Resume')
        .field('isDefault', 'true')
        .attach('file', fileA, {
          filename: 'arjun-qgen.docx',
          contentType: resumeMime.DOCX,
        })
        .expect(201)
    ).body.data;

    await api
      .put(`/api/v1/resumes/${resA.id}/versions/${resA.activeVersionId}/parsed-data`)
      .set('Authorization', tokenA)
      .send({
        structuredData: {
          basics: {
            fullName: 'Arjun Verma',
            email: 'qgen-a@example.org',
            phone: null,
            location: 'Bengaluru, India',
            linkedinUrl: null,
            githubUrl: null,
            portfolioUrl: null,
            summary: 'Built APIs with Node.js, PostgreSQL, and Redis.',
          },
          skills: [
            { name: 'Node.js', category: 'Backend', proficiency: null, yearsOfExperience: 2 },
            { name: 'PostgreSQL', category: 'Database', proficiency: null, yearsOfExperience: 2 },
            { name: 'Redis', category: 'Database', proficiency: null, yearsOfExperience: 2 },
            { name: 'Kubernetes', category: 'Tool', proficiency: 'Currently learning', yearsOfExperience: null },
            { name: 'GraphQL', category: 'Backend', proficiency: 'Currently learning', yearsOfExperience: null },
          ],
          experience: [
            {
              company: 'FinStack',
              title: 'Backend Engineer',
              location: 'Bengaluru',
              startDate: '2024-01',
              endDate: null,
              current: true,
              bullets: ['Built distributed APIs with Node.js, Redis, and PostgreSQL.'],
            },
          ],
          education: [
            {
              institution: 'IIIT Bangalore',
              degree: 'B.Tech',
              fieldOfStudy: 'CS',
              startDate: '2019-08',
              endDate: '2023-05',
              current: false,
              grade: null,
            },
          ],
          projects: [
            {
              name: 'PulseQueue',
              description:
                'Distributed Webhook Router using Node.js, Redis locks, and PostgreSQL outbox tables for idempotent retries.',
              technologies: ['Node.js', 'Redis', 'PostgreSQL'],
              url: null,
            },
          ],
          certifications: [],
          totalYearsExperience: 2,
        },
      })
      .expect(200);

    const profA = (
      await api
        .post('/api/v1/interview/profile')
        .set('Authorization', tokenA)
        .send({
          resumeId: resA.id,
          targetRole: 'Backend Engineer',
          preferredDifficulty: 'INTERMEDIATE',
          preferredLanguage: 'ENGLISH',
        })
        .expect(201)
    ).body.data;

    const analyzedA = (
      await api
        .post('/api/v1/interview/profile/analyze')
        .set('Authorization', tokenA)
        .send({ profileId: profA.id })
        .expect(200)
    ).body.data;
    const projectId = analyzedA.profile.intelligence.projects[0]?.id;
    expect(projectId).toBeTruthy();

    // Shared catalog job + private cross-user job
    const jobSource = await db.jobSource.create({
      data: {
        name: 'Interview Test Source',
        type: 'GREENHOUSE',
        baseUrl: `https://boards-api.greenhouse.io/v1/boards/interviewtest-${randomUUID().slice(0, 6)}`,
      },
    });
    const companyRow = await db.company.create({
      data: {
        name: 'Acme Cloud',
        normalizedName: `acme-cloud-${randomUUID().slice(0, 6)}`,
      },
    });
    const sharedJob = await db.job.create({
      data: {
        sourceId: jobSource.id,
        companyId: companyRow.id,
        sourcePlatform: 'GREENHOUSE',
        externalId: `pub-${randomUUID()}`,
        fingerprint: `fp-pub-${randomUUID()}`,
        title: 'Backend Engineer (Platform)',
        location: 'Bengaluru, India',
        description: 'Build distributed services with Node.js, PostgreSQL, Redis, and Kafka.',
        skills: ['Node.js', 'PostgreSQL', 'Kafka'],
        jobUrl: 'https://example.org/jobs/platform',
        applyUrl: 'https://example.org/jobs/platform/apply',
        isExpired: false,
      },
    });
    const privateJobB = await db.job.create({
      data: {
        sourceId: jobSource.id,
        sourcePlatform: 'MANUAL_IMPORT',
        externalId: `priv-${randomUUID()}`,
        fingerprint: `fp-priv-${randomUUID()}`,
        title: 'Confidential Staff Role',
        importedCompany: 'Secret Labs',
        location: 'Remote',
        description: 'Private imported role description.',
        skills: ['Go'],
        jobUrl: 'https://example.org/jobs/secret',
        applyUrl: 'https://example.org/jobs/secret/apply',
        importedById: idB,
        isExpired: false,
      },
    });

    // Cross-user private job access must be blocked (404)
    await api
      .post('/api/v1/interview/questions/generate')
      .set('Authorization', tokenA)
      .send({ interviewProfileId: profA.id, jobId: privateJobB.id, count: 3 })
      .expect(404);

    // Stub fetch so unexpected external AI calls fail loudly
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    // 1. Deterministic generation grounded in project, skills, learning skill & shared job gap (Kafka)
    const gen1 = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          projectId,
          jobId: sharedJob.id,
          category: 'PROJECT',
          difficulty: 'INTERMEDIATE',
          count: 5,
          useAi: false,
        })
        .expect(201)
    ).body.data;

    expect(gen1.cached).toBe(false);
    expect(gen1.aiPersonalized).toBe(false);
    expect(gen1.creditCharged).toBe(0);
    expect(gen1.questions).toHaveLength(5);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Verify no invented seniority for learning skill & gap is explicitly labeled missing evidence if included
    const learningQuestions = gen1.questions.filter((q: { topic: string }) =>
      /kubernetes|graphql/i.test(q.topic),
    );
    for (const lq of learningQuestions) {
      expect(lq.difficulty).toBe('BEGINNER');
    }

    // 2. Repeat identical request hits tenant cache cleanly
    const genCached = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          projectId,
          jobId: sharedJob.id,
          category: 'PROJECT',
          difficulty: 'INTERMEDIATE',
          count: 5,
          useAi: false,
        })
        .expect(201)
    ).body.data;
    expect(genCached.cached).toBe(true);
    expect(genCached.questionSet.id).toBe(gen1.questionSet.id);
    expect(genCached.creditCharged).toBe(0);

    // 3. forceRegenerate creates distinct questions without returning exact duplicates
    const genRegen = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          category: 'TECHNICAL',
          questionGroups: ['TECHNICAL_FUNDAMENTALS', 'DATABASE_DESIGN', 'SECURITY'],
          difficulty: 'INTERMEDIATE',
          count: 4,
          forceRegenerate: true,
        })
        .expect(201)
    ).body.data;
    expect(genRegen.cached).toBe(false);
    expect(genRegen.questions.length).toBeGreaterThan(0);

    // 4. Filter, bookmark & mark practiced + cross-user isolation
    const qFirst = gen1.questions[0];
    await api
      .patch(`/api/v1/interview/questions/${qFirst.id}`)
      .set('Authorization', tokenB)
      .send({ isBookmarked: true })
      .expect(404);

    const updatedQ = (
      await api
        .patch(`/api/v1/interview/questions/${qFirst.id}`)
        .set('Authorization', tokenA)
        .send({ isBookmarked: true, practiced: true })
        .expect(200)
    ).body.data;
    expect(updatedQ.isBookmarked).toBe(true);
    expect(updatedQ.practiceCount).toBe(1);
    expect(updatedQ.practicedAt).toBeTruthy();

    const bookmarkedPage = (
      await api
        .get('/api/v1/interview/questions')
        .set('Authorization', tokenA)
        .query({ bookmarkedOnly: 'true', resumeId: resA.id })
        .expect(200)
    ).body.data;
    expect(bookmarkedPage.items).toHaveLength(1);
    expect(bookmarkedPage.items[0].id).toBe(qFirst.id);

    const unansweredPage = (
      await api
        .get('/api/v1/interview/questions')
        .set('Authorization', tokenA)
        .query({ unansweredOnly: 'true' })
        .expect(200)
    ).body.data;
    expect(unansweredPage.items.some((q: { id: string }) => q.id === qFirst.id)).toBe(false);

    // 5. AI disabled flag falls back safely with 0 credits
    const disabledAiRes = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          category: 'HR',
          count: 3,
          useAi: true,
          forceRegenerate: true,
        })
        .expect(201)
    ).body.data;
    expect(disabledAiRes.aiPersonalized).toBe(false);
    expect(disabledAiRes.creditCharged).toBe(0);
    expect(disabledAiRes.fallbackReason).toContain('disabled');

    // 6. Enable Interview AI + Gemini test mock -> invalid JSON fails safely without charging credits
    clearAiProviderCooldownsForTests();
    resetMemoryAiUsageForTests();
    env.ENABLE_INTERVIEW_AI = true;
    env.GEMINI_API_KEY = 'test-only-gemini-key';
    env.AI_PROVIDER_PRIORITY = ['gemini'];
    env.INTERVIEW_FREE_AI_BATCHES_PER_DAY = 1;
    // Interview questions use personal data: consent plus an approved stored key.
    await allowPersonalAi(db, [idA, idB], 'gemini', { key: 'test-only-gemini-key' });

    fetchSpy.mockResolvedValueOnce(
      Response.json({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{not-valid-json' }] } }],
      }),
    );

    const invalidAiRes = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          category: 'SYSTEM_DESIGN',
          count: 3,
          useAi: true,
          forceRegenerate: true,
        })
        .expect(201)
    ).body.data;
    expect(invalidAiRes.aiPersonalized).toBe(false);
    expect(invalidAiRes.creditCharged).toBe(0);
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(3);

    // Clear provider cooldown triggered by simulated invalid AI output before testing valid AI batch
    clearAiProviderCooldownsForTests();

    // 7. Valid AI batch charges exactly 1 credit, then 2nd attempt hits daily 1/day cap & falls back!
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    questions: [
                      {
                        questionText:
                          'In PulseQueue, how did you coordinate Redis lock TTLs against PostgreSQL outbox commits?',
                        category: 'PROJECT',
                        questionGroup: 'PROJECT_IMPLEMENTATION',
                        topic: 'Redis + PostgreSQL',
                        difficulty: 'INTERMEDIATE',
                        expectedConcepts: ['Lock expiration', 'Idempotency key', 'Outbox pattern'],
                        followUpQuestions: ['What happens if the worker pauses past lock TTL?'],
                        groundedSourceLabel: 'PulseQueue',
                        answerGuidance: ['Explain fencing tokens or idempotent database constraints.'],
                        estimatedAnswerSeconds: 120,
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    );

    const validAiRes = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          projectId,
          category: 'BEHAVIORAL',
          count: 1,
          useAi: true,
          forceRegenerate: true,
        })
        .expect(201)
    ).body.data;
    expect(validAiRes.aiPersonalized).toBe(true);
    expect(validAiRes.creditCharged).toBe(1);
    expect(validAiRes.questions[0].questionText).toContain('PulseQueue');
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(2);

    // 2nd AI call same day hits daily 1/day cap before hitting external fetch
    const callsBeforeCap = fetchSpy.mock.calls.length;
    const cappedAiRes = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', tokenA)
        .send({
          interviewProfileId: profA.id,
          category: 'HR',
          count: 2,
          useAi: true,
          forceRegenerate: true,
        })
        .expect(201)
    ).body.data;
    expect(cappedAiRes.aiPersonalized).toBe(false);
    expect(cappedAiRes.creditCharged).toBe(0);
    expect(cappedAiRes.fallbackReason).toContain('1/day');
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeCap);
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(2);

    // Privacy-safe activity tracking recorded
    const qActivities = await db.workspaceActivity.findMany({ where: { userId: idA } });
    expect(qActivities.map((a) => a.action)).toEqual(
      expect.arrayContaining(['INTERVIEW_QUESTIONS_GENERATED', 'INTERVIEW_QUESTION_UPDATED']),
    );
  } finally {
    env.ENABLE_INTERVIEW_PREP = prevEnable;
    env.ENABLE_INTERVIEW_AI = prevAi;
    env.GEMINI_API_KEY = prevGeminiKey;
    env.AI_PROVIDER_PRIORITY = prevPriority;
    await db.adminAuditEvent.deleteMany({where:{summary:'fixture allowances'}});
    env.INTERVIEW_FREE_AI_BATCHES_PER_DAY = prevDailyBatches;
    vi.unstubAllGlobals();
  }
});

it('builds grounded job skill-gap prep reports, isolates private jobs/resumes, keeps logistics separate, and prepares manual JDs cleanly', async () => {
  const prevEnable = env.ENABLE_INTERVIEW_PREP;
  env.ENABLE_INTERVIEW_PREP = true;

  try {
    const userA = (await signup('jobprep-a@example.org')).body.data;
    const userB = (await signup('jobprep-b@example.org')).body.data;
    const idA = userA.user.id as string;
    const idB = userB.user.id as string;
    await db.user.updateMany({
      where: { id: { in: [idA, idB] } },
      data: { emailVerified: true },
    });
    const tokenA = `Bearer ${userA.accessToken}`;
    const tokenB = `Bearer ${userB.accessToken}`;

    const resA = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenA)
        .field('title', 'Priya Platform Resume')
        .field('isDefault', 'true')
        .attach('file', await docx(), { filename: 'priya-prep.docx', contentType: resumeMime.DOCX })
        .expect(201)
    ).body.data;

    await api
      .put(`/api/v1/resumes/${resA.id}/versions/${resA.activeVersionId}/parsed-data`)
      .set('Authorization', tokenA)
      .send({
        structuredData: {
          basics: {
            fullName: 'Priya Nair',
            email: 'jobprep-a@example.org',
            phone: null,
            location: 'Bengaluru, India',
            linkedinUrl: null,
            githubUrl: null,
            portfolioUrl: null,
            summary: 'Backend developer with Node.js and PostgreSQL; currently learning Kubernetes.',
          },
          skills: [
            { name: 'Node.js', category: 'Backend', proficiency: null, yearsOfExperience: 2 },
            { name: 'PostgreSQL', category: 'Database', proficiency: null, yearsOfExperience: 2 },
            { name: 'Redis', category: 'Database', proficiency: null, yearsOfExperience: 1 },
            { name: 'Kubernetes', category: 'Cloud', proficiency: 'Currently learning', yearsOfExperience: null },
          ],
          experience: [
            {
              company: 'RazorPay Demo',
              title: 'Backend Engineer',
              location: 'Bengaluru',
              startDate: '2024-01',
              endDate: null,
              current: true,
              bullets: ['Built Node.js and PostgreSQL settlement services.'],
            },
          ],
          education: [],
          projects: [
            {
              name: 'OrderStream',
              description: 'Processed idempotent payment events with Node.js, Redis, and PostgreSQL.',
              technologies: ['Node.js', 'Redis', 'PostgreSQL'],
              url: null,
            },
          ],
          certifications: [],
          totalYearsExperience: 2,
        },
      })
      .expect(200);

    const resB = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenB)
        .field('title', 'Other User Resume')
        .attach('file', await docx(), { filename: 'other.docx', contentType: resumeMime.DOCX })
        .expect(201)
    ).body.data;

    const profA = (
      await api
        .post('/api/v1/interview/profile')
        .set('Authorization', tokenA)
        .send({ resumeId: resA.id, targetRole: 'Backend Developer' })
        .expect(201)
    ).body.data;
    await api
      .post('/api/v1/interview/profile/analyze')
      .set('Authorization', tokenA)
      .send({ profileId: profA.id })
      .expect(200);

    const src = await db.jobSource.create({
      data: {
        name: 'JobPrep Test Source',
        type: 'GREENHOUSE',
        baseUrl: `https://boards-api.greenhouse.io/v1/boards/jobprep-${randomUUID().slice(0, 6)}`,
      },
    });
    const companyRow = await db.company.create({
      data: { name: 'Fintech Co', normalizedName: `fintech-co-${randomUUID().slice(0, 6)}` },
    });
    const publicJob = await db.job.create({
      data: {
        sourceId: src.id,
        companyId: companyRow.id,
        sourcePlatform: 'GREENHOUSE',
        externalId: `jp-pub-${randomUUID()}`,
        fingerprint: `fp-jp-pub-${randomUUID()}`,
        title: 'Backend Developer',
        location: 'Hyderabad, India',
        description:
          'Design resilient APIs with Node.js, PostgreSQL, Redis, Kubernetes, and Kafka event pipelines. 2-4 years experience.',
        skills: ['Node.js', 'PostgreSQL', 'Redis', 'Kubernetes', 'Kafka'],
        requirements: ['Experience designing PostgreSQL schemas and Redis caching'],
        jobUrl: 'https://example.org/jobs/backend-dev',
        applyUrl: 'https://example.org/jobs/backend-dev/apply',
        isExpired: false,
      },
    });
    const privateJobB = await db.job.create({
      data: {
        sourceId: src.id,
        sourcePlatform: 'MANUAL_IMPORT',
        externalId: `jp-priv-${randomUUID()}`,
        fingerprint: `fp-jp-priv-${randomUUID()}`,
        title: 'Private Stealth Role',
        importedCompany: 'Stealth',
        location: 'Remote',
        description: 'Private description for User B only.',
        skills: ['Rust'],
        jobUrl: 'https://manual.invalid/prep/b',
        applyUrl: 'https://manual.invalid/prep/b',
        importedById: idB,
        isExpired: false,
      },
    });

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    // Cross-user private job and cross-user resume access must fail (404)
    await api.get(`/api/v1/interview/jobs/${privateJobB.id}/prep`).set('Authorization', tokenA).expect(404);
    await api
      .get(`/api/v1/interview/jobs/${publicJob.id}/prep`)
      .set('Authorization', tokenA)
      .query({ resumeId: resB.id })
      .expect(404);

    // GET prep report reuses evaluate() & separates strengths, learning revisions, missing evidence, and logistics
    const report = (
      await api
        .get(`/api/v1/interview/jobs/${publicJob.id}/prep`)
        .set('Authorization', tokenA)
        .query({ resumeId: resA.id })
        .expect(200)
    ).body.data;

    expect(report.job.id).toBe(publicJob.id);
    expect(report.selectedResume.id).toBe(resA.id);
    expect(report.strongEvidence.map((s: { name: string }) => s.name)).toEqual(
      expect.arrayContaining(['Node.js', 'PostgreSQL', 'Redis']),
    );
    expect(report.needsRevision.some((s: { name: string }) => /kubernetes/i.test(s.name))).toBe(true);
    expect(report.missingEvidence.some((s: { name: string }) => /kafka/i.test(s.name))).toBe(true);
    expect(report.logisticsNotes.map((l: { dimension: string }) => l.dimension)).toEqual(
      expect.arrayContaining(['LOCATION', 'SALARY', 'EXPERIENCE']),
    );
    expect(report.relevantProjects[0].title).toBe('OrderStream');
    expect(report.recommendedPreparationOrder.length).toBeGreaterThanOrEqual(3);
    expect(fetchSpy).not.toHaveBeenCalled();

    // POST generates job-specific deterministic questions cleanly (0 credits)
    const generatedPrep = (
      await api
        .post(`/api/v1/interview/jobs/${publicJob.id}/prep`)
        .set('Authorization', tokenA)
        .send({ resumeId: resA.id, difficulty: 'INTERMEDIATE', count: 4, useAi: false })
        .expect(201)
    ).body.data;
    expect(generatedPrep.creditCharged).toBe(0);
    expect(generatedPrep.report.linkedQuestionSet.jobId).toBe(publicJob.id);
    expect(generatedPrep.report.potentialQuestions.length).toBeGreaterThan(0);

    // Manual JD input rejects SSRF/unsafe localhost applyUrl, creates private job cleanly, and stays isolated
    await api
      .post('/api/v1/interview/jobs/manual')
      .set('Authorization', tokenA)
      .send({
        title: 'Backend Engineer',
        companyName: 'Unsafe Test',
        applyUrl: 'http://127.0.0.1:8080/internal',
        description: 'Requires Node.js, PostgreSQL, Redis, and scalable microservice APIs.',
      })
      .expect(400);

    const manualRes = (
      await api
        .post('/api/v1/interview/jobs/manual')
        .set('Authorization', tokenA)
        .send({
          title: 'Platform Backend Engineer',
          companyName: 'CloudIndia Pvt Ltd',
          location: 'Bengaluru, India',
          description:
            'Build high-throughput Node.js microservices backed by PostgreSQL and Kafka.',
          resumeId: resA.id,
          count: 3,
          useAi: false,
        })
        .expect(201)
    ).body.data;

    expect(manualRes.jobId).toBeTruthy();
    expect(manualRes.report.job.isPrivateImport).toBe(true);
    expect(manualRes.report.potentialQuestions.length).toBeGreaterThan(0);

    // User B cannot view User A's manual private JD prep report
    await api
      .get(`/api/v1/interview/jobs/${manualRes.jobId}/prep`)
      .set('Authorization', tokenB)
      .expect(404);

    // Privacy-safe activity tracking recorded for /interview/jobs
    const jobPrepActs = await db.workspaceActivity.findMany({
      where: { userId: idA, route: '/interview/jobs' },
    });
    expect(jobPrepActs.map((a) => a.action)).toEqual(
      expect.arrayContaining(['INTERVIEW_JOB_PREP_VIEWED', 'INTERVIEW_JOB_MANUAL_CREATED']),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(3);
  } finally {
    env.ENABLE_INTERVIEW_PREP = prevEnable;
    vi.unstubAllGlobals();
  }
});
