import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import {
  appPaths,
  assertClean,
  launch,
  overflow,
  runAxe,
  signupAndVerify,
  smallTargets,
  startSpa,
  watch,
} from './spaHarness.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
}));

const EMPTY_STATE_PATHS = new Set([
  '/dashboard',
  '/jobs',
  '/matches',
  '/applications',
  '/resumes',
  '/interview/questions',
  '/interview/mock',
  '/interview/library',
  '/interview/projects',
  '/interview/history',
  '/agent',
]);

describe.skipIf(process.env.ROUTE_SMOKE !== '1')(
  'Phase 33C2 mobile responsiveness, accessibility, and state resilience',
  () => {
    const prevEnv = {
      ADMIN_EMAILS: env.ADMIN_EMAILS,
      ENABLE_INTERVIEW_PREP: env.ENABLE_INTERVIEW_PREP,
      ENABLE_INTERVIEW_CODING: env.ENABLE_INTERVIEW_CODING,
      ENABLE_INTERVIEW_RAG: env.ENABLE_INTERVIEW_RAG,
      ENABLE_AUTO_APPLY: env.ENABLE_AUTO_APPLY,
    };

    beforeAll(async () => {
      env.ENABLE_INTERVIEW_PREP = true;
      env.ENABLE_INTERVIEW_CODING = true;
      env.ENABLE_INTERVIEW_RAG = true;
      env.ENABLE_AUTO_APPLY = false;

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

    async function createVerifiedAdmin(
      page: Awaited<ReturnType<Awaited<ReturnType<typeof launch>>['newPage']>>,
      email: string,
    ) {
      env.ADMIN_EMAILS = [email];
      await signupAndVerify(page, email, 'Mobile A11y Tester');
    }

    it('passes WCAG A/AA, mobile overflow, and tap targets across every app route at 360px light & 390px dark', async () => {
      const spa = await startSpa();
      const browser = await launch();
      const paths = appPaths({
        prepEnabled: true,
        codingEnabled: true,
        ragEnabled: true,
        autoApplyEnabled: false,
        setupWizardOpen: true,
      });

      try {
        for (const [width, theme] of [
          [360, 'light'],
          [390, 'dark'],
        ] as const) {
          const ctx = await browser.newContext({
            baseURL: spa.origin,
            viewport: { width, height: 844 },
            colorScheme: theme,
            bypassCSP: true,
          });
          await ctx.addInitScript((mode) => {
            localStorage.setItem('jobpilot-theme', mode);
          }, theme);

          const page = await ctx.newPage();
          const watcher = await watch(page, spa.origin);
          await createVerifiedAdmin(page, `c2-${width}-${theme}@example.org`);
          watcher.clear();

          // Auto-Apply is off: /automation must redirect to /applications.
          await page.goto('/automation');
          await page.waitForURL('**/applications', { timeout: 15_000 });
          expect(new URL(page.url()).pathname).toBe('/applications');

          // Mobile drawer check: Interview sections visible and Escape restores focus.
          await page.goto('/dashboard');
          await page.locator('main h1').first().waitFor({ state: 'visible', timeout: 15_000 });
          const navTrigger = page.getByRole('button', { name: 'Open navigation' });
          await navTrigger.click();
          const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
          await drawer.waitFor({ state: 'visible' });
          const toggleInterview = drawer.getByRole('button', { name: 'Toggle interview links' });
          if ((await toggleInterview.getAttribute('aria-expanded')) !== 'true') {
            await toggleInterview.click();
          }
          const drawerText = (await drawer.innerText()).toLowerCase();
          expect(drawerText).toContain('prepare');
          expect(drawerText).toContain('practice');
          expect(drawerText).toContain('progress');
          await page.keyboard.press('Escape');
          await drawer.waitFor({ state: 'hidden' });
          const triggerFocused = await navTrigger.evaluate((el) => el === document.activeElement);
          expect(triggerFocused, 'Escape should restore focus to Open navigation button').toBe(true);

          const routeFailures: string[] = [];
          for (const path of paths) {
            await page.goto(path);
            await page.locator('main h1').first().waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForLoadState('networkidle');

            const actualPath = new URL(page.url()).pathname;
            if (actualPath !== path) {
              routeFailures.push(`${path}: expected pathname ${path}, got ${actualPath}`);
            }

            const bodyText = (await page.locator('main').innerText()).trim();
            if (bodyText.includes('This page could not load')) {
              routeFailures.push(`${path}: ErrorBoundary rendered`);
            }
            if (bodyText.length === 0) {
              routeFailures.push(`${path}: empty main content`);
            }

            const h1Count = await page.locator('h1').count();
            if (h1Count !== 1) {
              routeFailures.push(`${path}: expected 1 h1, got ${h1Count}`);
            }

            if (EMPTY_STATE_PATHS.has(path)) {
              const emptyVisible =
                (await page.locator('[data-state="empty"]:visible').count()) > 0;
              if (!emptyVisible) {
                routeFailures.push(`${path}: missing visible [data-state="empty"]`);
              }
            }

            const ov = await overflow(page);
            if (ov.overflowPx > 1) {
              routeFailures.push(`${path}: overflow ${ov.overflowPx}px`);
            }

            const tiny = await smallTargets(page, 44);
            if (tiny.length > 0) {
              routeFailures.push(`${path}: smallTargets ${JSON.stringify(tiny)}`);
            }

            const axeIssues = await runAxe(page);
            if (axeIssues.length > 0) {
              routeFailures.push(`${path}: axe ${JSON.stringify(axeIssues)}`);
            }
          }

          expect(routeFailures, `${width} ${theme} route audit failures`).toEqual([]);
          assertClean(watcher, {}, `${width} ${theme}`);

          await ctx.close();
        }
      } finally {
        await browser.close();
        await spa.close();
      }
    }, 240_000);

    it('renders accessible error alerts with Retry on API 500 without crashing', async () => {
      const spa = await startSpa();
      const browser = await launch();

      try {
        const ctx = await browser.newContext({
          baseURL: spa.origin,
          viewport: { width: 390, height: 844 },
          bypassCSP: true,
        });
        const page = await ctx.newPage();
        await createVerifiedAdmin(page, 'c2-error-500@example.org');

        await page.route(/\/api\/v1\/(?!auth\/)/, (route) =>
          route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'INTERNAL_ERROR', message: 'Test outage' },
            }),
          }),
        );

        await page.goto('/jobs');
        const alert = page.locator('main [role="alert"]').first();
        await alert.waitFor({ state: 'visible', timeout: 15_000 });
        const retryBtn = page
          .locator('main')
          .getByRole('button', { name: /retry|try again|reload/i })
          .first();
        await retryBtn.waitFor({ state: 'visible', timeout: 5_000 });
        expect((await page.locator('main').innerText()).trim()).not.toContain(
          'This page could not load',
        );

        await ctx.close();
      } finally {
        await browser.close();
        await spa.close();
      }
    }, 60_000);

    it('shows accessible loading status within 1s during delayed API responses and settles cleanly', async () => {
      const spa = await startSpa();
      const browser = await launch();

      try {
        const ctx = await browser.newContext({
          baseURL: spa.origin,
          viewport: { width: 390, height: 844 },
          bypassCSP: true,
        });
        const page = await ctx.newPage();
        await createVerifiedAdmin(page, 'c2-loading-delay@example.org');

        await page.route(/\/api\/v1\/(?!auth\/)/, async (route) => {
          await new Promise((r) => setTimeout(r, 2000));
          await route.continue();
        });

        await page.goto('/jobs', { waitUntil: 'domcontentloaded' });
        await page.locator('main [role="status"]').first().waitFor({ state: 'visible', timeout: 1000 });
        await page.locator('main h1').first().waitFor({ state: 'visible', timeout: 15_000 });

        await ctx.close();
      } finally {
        await browser.close();
        await spa.close();
      }
    }, 60_000);
  },
);
