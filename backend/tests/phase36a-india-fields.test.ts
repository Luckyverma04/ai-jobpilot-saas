import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient, type Prisma } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import {
  JobSearchQuerySchema,
  MatchFeedQuerySchema,
  SavedSearchQuerySchema,
  UpdateJobPreferenceSchema,
} from '@jobpilot/shared';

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
}, 20000);

import { env } from '../src/config/env.js';
import { ingest } from '../src/modules/job-sources/ingest.js';
import { manual } from '../src/modules/jobs/imports.js';
import {
  backfillIndiaFieldsBatch,
  extractCampusDrive,
  extractFresherFriendly,
  extractIndiaCtc,
  extractIndiaFields,
  extractNoticePeriodDays,
  runIndiaFieldsBackfill,
} from '../src/modules/jobs/indiaFields.js';

const api = request(createApp());
let seq = 0;

async function makeUser(label: string) {
  const email = `${label}-${++seq}@example.org`;
  const user = await db.user.create({
    data: {
      email,
      passwordHash: '!',
      fullName: 'India Test User',
      emailVerified: true,
      profile: { create: { fullName: 'India Test User' } },
    },
  });
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: user.id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token = jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
    subject: user.id,
    issuer: 'jobpilot',
    audience: 'access',
    jwtid: randomUUID(),
    expiresIn: 3600,
  });
  return { id: user.id, auth: `Bearer ${token}` };
}

