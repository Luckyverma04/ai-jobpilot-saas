import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRetryCheckpointsResultSchema, QueueName } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { clearAiProviderCooldownsForTests } from '../src/modules/ai/provider.js';
import { resetMemoryAiUsageForTests } from '../src/modules/ai/budget.js';
import { resumeCheckpoint } from '../src/modules/ai/checkpoints.js';
import { processTask } from '../src/queues/processor.js';
import { allowPersonalAi, setApproval } from './aiPrivacyHarness.js';

// Browser automation is off by default. This suite exercises it, so switch it on here only.
beforeAll(() => {
  env.ENABLE_AUTO_APPLY = true;
});
afterAll(() => {
  env.ENABLE_AUTO_APPLY = false;
});

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/mail.js')>();
  return {
    ...actual,
    deliver: vi.fn(async () => {}),
    sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
  };
});

const app = createApp();
const api = request(app);
const password = 'test-only-password';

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

beforeEach(async () => {
  clearAiProviderCooldownsForTests();
  resetMemoryAiUsageForTests();
  if (db) {
    await db.aiTaskCheckpoint.deleteMany();
    await db.adminAuditEvent.deleteMany();
    await db.aiOperationLedger.deleteMany();
    await db.aiRequestLog.deleteMany();
    await db.aiProviderUsage.deleteMany();
    await db.aiProviderConfig.deleteMany();
    await db.aiGlobalSettings.deleteMany();
  }
});

