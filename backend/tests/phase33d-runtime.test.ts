import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { docx } from './resumeFixtures.js';
import { assertClean, launch, overflow, signupAndVerify, startSpa, watch } from './spaHarness.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
}));

const AGENT_TABS = ['Chat', 'Today / Week Plan', 'Career Roadmap', 'Memory & Settings'] as const;

describe.skipIf(process.env.ROUTE_SMOKE !== '1')(
  'Phase 33D2 runtime check (Interview & Agent)',
  () => {
    const prevEnv = {
      ENABLE_INTERVIEW_PREP: env.ENABLE_INTERVIEW_PREP,
      ENABLE_INTERVIEW_CODING: env.ENABLE_INTERVIEW_CODING,
      ENABLE_INTERVIEW_RAG: env.ENABLE_INTERVIEW_RAG,
    };

    beforeAll(async () => {
      env.ENABLE_INTERVIEW_PREP = true;
      env.ENABLE_INTERVIEW_CODING = true;
      env.ENABLE_INTERVIEW_RAG = true;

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
        datasourceUrl: `postgresql://postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1`,
      });
    }, 60_000);

    afterAll(async () => {
      Object.assign(env, prevEnv);
      await db?.$disconnect();
      await server?.stop();
      await pg?.close();
    }, 20_000);

    function interviewRoutes(jobId: string, sessionId: string, repoId: string) {
      return [
        '/interview',
        '/interview/questions',
        '/interview/jobs',
        `/interview/jobs/${jobId}`,
        '/interview/library',
        '/interview/projects',
        `/interview/projects/repo/${repoId}`,
        '/interview/mock',
        `/interview/mock/${sessionId}`,
        '/interview/roadmap',
        '/interview/companies',
        '/interview/coding',
        '/interview/system-design',
        '/interview/analytics',
        '/interview/history',
      ];
    }

    async function assertRouteHealth(
      page: Awaited<ReturnType<Awaited<ReturnType<typeof launch>>['newPage']>>,
      label: string,
    ) {
      await page.locator('main h1').first().waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForLoadState('networkidle');

      const snapshot = await page.evaluate(() => {
        const h1Count = document.querySelectorAll('h1').length;
        const mainText = (document.querySelector('main')?.textContent ?? '').trim();
        return { h1Count, mainText };
      });

      expect(snapshot.mainText, `${label}: ErrorBoundary rendered`).not.toContain(
        'This page could not load',
      );
      expect(snapshot.mainText.length, `${label}: blank main content`).toBeGreaterThan(0);
      expect(snapshot.h1Count, `${label}: expected exactly one h1`).toBe(1);

      const ov = await overflow(page);
      expect(ov.overflowPx, `${label}: horizontal overflow ${ov.overflowPx}px`).toBeLessThanOrEqual(
        1,
      );
    }

    /** Real empty or onboarding copy in <main>; the sub-navigation and tab labels do not count. */
    async function assertEmptyState(
      page: Awaited<ReturnType<Awaited<ReturnType<typeof launch>>['newPage']>>,
      label: string,
      missingRecord = false,
    ) {
      // A made-up id may also say the record is unavailable or could not be loaded.
      // Polls to 'ok'; a failure prints the text that was on screen instead.
      await expect
        .poll(
          () =>
            page.evaluate((missing) => {
              const main = document.querySelector('main');
              if (!main) return 'no <main>';
              if (main.querySelector('[data-state="empty"]')) return 'ok';
              const copy = main.cloneNode(true) as HTMLElement;
              copy.querySelectorAll('nav, [role="tablist"], h1').forEach((el) => el.remove());
              const text = (copy.textContent ?? '').trim();
              if (missing && /unavailable|could not (be )?load/i.test(text)) return 'ok';
              return /no .+ yet|not found|get started|create|add|generate/i.test(text)
                ? 'ok'
                : text;
            }, missingRecord),
          { message: `${label}: no empty or onboarding text`, timeout: 10_000 },
        )
        .toBe('ok');
    }

    it('visits all 15 Interview routes and 4 /agent tabs for a seeded account', async () => {
      const spa = await startSpa();

      const seededJobTitle = 'Senior TypeScript Platform Engineer';
      const seededNoteTitle = 'Caching notes';
      const seededRepoName = 'jobpilot-core';
      const seededConvTitle = 'Beta plan';
      const seededMemoryText = 'Target senior backend roles in Bengaluru';

      try {
        const browser = await launch();
        try {
          // 1. Seeded account with full data
          const fullCtx = await browser.newContext({ baseURL: spa.origin });
          const fullPage = await fullCtx.newPage();
          const fullWatch = await watch(fullPage, spa.origin);

          const { userId: fullUserId, headers } = await signupAndVerify(
            fullPage,
            'full-33d2@example.org',
            'Full Candidate',
          );

          const resumeBuf = await docx();
          const resumeRes = await fullPage.request.post('/api/v1/resumes', {
            headers,
            multipart: {
              title: 'Full Candidate Resume',
              isDefault: 'true',
              file: {
                name: 'candidate.docx',
                mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                buffer: resumeBuf,
              },
            },
          });
          expect(resumeRes.status()).toBe(201);

          const importRes = await fullPage.request.post('/api/v1/jobs/import', {
            headers,
            data: {
              title: seededJobTitle,
              companyName: 'Acme India',
              location: 'Bengaluru, India',
              applyUrl: 'https://example.invalid/jobs/senior-ts',
              description: 'Build TypeScript, Node.js, PostgreSQL, Redis, and React services.',
              bookmark: true,
              match: true,
            },
          });
          expect(importRes.status()).toBe(200);
          const jobId = (await importRes.json()).data.jobId as string;

          const appRes = await fullPage.request.post('/api/v1/applications/generate', {
            headers,
            data: { jobId },
          });
          expect([200, 201]).toContain(appRes.status());

          const qRes = await fullPage.request.post('/api/v1/interview/questions/generate', {
            headers,
            data: { count: 2, useAi: false, jobId },
          });
          expect([200, 201]).toContain(qRes.status());

          const sRes = await fullPage.request.post('/api/v1/interview/sessions', {
            headers,
            data: { targetRole: 'Software Engineer', jobId, useAi: false },
          });
          expect(sRes.status()).toBe(201);
          const sessionId = (await sRes.json()).data.session.id as string;

          const libRes = await fullPage.request.post('/api/v1/interview/library/documents', {
            headers,
            data: {
              title: seededNoteTitle,
              topic: 'Caching',
              sourceType: 'NOTES',
              content: 'Redis LRU eviction, TTL sizing, and cache-aside invalidation.',
              visibility: 'PRIVATE',
            },
          });
          expect(libRes.status()).toBe(201);

          const repoRow = await db.projectRepository.create({
            data: {
              userId: fullUserId,
              owner: 'acme',
              name: seededRepoName,
              displayName: seededRepoName,
              url: 'https://github.com/acme/jobpilot-core',
              commitSha: '1234567890abcdef1234567890abcdef12345678',
              analysisVersion: 'v1',
              defaultBranch: 'main',
              analysis: {
                facts: [
                  {
                    id: 'fact-express',
                    category: 'stack',
                    label: 'Express entrypoint',
                    detail: 'Initializes API routes and middleware.',
                    status: 'IMPLEMENTED',
                    evidence: [
                      {
                        path: 'src/app.ts',
                        startLine: 1,
                        endLine: 12,
                        snippet: 'export function createApp()',
                      },
                    ],
                    reason: null,
                  },
                ],
                views: {
                  overview: {
                    title: 'Overview',
                    summary: 'Express + Prisma API service.',
                    factIds: ['fact-express'],
                  },
                  requestLifecycle: [],
                  dataModel: { models: [], relations: [] },
                  auth: { title: 'Auth', summary: 'JWT authentication', factIds: [] },
                  cachingAndQueues: { title: 'Caching', summary: 'Redis cache', factIds: [] },
                  docker: { title: 'Docker', summary: 'Container build', factIds: [] },
                  deployment: { title: 'Deployment', summary: 'Node runtime', factIds: [] },
                  risks: [],
                },
                questions: [],
                stats: { fileCount: 4, skippedCount: 0, bytesStored: 1024, skipped: {} },
              },
            },
          });

          const convRes = await fullPage.request.post('/api/v1/agent/conversations', {
            headers,
            data: { title: seededConvTitle },
          });
          expect(convRes.status()).toBe(201);
          const convId = (await convRes.json()).data.id as string;

          const msgRes = await fullPage.request.post(
            `/api/v1/agent/conversations/${convId}/messages`,
            {
              headers,
              data: { text: 'Why am I getting low match scores?', useAi: false },
            },
          );
          expect(msgRes.status()).toBe(200);

          const memRes = await fullPage.request.post('/api/v1/agent/memory', {
            headers,
            data: { kind: 'GOAL', text: seededMemoryText, source: 'USER' },
          });
          expect([200, 201]).toContain(memRes.status());

          const fullRoutes = interviewRoutes(jobId, sessionId, repoRow.id);

          for (const width of [390, 1366] as const) {
            await fullPage.setViewportSize({ width, height: 844 });
            fullWatch.clear();

            for (const route of fullRoutes) {
              await fullPage.goto(route);
              await assertRouteHealth(fullPage, `full@${width}:${route}`);

              const text = await fullPage.locator('main').innerText();
              if (route === '/interview/jobs' || route === `/interview/jobs/${jobId}`) {
                expect(text, `full@${width}:${route} missing seeded job title`).toContain(
                  seededJobTitle,
                );
              }
              if (route === '/interview/library') {
                expect(text, `full@${width}:${route} missing seeded note`).toContain(
                  seededNoteTitle,
                );
              }
              if (
                route === '/interview/projects' ||
                route === `/interview/projects/repo/${repoRow.id}`
              ) {
                expect(text, `full@${width}:${route} missing seeded repo`).toContain(
                  seededRepoName,
                );
              }
            }

            await fullPage.goto('/agent');
            await assertRouteHealth(fullPage, `full@${width}:/agent`);
            for (const tabLabel of AGENT_TABS) {
              await fullPage.getByRole('tab', { name: tabLabel }).click();
              await fullPage.waitForLoadState('networkidle');
              await assertRouteHealth(fullPage, `full@${width}:/agent[${tabLabel}]`);
              const tabText = await fullPage.locator('main').innerText();
              if (tabLabel === 'Chat') {
                expect(tabText, `full@${width}:/agent[Chat] missing conversation title`).toContain(
                  seededConvTitle,
                );
              }
              if (tabLabel === 'Memory & Settings') {
                expect(tabText, `full@${width}:/agent[Memory] missing memory text`).toContain(
                  seededMemoryText,
                );
              }
            }

            assertClean(fullWatch, {}, `full@${width}`);
          }

          await fullCtx.close();
        } finally {
          await browser.close();
        }
      } finally {
        await spa.close();
      }
    }, 240_000);

    it('shows empty states on the same routes for an empty account', async () => {
      const spa = await startSpa();

      try {
        const browser = await launch();
        try {
          // Empty account at 390px with random UUIDs on the 3 :id routes
          const emptyCtx = await browser.newContext({ baseURL: spa.origin });
          const emptyPage = await emptyCtx.newPage();
          const emptyWatch = await watch(emptyPage, spa.origin);

          await signupAndVerify(emptyPage, 'empty-33d2@example.org', 'Empty Candidate');

          const randJobId = randomUUID();
          const randSessionId = randomUUID();
          const randRepoId = randomUUID();
          const allowed404Ids = [randJobId, randSessionId, randRepoId];
          const emptyRoutes = interviewRoutes(randJobId, randSessionId, randRepoId);

          await emptyPage.setViewportSize({ width: 390, height: 844 });
          emptyWatch.clear();

          for (const route of emptyRoutes) {
            await emptyPage.goto(route);
            await assertRouteHealth(emptyPage, `empty@390:${route}`);
            const missingRecord = allowed404Ids.some((id) => route.includes(id));
            await assertEmptyState(emptyPage, `empty@390:${route}`, missingRecord);
          }

          await emptyPage.goto('/agent');
          await assertRouteHealth(emptyPage, 'empty@390:/agent');
          for (const tabLabel of AGENT_TABS) {
            await emptyPage.getByRole('tab', { name: tabLabel }).click();
            await emptyPage.waitForLoadState('networkidle');
            await assertRouteHealth(emptyPage, `empty@390:/agent[${tabLabel}]`);
            await assertEmptyState(emptyPage, `empty@390:/agent[${tabLabel}]`);
          }

          assertClean(
            emptyWatch,
            {
              failedResponse: (res) =>
                res.status === 404 &&
                res.pathname.startsWith('/api/v1/') &&
                allowed404Ids.some((id) => res.url.includes(id)),
              consoleError: (entry) =>
                entry.text.includes('404') && allowed404Ids.some((id) => entry.url.includes(id)),
            },
            'empty@390',
          );

          await emptyCtx.close();
        } finally {
          await browser.close();
        }
      } finally {
        await spa.close();
      }
    }, 240_000);
  },
);
