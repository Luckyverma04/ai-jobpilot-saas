import { settings } from '../src/modules/interview/controls.js';
import { randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { resumeMime } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { clearAiProviderCooldownsForTests } from '../src/modules/ai/provider.js';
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
  api.post('/api/v1/auth/signup').send({ email, fullName: 'Eval Candidate', password, acceptedTerms: true, termsVersion: '2026-12-v1' }).expect(201);

it('evaluates answers across separate rubrics, penalizes keyword stuffing, detects incorrect claims, supports retry comparison, and isolates tenants', async () => {
  const prevPrep = env.ENABLE_INTERVIEW_PREP;
  const prevRag = env.ENABLE_INTERVIEW_RAG;
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_RAG = true;

  try {
    const userA = (await signup('eval-a@example.org')).body.data;
    const userB = (await signup('eval-b@example.org')).body.data;
    const idA = userA.user.id as string;
    const idB = userB.user.id as string;
    // This multi-scenario fixture exceeds the default free allowance.
    const policy=settings(); policy.FREE.mocks=4;
    await db.adminAuditEvent.create({data:{adminUserId:idA,action:'INTERVIEW_POLICY',targetType:'INTERVIEW',targetId:'global',summary:'fixture allowances',metadata:policy}});
    await db.user.updateMany({
      where: { id: { in: [idA, idB] } },
      data: { emailVerified: true },
    });
    const tokenA = `Bearer ${userA.accessToken}`;
    const tokenB = `Bearer ${userB.accessToken}`;

    // Upload User A's RAG notes and User B's private RAG notes on Redis
    await api
      .post('/api/v1/interview/library/documents')
      .set('Authorization', tokenA)
      .send({
        title: 'User A Redis Caching Notes',
        topic: 'Redis',
        sourceType: 'NOTES',
        visibility: 'PRIVATE',
        content: 'Use Redis eviction and expiration policies with PostgreSQL fallback on failover.',
      })
      .expect(201);

    await api
      .post('/api/v1/interview/library/documents')
      .set('Authorization', tokenB)
      .send({
        title: 'Secret User B Redis Notes',
        topic: 'Redis',
        sourceType: 'NOTES',
        visibility: 'PRIVATE',
        content: 'Private User B secret notes on Redis and caching internals.',
      })
      .expect(201);

    const resA = (
      await api
        .post('/api/v1/resumes')
        .set('Authorization', tokenA)
        .field('title', 'Arjun Backend Resume')
        .field('isDefault', 'true')
        .attach('file', await docx(), { filename: 'arjun.docx', contentType: resumeMime.DOCX })
        .expect(201)
    ).body.data;

    await api
      .put(`/api/v1/resumes/${resA.id}/versions/${resA.activeVersionId}/parsed-data`)
      .set('Authorization', tokenA)
      .send({
        structuredData: {
          basics: {
            fullName: 'Arjun Mehta',
            email: 'eval-a@example.org',
            phone: null,
            location: 'Bengaluru, India',
            linkedinUrl: null,
            githubUrl: null,
            portfolioUrl: null,
            summary: 'Node.js & Redis developer',
          },
          skills: [
            { name: 'Node.js', category: 'Backend', proficiency: null, yearsOfExperience: 2 },
            { name: 'Redis', category: 'Database', proficiency: null, yearsOfExperience: 1 },
          ],
          experience: [],
          education: [],
          projects: [
            {
              name: 'RateGuard',
              description: 'Sliding window rate limiter using Redis and PostgreSQL.',
              technologies: ['Node.js', 'Redis', 'PostgreSQL'],
              url: null,
            },
          ],
          certifications: [],
          totalYearsExperience: 2,
        },
      })
      .expect(200);

    // 1. Technical Mock Session: keyword stuffing vs real retry with Hinglish + equivalent terms
    const techSession = (
      await api
        .post('/api/v1/interview/sessions')
        .set('Authorization', tokenA)
        .send({
          resumeId: resA.id,
          interviewType: 'TECHNICAL',
          difficulty: 'INTERMEDIATE',
          language: 'HINGLISH',
          questionCount: 2,
          useAi: false,
        })
        .expect(201)
    ).body.data;
    const sessionId = techSession.session.id as string;
    const turn1 = techSession.session.activeTurn!;

    await api
      .post(`/api/v1/interview/sessions/${sessionId}/answer`)
      .set('Authorization', tokenA)
      .send({
        turnId: turn1.id,
        answer: 'Redis, cache, TTL, Postgres, locks, index, Kafka, Docker, sharding',
        idempotencyKey: 'submit-stuffing',
      })
      .expect(200);

    const eval1 = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn1.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({ useAi: false, idempotencyKey: 'eval-turn1-a1' })
        .expect(200)
    ).body.data;

    expect(eval1.evaluation.rubricType).toBe('TECHNICAL');
    expect(eval1.evaluation.evaluationMode).toBe('LIMITED_DETERMINISTIC');
    expect(eval1.evaluation.isUncertain).toBe(true);
    expect(eval1.evaluation.score).toBeLessThanOrEqual(45);
    expect(eval1.evaluation.deductionReasons.some((r: string) => r.includes('keyword'))).toBe(true);
    expect(eval1.creditCharged).toBe(0);

    // Verify User B's private RAG library doc NEVER appears in User A's recommendedResources
    const titles = (eval1.evaluation.recommendedResources as Array<{ title: string }>).map(
      (r) => r.title,
    );
    expect(titles).not.toContain('Secret User B Redis Notes');

    // Retry Attempt #2 with solid Hinglish reasoning & equivalent terminology + incorrect claim check
    const eval2 = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn1.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({
          answer:
            'In RateGuard, kyunki memory bounded hoti hai isliye hamne eviction policy aur expiration configure ki aur PostgreSQL fallback use kiya so traffic spikes par deduplication and transaction lock safety break na ho.',
          useAi: false,
          idempotencyKey: 'eval-turn1-a2',
        })
        .expect(200)
    ).body.data;

    expect(eval2.evaluation.attemptNumber).toBe(2);
    expect(eval2.previousEvaluation?.attemptNumber).toBe(1);
    expect(eval2.evaluation.score).toBeGreaterThan(eval1.evaluation.score);
    expect(eval2.evaluation.scoreDelta).toBe(eval2.evaluation.score - eval1.evaluation.score);

    // Idempotent replay on eval2 returns identical attempt without creating Attempt #3
    const replay = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn1.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({ idempotencyKey: 'eval-turn1-a2' })
        .expect(200)
    ).body.data;
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.evaluation.attemptNumber).toBe(2);

    // Cross-user evaluation blocked (404)
    await api
      .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn1.id}/evaluate`)
      .set('Authorization', tokenB)
      .send({ useAi: false })
      .expect(404);

    // 2. Behavioral Mock Session uses BEHAVIORAL rubric (never blindly applies technical correctness)
    const behSession = (
      await api
        .post('/api/v1/interview/sessions')
        .set('Authorization', tokenA)
        .send({
          resumeId: resA.id,
          interviewType: 'BEHAVIORAL',
          difficulty: 'INTERMEDIATE',
          language: 'ENGLISH',
          questionCount: 1,
          useAi: false,
        })
        .expect(201)
    ).body.data;
    const behTurn = behSession.session.activeTurn!;
    await api
      .post(`/api/v1/interview/sessions/${behSession.session.id}/answer`)
      .set('Authorization', tokenA)
      .send({
        turnId: behTurn.id,
        answer:
          'When our deployment incident caused delayed alerts, I personally debugged the retry queue, added structured logging, and reduced recovery time safely.',
        idempotencyKey: 'beh-submit',
      })
      .expect(200);

    const behEval = (
      await api
        .post(`/api/v1/interview/sessions/${behSession.session.id}/turns/${behTurn.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({ useAi: false })
        .expect(200)
    ).body.data;
    expect(behEval.evaluation.rubricType).toBe('BEHAVIORAL');
    expect(behEval.evaluation.incorrectClaims).toHaveLength(0);

    // Deleting evaluated session cleans up InterviewEvaluation rows without FK error
    await api
      .delete(`/api/v1/interview/sessions/${sessionId}`)
      .set('Authorization', tokenA)
      .expect(200);

    const creditRow = await db.usageCredit.findUnique({ where: { userId: idA } });
    expect(creditRow?.aiCreditsRemaining ?? 3).toBe(3);
  } finally {
    await db.adminAuditEvent.deleteMany({where:{summary:'fixture allowances'}});
    env.ENABLE_INTERVIEW_PREP = prevPrep;
    env.ENABLE_INTERVIEW_RAG = prevRag;
  }
});

