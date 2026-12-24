import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { Prisma, PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { ingest, jobInsertColumns } from '../src/modules/job-sources/ingest.js';
import { resetSearchFtsCache } from '../src/modules/jobs/search.js';
import { SEARCH_VERSION } from '../src/modules/jobs/quality.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
let seeded: Awaited<ReturnType<typeof seedJobs>>;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

const app = createApp();
const api = request(app);

async function createPGlitePrisma(options?: { beforeMigration?: string; withTrgm?: boolean }) {
  const instance = options?.withTrgm
    ? await PGlite.create({ extensions: { pg_trgm } })
    : await PGlite.create();
  const names = readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n) && (!options?.beforeMigration || n < options.beforeMigration))
    .sort();
  for (const name of names) {
    await instance.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  // Sign-in reads Phase 35C's new columns with plain queries, so (per docs/deployment.md) they are
  // always applied before the code ships.
  if (options?.beforeMigration)
    await instance.exec(
      readFileSync('prisma/migrations/20270122090000_phase35c_admin_totp/migration.sql', 'utf8'),
    );
  const port = randomInt(30000, 49000);
  const sock = new PGLiteSocketServer({ db: instance, host: '127.0.0.1', port });
  await sock.start();
  const client = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
  return { instance, sock, client };
}

beforeAll(async () => {
  const setup = await createPGlitePrisma({ withTrgm: true });
  pg = setup.instance;
  server = setup.sock;
  db = setup.client;
  seeded = await seedJobs(db, 'main');
}, 60000);

afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(() => {
  resetSearchFtsCache();
});

async function createUserAndToken(email: string) {
  const signup = await api
    .post('/api/v1/auth/signup')
    .send({
      email,
      fullName: 'FTS Search User',
      password: 'test-only-password',
      acceptedTerms: true,
      termsVersion: '2026-12-v1',
    })
    .expect(201);
  const userId = signup.body.data.user.id as string;
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });
  const login = await api
    .post('/api/v1/auth/login')
    .send({ email, password: 'test-only-password' })
    .expect(200);
  return { userId, auth: 'Bearer ' + (login.body.data.accessToken as string) };
}

async function seedJobs(targetDb: PrismaClient, prefix: string) {
  const source = await targetDb.jobSource.create({
    data: {
      name: prefix + ' Source',
      type: 'GREENHOUSE',
      baseUrl: 'https://boards.example/' + prefix,
    },
  });
  const razorpay = await targetDb.company.create({
    data: {
      name: 'Razorpay',
      normalizedName: prefix + '-razorpay',
    },
  });
  const acme = await targetDb.company.create({
    data: {
      name: 'Acme Systems',
      normalizedName: prefix + '-acme',
    },
  });

  const common = {
    sourceId: source.id,
    sourcePlatform: 'GREENHOUSE' as const,
    searchVersion: SEARCH_VERSION,
    searchIndia: true,
    searchTags: [] as string[],
  };

  const titleMatch = await targetDb.job.create({
    data: {
      ...common,
      companyId: acme.id,
      externalId: prefix + '-1',
      fingerprint: prefix + '-1-' + randomUUID(),
      title: 'Senior React Engineer',
      location: 'Bengaluru, India',
      description: 'Build distributed frontend web applications in React.',
      skills: ['React', 'TypeScript'],
      searchRank: 3,
      searchBand: 'EXPERIENCED',
      jobUrl: 'https://example.org/jobs/1',
      applyUrl: 'https://example.org/apply/1',
    },
  });

  const skillMatch = await targetDb.job.create({
    data: {
      ...common,
      companyId: acme.id,
      externalId: prefix + '-2',
      fingerprint: prefix + '-2-' + randomUUID(),
      title: 'Full Stack Product Developer',
      location: 'Bengaluru, India',
      description: 'Work across Node APIs and modern UI architecture.',
      skills: ['React', 'Node.js'],
      searchRank: 3,
      searchBand: 'EXPERIENCED',
      jobUrl: 'https://example.org/jobs/2',
      applyUrl: 'https://example.org/apply/2',
    },
  });

  const descOnlyMatch = await targetDb.job.create({
    data: {
      ...common,
      companyId: razorpay.id,
      externalId: prefix + '-3',
      fingerprint: prefix + '-3-' + randomUUID(),
      title: 'Platform Ops Lead',
      location: 'Remote - India',
      description: 'Manage payments infrastructure with occasional React admin tooling.',
      skills: ['Kubernetes', 'Terraform'],
      searchRank: 3,
      searchBand: 'MID',
      jobUrl: 'https://example.org/jobs/3',
      applyUrl: 'https://example.org/apply/3',
    },
  });

  const kubeJob = await targetDb.job.create({
    data: {
      ...common,
      companyId: acme.id,
      externalId: prefix + '-4',
      fingerprint: prefix + '-4-' + randomUUID(),
      title: 'Senior Kubernetes Platform Engineer',
      location: 'Hyderabad, India',
      description: 'Scale distributed systems and container orchestration.',
      skills: ['Kubernetes', 'Go', 'Docker'],
      searchRank: 4,
      searchBand: 'EXPERIENCED',
      jobUrl: 'https://example.org/jobs/4',
      applyUrl: 'https://example.org/apply/4',
    },
  });

  const tsJob = await targetDb.job.create({
    data: {
      ...common,
      companyId: acme.id,
      externalId: prefix + '-5',
      fingerprint: prefix + '-5-' + randomUUID(),
      title: 'Senior TypeScript Backend Engineer',
      location: 'Pune, India',
      description: 'Design resilient event-driven APIs.',
      skills: ['TypeScript', 'PostgreSQL'],
      searchRank: 3,
      searchBand: 'FRESHER',
      jobUrl: 'https://example.org/jobs/5',
      applyUrl: 'https://example.org/apply/5',
    },
  });

  const downranked = await targetDb.job.create({
    data: {
      ...common,
      companyId: acme.id,
      externalId: prefix + '-6',
      fingerprint: prefix + '-6-' + randomUUID(),
      title: 'React Enterprise Sales Coordinator',
      location: 'Mumbai, India',
      description: 'Coordinate enterprise React licensing accounts.',
      skills: ['React'],
      searchRank: -1,
      searchBand: 'EXPERIENCED',
      jobUrl: 'https://example.org/jobs/6',
      applyUrl: 'https://example.org/apply/6',
    },
  });

  return { titleMatch, skillMatch, descOnlyMatch, kubeJob, tsJob, downranked };
}

