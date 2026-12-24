import { randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DashboardAnalyticsSchema, JobPreferenceSchema, UsageMeterSchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { getAiControlCenterOverview } from '../src/modules/ai/controlCenter.js';
import { invalidateAiConfigCache, loadRuntimeAiConfig } from '../src/modules/ai/provider.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ sent: true })),
  redactMailSecrets: (s: string) => s,
}));

const app = createApp();
const api = request(app);

beforeAll(async () => {
  pg = await PGlite.create();
  // Apply every migration BEFORE 20261219180000_gemini_key_pool_notifications to reproduce Neon schema lag
  const migrations = readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n) && n < '20261219180000')
    .sort();
  for (const name of migrations) {
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  // Phase 36A's additive columns are read by plain Prisma queries, so (per docs/deployment.md) they
  // are always applied before the code ships. Its indexes need later columns, so they are skipped.
  const indiaSql = readFileSync(
    'prisma/migrations/20270110090000_phase36a_india_job_fields/migration.sql',
    'utf8',
  );
  await pg.exec(indiaSql.replace(/CREATE INDEX[^;]*;/g, ''));
  // Phase 35C is the same case: sign-in reads its new User and RefreshToken columns.
  await pg.exec(
    readFileSync('prisma/migrations/20270122090000_phase35c_admin_totp/migration.sql', 'utf8'),
  );
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
}, 60000);