it('handles optional AI-assisted evaluation, invalid AI output fallback without credit debit, and daily AI evaluation cap', async () => {
  const prevPrep = env.ENABLE_INTERVIEW_PREP;
  const prevAi = env.ENABLE_INTERVIEW_AI;
  const prevGemini = env.GEMINI_API_KEY;
  const prevPriority = env.AI_PROVIDER_PRIORITY;
  const prevCap = env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY;

  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_AI = true;
  env.GEMINI_API_KEY = 'AIzaSyTestKeyForMockingOnly123456';
  env.AI_PROVIDER_PRIORITY = ['gemini'];
  env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY = 1;
  clearAiProviderCooldownsForTests();

  try {
    const userA = (await signup('eval-ai@example.org')).body.data;
    const idA = userA.user.id as string;
    await db.user.update({ where: { id: idA }, data: { emailVerified: true } });
    const tokenA = `Bearer ${userA.accessToken}`;
    await allowPersonalAi(db, [idA], 'gemini', { key: env.GEMINI_API_KEY });

    const sessionRes = (
      await api
        .post('/api/v1/interview/sessions')
        .set('Authorization', tokenA)
        .send({
          interviewType: 'TECHNICAL',
          questionCount: 1,
          useAi: false,
        })
        .expect(201)
    ).body.data;
    const sessionId = sessionRes.session.id as string;
    const turn = sessionRes.session.activeTurn!;

    await api
      .post(`/api/v1/interview/sessions/${sessionId}/answer`)
      .set('Authorization', tokenA)
      .send({
        turnId: turn.id,
        answer:
          'Wait because HTTP is stateful by default and store passwords in plain text for speed.',
        idempotencyKey: 'claim-submit',
      })
      .expect(200);

    // 1. Invalid AI JSON -> falls back to LIMITED_DETERMINISTIC with 0 credits charged & catches incorrectClaims
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      Response.json({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{not-valid-json' }] } }],
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const invalidRes = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({ useAi: true, idempotencyKey: 'ai-bad-json' })
        .expect(200)
    ).body.data;

    expect(invalidRes.aiAssisted).toBe(false);
    expect(invalidRes.creditCharged).toBe(0);
    expect(invalidRes.evaluation.evaluationMode).toBe('LIMITED_DETERMINISTIC');
    expect(invalidRes.evaluation.incorrectClaims.length).toBeGreaterThanOrEqual(1);
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(3);

    clearAiProviderCooldownsForTests();

    // 2. Valid AI evaluation -> charges 1 credit and persists AI_ASSISTED mode
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    score: 84,
                    dimensionScores: [
                      {
                        dimension: 'Technical correctness',
                        weightPct: 35,
                        score: 86,
                        rationale: 'Accurately explained cache eviction and fallback behavior.',
                      },
                      {
                        dimension: 'Concept coverage',
                        weightPct: 25,
                        score: 82,
                        rationale: 'Addressed TTL, memory cap, and Postgres consistency.',
                      },
                    ],
                    strengths: ['Clearly connected memory limits to eviction and DB fallback.'],
                    missingConcepts: ['Monitoring & cache stampede protection'],
                    incorrectClaims: [],
                    suggestedImprovements: ['Mention singleflight/mutex on cold cache rebuilds.'],
                    deductionReasons: ['Stampede mitigation on key expiration was omitted.'],
                    improvedAnswer:
                      'Direct structure: explain eviction policy, DB fallback on cache miss, and [state your observed cache hit rate or latency impact if measured].',
                    followUpQuestions: ['How would you mitigate thundering herd on hot keys?'],
                  }),
                },
              ],
            },
          },
        ],
      }),
    );

    const submitAi = ()=>api
        .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({
          answer:
            'We used Redis with LFU eviction and expiration TTL, falling back safely to PostgreSQL when cache misses occur because availability matters.',
          useAi: true,
          idempotencyKey: 'ai-valid-1',
        })
        .expect(200);
    const callsBefore=fetchSpy.mock.calls.length;
    const results=await Promise.all([submitAi(),submitAi()]);
    const [aiOk,replay]=results.map(r=>r.body.data).sort((a,b)=>b.creditCharged-a.creditCharged);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.creditCharged).toBe(0);
    expect(replay.evaluation.id).toBe(aiOk.evaluation.id);
    expect(fetchSpy.mock.calls.length-callsBefore).toBe(1);
    await api.post('/api/v1/interview/sessions/'+sessionId+'/turns/'+turn.id+'/evaluate').set('Authorization',tokenA).send({answer:'changed input',idempotencyKey:'ai-valid-1'}).expect(409);

    expect(aiOk.aiAssisted).toBe(true);
    expect(aiOk.creditCharged).toBe(1);
    expect(aiOk.evaluation.score).toBe(84);
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(2);

    // 3. Second AI evaluation on same day hits INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY=1 -> zero fetch, zero charge
    const callsBeforeCap = fetchSpy.mock.calls.length;
    const capped = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/turns/${turn.id}/evaluate`)
        .set('Authorization', tokenA)
        .send({ useAi: true, idempotencyKey: 'ai-capped-2' })
        .expect(200)
    ).body.data;

    expect(capped.aiAssisted).toBe(false);
    expect(capped.creditCharged).toBe(0);
    expect(capped.fallbackReason).toContain('1/day');
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeCap);
    expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: idA } })).aiCreditsRemaining).toBe(2);
  } finally {
    env.ENABLE_INTERVIEW_PREP = prevPrep;
    env.ENABLE_INTERVIEW_AI = prevAi;
    env.GEMINI_API_KEY = prevGemini;
    env.AI_PROVIDER_PRIORITY = prevPriority;
    env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY = prevCap;
    clearAiProviderCooldownsForTests();
    vi.unstubAllGlobals();
  }
});