describe('Phase 38A full-text & trigram job search', () => {
  it('weights title (A) > skills/company (B) > description (C) while honouring searchRank & band', async () => {
    const { auth, userId } = await createUserAndToken('fts-weights@example.org');

    const res = await api
      .get('/api/v1/jobs?q=React')
      .set('Authorization', auth)
      .expect(200);
    const titles = (res.body.data.items as { id: string; title: string }[]).map((j) => j.title);

    // Title A ranks first, skills B beats description C, down-ranked (-1) stays last or excluded by tech filter
    expect(titles.slice(0, 3)).toEqual([
      'Senior React Engineer',
      'Full Stack Product Developer',
      'Platform Ops Lead',
    ]);

    // Experience band filter still composes with FTS query
    const midOnly = await api
      .get('/api/v1/jobs?q=React&experienceBand=MID')
      .set('Authorization', auth)
      .expect(200);
    expect((midOnly.body.data.items as { id: string }[]).map((j) => j.id)).toEqual([
      seeded.descOnlyMatch.id,
    ]);

    // Catalog Company.name matching works seamlessly
    const byCompany = await api
      .get('/api/v1/jobs?q=Razorpay')
      .set('Authorization', auth)
      .expect(200);
    expect((byCompany.body.data.items as { title: string }[]).map((j) => j.title)).toEqual([
      'Platform Ops Lead',
    ]);

    // Match feed search also works cleanly
    await db.jobMatch.create({
      data: {
        userId,
        jobId: seeded.titleMatch.id,
        score: 88,
        skillMatchPct: 0.9,
        missingSkills: [],
        experienceMatch: true,
        locationMatch: true,
        salaryMatch: true,
        explanation: 'Strong React fit',
        recommendation: 'APPLY',
      },
    });
    const matchRes = await api
      .get('/api/v1/matches?search=React')
      .set('Authorization', auth)
      .expect(200);
    expect((matchRes.body.data.items as { job: { id: string } }[]).map((m) => m.job.id)).toEqual([
      seeded.titleMatch.id,
    ]);
  });

  it('handles typos, short terms, multi-word queries, and websearch exclusions', async () => {
    const { auth } = await createUserAndToken('fts-fuzzy@example.org');

    // Misspelt single term via pg_trgm word_similarity / <% GIN index
    const typoSingle = await api
      .get('/api/v1/jobs?q=kubernets')
      .set('Authorization', auth)
      .expect(200);
    expect((typoSingle.body.data.items as { title: string }[]).map((j) => j.title)).toEqual([
      'Senior Kubernetes Platform Engineer',
    ]);

    // Short partial term (4 chars)
    const shortTerm = await api
      .get('/api/v1/jobs?q=reac')
      .set('Authorization', auth)
      .expect(200);
    expect((shortTerm.body.data.items as { title: string }[]).map((j) => j.title)).toContain(
      'Senior React Engineer',
    );

    // Multi-word typo query
    const multiTypo = await api
      .get('/api/v1/jobs?q=' + encodeURIComponent('typescrpt enginer'))
      .set('Authorization', auth)
      .expect(200);
    expect((multiTypo.body.data.items as { title: string }[]).map((j) => j.title)).toEqual([
      'Senior TypeScript Backend Engineer',
    ]);

    // Multi-word websearch exclusion (-kubernetes excludes Kubernetes Platform Ops Lead)
    const excluded = await api
      .get('/api/v1/jobs?q=' + encodeURIComponent('react -kubernetes'))
      .set('Authorization', auth)
      .expect(200);
    const excludedTitles = (excluded.body.data.items as { title: string }[]).map((j) => j.title);
    expect(excludedTitles).toContain('Senior React Engineer');
    expect(excludedTitles).not.toContain('Platform Ops Lead');
  });

  it('builds usable GIN indexes: a bare @@ or <% query can use each one (index check only)', async () => {
    // On small in-memory PGlite tables (< ~1k rows) the planner prefers a cheap Seq Scan;
    // disabling seqscan inside a rolled-back transaction verifies both GIN indexes are valid and chosen.
    await pg.exec('BEGIN; SET LOCAL enable_seqscan = off;');
    try {
      const ftsPlan = await pg.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id FROM "Job" WHERE "searchDocument" @@ websearch_to_tsquery('simple', 'react engineer')`,
      );
      const ftsText = ftsPlan.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(ftsText).toMatch(/Job_searchDocument_idx/);

      const trgmPlan = await pg.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id FROM "Job" WHERE 'kubernets' <% title`,
      );
      const trgmText = trgmPlan.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(trgmText).toMatch(/Job_title_trgm_idx/);
    } finally {
      await pg.exec('ROLLBACK;');
    }
  });

  it('indexes only the first 4000 characters and accepts a very long description', async () => {
    const { auth } = await createUserAndToken('fts-long@example.org');
    // Distinct three-byte words: indexed in full this exceeds the 1 MB tsvector limit.
    let filler = '';
    for (let i = 0; filler.length < 600_000; i++)
      filler += String.fromCodePoint(0x4e00 + (i % 20000), 0x4e00 + Math.floor(i / 20000)) + '漢 ';
    const description = ('quokkaterm ' + filler).slice(0, 599_980) + ' wombatterm';
    const source = await db.jobSource.findFirstOrThrow({ where: { name: 'main Source' } });
    const job = await db.job.create({
      data: {
        sourceId: source.id,
        sourcePlatform: 'GREENHOUSE',
        externalId: 'long-1',
        fingerprint: 'long-1-' + randomUUID(),
        title: 'Software Engineer',
        location: 'Pune, India',
        description,
        searchVersion: SEARCH_VERSION,
        searchIndia: true,
        searchRank: 3,
        jobUrl: 'https://example.org/jobs/long',
        applyUrl: 'https://example.org/apply/long',
      },
    });
    const ids = async (q: string) => {
      const res = await api.get('/api/v1/jobs?q=' + q).set('Authorization', auth).expect(200);
      return (res.body.data.items as { id: string }[]).map((j) => j.id);
    };
    expect(await ids('quokkaterm')).toEqual([job.id]);
    // Past the cap: full-text modes no longer ILIKE the description.
    expect(await ids('wombatterm')).toEqual([]);
    await db.job.delete({ where: { id: job.id } });
  });

  it('derives the ingest column list from the Prisma schema and keeps indexed fields', async () => {
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Job')!;
    const expected = model.fields
      .filter((f) => (f.kind === 'scalar' || f.kind === 'enum') && f.name !== 'searchDocument')
      .map((f) => f.dbName ?? f.name);
    expect([...jobInsertColumns].sort()).toEqual(expected.sort());
    const columns = await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'Job' AND is_generated = 'NEVER'`,
    );
    expect([...jobInsertColumns].sort()).toEqual(columns.rows.map((r) => r.column_name).sort());

    const source = await db.jobSource.create({
      data: { name: 'Ingest Source', type: 'GREENHOUSE', baseUrl: 'https://boards.example/ingest' },
    });
    await ingest(source, [
      {
        externalId: 'ingest-1',
        sourcePlatform: 'GREENHOUSE',
        companyName: 'Acme Ingest',
        title: 'Backend Engineer',
        location: 'Pune, India',
        description: 'Immediate joiners preferred. Notice period 30 days.',
        skills: ['Go'],
        requirements: [],
        jobUrl: 'https://example.org/jobs/ingest-1',
        applyUrl: 'https://example.org/apply/ingest-1',
      },
    ]);
    const stored = await db.job.findFirstOrThrow({ where: { sourceId: source.id } });
    expect(stored.noticePeriodDays).toBe(30);
    expect(stored.searchVersion).toBe(SEARCH_VERSION);
    expect(stored.employmentType).toBeNull();
    await db.job.deleteMany({ where: { sourceId: source.id } });
  });

  it('falls back cleanly to ILIKE when migration 20270114090000_phase38a_fts is still pending', async () => {
    const legacy = await createPGlitePrisma({
      beforeMigration: '20270114090000',
      withTrgm: false,
    });
    const prevDb = db;
    db = legacy.client;
    resetSearchFtsCache();

    try {
      const { auth } = await createUserAndToken('fts-fallback@example.org');
      await seedJobs(legacy.client, 'lag');

      const res = await api
        .get('/api/v1/jobs?q=React')
        .set('Authorization', auth)
        .expect(200);
      const titles = (res.body.data.items as { title: string }[]).map((j) => j.title);
      expect(titles).toContain('Senior React Engineer');
      expect(titles).toContain('Full Stack Product Developer');
    } finally {
      db = prevDb;
      resetSearchFtsCache();
      await legacy.client.$disconnect();
      await legacy.sock.stop();
      await legacy.instance.close();
    }
  });
});