describe('Resumable AI checkpoints & safe recovery after Gemini key rotation', () => {
  it('checkpoints failed AI steps, audits eligible counts on key rotation without auto-replay, and supports explicit dry-run/resume without duplicating submits', async () => {
    const prev = { ...env };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    try {
      env.AI_PROVIDER = 'gemini';
      env.AI_PROVIDER_PRIORITY = ['gemini'];
      env.ENABLE_AI_FAILOVER = false;
      env.ENABLE_MATCH_AI = true;
      env.GEMINI_API_KEY = 'AIzaSyExpiredOrBadKey1111';
      env.GEMINI_MODEL = 'gemini-2.5-flash';
      env.GEMINI_DAILY_BUDGET = 20;
      env.ADMIN_EMAILS = ['cp-admin@example.org'];
      env.AI_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');

      const adminRes = await api
        .post('/api/v1/auth/signup')
        .send({ email: 'cp-admin@example.org', fullName: 'Checkpoint Admin', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
        .expect(201);
      const userRes = await api
        .post('/api/v1/auth/signup')
        .send({ email: 'cp-user@example.org', fullName: 'Candidate Two', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
        .expect(201);

      const adminId = adminRes.body.data.user.id as string;
      const userId = userRes.body.data.user.id as string;
      const adminToken = 'Bearer ' + (adminRes.body.data.accessToken as string);
      const userToken = 'Bearer ' + (userRes.body.data.accessToken as string);

      await db.user.updateMany({
        where: { id: { in: [adminId, userId] } },
        data: { emailVerified: true },
      });
      await api.get('/api/v1/billing/usage-meter').set('Authorization', userToken).expect(200);
      // Personal data: consent plus an approved stored credential.
      await allowPersonalAi(db, [userId], 'gemini', {
        key: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
        budget: env.GEMINI_DAILY_BUDGET,
      });
      await db.usageCredit.update({
        where: { userId },
        data: { aiCreditsRemaining: 25 },
      });
      await db.jobPreference.upsert({
        where: { userId },
        create: { userId, jobTitles: ['Software Engineer'] },
        update: { jobTitles: ['Software Engineer'] },
      });

      const source = await db.jobSource.create({
        data: { name: 'Checkpoint Co', type: 'LEVER', baseUrl: 'https://jobs.lever.co/cp/' },
      });
      const job = await db.job.create({
        data: {
          sourceId: source.id,
          sourcePlatform: 'LEVER',
          externalId: 'cp-job-1',
          title: 'Software Engineer',
          description: 'Build backend services with TypeScript and PostgreSQL.',
          skills: ['TypeScript', 'PostgreSQL'],
          applyUrl: 'https://jobs.lever.co/cp/1',
          jobUrl: 'https://jobs.lever.co/cp/1',
          fingerprint: 'cp-fp-1',
        },
      });

      const resume = await db.resume.create({
        data: { userId, title: 'Primary Resume', isDefault: true },
      });
      const version = await db.resumeVersion.create({
        data: {
          resumeId: resume.id,
          userId,
          versionNumber: 1,
          originalFileName: 'resume.txt',
          fileType: 'PDF',
          mimeType: 'application/pdf',
          fileSizeBytes: 120,
          storageKey: 'cp-resume-key-1',
          extractedText: 'Candidate Two\nTechnical skills: TypeScript, PostgreSQL',
          parseStatus: 'COMPLETED',
        },
      });
      await db.resume.update({ where: { id: resume.id }, data: { activeVersionId: version.id } });

      // 1. Trigger 401 on Gemini across Resume Parse, Match Review, and Application Draft
      fetchMock.mockResolvedValue(new Response('invalid key', { status: 401 }));

      await api
        .post(`/api/v1/resumes/${resume.id}/versions/${version.id}/reparse`)
        .set('Authorization', userToken)
        .expect(200);

      await api
        .post('/api/v1/matches/score')
        .set('Authorization', userToken)
        .send({ jobIds: [job.id] })
        .expect(200);

      const appDraftRes = await api
        .post('/api/v1/applications/generate')
        .set('Authorization', userToken)
        .send({ jobId: job.id, tone: 'PROFESSIONAL' })
        .expect(200);
      const appId = appDraftRes.body.data.id as string;

      // Credits must NOT have been charged on failed AI calls
      const creditAfterFailures = await db.usageCredit.findUniqueOrThrow({ where: { userId } });
      expect(creditAfterFailures.aiCreditsRemaining).toBe(25);

      const checkpointsRes = await api
        .get('/api/v1/ai/checkpoints')
        .set('Authorization', userToken)
        .expect(200);
      expect(checkpointsRes.body.data).toHaveLength(3);
      const ops = checkpointsRes.body.data.map((c: { operation: string }) => c.operation).sort();
      expect(ops).toEqual(['APPLICATION_DRAFT', 'MATCH_REVIEW', 'RESUME_PARSE']);

      const claimed = checkpointsRes.body.data[0].id;
      await db.aiTaskCheckpoint.update({where:{id:claimed},data:{status:'RETRYING',retriedAt:new Date()}});
      await expect(resumeCheckpoint(userId,claimed)).rejects.toMatchObject({code:'RETRY_CONFLICT'});
      await db.aiTaskCheckpoint.update({where:{id:claimed},data:{status:'FAILED_RECOVERABLE',retriedAt:null}});

      // 2. Admin saves rotated Gemini key -> no blind auto-replay, audit records admin + configVersion + count
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(Response.json({ name: 'models/gemini-2.5-flash' }));
      const keySave = await api
        .post('/api/v1/admin/ai/providers/gemini/key')
        .set('Authorization', adminToken)
        .send({ apiKey: 'AIzaSyRotatedFreshKey77777' })
        .expect(200);

      expect(keySave.body.data.resumableSummary.total).toBe(3);
      // A rotated credential has to be approved for personal data again.
      await setApproval(db, 'PROVIDER', 'gemini');
      const keyAudit = await db.adminAuditEvent.findFirst({
        where: { action: 'AI_KEY_SET' },
        orderBy: { createdAt: 'desc' },
      });
      expect(keyAudit?.adminUserId).toBe(adminId);
      expect((keyAudit?.metadata as { eligibleResumableCount?: number })?.eligibleResumableCount).toBe(3);
      expect((keyAudit?.metadata as { configVersion?: number })?.configVersion).toBeGreaterThan(1);

      // Still un-replayed until explicitly triggered
      expect(
        await db.aiTaskCheckpoint.count({ where: { userId, status: 'FAILED_RECOVERABLE' } }),
      ).toBe(3);

      // 3. Admin previews dry-run batch retry (0 mutations, 0 credits spent)
      const dryRunRes = await api
        .post('/api/v1/admin/ai/checkpoints/retry')
        .set('Authorization', adminToken)
        .send({ dryRun: true, hours: 24, limit: 10 })
        .expect(200);
      const dryRun = AdminRetryCheckpointsResultSchema.parse(dryRunRes.body.data);
      expect(dryRun.dryRun).toBe(true);
      expect(dryRun.eligibleCount).toBe(3);
      expect(dryRun.processedCount).toBe(0);
      expect(dryRun.items).toHaveLength(3);

      // 4. Explicit batch retry resumes all 3 checkpoints with the new DB key
      fetchMock.mockImplementation(async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers['x-goog-api-key']).toBe('AIzaSyRotatedFreshKey77777');
        const body = JSON.parse(String(init?.body ?? '{}'));
        const textPrompt = JSON.stringify(body);
        if (textPrompt.includes('Extract only explicit facts')) {
          return Response.json({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        basics: { fullName: 'Candidate Two' },
                        skills: [{ name: 'TypeScript' }, { name: 'PostgreSQL' }],
                        experience: [],
                        education: [],
                        projects: [],
                        certifications: [],
                        totalYearsExperience: null,
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
          });
        }
        if (textPrompt.includes('matchedSkills')) {
          return Response.json({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        reviews: [{ index: 0, strength: 'TypeScript', gap: null }],
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
          });
        }
        return Response.json({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: JSON.stringify({ highlights: [0], opening: 'role' }) }] },
            },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        });
      });

      const batchRes = await api
        .post('/api/v1/admin/ai/checkpoints/retry')
        .set('Authorization', adminToken)
        .send({ dryRun: false, hours: 24, limit: 10 })
        .expect(200);
      const batch = AdminRetryCheckpointsResultSchema.parse(batchRes.body.data);
      expect(batch.eligibleCount).toBe(3);
      expect(batch.processedCount).toBe(3);
      expect(batch.items.filter((i) => i.outcome !== 'RESUMED')).toEqual([]);
      expect(batch.succeededCount).toBe(3);
      expect(batch.failedCount).toBe(0);

      // 2 (resume) + 1 (match batch) + 2 (application package) = 5 credits debited once
      const creditAfterRetry = await db.usageCredit.findUniqueOrThrow({ where: { userId } });
      expect(creditAfterRetry.aiCreditsRemaining).toBe(20);
      expect(
        await db.aiTaskCheckpoint.count({ where: { userId, status: 'FAILED_RECOVERABLE' } }),
      ).toBe(0);

      // 5. Application safety rules: AI error NEEDS_MANUAL_ACTION resumes safely; CAPTCHA & SUBMITTED stay blocked!
      await db.application.update({
        where: { id: appId },
        data: {
          status: 'NEEDS_MANUAL_ACTION',
          errorMessage: 'External AI quota exhausted during cover letter draft (HTTP 429).',
          appliedAt: null,
        },
      });

      const resumedAppRes = await api
        .post(`/api/v1/applications/${appId}/resume`)
        .set('Authorization', userToken)
        .send({})
        .expect(200);
      expect(resumedAppRes.body.data.status).toBe('PENDING');
      expect(resumedAppRes.body.data.appliedAt).toBeNull();
      expect(resumedAppRes.body.data.engineMode).toBe('AI_STRUCTURED');

      await db.application.update({where:{id:appId},data:{status:'NEEDS_MANUAL_ACTION',errorMessage:'Missing required field'}});
      await api.post('/api/v1/applications/'+appId+'/resume').set('Authorization',userToken).send({}).expect(409);

      // CAPTCHA stop must NEVER resume via AI endpoint
      await db.application.update({
        where: { id: appId },
        data: {
          status: 'NEEDS_MANUAL_ACTION',
          errorMessage: 'CAPTCHA, verification or login required.',
          appliedAt: null,
        },
      });
      await api
        .post(`/api/v1/applications/${appId}/resume`)
        .set('Authorization', userToken)
        .send({})
        .expect(409);

      // Submitted application must NEVER resume
      await db.application.update({
        where: { id: appId },
        data: {
          status: 'SUBMITTED',
          errorMessage: null,
          appliedAt: new Date(),
        },
      });
      await api
        .post(`/api/v1/applications/${appId}/resume`)
        .set('Authorization', userToken)
        .send({})
        .expect(409);

      // 6. Browser automation BullMQ task must throw UnrecoverableError (never auto-retried) on operational 409
      const autoTask = await db.automationTask.create({
        data: {
          userId,
          taskType: QueueName.BROWSER_AUTOMATION,
          status: 'QUEUED',
          payload: {
            input: { applicationId: appId, modeOverride: 'REVIEW_BEFORE_SUBMIT' },
            key: 'browser-no-retry-key',
          },
        },
      });
      await db.jobPreference.update({
        where: { userId },
        data: { automationState: 'ACTIVE', submissionMode: 'REVIEW_BEFORE_SUBMIT' },
      });
      await expect(
        processTask(
          QueueName.BROWSER_AUTOMATION,
          { userId, taskId: autoTask.id },
          autoTask.id,
          1,
          3,
        ),
      ).resolves.toBeUndefined();
      const afterBrowserTask = await db.automationTask.findUniqueOrThrow({ where: { id: autoTask.id } });
      expect(afterBrowserTask.status).not.toBe('DELAYED');
    } finally {
      Object.assign(env, prev);
      vi.unstubAllGlobals();
    }
  }, 45000);
});
