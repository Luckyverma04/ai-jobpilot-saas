import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { clearAiProviderCooldownsForTests } from '../src/modules/ai/provider.js';
import { evaluateQuestionBankAnswer } from '../src/modules/interview/evaluation.repository.js';
import { analyzeStarAnswer } from '../src/modules/interview/coaching.js';
import { computeSm2Next } from '../src/modules/interview/spaced-repetition.js';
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

async function verifiedUser(email: string, credits = 3) {
  const res = await api
    .post('/api/v1/auth/signup')
    .send({ email, fullName: 'Phase27 Candidate', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  const id = res.body.data.user.id as string;
  const token = `Bearer ${res.body.data.accessToken as string}`;
  await db.user.update({ where: { id }, data: { emailVerified: true } });
  await api.get('/api/v1/billing/usage-meter').set('Authorization', token).expect(200);
  await db.usageCredit.update({
    where: { userId: id },
    data: { aiCreditsRemaining: credits, bonusRemaining: 0 },
  });
  return { id, token };
}

let prevEnv: {
  prep: boolean;
  ai: boolean;
  rag: boolean;
  gemini: string;
  priority: string[];
  evalCap: number;
  batchCap: number;
};

beforeEach(() => {
  prevEnv = {
    prep: env.ENABLE_INTERVIEW_PREP,
    ai: env.ENABLE_INTERVIEW_AI,
    rag: env.ENABLE_INTERVIEW_RAG,
    gemini: env.GEMINI_API_KEY,
    priority: [...env.AI_PROVIDER_PRIORITY],
    evalCap: env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY,
    batchCap: env.INTERVIEW_FREE_AI_BATCHES_PER_DAY,
  };
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_AI = true;
  env.ENABLE_INTERVIEW_RAG = true;
  env.GEMINI_API_KEY = 'AIzaSyTestKeyForMockingOnly123456';
  env.AI_PROVIDER_PRIORITY = ['gemini'];
  env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY = 10;
  env.INTERVIEW_FREE_AI_BATCHES_PER_DAY = 10;
  clearAiProviderCooldownsForTests();
});

afterAll(() => {
  if (prevEnv) {
    env.ENABLE_INTERVIEW_PREP = prevEnv.prep;
    env.ENABLE_INTERVIEW_AI = prevEnv.ai;
    env.ENABLE_INTERVIEW_RAG = prevEnv.rag;
    env.GEMINI_API_KEY = prevEnv.gemini;
    env.AI_PROVIDER_PRIORITY = prevEnv.priority;
    env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY = prevEnv.evalCap;
    env.INTERVIEW_FREE_AI_BATCHES_PER_DAY = prevEnv.batchCap;
  }
  clearAiProviderCooldownsForTests();
  vi.unstubAllGlobals();
});

describe('Phase 27 — Advanced Interview Preparation', () => {
  it('P0: enforces reserve -> call -> settle/release credits without overspending under concurrency', async () => {
    const uZero = await verifiedUser('p27-zero@example.org', 0);
    const uOne = await verifiedUser('p27-one@example.org', 1);
    await allowPersonalAi(db, [uZero.id, uOne.id], 'gemini', { key: env.GEMINI_API_KEY! });

    const setRes = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', uOne.token)
        .send({ category: 'TECHNICAL', count: 2, difficulty: 'INTERMEDIATE', useAi: false })
        .expect(201)
    ).body.data;
    const questionId = setRes.questions[0].id as string;

    const zeroSetRes = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', uZero.token)
        .send({ category: 'TECHNICAL', count: 2, difficulty: 'INTERMEDIATE', useAi: false })
        .expect(201)
    ).body.data;
    const zeroQuestionId = zeroSetRes.questions[0].id as string;

    const fetchSpy = vi.fn().mockImplementation(async () =>
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    score: 86,
                    dimensionScores: [
                      {
                        dimension: 'Technical correctness',
                        weightPct: 55,
                        score: 86,
                        rationale: 'Clear mechanism explained accurately.',
                      },
                      {
                        dimension: 'Concept coverage',
                        weightPct: 45,
                        score: 85,
                        rationale: 'Covered eviction and database fallback.',
                      },
                    ],
                    strengths: ['Explained caching internals clearly.'],
                    missingConcepts: [],
                    incorrectClaims: [],
                    suggestedImprovements: ['Add SLA numbers.'],
                    deductionReasons: [],
                    improvedAnswer:
                      'Direct mechanism explanation covering TTL expiration, eviction policy, and PostgreSQL fallback under misses.',
                    followUpQuestions: ['How do you monitor cache hit ratios?'],
                  }),
                },
              ],
            },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    // 1. Insufficient credits -> zero AI call, deterministic fallback, balance stays 0
    const noCreditRes = await evaluateQuestionBankAnswer(uZero.id, zeroQuestionId, {
      answer: 'Redis is an in-memory cache with TTL expiration and database fallback.',
      useAi: true,
      idempotencyKey: 'no-credit-eval',
    });
    expect(noCreditRes.aiAssisted).toBe(false);
    expect(noCreditRes.creditCharged).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Failed AI response -> credit released back to 1
    const savedImpl = fetchSpy.getMockImplementation()!;
    fetchSpy.mockRejectedValue(new Error('network timeout'));
    const failedAiRes = await evaluateQuestionBankAnswer(uOne.id, questionId, {
      answer: 'Redis uses TTL eviction and PostgreSQL fallback when keys miss.',
      useAi: true,
      idempotencyKey: 'fail-refund-eval',
    });
    expect(failedAiRes.aiAssisted).toBe(false);
    expect(failedAiRes.creditCharged).toBe(0);
    expect(
      (await db.usageCredit.findUniqueOrThrow({ where: { userId: uOne.id } })).aiCreditsRemaining,
    ).toBe(1);
    fetchSpy.mockImplementation(savedImpl);

    clearAiProviderCooldownsForTests();

    // 3. Concurrent requests with balance=1 -> only 1 succeeds with AI, 2nd cannot overspend
    const [first, second] = await Promise.all([
      evaluateQuestionBankAnswer(uOne.id, questionId, {
        answer: 'Concurrent attempt A: Redis LFU eviction with PostgreSQL fallback and timeouts.',
        useAi: true,
        idempotencyKey: `conc-a-${randomUUID()}`,
      }),
      evaluateQuestionBankAnswer(uOne.id, questionId, {
        answer: 'Concurrent attempt B: Redis LFU eviction with PostgreSQL fallback and timeouts.',
        useAi: true,
        idempotencyKey: `conc-b-${randomUUID()}`,
      }),
    ]);

    const aiCount = [first, second].filter((r) => r.aiAssisted).length;
    const totalCharged = first.creditCharged + second.creditCharged;
    expect(aiCount).toBe(1);
    expect(totalCharged).toBe(1);
    expect(
      (await db.usageCredit.findUniqueOrThrow({ where: { userId: uOne.id } })).aiCreditsRemaining,
    ).toBe(0);

    vi.unstubAllGlobals();
  });

  it('P1: adapts mock difficulty per turn, caps follow-up depth at 2, and summarizes path/missed concepts', async () => {
    const user = await verifiedUser('p27-mock@example.org', 2);

    // Seed a custom question set with BEGINNING / INTERMEDIATE / ADVANCED questions
    const set = await db.interviewQuestionSet.create({
      data: {
        userId: user.id,
        title: 'Adaptive Mock Set',
        category: 'TECHNICAL',
        difficulty: 'INTERMEDIATE',
        generationMode: 'DETERMINISTIC',
        inputHash: 'adaptive-' + randomUUID(),
        questions: {
          create: [
            {
              questionText: 'Explain Redis caching and TTL eviction.',
              category: 'TECHNICAL',
              topic: 'Redis',
              difficulty: 'INTERMEDIATE',
              expectedConcepts: ['TTL', 'eviction', 'fallback'],
              questionOrder: 1,
            },
            {
              questionText: 'Design consistent hashing for distributed caches.',
              category: 'SYSTEM_DESIGN',
              topic: 'Distributed Cache',
              difficulty: 'ADVANCED',
              expectedConcepts: ['virtual nodes', 'rebalancing'],
              questionOrder: 2,
            },
          ],
        },
      },
      include: { questions: true },
    });

    const created = (
      await api
        .post('/api/v1/interview/sessions')
        .set('Authorization', user.token)
        .send({
          interviewType: 'TECHNICAL',
          difficulty: 'INTERMEDIATE',
          persona: 'tough',
          questionCount: 2,
          useAi: false,
        })
        .expect(201)
    ).body.data;
    const sessionId = created.session.id as string;
    expect(created.session.persona).toBe('tough');
    const t1 = created.session.activeTurn!;

    // Brief answer missing expected concepts -> triggers Follow-Up #1 with tough persona phrasing
    const f1 = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/answer`)
        .set('Authorization', user.token)
        .send({ turnId: t1.id, answer: 'We used cache.', idempotencyKey: 'ans-turn-1' })
        .expect(200)
    ).body.data;
    expect(f1.followUpTriggered).toBe(true);
    expect(f1.session.activeTurn.turnKind).toBe('FOLLOW_UP');
    expect(f1.session.activeTurn.questionText).toContain('pressure-test');

    // Follow-up #1 still brief -> triggers Follow-Up #2 (max 2)
    const f2 = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/answer`)
        .set('Authorization', user.token)
        .send({ turnId: f1.session.activeTurn.id, answer: 'Short reply.', idempotencyKey: 'ans-turn-2' })
        .expect(200)
    ).body.data;
    expect(f2.followUpTriggered).toBe(true);
    expect(f2.session.activeTurn.turnKind).toBe('FOLLOW_UP');

    // Follow-up #2 still brief -> MUST NOT trigger Follow-Up #3; advances to next PRIMARY turn
    const afterMax = (
      await api
        .post(`/api/v1/interview/sessions/${sessionId}/answer`)
        .set('Authorization', user.token)
        .send({ turnId: f2.session.activeTurn.id, answer: 'Still brief.', idempotencyKey: 'ans-turn-3' })
        .expect(200)
    ).body.data;
    expect(afterMax.followUpTriggered).toBe(false);
    expect(afterMax.session.activeTurn.turnKind).toBe('PRIMARY');
    expect(afterMax.session.activeTurn.difficulty).toBe('BEGINNER');

    // Now test strong answer (>=80) stepping difficulty UP on an isolated session referencing our custom set
    const strongSession = await db.interviewSession.create({
      data: {
        userId: user.id,
        questionSetId: set.id,
        status: 'IN_PROGRESS',
        interviewType: 'TECHNICAL',
        difficulty: 'INTERMEDIATE',
        targetRole: 'Backend Engineer',
        targetQuestionCount: 2,
        startedAt: new Date(),
        turns: {
          create: {
            questionId: set.questions[0]!.id,
            turnNumber: 1,
            turnKind: 'PRIMARY',
            difficulty: 'INTERMEDIATE',
            promptText: set.questions[0]!.questionText,
            topic: 'Redis',
            expectedConcepts: ['TTL', 'eviction', 'fallback'],
          },
        },
      },
      include: { turns: true },
    });

    const strongRes = (
      await api
        .post(`/api/v1/interview/sessions/${strongSession.id}/answer`)
        .set('Authorization', user.token)
        .send({
          turnId: strongSession.turns[0]!.id,
          answer:
            'In production we used Redis with strict TTL expiration, LRU eviction under memory caps, and safe PostgreSQL fallback with singleflight locking so concurrent reads never stampede the primary database during failover or cold cache restarts.',
          idempotencyKey: 'strong-1',
        })
        .expect(200)
    ).body.data;

    expect(strongRes.session.activeTurn.difficulty).toBe('ADVANCED');
    expect(strongRes.session.difficultyPath[0].to).toBe('ADVANCED');
  });

  it('P1: performs STAR coaching without fabricating numbers and evaluates technical depth with repo citations', async () => {
    const user = await verifiedUser('p27-star@example.org', 2);

    // Deterministic STAR analysis catches missing Task, WE_HEAVY, and vague result
    const weakStar = analyzeStarAnswer({
      answer: 'During our migration project we worked hard and fixed the bug and it went well.',
    });
    expect(weakStar.vagueResult).toBe(true);
    expect(weakStar.ownershipPronoun).toBe('WE_HEAVY');
    expect(weakStar.placeholders.some((p) => p.includes('[add result'))).toBe(true);
    expect(weakStar.score).toBeLessThan(65);

    // Strong STAR answer scores high
    const strongStar = analyzeStarAnswer({
      answer:
        'Situation: Last year our checkout service experienced elevated tail latency in production. Task: I was responsible for eliminating lock contention before peak traffic. Action: I profiled PostgreSQL queries, added composite indexing, and migrated session locks to Redis with TTL fallback. Result: P95 latency dropped by 45% with zero downtime across the release.',
    });
    expect(strongStar.missingParts).toHaveLength(0);
    expect(strongStar.vagueResult).toBe(false);
    expect(strongStar.ownershipPronoun).toBe('I_OWNED');
    expect(strongStar.score).toBeGreaterThanOrEqual(85);

    // Optional STAR AI coach rejects hallucinated numbers and refunds credit
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    rewriteTip:
                      'State your task and say latency improved by 99% saving $50000 monthly.',
                  }),
                },
              ],
            },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const starApiRes = (
      await api
        .post('/api/v1/interview/star/analyze')
        .set('Authorization', user.token)
        .send({
          answer:
            'When our queue stalled in production I debugged worker retries and helped stabilize throughput.',
          useAi: true,
          idempotencyKey: 'star-anti-fab',
        })
        .expect(200)
    ).body.data;
    expect(starApiRes.aiAssisted).toBe(false);
    expect(starApiRes.creditCharged).toBe(0);
    expect(
      (await db.usageCredit.findUniqueOrThrow({ where: { userId: user.id } })).aiCreditsRemaining,
    ).toBe(2);
    vi.unstubAllGlobals();

    // Technical depth + READY repo IMPLEMENTED project citation
    await db.projectRepository.create({
      data: {
        userId: user.id,
        owner: 'acme',
        name: 'cache-api',
        displayName: 'acme/cache-api',
        url: 'https://github.com/acme/cache-api',
        defaultBranch: 'main',
        commitSha: 'a'.repeat(40),
        status: 'READY',
        visibility: 'PUBLIC',
        analysisVersion: '1',
        analysis: {
          facts: [
            {
              id: 'cache:redis',
              category: 'cache',
              label: 'Redis',
              detail: 'Declared Redis cache client',
              status: 'IMPLEMENTED',
              reason: null,
              evidence: [
                {
                  path: 'src/cache/redisClient.ts',
                  startLine: 14,
                  endLine: 32,
                  snippet: 'new Redis(env.REDIS_URL)',
                },
              ],
            },
          ],
          technologies: ['Redis'],
          modules: ['src/cache'],
          summary: 'Cache service',
        },
      },
    });

    const genSet = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', user.token)
        .send({ category: 'TECHNICAL', count: 2, difficulty: 'INTERMEDIATE', useAi: false })
        .expect(201)
    ).body.data;
    const redisQ =
      genSet.questions.find((q: { topic: string }) => /redis/i.test(q.topic)) ?? genSet.questions[0];

    const evalRes = (
      await api
        .post(`/api/v1/interview/questions/${redisQ.id}/evaluate`)
        .set('Authorization', user.token)
        .send({
          answer:
            'Redis is an in-memory key-value store used for caching. Under the hood TTL expiration and eviction policies bound memory, vs PostgreSQL which trades lower RAM efficiency for durable ACID storage; in my project src/cache/redisClient.ts we added fallback handling.',
          useAi: false,
        })
        .expect(200)
    ).body.data;

    expect(evalRes.evaluation.depthAnalysis).toBeTruthy();
    expect(evalRes.evaluation.depthAnalysis.levelIndex).toBeGreaterThanOrEqual(3);
    expect(evalRes.evaluation.depthAnalysis.projectConnections.length).toBeGreaterThanOrEqual(1);
    expect(evalRes.evaluation.depthAnalysis.projectConnections[0].suggestion).toContain(
      'acme/cache-api (src/cache/redisClient.ts#L14)',
    );
  });

  it('P1 & P2: manages SM-2 spaced reviews, countdown interview events, readiness trends, weekly schedule, company prep, and tenant isolation', async () => {
    const userA = await verifiedUser('p27-a@example.org', 2);
    const userB = await verifiedUser('p27-b@example.org', 2);

    // Verify SM-2 schedules weak answers sooner than strong answers
    const now = new Date('2026-12-21T10:00:00Z');
    const weakSched = computeSm2Next({ ease: 2.5, intervalDays: 1, repetitions: 0, lapses: 0 }, 30, now);
    const strongSched = computeSm2Next({ ease: 2.5, intervalDays: 1, repetitions: 0, lapses: 0 }, 92, now);
    expect(weakSched.dueAt.getTime()).toBeLessThan(strongSched.dueAt.getTime());

    // Create a due review item & grade it (and test cross-user 404)
    const reviewItem = await db.interviewReviewItem.create({
      data: {
        userId: userA.id,
        conceptKey: 'c:postgresql',
        promptText: 'Explain MVCC and vacuuming in PostgreSQL.',
        topic: 'PostgreSQL',
        expectedConcepts: ['MVCC', 'tuples', 'autovacuum'],
        dueAt: new Date(Date.now() - 3600_000),
      },
    });

    const dueRes = (
      await api.get('/api/v1/interview/reviews/due').set('Authorization', userA.token).expect(200)
    ).body.data;
    expect(dueRes.dueCount).toBe(1);
    expect(dueRes.items[0].id).toBe(reviewItem.id);

    // User B cannot see or grade User A's review
    const dueB = (
      await api.get('/api/v1/interview/reviews/due').set('Authorization', userB.token).expect(200)
    ).body.data;
    expect(dueB.dueCount).toBe(0);
    await api
      .post(`/api/v1/interview/reviews/${reviewItem.id}/grade`)
      .set('Authorization', userB.token)
      .send({ score: 85 })
      .expect(404);

    const graded = (
      await api
        .post(`/api/v1/interview/reviews/${reviewItem.id}/grade`)
        .set('Authorization', userA.token)
        .send({ score: 85 })
        .expect(200)
    ).body.data;
    expect(graded.nextDueInDays).toBeGreaterThanOrEqual(1);
    expect(graded.item.isDue).toBe(false);

    // Job + private isolation + Application with interviewAt
    const source = await db.jobSource.create({
      data: { type: 'MANUAL_IMPORT', name: 'Private', baseUrl: 'https://private.invalid' },
    });
    const privateJobA = await db.job.create({
      data: {
        importedById: userA.id,
        sourceId: source.id,
        sourcePlatform: 'MANUAL_IMPORT',
        externalId: 'job-a-' + randomUUID(),
        fingerprint: 'fp-a-' + randomUUID(),
        title: 'Senior Backend Engineer',
        importedCompany: 'Acme Pay',
        description: 'Build reliable payment APIs with PostgreSQL and Redis.',
        skills: ['PostgreSQL', 'Redis', 'Node.js'],
        requirements: ['3+ years backend engineering', 'Distributed systems reliability'],
        location: 'Bengaluru, India',
        jobUrl: 'https://private.invalid/a',
        applyUrl: 'https://private.invalid/apply-a',
      },
    });
    await db.application.create({
      data: {
        userId: userA.id,
        jobId: privateJobA.id,
        applyUrl: privateJobA.applyUrl,
        notes: 'Focus on idempotency keys for webhook handlers.',
        interviewAt: new Date(Date.now() + 5 * 86_400_000),
      },
    });

    // Interview Event tomorrow -> compressed checklist mode
    const tomorrowIso = new Date(Date.now() + 14 * 3_600_000).toISOString();
    const evCreated = (
      await api
        .post('/api/v1/interview/events')
        .set('Authorization', userA.token)
        .send({
          jobId: privateJobA.id,
          companyName: 'Acme Pay',
          role: 'Senior Backend Engineer',
          scheduledAt: tomorrowIso,
          type: 'TECHNICAL',
          notes: 'Review idempotency & PostgreSQL locks',
        })
        .expect(201)
    ).body.data;
    expect(evCreated.isTomorrowChecklist).toBe(true);

    const eventsList = (
      await api.get('/api/v1/interview/events').set('Authorization', userA.token).expect(200)
    ).body.data;
    // Should include both explicit event and APPLICATION_LINKED event
    expect(eventsList.events.length).toBe(2);

    const planRes = (
      await api
        .get(`/api/v1/interview/events/${evCreated.id}/plan`)
        .set('Authorization', userA.token)
        .expect(200)
    ).body.data;
    expect(planRes.compressedMode).toBe(true);
    expect(planRes.checklist.length).toBeGreaterThanOrEqual(4);
    expect(planRes.days).toHaveLength(1);

    // Cross-user isolation on event + private company prep
    await api
      .get(`/api/v1/interview/events/${evCreated.id}/plan`)
      .set('Authorization', userB.token)
      .expect(404);
    await api
      .get(`/api/v1/interview/company-prep?jobId=${privateJobA.id}`)
      .set('Authorization', userB.token)
      .expect(404);

    // Company prep grounded in job + notes
    const prepPack = (
      await api
        .get(`/api/v1/interview/company-prep?jobId=${privateJobA.id}`)
        .set('Authorization', userA.token)
        .expect(200)
    ).body.data;
    expect(prepPack.job.companyName).toBe('Acme Pay');
    expect(prepPack.groundingNotice).toContain('No invented company');
    expect(prepPack.userNotes.some((n: { note: string }) => n.note.includes('idempotency'))).toBe(
      true,
    );

    // Readiness snapshot & trend (30d / 90d)
    await db.interviewReadinessSnapshot.create({
      data: {
        userId: userA.id,
        date: new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10),
        overall: 62,
        byCategory: { TECHNICAL: 62 },
        assessmentCount: 3,
      },
    });
    const genQ = (
      await api
        .post('/api/v1/interview/questions/generate')
        .set('Authorization', userA.token)
        .send({ category: 'TECHNICAL', count: 1, difficulty: 'INTERMEDIATE', useAi: false })
        .expect(201)
    ).body.data;
    await api
      .post(`/api/v1/interview/questions/${genQ.questions[0].id}/evaluate`)
      .set('Authorization', userA.token)
      .send({
        answer:
          'We partition PostgreSQL tables, inspect EXPLAIN ANALYZE execution plans, and tune connection pooling timeouts for steady p95 latency.',
        useAi: false,
      })
      .expect(200);

    const trendRes = (
      await api
        .get('/api/v1/interview/readiness/trend?days=30')
        .set('Authorization', userA.token)
        .expect(200)
    ).body.data;
    expect(trendRes.days).toBe(30);
    expect(trendRes.points.length).toBeGreaterThanOrEqual(2);
    expect(trendRes.weakestAreas.length).toBeGreaterThanOrEqual(1);

    // Weekly revision schedule combines due reviews + weak areas + upcoming events
    const scheduleRes = (
      await api
        .get('/api/v1/interview/revision-schedule')
        .set('Authorization', userA.token)
        .expect(200)
    ).body.data;
    expect(scheduleRes.days).toHaveLength(7);
    expect(scheduleRes.upcomingEventsCount).toBeGreaterThanOrEqual(1);
  });
});