afterAll(async () => {
  env.ENABLE_INTERVIEW_PREP = false;
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

describe('Schema lag & null-state resilience for core dashboard endpoints', () => {
  it('serves preferences, usage-meter, interview analytics, dashboard, and AI config cleanly when 20261219180000 is pending', async () => {
    const prevInterviewPrep = env.ENABLE_INTERVIEW_PREP;
    env.ENABLE_INTERVIEW_PREP = true;
    try {
      const signupRes = await api
        .post('/api/v1/auth/signup')
        .send({
          email: 'lag-test@example.org',
          fullName: 'Schema Lag User',
          password: 'test-only-password',
          acceptedTerms: true,
          termsVersion: '2026-12-v1',
        })
        .expect(201);

      const userId = signupRes.body.data.user.id as string;
      const authHeader = 'Bearer ' + (signupRes.body.data.accessToken as string);

      await db.user.update({ where: { id: userId }, data: { emailVerified: true } });

      // Seed AiGlobalSettings with custom planAllowances using pre-20261219180000 columns
      await pg.exec(`
        INSERT INTO "AiGlobalSettings" (
          "id", "failoverEnabled", "paidProvidersEnabled", "emergencyDisableExternalAi", "planAllowances", "configVersion", "updatedAt"
        ) VALUES (
          'default',
          true,
          false,
          false,
          '{"FREE":{"quickSearchesPerDay":5,"matchRunsPerDay":4,"maxJobsPerMatchRun":40,"maxResumes":2,"monthlyAiCredits":6,"maxSavedJobs":25,"advancedAnalytics":false,"scheduledMatching":false,"maxDailyApplications":12}}'::jsonb,
          3,
          NOW()
        )
        ON CONFLICT ("id") DO UPDATE SET "planAllowances" = EXCLUDED."planAllowances";
      `);

      // Empty-state GET calls on all 4 previously failing endpoints
      const prefRes = await api
        .get('/api/v1/job-preferences')
        .set('Authorization', authHeader)
        .expect(200);
      JobPreferenceSchema.parse(prefRes.body.data);

      const meterRes = await api
        .get('/api/v1/billing/usage-meter')
        .set('Authorization', authHeader)
        .expect(200);
      const meter = UsageMeterSchema.parse(meterRes.body.data);
      expect(meter.maxSearchesPerDay).toBe(5);

      // Verify Admin POST /ai/providers/gemini/key works even when 20261219180000 is pending
      const prevAdmins = env.ADMIN_EMAILS;
      const prevEncKey = env.AI_CONFIG_ENCRYPTION_KEY;
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(Response.json({ name: 'models/gemini-2.5-flash' }));
      try {
        env.ADMIN_EMAILS = ['lag-test@example.org'];
        env.AI_CONFIG_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        const keySaveRes = await api
          .post('/api/v1/admin/ai/providers/gemini/key')
          .set('Authorization', authHeader)
          .send({ apiKey: 'AIzaSyFakeKeyForSchemaLagTest999' })
          .expect(200);
        const savedGemini = (
          keySaveRes.body.data.providers as Array<{ vendor: string; keyMask: string | null }>
        ).find((p) => p.vendor === 'gemini');
        expect(savedGemini?.keyMask).toBe('AIza••••t999');

        await api
          .patch('/api/v1/admin/ai/settings')
          .set('Authorization', authHeader)
          .send({ failoverEnabled: false })
          .expect(200);

        const pendingRes = await api
          .patch('/api/v1/admin/ai/settings')
          .set('Authorization', authHeader)
          .send({ geminiDailyReminderEnabled: false })
          .expect(503);
        expect(pendingRes.body.error.code).toBe('MIGRATION_PENDING');
      } finally {
        env.ADMIN_EMAILS = prevAdmins;
        env.AI_CONFIG_ENCRYPTION_KEY = prevEncKey;
        fetchSpy.mockRestore();
      }
      expect(meter.maxMatchRunsPerDay).toBe(4);

      const interviewAnalyticsRes = await api
        .get('/api/v1/interview/analytics')
        .set('Authorization', authHeader)
        .expect(200);
      expect(interviewAnalyticsRes.body.data).toMatchObject({
        version: 'practice-v1',
        completed: 0,
        answered: 0,
        practiced: 0,
        active: null,
        average: null,
        learning: { total: 0, done: 0, next: null },
      });

      const dashboardRes = await api
        .get('/api/v1/analytics/dashboard?rangeDays=30')
        .set('Authorization', authHeader)
        .expect(200);
      DashboardAnalyticsSchema.parse(dashboardRes.body.data);

      // Runtime AI config and Control Center overview also stay healthy when 20261219180000 is pending
      invalidateAiConfigCache();
      const runtime = await loadRuntimeAiConfig(true);
      expect(runtime.emergencyDisableExternalAi).toBe(false);
      expect(runtime.configVersion).toBe(5);

      const overview = await getAiControlCenterOverview();
      expect(overview.geminiKeyPool).toEqual([]);
      expect(overview.settings.geminiDailyReminderEnabled).toBe(true);

      // Verify dashboard KPI pct clamps cleanly even if INTERVIEW apps outnumber appliedAt-dated apps
      const source = await db.jobSource.create({
        data: { name: 'Lag Co', type: 'LEVER', baseUrl: 'https://jobs.lever.co/lag/' },
      });
      // Seed the legacy table directly. The current generated client includes new default columns.
      const [job1,job2] = await db.$queryRaw<{id:string}[]>`
        INSERT INTO "Job" (id,"sourceId","sourcePlatform","externalId",title,description,"applyUrl","jobUrl",fingerprint,"updatedAt")
        SELECT md5('lag-'||n)::uuid,${source.id}::uuid,'LEVER','j'||n,'Engineer '||n,'',
          'https://jobs.lever.co/lag/'||n,'https://jobs.lever.co/lag/'||n,'lag-fp-'||n,now()
        FROM generate_series(1,2) n RETURNING id`;
      if(!job1||!job2) throw Error('Missing dashboard fixtures');
      await db.application.createMany({
        data: [
          {
            userId,
            jobId: job1.id,
            status: 'INTERVIEW',
            appliedAt: new Date(),
            applyUrl: 'https://jobs.lever.co/lag/1',
          },
          {
            userId,
            jobId: job2.id,
            status: 'INTERVIEW',
            appliedAt: null,
            applyUrl: 'https://jobs.lever.co/lag/2',
          },
        ],
      });
      const clampedDash = await api
        .get('/api/v1/analytics/dashboard?rangeDays=30')
        .set('Authorization', authHeader)
        .expect(200);
      expect(DashboardAnalyticsSchema.parse(clampedDash.body.data).kpis.interviewRatePct).toBe(100);

      // Simulate missing AiGlobalSettings table inside outer $transaction (SAVEPOINT rollback prevents 25P02)
      await pg.exec(`DROP TABLE "AiGlobalSettings";`);

      const prefAfterDrop = await api
        .get('/api/v1/job-preferences')
        .set('Authorization', authHeader)
        .expect(200);
      JobPreferenceSchema.parse(prefAfterDrop.body.data);

      const meterAfterDrop = await api
        .get('/api/v1/billing/usage-meter')
        .set('Authorization', authHeader)
        .expect(200);
      expect(UsageMeterSchema.parse(meterAfterDrop.body.data).maxSearchesPerDay).toBe(3);

      await api
        .get('/api/v1/interview/analytics')
        .set('Authorization', authHeader)
        .expect(200);

      await api
        .get('/api/v1/analytics/dashboard?rangeDays=30')
        .set('Authorization', authHeader)
        .expect(200);

      // Verify notifications and checkpoint routes handle pending 20261219180000/20261220140000 cleanly
      await api
        .get('/api/v1/notifications?page=1&limit=8&unreadOnly=false')
        .set('Authorization', authHeader)
        .expect(200);

      const cpList = await api
        .get('/api/v1/ai/checkpoints')
        .set('Authorization', authHeader)
        .expect(200);
      expect(cpList.body.data).toEqual([]);

      const cpResume = await api
        .post('/api/v1/ai/checkpoints/00000000-0000-4000-8000-000000000001/resume')
        .set('Authorization', authHeader)
        .send({})
        .expect(503);
      expect(cpResume.body.error.code).toBe('MIGRATION_PENDING');
    } finally {
      env.ENABLE_INTERVIEW_PREP = prevInterviewPrep;
    }
  });
});
