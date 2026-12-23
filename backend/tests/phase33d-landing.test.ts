import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertClean, launch, overflow, startSpa, watch } from './spaHarness.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
}));

const PUBLIC_ROUTES = ['/', '/help', '/demo', '/login'] as const;

describe.skipIf(process.env.ROUTE_SMOKE !== '1')(
  'Phase 33D2 public pages and landing speed',
  () => {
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
        datasourceUrl: `postgresql://postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1`,
      });
    }, 60_000);

    afterAll(async () => {
      await db?.$disconnect();
      await server?.stop();
      await pg?.close();
    }, 20_000);

    it('renders /, /help, /demo, /login at 390px in light and dark modes with metadata and zero errors', async () => {
      const spa = await startSpa();

      try {
        const browser = await launch();
        try {
          for (const theme of ['light', 'dark'] as const) {
            const ctx = await browser.newContext({
              baseURL: spa.origin,
              viewport: { width: 390, height: 844 },
              colorScheme: theme,
            });
            await ctx.addInitScript((mode) => {
              localStorage.setItem('jobpilot-theme', mode);
            }, theme);

            const page = await ctx.newPage();
            const watcher = await watch(page, spa.origin);

            for (const route of PUBLIC_ROUTES) {
              watcher.clear();
              await page.goto(route, { waitUntil: 'networkidle' });
              await page.locator('h1').first().waitFor({ state: 'visible', timeout: 15_000 });

              const meta = await page.evaluate(() => {
                const h1s = [...document.querySelectorAll('h1')];
                const description = document
                  .querySelector('meta[name="description"]')
                  ?.getAttribute('content')
                  ?.trim();
                const canonical = document
                  .querySelector('link[rel="canonical"]')
                  ?.getAttribute('href')
                  ?.trim();
                return {
                  lang: document.documentElement.getAttribute('lang'),
                  isDark: document.documentElement.classList.contains('dark'),
                  title: document.title.trim(),
                  description: description ?? '',
                  canonical: canonical ?? '',
                  h1Count: h1s.length,
                  bodyText: (document.body.textContent ?? '').trim(),
                };
              });

              expect(meta.isDark, `${route} (${theme}) class dark mismatch`).toBe(theme === 'dark');
              expect(meta.lang, `${route} (${theme}) html[lang]`).toBe('en');
              expect(meta.title.length, `${route} (${theme}) empty <title>`).toBeGreaterThan(0);
              expect(
                meta.description.length,
                `${route} (${theme}) empty meta description`,
              ).toBeGreaterThan(0);
              expect(new URL(meta.canonical).pathname, `${route} (${theme}) canonical path`).toBe(
                route,
              );
              expect(meta.h1Count, `${route} (${theme}) expected single h1`).toBe(1);
              expect(meta.bodyText, `${route} (${theme}) ErrorBoundary`).not.toContain(
                'This page could not load',
              );

              const ov = await overflow(page);
              expect(
                ov.overflowPx,
                `${route} (${theme}) horizontal overflow ${ov.overflowPx}px`,
              ).toBeLessThanOrEqual(1);

              assertClean(
                watcher,
                {
                  failedResponse: (r) => r.pathname === '/api/v1/auth/refresh' && r.status === 401,
                  consoleError: (c) =>
                    c.text.includes('401') && c.url.includes('/api/v1/auth/refresh'),
                },
                `${route} (${theme})`,
              );
            }

            await ctx.close();
          }
        } finally {
          await browser.close();
        }
      } finally {
        await spa.close();
      }
    }, 120_000);

    it('meets LCP <= 2500ms and CLS <= 0.1 on / under 4x CPU throttling', async () => {
      const spa = await startSpa();

      try {
        const browser = await launch();
        try {
          const ctx = await browser.newContext({
            baseURL: spa.origin,
            viewport: { width: 390, height: 844 },
          });
          await ctx.addInitScript(() => {
            const win = window as Window & { __lcpMs?: number; __clsScore?: number };
            win.__lcpMs = 0;
            win.__clsScore = 0;
            new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                win.__lcpMs = entry.startTime;
              }
            }).observe({ type: 'largest-contentful-paint', buffered: true });
            new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                const shift = entry as PerformanceEntry & {
                  hadRecentInput?: boolean;
                  value?: number;
                };
                if (!shift.hadRecentInput && typeof shift.value === 'number') {
                  win.__clsScore = (win.__clsScore ?? 0) + shift.value;
                }
              }
            }).observe({ type: 'layout-shift', buffered: true });
          });

          const page = await ctx.newPage();
          await watch(page, spa.origin);
          const cdp = await ctx.newCDPSession(page);
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

          await page.goto('/', { waitUntil: 'networkidle' });
          await page.locator('h1').first().waitFor({ state: 'visible', timeout: 15_000 });
          await page.waitForTimeout(300);

          const metrics = await page.evaluate(() => {
            const win = window as Window & { __lcpMs?: number; __clsScore?: number };
            return {
              lcpMs: win.__lcpMs ?? 0,
              cls: win.__clsScore ?? 0,
            };
          });

          expect(metrics.lcpMs, 'LCP must be measured (> 0 ms)').toBeGreaterThan(0);
          expect(
            metrics.lcpMs,
            `LCP ${metrics.lcpMs.toFixed(1)}ms exceeded 2500ms`,
          ).toBeLessThanOrEqual(2500);
          expect(metrics.cls, `CLS ${metrics.cls.toFixed(4)} exceeded 0.1`).toBeLessThanOrEqual(
            0.1,
          );

          await ctx.close();
        } finally {
          await browser.close();
        }
      } finally {
        await spa.close();
      }
    }, 60_000);
  },
);