describe('indiaFields pure extractor (25+ Indian phrasing cases)', () => {
  it('parses Indian CTC phrasings and preserves existing INR values', () => {
    expect(extractIndiaCtc({ description: 'Compensation: ₹6–8 LPA fixed' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 600_000,
      salaryMaxInrYearly: 800_000,
    });
    expect(extractIndiaCtc({ description: 'Package 6-8 lakhs per annum' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 600_000,
      salaryMaxInrYearly: 800_000,
    });
    expect(extractIndiaCtc({ description: 'CTC up to 12 L plus bonus' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: null,
      salaryMaxInrYearly: 1_200_000,
    });
    expect(extractIndiaCtc({ description: 'Salary: 15k–25k per month' })).toMatchObject({
      salaryPeriod: 'MONTH',
      salaryMinInrYearly: 180_000,
      salaryMaxInrYearly: 300_000,
    });
    expect(extractIndiaCtc({ description: 'Base comp: 0.5 Cr for staff role' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 5_000_000,
      salaryMaxInrYearly: 5_000_000,
    });
    expect(extractIndiaCtc({ description: 'CTC ₹0.5–1.2 Cr per annum' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 5_000_000,
      salaryMaxInrYearly: 12_000_000,
    });
    expect(extractIndiaCtc({ description: 'CTC: 10-14 L' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 1_000_000,
      salaryMaxInrYearly: 1_400_000,
    });
    expect(extractIndiaCtc({ description: 'Stipend 20,000 - 30,000 per month' })).toMatchObject({
      salaryPeriod: 'MONTH',
      salaryMinInrYearly: 240_000,
      salaryMaxInrYearly: 360_000,
    });
    expect(
      extractIndiaCtc({
        description: 'Compensation ₹6–8 LPA',
        salaryMinInrYearly: 900_000,
        salaryMaxInrYearly: 1_100_000,
        salaryPeriod: 'YEAR',
      }),
    ).toEqual({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 900_000,
      salaryMaxInrYearly: 1_100_000,
    });
    expect(
      extractIndiaCtc({ description: 'We raised $5 million and grew to 200 L customers.' }),
    ).toEqual({
      salaryPeriod: null,
      salaryMinInrYearly: null,
      salaryMaxInrYearly: null,
    });
  });

  it('extracts notice period phrasings accurately and ignores unrelated day counts', () => {
    expect(extractNoticePeriodDays('Immediate joiner preferred')).toBe(0);
    expect(extractNoticePeriodDays('Looking for immediate joiners in Bengaluru')).toBe(0);
    expect(extractNoticePeriodDays('Must join immediately upon offer')).toBe(0);
    expect(extractNoticePeriodDays('Notice period up to 30 days')).toBe(30);
    expect(extractNoticePeriodDays('Notice: ≤ 15 days only')).toBe(15);
    expect(extractNoticePeriodDays('Acceptable notice <= 45 days')).toBe(45);
    expect(extractNoticePeriodDays('Candidates currently serving notice can apply')).toBe(15);
    expect(extractNoticePeriodDays('Joining within 2 weeks preferred')).toBe(14);
    expect(extractNoticePeriodDays('1 month notice period accepted')).toBe(30);
    expect(extractNoticePeriodDays('Notice period: 2 months max')).toBe(60);
    expect(extractNoticePeriodDays('Immediate joiner only, no 90 days notice')).toBe(0);
    expect(extractNoticePeriodDays('We reply within 14 days to all applicants')).toBeNull();
    expect(extractNoticePeriodDays('React developer building SaaS workflows')).toBeNull();
  });

  it('does not read weekly availability as a notice period', () => {
    expect(extractNoticePeriodDays('Availability: 5 days a week')).toBeNull();
    expect(extractNoticePeriodDays('availability 6 days a week')).toBeNull();
    expect(extractNoticePeriodDays('Availability: 5 days per week')).toBeNull();
    expect(extractNoticePeriodDays('work 6 days a week')).toBeNull();
    expect(extractNoticePeriodDays('Availability: 2 weeks a month')).toBeNull();
    expect(extractNoticePeriodDays('joining within 15 days')).toBe(15);
    expect(extractNoticePeriodDays('immediate joiner')).toBe(0);
  });

  it('extracts fresherFriendly and campusDrive with explicit negatives and null defaults', () => {
    expect(extractFresherFriendly('Open for freshers and final year students')).toBe(true);
    expect(extractFresherFriendly('Experience: 0–1 years in Node.js')).toBe(true);
    expect(extractFresherFriendly('2024/2025 batch BE/BTech hiring')).toBe(true);
    expect(extractFresherFriendly('Graduate Trainee Engineer - Cloud')).toBe(true);
    expect(extractFresherFriendly('Not for freshers. Requires 3+ years.')).toBe(false);
    expect(extractFresherFriendly('Freshers need not apply for this role.')).toBe(false);
    expect(extractFresherFriendly('No freshers please. Experienced candidates only.')).toBe(false);
    expect(extractFresherFriendly('Backend Engineer working on distributed queues')).toBeNull();

    expect(extractCampusDrive('Mega Off-Campus Drive 2026 for SDE-1')).toBe(true);
    expect(extractCampusDrive('On-campus drive at tier-1 colleges')).toBe(true);
    expect(extractCampusDrive('Campus recruitment drive for engineers')).toBe(true);
    expect(extractCampusDrive('This is not a campus drive role')).toBe(false);
    expect(extractCampusDrive('Senior Platform Engineer - Remote')).toBeNull();
  });
});

describe('Phase 36A CTC range validation', () => {
  it.each([
    ['job search', JobSearchQuerySchema],
    ['match feed', MatchFeedQuerySchema],
    ['saved search', SavedSearchQuerySchema],
  ])('rejects an inverted CTC range in the %s query', (_label, schema) => {
    const bad = schema.safeParse({ ctcMinLpa: '20', ctcMaxLpa: '10' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe('Maximum CTC must be at least the minimum CTC');
    expect(schema.safeParse({ ctcMinLpa: '10', ctcMaxLpa: '10' }).success).toBe(true);
    expect(schema.safeParse({ ctcMinLpa: '20' }).success).toBe(true);
    expect(schema.safeParse({ ctcMaxLpa: '10' }).success).toBe(true);
    expect(schema.safeParse({ unknownKey: 1 }).success).toBe(false);
  });

  it('caps the preferred minimum CTC at the query maximum', () => {
    expect(UpdateJobPreferenceSchema.safeParse({ minCtcLpa: 500 }).success).toBe(true);
    expect(UpdateJobPreferenceSchema.safeParse({ minCtcLpa: 501 }).success).toBe(false);
  });
});

describe('Phase 36A API filters, backfill & preferences', () => {
  it('filters jobs and matches while keeping unknown rows unless hideUnknown=true', async () => {
    const u = await makeUser('india-filter');
    const src = await db.jobSource.create({
      data: { type: 'GREENHOUSE', name: 'IndiaSrc', baseUrl: 'https://example.org/gh-36a' },
    });

    const baseListing = (n: number, extra: Record<string, unknown>) => ({
      externalId: `gh-${n}`,
      title: `SDE Role ${n}`,
      companyName: 'BharatTech',
      companySlug: null,
      location: 'Bengaluru, India',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      employmentType: null,
      experienceLevel: null,
      description: 'Build backend APIs.',
      skills: ['TypeScript'],
      requirements: [],
      postedAt: new Date().toISOString(),
      jobUrl: `https://example.org/job/${n}`,
      applyUrl: `https://example.org/apply/${n}`,
      sourcePlatform: 'GREENHOUSE' as const,
      atsIdentifier: null,
      ...extra,
    });

    await ingest(src, [
      baseListing(1, {
        title: 'Ideal Fresher Immediate',
        description: 'CTC ₹6–8 LPA. Immediate joiner. Open for freshers & off-campus drive.',
      }),
      baseListing(2, {
        title: 'Senior High Notice Not Fresher',
        description: 'CTC 20-25 LPA. Notice period up to 60 days. Not for freshers.',
      }),
      baseListing(3, {
        title: 'Unknown Metadata Role',
        description: 'Build cloud services in Bengaluru with TypeScript.',
      }),
    ]);

    const allJobs = await db.job.findMany({ where: { sourceId: src.id } });
    const ideal = allJobs.find((j) => j.title.includes('Ideal Fresher'))!;
    const notFresher = allJobs.find((j) => j.title.includes('Senior High Notice'))!;
    const unknown = allJobs.find((j) => j.title.includes('Unknown Metadata'))!;

    expect(ideal).toMatchObject({
      salaryMinInrYearly: 600_000,
      salaryMaxInrYearly: 800_000,
      noticePeriodDays: 0,
      fresherFriendly: true,
      campusDrive: true,
    });
    expect(notFresher).toMatchObject({
      noticePeriodDays: 60,
      fresherFriendly: false,
      campusDrive: null,
    });
    expect(unknown).toMatchObject({
      salaryMinInrYearly: null,
      noticePeriodDays: null,
      fresherFriendly: null,
    });

    // Default fresherOnly=true includes unknown (null), excludes explicit false ("not for freshers")
    const resDefault = await api
      .get('/api/v1/jobs?fresherOnly=true&noticeMaxDays=30&ctcMinLpa=6&ctcMaxLpa=10')
      .set('Authorization', u.auth)
      .expect(200);
    const defaultTitles = (resDefault.body.data.items as Array<{ title: string }>).map((i) => i.title);
    expect(defaultTitles).toContain(ideal.title);
    expect(defaultTitles).toContain(unknown.title);
    expect(defaultTitles).not.toContain(notFresher.title);

    // hideUnknown=true excludes unknown (null) rows
    const resStrict = await api
      .get('/api/v1/jobs?fresherOnly=true&noticeMaxDays=30&ctcMinLpa=6&ctcMaxLpa=10&hideUnknown=true')
      .set('Authorization', u.auth)
      .expect(200);
    const strictTitles = (resStrict.body.data.items as Array<{ title: string }>).map((i) => i.title);
    expect(strictTitles).toEqual([ideal.title]);

    // Same filters on /api/v1/matches
    for (const j of [ideal, notFresher, unknown]) {
      await db.jobMatch.create({
        data: {
          userId: u.id,
          jobId: j.id,
          score: 82,
          skillMatchPct: 80,
          matchedSkills: ['TypeScript'],
          missingSkills: [],
          experienceMatch: true,
          locationMatch: true,
          salaryMatch: true,
          explanation: 'Match fixture',
          recommendation: 'STRONG_MATCH',
        },
      });
    }

    const matchDefault = await api
      .get('/api/v1/matches?fresherOnly=true&noticeMaxDays=30')
      .set('Authorization', u.auth)
      .expect(200);
    const matchDefaultTitles = (matchDefault.body.data.items as Array<{ job: { title: string } }>).map(
      (i) => i.job.title,
    );
    expect(matchDefaultTitles).toContain(ideal.title);
    expect(matchDefaultTitles).toContain(unknown.title);
    expect(matchDefaultTitles).not.toContain(notFresher.title);

    const matchStrict = await api
      .get('/api/v1/matches?fresherOnly=true&noticeMaxDays=30&hideUnknown=true')
      .set('Authorization', u.auth)
      .expect(200);
    expect((matchStrict.body.data.items as Array<{ job: { title: string } }>).map((i) => i.job.title)).toEqual([
      ideal.title,
    ]);

    // Manual import also populates India fields
    const imported = await manual(u.id, {
      title: 'Graduate Trainee Import',
      companyName: 'Import Corp',
      location: 'Pune, India',
      description: 'CTC up to 12 L. Joining within 2 weeks.',
      applyUrl: 'https://importcorp.example/apply/36a',
      bookmark: false,
      match: false,
    });
    const impRow = await db.job.findUniqueOrThrow({ where: { id: imported.jobId } });
    expect(impRow).toMatchObject({
      salaryMaxInrYearly: 1_200_000,
      noticePeriodDays: 14,
      fresherFriendly: true,
    });
  });

  it('persists new India fields on job-preferences without clobbering on partial PUTs', async () => {
    const u = await makeUser('india-pref');
    await api
      .put('/api/v1/job-preferences')
      .set('Authorization', u.auth)
      .send({ minCtcLpa: 8, noticePeriodDays: 30, fresherOnly: true })
      .expect(200);

    await api
      .put('/api/v1/job-preferences')
      .set('Authorization', u.auth)
      .send({ jobTitles: ['Backend Engineer'] })
      .expect(200);

    const res = await api.get('/api/v1/job-preferences').set('Authorization', u.auth).expect(200);
    expect(res.body.data).toMatchObject({
      jobTitles: ['Backend Engineer'],
      minCtcLpa: 8,
      noticePeriodDays: 30,
      fresherOnly: true,
    });
  });

  it('backfills India fields idempotently without overwriting existing INR yearly salary', async () => {
    const src = await db.jobSource.create({
      data: { type: 'LEVER', name: 'BackfillSrc', baseUrl: 'https://example.org/lever-36a' },
    });

    const jobA = await db.job.create({
      data: {
        sourceId: src.id,
        sourcePlatform: 'LEVER',
        externalId: `bf-a-${++seq}`,
        fingerprint: `bf-a-${seq}-${randomUUID()}`,
        title: 'Campus Drive Software Engineer',
        description: 'CTC 0.5 Cr. Immediate joiner. Off-campus drive.',
        jobUrl: 'https://example.org/bf/a',
        applyUrl: 'https://example.org/bf/a/apply',
        // Pre-populated INR yearly salary must NOT be overwritten
        salaryMinInrYearly: 4_200_000,
        salaryMaxInrYearly: 4_800_000,
        salaryPeriod: 'YEAR',
      },
    });
    const jobB = await db.job.create({
      data: {
        sourceId: src.id,
        sourcePlatform: 'LEVER',
        externalId: `bf-b-${++seq}`,
        fingerprint: `bf-b-${seq}-${randomUUID()}`,
        title: 'Trainee Software Engineer',
        description: 'Stipend 15k–25k per month. Notice period <= 15 days. Freshers welcome.',
        jobUrl: 'https://example.org/bf/b',
        applyUrl: 'https://example.org/bf/b/apply',
      },
    });

    const first = await backfillIndiaFieldsBatch({ after: null, limit: 500, client: db });
    expect(first.updated).toBeGreaterThanOrEqual(2);

    const updatedA = await db.job.findUniqueOrThrow({ where: { id: jobA.id } });
    expect(updatedA).toMatchObject({
      salaryMinInrYearly: 4_200_000,
      salaryMaxInrYearly: 4_800_000,
      noticePeriodDays: 0,
      campusDrive: true,
    });

    const updatedB = await db.job.findUniqueOrThrow({ where: { id: jobB.id } });
    expect(updatedB).toMatchObject({
      salaryPeriod: 'MONTH',
      salaryMinInrYearly: 180_000,
      salaryMaxInrYearly: 300_000,
      noticePeriodDays: 15,
      fresherFriendly: true,
    });

    // Second run is strictly idempotent (0 rows modified)
    const second = await backfillIndiaFieldsBatch({ after: null, limit: 500, client: db });
    expect(second.updated).toBe(0);

    // Resumable maintenance runner honours per-run maxRows and completes across passes
    const partial = await runIndiaFieldsBackfill({ maxRows: 1, batchSize: 1, client: db });
    expect(partial.scanned).toBe(1);
    const finish = await runIndiaFieldsBackfill({
      after: partial.nextCursor,
      maxRows: 100,
      batchSize: 50,
      client: db,
    });
    expect(finish.done).toBe(true);
    expect(extractIndiaFields({ title: 'SDE', description: 'CTC up to 12 L' }).salaryMaxInrYearly).toBe(1_200_000);
  });
});
