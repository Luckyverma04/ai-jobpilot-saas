import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PublicJobItemSchema,
  SEO_CITIES,
  SEO_ROLES,
  SEO_STATIC_PUBLIC_PATHS,
} from '@jobpilot/shared';
import { createApp } from '../src/app.js';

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

describe('Phase 37A — Public Jobs API, SEO static generator, sitemap & robots', () => {
  it('serves rate-limited public jobs with edge cache headers and excludes private/expired/high-risk rows', async () => {
    const app = createApp();
    const user = await db.user.create({
      data: {
        email: `seo-private-${randomUUID().slice(0, 6)}@example.org`,
        passwordHash: 'hash',
        fullName: 'Private Importer',
        emailVerified: true,
        accountStatus: 'ACTIVE',
      },
    });
    const company = await db.company.create({
      data: { name: 'Bengaluru Cloud Systems', normalizedName: `blr-cloud-${randomUUID().slice(0, 6)}` },
    });
    const src = await db.jobSource.create({
      data: {
        type: 'GREENHOUSE',
        name: `PublicSEO-${randomUUID().slice(0, 6)}`,
        baseUrl: `https://example.org/gh-${randomUUID()}`,
      },
    });

    const publicMatch = await db.job.create({
      data: {
        company: { connect: { id: company.id } },
        source: { connect: { id: src.id } },
        title: 'Software Engineer — Distributed Systems',
        location: 'Bengaluru, Karnataka, India',
        description: 'Build reliable APIs and TypeScript services.',
        skills: ['TypeScript', 'PostgreSQL'],
        requirements: [],
        sourcePlatform: 'GREENHOUSE',
        externalId: `pub-1-${randomUUID()}`,
        jobUrl: 'https://example.org/jobs/1',
        applyUrl: 'https://example.org/jobs/1/apply',
        fingerprint: `fp-1-${randomUUID()}`,
        salaryMinInrYearly: 1_200_000,
        salaryMaxInrYearly: 1_800_000,
        noticePeriodDays: 0,
        fresherFriendly: true,
      },
    });

    // Should be excluded: different city/role
    await db.job.create({
      data: {
        company: { connect: { id: company.id } },
        source: { connect: { id: src.id } },
        title: 'Data Scientist',
        location: 'Mumbai, India',
        description: 'ML experiments in Mumbai.',
        skills: ['Python'],
        requirements: [],
        sourcePlatform: 'GREENHOUSE',
        externalId: `pub-2-${randomUUID()}`,
        jobUrl: 'https://example.org/jobs/2',
        applyUrl: 'https://example.org/jobs/2/apply',
        fingerprint: `fp-2-${randomUUID()}`,
      },
    });

    // Should be excluded: private user manual import
    await db.job.create({
      data: {
        importedBy: { connect: { id: user.id } },
        source: { connect: { id: src.id } },
        title: 'Software Engineer (Private Import)',
        location: 'Bengaluru, India',
        description: 'Private user bookmark',
        skills: ['TypeScript'],
        requirements: [],
        sourcePlatform: 'MANUAL_IMPORT',
        externalId: `priv-3-${randomUUID()}`,
        jobUrl: 'https://example.org/jobs/3',
        applyUrl: 'https://example.org/jobs/3/apply',
        fingerprint: `fp-3-${randomUUID()}`,
      },
    });

    // Should be excluded: expired posting
    await db.job.create({
      data: {
        company: { connect: { id: company.id } },
        source: { connect: { id: src.id } },
        title: 'Software Engineer (Expired)',
        location: 'Bengaluru, India',
        description: 'Closed role',
        skills: ['TypeScript'],
        requirements: [],
        sourcePlatform: 'GREENHOUSE',
        isExpired: true,
        externalId: `exp-4-${randomUUID()}`,
        jobUrl: 'https://example.org/jobs/4',
        applyUrl: 'https://example.org/jobs/4/apply',
        fingerprint: `fp-4-${randomUUID()}`,
      },
    });

    // Should be excluded: high risk
    await db.job.create({
      data: {
        company: { connect: { id: company.id } },
        source: { connect: { id: src.id } },
        title: 'Software Engineer (Suspicious)',
        location: 'Bengaluru, India',
        description: 'Registration fee scam',
        skills: ['TypeScript'],
        requirements: [],
        sourcePlatform: 'GREENHOUSE',
        riskLevel: 'HIGH',
        externalId: `risk-5-${randomUUID()}`,
        jobUrl: 'https://example.org/jobs/5',
        applyUrl: 'https://example.org/jobs/5/apply',
        fingerprint: `fp-5-${randomUUID()}`,
      },
    });

    const res = await request(app).get(
      '/api/v1/public/jobs?role=software-engineer&city=bengaluru&limit=20',
    );
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe(
      'public, s-maxage=600, stale-while-revalidate=86400',
    );
    expect(res.headers['ratelimit']).toBeTruthy();

    const data = res.body.data;
    expect(data.role).toBe('Software Engineer');
    expect(data.city).toBe('Bengaluru');
    expect(data.total).toBe(1);
    expect(data.items).toHaveLength(1);
    expect(data.items[0].id).toBe(publicMatch.id);
    expect(data.items[0].salaryLabel).toBe('₹12–18 LPA');
    expect(data.items[0].noticePeriodDays).toBe(0);
    expect(data.items[0]).not.toHaveProperty('importedById');
    expect(data.items[0]).not.toHaveProperty('description');
  });

  it('matches roles on the job title, not on descriptions or skills', async () => {
    const app = createApp();
    const src = await db.jobSource.create({
      data: {
        type: 'GREENHOUSE',
        name: `PublicSEO-${randomUUID().slice(0, 6)}`,
        baseUrl: `https://example.org/gh-${randomUUID()}`,
      },
    });
    const pm = await db.job.create({
      data: {
        source: { connect: { id: src.id } },
        title: 'Product Manager II - Ranking',
        location: 'Chennai, India',
        description: 'Work closely with every software engineer and the backend team.',
        skills: ['software engineer', 'backend'],
        requirements: [],
        sourcePlatform: 'GREENHOUSE',
        externalId: `pm-${randomUUID()}`,
        jobUrl: 'https://example.org/jobs/pm',
        applyUrl: 'https://example.org/jobs/pm/apply',
        fingerprint: `fp-pm-${randomUUID()}`,
      },
    });
    for (const role of ['software-engineer', 'backend-engineer']) {
      const res = await request(app).get(`/api/v1/public/jobs?role=${role}&city=chennai`);
      expect(res.status).toBe(200);
      expect(res.body.data.items.map((i: { id: string }) => i.id)).not.toContain(pm.id);
    }
    const res = await request(app).get('/api/v1/public/jobs?role=product-manager&city=chennai');
    expect(res.status).toBe(200);
    expect(res.body.data.items.map((i: { id: string }) => i.id)).toContain(pm.id);
  });

  it('publishes only https job links and drops rows that have none', async () => {
    const src = await db.jobSource.create({
      data: {
        type: 'GREENHOUSE',
        name: `PublicSEO-${randomUUID().slice(0, 6)}`,
        baseUrl: `https://example.org/gh-${randomUUID()}`,
      },
    });
    const createJob = (jobUrl: string, applyUrl: string) =>
      db.job.create({
        data: {
          source: { connect: { id: src.id } },
          title: 'DevOps Engineer',
          location: 'Pune, India',
          description: 'Operate CI/CD pipelines.',
          skills: [],
          requirements: [],
          sourcePlatform: 'GREENHOUSE',
          externalId: `link-${randomUUID()}`,
          jobUrl,
          applyUrl,
          fingerprint: `fp-link-${randomUUID()}`,
        },
      });
    const badApply = await createJob('https://example.org/jobs/safe', 'javascript:alert(1)');
    const badJob = await createJob('http://example.org/jobs/x', 'https://example.org/jobs/x/apply');
    const bothBad = await createJob('http://example.org/jobs/y', 'javascript:alert(1)');

    const res = await request(createApp()).get(
      '/api/v1/public/jobs?role=devops-engineer&city=pune',
    );
    expect(res.status).toBe(200);
    const items = res.body.data.items as Array<{ id: string; jobUrl: string; applyUrl: string }>;
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(badApply.id)).toMatchObject({
      jobUrl: 'https://example.org/jobs/safe',
      applyUrl: 'https://example.org/jobs/safe',
    });
    expect(byId.get(badJob.id)).toMatchObject({
      jobUrl: 'https://example.org/jobs/x/apply',
      applyUrl: 'https://example.org/jobs/x/apply',
    });
    expect(byId.has(bothBad.id)).toBe(false);
    expect(items).toHaveLength(2);
    expect(res.body.data.total).toBe(3);
    expect(JSON.stringify(res.body)).not.toContain('javascript:');

    const item = res.body.data.items[0];
    for (const field of ['jobUrl', 'applyUrl']) {
      expect(
        PublicJobItemSchema.safeParse({ ...item, [field]: 'javascript:alert(1)' }).success,
      ).toBe(false);
    }
  });

  it('accepts only catalog roles and cities', async () => {
    const app = createApp();
    for (const query of ['role=underwater-welder', 'city=atlantis', 'role=%25']) {
      const res = await request(app).get(`/api/v1/public/jobs?${query}`);
      expect(res.status, query).toBe(400);
    }
    for (const query of ['role=backend-engineer&city=hyderabad', 'role=Backend%20Engineer']) {
      const res = await request(app).get(`/api/v1/public/jobs?${query}`);
      expect(res.status, query).toBe(200);
      expect(res.body.data.role).toBe('Backend Engineer');
    }
  });

  it('pre-renders 120 static HTML pages with canonical, OG, JSON-LD, related links, sitemap.xml & robots.txt using SITE_URL', async () => {
    const mod = await import('../../frontend/scripts/generate-seo-pages.mjs');
    const outDir = mkdtempSync(resolve(tmpdir(), 'jobpilot-seo-'));
    try {
      const siteUrl = 'https://trazooglobal.com';
      const result = mod.generateSeoPages({ distDir: outDir, siteUrl });
      expect(result.count).toBe(SEO_ROLES.length * SEO_CITIES.length);
      expect(result.count).toBe(120);

      const pagePath = resolve(outDir, 'seo/jobs/software-engineer-in-bengaluru.html');
      const html = readFileSync(pagePath, 'utf8');
      expect(html).toContain('<title>Software Engineer Jobs in Bengaluru — AI JobPilot</title>');
      expect(html).toContain(
        '<link rel="canonical" href="https://trazooglobal.com/jobs/software-engineer-in-bengaluru" />',
      );
      expect(html).toContain(
        '<meta property="og:url" content="https://trazooglobal.com/jobs/software-engineer-in-bengaluru" />',
      );
      expect(html).toContain('href="/jobs/software-engineer-in-hyderabad"');
      expect(html).toContain('href="/jobs/backend-engineer-in-bengaluru"');
      expect(html).toContain('/api/v1/public/jobs?role=');
      expect(html).toContain("href.startsWith('https://')");
      expect(html).not.toContain('apply.href = job.');

      const ldMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
      expect(ldMatch).toBeTruthy();
      const ld = JSON.parse(ldMatch![1]!) as Array<{ '@type': string }>;
      expect(ld.map((item) => item['@type'])).toEqual(['BreadcrumbList', 'CollectionPage']);

      const sitemap = readFileSync(resolve(outDir, 'sitemap.xml'), 'utf8');
      const urls = sitemap.match(/<url>/g) ?? [];
      expect(urls).toHaveLength(SEO_STATIC_PUBLIC_PATHS.length + 120);
      expect(sitemap).toContain(
        '<loc>https://trazooglobal.com/jobs/software-engineer-in-bengaluru</loc>',
      );

      const robots = readFileSync(resolve(outDir, 'robots.txt'), 'utf8');
      expect(robots).toContain('Sitemap: https://trazooglobal.com/sitemap.xml');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
