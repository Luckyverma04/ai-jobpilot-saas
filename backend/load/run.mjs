import { randomInt, randomUUID, createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import autocannon from 'autocannon';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { assertSafeTarget, getArg } from '../scripts/_db-guard.mjs';

const argv = process.argv.slice(2);
const isFull = argv.includes('--full');
const targetArg = getArg('target', argv);
const includeExplain = argv.includes('--explain') || !isFull;

if (targetArg) {
  assertSafeTarget('load test HTTP target', targetArg, argv);
}
if (process.env.DATABASE_URL) {
  assertSafeTarget('DATABASE_URL', process.env.DATABASE_URL, argv);
}
if (process.env.NODE_ENV === 'production' && !argv.includes('--i-understand')) {
  console.error('Refusing to run load tests with NODE_ENV=production unless --i-understand is set.');
  process.exit(1);
}

const distAppPath = path.resolve('backend/dist/app.js');
if (!existsSync(distAppPath)) {
  console.error('backend/dist/app.js not found. Run `npm run build` before `npm run load:smoke`.');
  process.exit(1);
}

const THRESHOLDS = {
  health: { p95Ms: 150, maxErrRate: 0 },
  authLogin: { p95Ms: 800, maxErrRate: 0 },
  authRefresh: { p95Ms: 250, maxErrRate: 0 },
  jobsSearch: { p95Ms: 400, maxErrRate: 0 },
  matchesList: { p95Ms: 400, maxErrRate: 0 },
  applicationsList: { p95Ms: 300, maxErrRate: 0 },
  resumesList: { p95Ms: 300, maxErrRate: 0 },
};

function runBench(opts) {
  return new Promise((resolve, reject) => {
    autocannon(opts, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}

async function main() {
  const pg = await PGlite.create();
  const migrationsDir = path.resolve('backend/prisma/migrations');
  for (const name of readdirSync(migrationsDir)
    .filter((n) => /^\d/.test(n))
    .sort()) {
    await pg.exec(readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8'));
  }

  const dbPort = randomInt(31000, 48000);
  const socketServer = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port: dbPort });
  await socketServer.start();
  const dbUrl = `postgresql://postgres@127.0.0.1:${dbPort}/postgres?sslmode=disable&connection_limit=1`;

  // Set isolated local environment BEFORE loading compiled backend modules.
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'info';
  process.env.DATABASE_URL = dbUrl;
  process.env.DIRECT_URL = dbUrl;
  process.env.CORS_ORIGIN = 'http://127.0.0.1:5173';
  process.env.APP_BASE_URL = 'http://127.0.0.1:5173';
  process.env.JWT_ACCESS_SECRET = 'load-test-access-secret-minimum-32-characters-long';
  process.env.JWT_REFRESH_SECRET = 'load-test-refresh-secret-minimum-32-characters-long';
  process.env.AI_PROVIDER = 'deterministic';
  process.env.ENABLE_BULLMQ_WORKERS = 'false';
  process.env.ENABLE_JOB_SYNC_WORKER = 'false';
  process.env.ENABLE_JOB_SYNC_SCHEDULER = 'false';
  process.env.ENABLE_PAID_AI_PROVIDERS = 'false';
  process.env.ENABLE_LIVE_PAYMENTS = 'false';
  process.env.REDIS_URL = '';

  const { createApp } = await import('../dist/app.js');
  const { getPrismaClient, disconnectPrisma } = await import('../dist/config/prisma.js');
  const { env } = await import('../dist/config/env.js');

  const prisma = getPrismaClient();
  if (!prisma) throw new Error('Failed to initialize local PrismaClient');

  let httpServer;
  try {
    const password = 'LoadTestPassword123!';
    const passwordHash = await bcrypt.hash(password, 10);

    const users = [];
    for (let i = 0; i < 5; i++) {
      const user = await prisma.user.create({
        data: {
          email: `load-user-${i}@example.test`,
          fullName: `Load User ${i}`,
          passwordHash,
          emailVerified: true,
        },
      });
      users.push(user);
    }

    const primary = users[0];
    const accessFamily = randomUUID();
    await prisma.refreshToken.create({
      data: {
        userId: primary.id,
        familyId: accessFamily,
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const accessToken =
      'Bearer ' +
      jwt.sign({ family: accessFamily }, env.JWT_ACCESS_SECRET, {
        subject: primary.id,
        issuer: 'jobpilot',
        audience: 'access',
        jwtid: randomUUID(),
        expiresIn: 3600,
      });

    // Issue 6 distinct single-use refresh cookies so refresh load test exercises real rotation without replay revocation.
    const refreshCookies = [];
    for (let i = 0; i < 6; i++) {
      const targetUser = users[i % users.length];
      const familyId = randomUUID();
      const jti = randomUUID();
      const rawJwt = jwt.sign({ family: familyId }, env.JWT_REFRESH_SECRET, {
        subject: targetUser.id,
        issuer: 'jobpilot',
        audience: 'refresh',
        jwtid: jti,
        expiresIn: 3600,
      });
      const tokenHash = createHash('sha256').update(rawJwt).digest('hex');
      await prisma.refreshToken.create({
        data: {
          userId: targetUser.id,
          familyId,
          tokenHash,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      });
      refreshCookies.push(`jobpilot_refresh=${rawJwt}`);
    }

    // Ensure UserProfile and JobPreference exist for search/matching queries.
    for (const u of users) {
      await prisma.userProfile.create({ data: { userId: u.id, fullName: u.fullName } });
      await prisma.jobPreference.create({ data: { userId: u.id } });
      await prisma.subscription.create({ data: { userId: u.id } });
      await prisma.usageCredit.create({
        data: { userId: u.id, dailyResetAt: new Date(Date.now() + 86_400_000) },
      });
    }

    const source = await prisma.jobSource.create({
      data: { type: 'OTHER', name: 'Load Test Board', baseUrl: 'https://load.example.test' },
    });

    const jobData = [];
    for (let i = 0; i < 150; i++) {
      jobData.push({
        externalId: `load-job-${i}`,
        fingerprint: `load-fp-${i}`,
        sourceId: source.id,
        title: i % 2 === 0 ? `Backend Platform Engineer ${i}` : `Full Stack Engineer ${i}`,
        location: i % 3 === 0 ? 'Bengaluru, India' : i % 3 === 1 ? 'Remote India' : 'Hyderabad, India',
        description: 'Build reliable Node.js, TypeScript, and PostgreSQL microservices.',
        skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'Redis'],
        requirements: ['3+ years backend engineering'],
        jobUrl: `https://load.example.test/jobs/${i}`,
        applyUrl: `https://load.example.test/apply/${i}`,
        sourcePlatform: 'OTHER',
        postedAt: new Date(Date.now() - i * 3600_000),
        searchRank: 100 - (i % 50),
        searchIndia: true,
        searchBand: 'INDIA_HIGH',
        searchTags: ['role:backend', 'loc:india'],
        riskLevel: 'LOW',
        searchVersion: 2,
      });
    }
    await prisma.job.createMany({ data: jobData });

    const createdJobs = await prisma.job.findMany({ take: 30, orderBy: { createdAt: 'desc' } });
    await prisma.jobMatch.createMany({
      data: createdJobs.map((j, idx) => ({
        userId: primary.id,
        jobId: j.id,
        score: 95 - (idx % 30),
        skillMatchPct: 85,
        missingSkills: ['Docker'],
        experienceMatch: true,
        locationMatch: true,
        salaryMatch: true,
        explanation: 'Strong match on TypeScript and PostgreSQL.',
        recommendation: 'APPLY',
      })),
    });

    await prisma.application.createMany({
      data: createdJobs.slice(0, 15).map((j, idx) => ({
        userId: primary.id,
        jobId: j.id,
        applyUrl: j.applyUrl,
        status: idx % 2 === 0 ? 'SAVED' : 'PENDING',
      })),
    });

    const resume = await prisma.resume.create({
      data: {
        userId: primary.id,
        title: 'Backend Engineer Resume',
        targetRole: 'Senior Backend Engineer',
        isDefault: true,
      },
    });
    const version = await prisma.resumeVersion.create({
      data: {
        resumeId: resume.id,
        userId: primary.id,
        versionNumber: 1,
        originalFileName: 'resume.pdf',
        fileType: 'PDF',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        storageKey: `local:${primary.id}/${resume.id}/v1.pdf`,
        extractedText: 'TypeScript Node.js PostgreSQL Redis engineering experience.',
        parseStatus: 'COMPLETED',
      },
    });
    await prisma.resume.update({ where: { id: resume.id }, data: { activeVersionId: version.id } });

    const app = createApp();
    httpServer = await new Promise((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    const addr = httpServer.address();
    const baseUrl = targetArg ? targetArg.replace(/\/$/, '') : `http://127.0.0.1:${addr.port}`;

    const duration = isFull ? 4 : 2;
    const connections = isFull ? 8 : 4;

    // Preflight 1 request per route to catch auth/setup bugs cleanly before running autocannon.
    const preflightChecks = [
      ['health', `${baseUrl}/health`, { method: 'GET' }],
      ['jobsSearch', `${baseUrl}/api/v1/jobs?q=Engineer&page=1&limit=20`, { headers: { authorization: accessToken } }],
      ['matchesList', `${baseUrl}/api/v1/matches?page=1&limit=20`, { headers: { authorization: accessToken } }],
      ['applicationsList', `${baseUrl}/api/v1/applications`, { headers: { authorization: accessToken } }],
      ['resumesList', `${baseUrl}/api/v1/resumes`, { headers: { authorization: accessToken } }],
    ];
    for (const [label, url, init] of preflightChecks) {
      const resp = await fetch(url, init);
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`Preflight failed for ${label}: HTTP ${resp.status} ${text}`);
      }
    }

    const specs = [
      {
        name: 'health',
        label: 'GET /health',
        threshold: THRESHOLDS.health,
        opts: { url: `${baseUrl}/health`, method: 'GET', connections, amount: 100 },
      },
      {
        name: 'authLogin',
        label: 'POST /api/v1/auth/login',
        threshold: THRESHOLDS.authLogin,
        opts: {
          url: `${baseUrl}/api/v1/auth/login`,
          method: 'POST',
          connections: 1,
          amount: 5,
          requests: users.map((u) => ({
            method: 'POST',
            path: '/api/v1/auth/login',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: u.email, password }),
          })),
        },
      },
      {
        name: 'authRefresh',
        label: 'POST /api/v1/auth/refresh',
        threshold: THRESHOLDS.authRefresh,
        opts: {
          url: `${baseUrl}/api/v1/auth/refresh`,
          method: 'POST',
          connections: 1,
          amount: refreshCookies.length,
          requests: refreshCookies.map((cookie) => ({
            method: 'POST',
            path: '/api/v1/auth/refresh',
            headers: {
              'content-type': 'application/json',
              cookie,
            },
            body: '{}',
          })),
        },
      },
      {
        name: 'jobsSearch',
        label: 'GET /api/v1/jobs?q=Engineer&limit=20',
        threshold: THRESHOLDS.jobsSearch,
        opts: {
          url: `${baseUrl}/api/v1/jobs?q=Engineer&page=1&limit=20`,
          method: 'GET',
          connections,
          amount: 80,
          headers: { authorization: accessToken },
        },
      },
      {
        name: 'matchesList',
        label: 'GET /api/v1/matches?limit=20',
        threshold: THRESHOLDS.matchesList,
        opts: {
          url: `${baseUrl}/api/v1/matches?page=1&limit=20`,
          method: 'GET',
          connections,
          amount: 80,
          headers: { authorization: accessToken },
        },
      },
      {
        name: 'applicationsList',
        label: 'GET /api/v1/applications',
        threshold: THRESHOLDS.applicationsList,
        opts: {
          url: `${baseUrl}/api/v1/applications`,
          method: 'GET',
          connections,
          amount: 80,
          headers: { authorization: accessToken },
        },
      },
      {
        name: 'resumesList',
        label: 'GET /api/v1/resumes',
        threshold: THRESHOLDS.resumesList,
        opts: {
          url: `${baseUrl}/api/v1/resumes`,
          method: 'GET',
          connections,
          amount: 80,
          headers: { authorization: accessToken },
        },
      },
    ];

    const summary = [];
    let failed = false;

    for (const spec of specs) {
      const result = await runBench(spec.opts);
      const total = result.requests.total || 0;
      const non2xx = result.non2xx || 0;
      const errors = result.errors || 0;
      const errRate = total > 0 ? ((non2xx + errors) / total) * 100 : 100;
      const p50 = result.latency.p50 ?? 0;
      const p95 = result.latency.p97_5 ?? result.latency.p99 ?? 0;
      const p99 = result.latency.p99 ?? 0;
      const rps = result.requests.average ?? 0;
      const pass = errRate <= spec.threshold.maxErrRate && p95 <= spec.threshold.p95Ms && total > 0;
      if (!pass) failed = true;

      summary.push({
        endpoint: spec.label,
        requests: total,
        rps: Number(rps.toFixed(1)),
        p50Ms: Number(p50.toFixed(1)),
        p95Ms: Number(p95.toFixed(1)),
        p99Ms: Number(p99.toFixed(1)),
        errPct: Number(errRate.toFixed(2)),
        thresholdP95Ms: spec.threshold.p95Ms,
        status: pass ? 'PASS' : 'FAIL',
      });
    }

    console.log('\nLoad Test Summary (' + (isFull ? 'full' : 'smoke') + ', local PGlite):');
    console.table(summary);

    if (includeExplain) {
      const explainQueries = [
        {
          name: 'jobs_search_india',
          sql: `EXPLAIN ANALYZE SELECT id, title, "postedAt" FROM "Job" WHERE "isExpired" = false AND "duplicateOfId" IS NULL AND "searchIndia" = true ORDER BY "postedAt" DESC, id ASC LIMIT 20`,
        },
        {
          name: 'matches_feed',
          sql: `EXPLAIN ANALYZE SELECT id, "jobId", score FROM "JobMatch" WHERE "userId" = '${primary.id}' ORDER BY score DESC LIMIT 20`,
        },
        {
          name: 'applications_list',
          sql: `EXPLAIN ANALYZE SELECT id, "jobId", status FROM "Application" WHERE "userId" = '${primary.id}' ORDER BY "createdAt" DESC LIMIT 20`,
        },
        {
          name: 'resumes_list',
          sql: `EXPLAIN ANALYZE SELECT id, title, "isDefault" FROM "Resume" WHERE "userId" = '${primary.id}' AND "deletedAt" IS NULL ORDER BY "isDefault" DESC, "updatedAt" DESC`,
        },
      ];
      console.log('\nEXPLAIN ANALYZE (local seeded PostgreSQL/PGlite):');
      for (const q of explainQueries) {
        const res = await pg.query(q.sql);
        const plan = res.rows.map((r) => Object.values(r)[0]).join('\n  ');
        console.log(`\n[${q.name}]\n  ${plan}`);
      }
    }

    if (failed) {
      console.error('\nLoad test threshold check FAILED.');
      process.exitCode = 1;
    } else {
      console.log('\nAll load test thresholds PASSED.');
    }
  } finally {
    await new Promise((resolve) => (httpServer ? httpServer.close(resolve) : resolve()));
    await disconnectPrisma();
    await socketServer.stop();
    await pg.close();
  }
}

main().catch((err) => {
  console.error('Load runner failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
