import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { parseLines } from '../src/modules/resumes/ats.js';

env.ENABLE_INTERVIEW_PREP = true;

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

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
});

async function authHeader(userId: string) {
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token = jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
    subject: userId,
    issuer: 'jobpilot',
    audience: 'access',
    jwtid: randomUUID(),
    expiresIn: 3600,
  });
  return `Bearer ${token}`;
}

describe('Phase 36B — Premium tailoring diff/compare & job interview pack', () => {
  it('computes before/after ATS subscores, moved keywords, reasons & top skills on compare & compare-draft', async () => {
    const app = createApp();
    const userId = randomUUID();
    const otherUserId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        email: `36b-${userId.slice(0, 6)}@example.org`,
        passwordHash: 'hash',
        fullName: 'Asha Sharma',
        emailVerified: true,
        accountStatus: 'ACTIVE',
        role: 'USER',
      },
    });
    await db.user.create({
      data: {
        id: otherUserId,
        email: `36b-other-${otherUserId.slice(0, 6)}@example.org`,
        passwordHash: 'hash',
        fullName: 'Other User',
        emailVerified: true,
        accountStatus: 'ACTIVE',
        role: 'USER',
      },
    });

    const company = await db.company.create({
      data: {
        name: 'Acme India',
        normalizedName: `acme-india-${userId.slice(0, 6)}`,
      },
    });
    const job = await db.job.create({
      data: {
        company: { connect: { id: company.id } },
        title: 'Senior Backend Engineer',
        description:
          'Build low-latency services with TypeScript, PostgreSQL, and Redis caching.',
        skills: ['TypeScript', 'PostgreSQL', 'Redis'],
        requirements: ['Experience designing TypeScript APIs and Redis caches'],
        sourcePlatform: 'GREENHOUSE',
        externalId: `ext-${userId}`,
        jobUrl: 'https://example.org/job-1',
        applyUrl: 'https://example.org/job-1/apply',
        atsIdentifier: 'acme',
        fingerprint: `fp-${userId}`,
        source: {
          create: {
            type: 'GREENHOUSE',
            name: `36B-Src-1-${userId.slice(0, 6)}`,
            baseUrl: `https://example.org/gh-${userId}`,
          },
        },
      },
    });

    const resumeId = randomUUID();
    const versionId = randomUUID();
    await db.resume.create({
      data: {
        id: resumeId,
        userId,
        title: 'Backend CV',
        isDefault: true,
        versions: {
          create: {
            id: versionId,
            versionNumber: 1,
            originalFileName: 'cv.pdf',
            mimeType: 'application/pdf',
            fileType: 'PDF',
            fileSizeBytes: 200,
            storageKey: `resumes/${userId}/${versionId}.pdf`,
            parseStatus: 'COMPLETED',
            extractedText: [
              'Summary',
              'Senior backend engineer building distributed financial systems and low latency microservice architectures for high throughput consumer platforms.',
              'Experience',
              '- Built TypeScript and PostgreSQL payment microservices serving 1200 req/s across multi region clusters cleanly.',
              '- Optimized relational database queries by 35% in production workloads and mentored junior engineers weekly.',
              '- Designed transactional idempotency keys preventing duplicate webhook retries under heavy sustained load.',
              'Education',
              'B.Tech Computer Science Engineering, National Institute of Technology.',
              'Skills',
              'TypeScript, PostgreSQL',
            ].join('\n'),
          },
        },
      },
    });
    await db.resume.update({
      where: { id: resumeId },
      data: { activeVersionId: versionId },
    });

    const acceptedLines = [
      {
        id: 'l-sum-h',
        section: 'Summary',
        text: 'Summary',
        provenance: { sourceType: 'RESUME' as const, sourceId: versionId, quote: 'Summary' },
      },
      {
        id: 'l-sum',
        section: 'Summary',
        text: 'Senior backend engineer building distributed financial systems and low latency microservice architectures for high throughput consumer platforms.',
        provenance: {
          sourceType: 'RESUME' as const,
          sourceId: versionId,
          quote: 'Senior backend engineer building distributed financial systems',
        },
      },
      {
        id: 'l-exp-h',
        section: 'Experience',
        text: 'Experience',
        provenance: { sourceType: 'RESUME' as const, sourceId: versionId, quote: 'Experience' },
      },
      {
        id: 'l-exp',
        section: 'Experience',
        text: '- Built TypeScript, PostgreSQL, and Redis rate-limited payment microservices serving 1200 req/s across multi region clusters cleanly.',
        provenance: {
          sourceType: 'RESUME' as const,
          sourceId: versionId,
          quote: 'Built TypeScript and PostgreSQL payment microservices',
        },
      },
      {
        id: 'l-opt',
        section: 'Experience',
        text: '- Optimized relational database queries by 35% in production workloads using Redis caching and mentored junior engineers weekly.',
        provenance: {
          sourceType: 'PROFILE' as const,
          sourceId: versionId,
          quote: 'Redis',
        },
      },
      {
        id: 'l-idem',
        section: 'Experience',
        text: '- Designed transactional idempotency keys preventing duplicate webhook retries under heavy sustained load.',
        provenance: {
          sourceType: 'RESUME' as const,
          sourceId: versionId,
          quote: 'Designed transactional idempotency keys',
        },
      },
      {
        id: 'l-edu-h',
        section: 'Education',
        text: 'Education',
        provenance: { sourceType: 'RESUME' as const, sourceId: versionId, quote: 'Education' },
      },
      {
        id: 'l-edu',
        section: 'Education',
        text: 'B.Tech Computer Science Engineering, National Institute of Technology.',
        provenance: { sourceType: 'RESUME' as const, sourceId: versionId, quote: 'B.Tech' },
      },
      {
        id: 'l-sk-h',
        section: 'Skills',
        text: 'Skills',
        provenance: { sourceType: 'RESUME' as const, sourceId: versionId, quote: 'Skills' },
      },
      {
        id: 'l-sk',
        section: 'Skills',
        text: 'TypeScript, PostgreSQL, Redis',
        provenance: {
          sourceType: 'RESUME' as const,
          sourceId: versionId,
          quote: 'TypeScript, PostgreSQL',
        },
      },
    ];

    const draftCmp = await request(app)
      .post(`/api/v1/resumes/${resumeId}/versions/${versionId}/compare-draft`)
      .set('Authorization', await authHeader(userId))
      .send({ jobId: job.id, acceptedLines });

    expect(draftCmp.status).toBe(200);
    const data = draftCmp.body.data;
    expect(data.after).toBeGreaterThan(data.before);
    expect(data.delta).toBe(data.after - data.before);
    expect(data.beforeSubScores).toBeTruthy();
    expect(data.afterSubScores).toBeTruthy();
    expect(data.movedKeywords.some((k: { skill: string; to: string }) => k.skill === 'Redis' && k.to === 'present')).toBe(true);
    expect(data.reasons.length).toBeGreaterThan(0);
    expect(data.jobTitle).toBe('Senior Backend Engineer');
    expect(data.companyName).toBe('Acme India');
    expect(data.matchedSkillsTop3.length).toBeGreaterThanOrEqual(2);

    // Multi-user isolation
    const forbiddenCmp = await request(app)
      .post(`/api/v1/resumes/${resumeId}/versions/${versionId}/compare-draft`)
      .set('Authorization', await authHeader(otherUserId))
      .send({ jobId: job.id, acceptedLines });
    expect(forbiddenCmp.status).toBe(404);
  });

  it('returns company checklist, skill prompts, CV-mapped STAR prompts, and 7-day plan on job prep report', async () => {
    const app = createApp();
    const userId = randomUUID();
    const emptyUserId = randomUUID();
    await db.user.createMany({
      data: [
        {
          id: userId,
          email: `prep-${userId.slice(0, 6)}@example.org`,
          passwordHash: 'hash',
          fullName: 'Vikram Nair',
          emailVerified: true,
          accountStatus: 'ACTIVE',
          role: 'USER',
        },
        {
          id: emptyUserId,
          email: `empty-${emptyUserId.slice(0, 6)}@example.org`,
          passwordHash: 'hash',
          fullName: 'No Resume User',
          emailVerified: true,
          accountStatus: 'ACTIVE',
          role: 'USER',
        },
      ],
    });

    const company = await db.company.create({
      data: {
        name: 'FinStack Labs',
        normalizedName: `finstack-labs-${userId.slice(0, 6)}`,
      },
    });
    const job = await db.job.create({
      data: {
        company: { connect: { id: company.id } },
        title: 'Platform Engineer',
        location: 'Bengaluru, India',
        description:
          'Design reliable distributed backends using Node.js, PostgreSQL, and Kafka.',
        skills: ['Node.js', 'PostgreSQL', 'Kafka'],
        requirements: ['3+ years with Node.js APIs and PostgreSQL tuning'],
        sourcePlatform: 'LEVER',
        externalId: `lever-${userId}`,
        jobUrl: 'https://example.org/job-2',
        applyUrl: 'https://example.org/job-2/apply',
        atsIdentifier: 'finstack',
        fingerprint: `fp-${userId}`,
        source: {
          create: {
            type: 'LEVER',
            name: `36B-Src-2-${userId.slice(0, 6)}`,
            baseUrl: `https://example.org/lv-${userId}`,
          },
        },
      },
    });

    const resumeId = randomUUID();
    const versionId = randomUUID();
    const realBullet =
      'Architected Node.js and PostgreSQL reconciliation workers handling 40k daily ledger events cleanly.';
    await db.resume.create({
      data: {
        id: resumeId,
        userId,
        title: 'Platform CV',
        isDefault: true,
        versions: {
          create: {
            id: versionId,
            versionNumber: 1,
            originalFileName: 'platform.pdf',
            mimeType: 'application/pdf',
            fileType: 'PDF',
            fileSizeBytes: 240,
            storageKey: `resumes/${userId}/${versionId}.pdf`,
            parseStatus: 'COMPLETED',
            extractedText: [
              'Experience',
              `- ${realBullet}`,
              '- Reduced PostgreSQL query latency by 45% across billing reports.',
              '- Implemented zero-downtime schema rollouts in Docker CI pipelines.',
              'Skills',
              'Node.js, PostgreSQL, Docker',
            ].join('\n'),
          },
        },
      },
    });
    await db.resume.update({
      where: { id: resumeId },
      data: { activeVersionId: versionId },
    });

    const res = await request(app)
      .get(`/api/v1/interview/jobs/${job.id}/prep`)
      .set('Authorization', await authHeader(userId));

    expect(res.status).toBe(200);
    const report = res.body.data;
    expect(report.companyResearchChecklist.length).toBe(4);
    expect(report.companyResearchChecklist[0].title).toContain('FinStack Labs');
    expect(report.skillQuestionPrompts.length).toBeGreaterThanOrEqual(2);
    expect(report.starPrompts.length).toBeGreaterThanOrEqual(1);
    expect(report.starPrompts.length).toBeLessThanOrEqual(3);
    expect(report.starPrompts.some((s: { cvBullet: string }) => s.cvBullet.includes('reconciliation workers'))).toBe(true);
    expect(report.sevenDayPlan.length).toBe(7);
    expect(report.sevenDayPlan.map((d: { day: number }) => d.day)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    // User without resume must never receive fabricated STAR bullets
    const emptyRes = await request(app)
      .get(`/api/v1/interview/jobs/${job.id}/prep`)
      .set('Authorization', await authHeader(emptyUserId));
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.data.starPrompts).toEqual([]);
  });

  it('scores both sides of compare-draft with the same layout flags and caps draft input', async () => {
    const app = createApp();
    const userId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        email: `flags-${userId.slice(0, 6)}@example.org`,
        passwordHash: 'hash',
        fullName: 'Ravi Iyer',
        emailVerified: true,
        accountStatus: 'ACTIVE',
        role: 'USER',
      },
    });
    const resumeId = randomUUID();
    const versionId = randomUUID();
    const extractedText = [
      'Experience',
      '- Built TypeScript payment services handling 1200 requests each second.',
      'Skills',
      'TypeScript, PostgreSQL',
    ].join('\n');
    await db.resume.create({
      data: {
        id: resumeId,
        userId,
        title: 'Layout CV',
        isDefault: true,
        versions: {
          create: {
            id: versionId,
            versionNumber: 1,
            originalFileName: 'layout.pdf',
            mimeType: 'application/pdf',
            fileType: 'PDF',
            fileSizeBytes: 200,
            storageKey: `resumes/${userId}/${versionId}.pdf`,
            parseStatus: 'COMPLETED',
            layoutFlags: ['tables', 'columns', 'images'],
            extractedText,
          },
        },
      },
    });
    const url = `/api/v1/resumes/${resumeId}/versions/${versionId}/compare-draft`;
    const auth = await authHeader(userId);
    const acceptedLines = parseLines(extractedText, versionId);

    const same = await request(app).post(url).set('Authorization', auth).send({ acceptedLines });
    expect(same.status).toBe(200);
    expect(same.body.data.delta).toBe(0);
    expect(same.body.data.afterSubScores).toEqual(same.body.data.beforeSubScores);
    expect(same.body.data.reasons.join(' ')).not.toMatch(/(hygiene|structure) score rose/i);

    const tooMany = await request(app)
      .post(url)
      .set('Authorization', auth)
      .send({ acceptedLines: Array.from({ length: 5001 }, () => acceptedLines[0]) });
    expect(tooMany.status).toBe(400);

    const tooLong = await request(app)
      .post(url)
      .set('Authorization', auth)
      .send({ acceptedLines: [{ ...acceptedLines[0], text: 'a'.repeat(100_001) }] });
    expect(tooLong.status).toBe(400);
  });
});
