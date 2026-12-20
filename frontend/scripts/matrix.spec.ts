import { randomInt } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, it, vi } from 'vitest';

import { createApp } from '../../backend/src/app.js';
import { env } from '../../backend/src/config/env.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../../backend/src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../../backend/src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));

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

const api = request(createApp());
const password = 'test-only-password';
const signup = (email: string) =>
  api.post('/api/v1/auth/signup').send({ email, fullName: 'Interview User', password }).expect(201);

it('visual matrix', async () => {
  const { chromium } = await import('playwright');
  const { default: express } = await import('express');
  const { resolve } = await import('node:path');
  const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { once } = await import('node:events');
  const { buildSuccessResponse } = await import('../../backend/src/utils/apiResponse.js');
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_CODING = true;
  const account = (await signup('browser@example.org')).body.data;
  await db.user.update({ where: { id: account.user.id }, data: { emailVerified: true } });
  account.user.emailVerified = true;
  await api
    .post('/api/v1/interview/questions/generate')
    .set('Authorization', 'Bearer ' + account.accessToken)
    .send({ count: 2, useAi: false })
    .expect(201);
  const app = express(),
    dist = resolve('../frontend/dist');
  // Only bootstrap refresh is stubbed. Protected requests use a real signed access token.
  app.post('/api/v1/auth/refresh', (_, res) => {
    res.json(buildSuccessResponse(account, 'local'));
  });
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_, res) => res.sendFile(resolve(dist, 'index.html')));
  app.use(createApp());
  const browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' },
  );
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

    env.corsOrigins.push(origin);
    env.ADMIN_EMAILS = [account.user.email];
    account.user.isAdmin = true;
    env.ENABLE_INTERVIEW_RAG = true;
    const userId = account.user.id;
    const resume = await db.resume.create({ data: { userId, title: 'Practice CV' } });
    const version = await db.resumeVersion.create({
      data: {
        userId,
        resumeId: resume.id,
        versionNumber: 1,
        originalFileName: 'practice.pdf',
        fileType: 'PDF',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        storageKey: 'test-only-drawer',
        extractedText: 'Software Engineer',
      },
    });
    await db.resume.update({ where: { id: resume.id }, data: { activeVersionId: version.id } });
    const url = 'https://example.invalid/job';
    const source = await db.jobSource.create({
      data: { baseUrl: url, type: 'GREENHOUSE', name: 'Example' },
    });
    const job = await db.job.create({
      data: {
        sourceId: source.id,
        externalId: 'test',
        title: 'Software Engineer',
        importedCompany: 'Practice',
        location: 'India',
        sourcePlatform: 'GREENHOUSE',
        fingerprint: 'drawer-test',
        description: 'Build software with the engineering team.',
        applyUrl: url,
        jobUrl: url,
      },
    });
    const pair = { userId, jobId: job.id };
    await db.application.create({ data: { ...pair, applyUrl: url } });
    await db.jobMatch.create({
      data: {
        ...pair,
        score: 90,
        skillMatchPct: 90,
        experienceMatch: true,
        locationMatch: true,
        salaryMatch: true,
        explanation: 'Strong engineering skills',
        recommendation: 'STRONG_MATCH',
      },
    });
    const session = await api
      .post('/api/v1/interview/sessions')
      .set('Authorization', 'Bearer ' + account.accessToken)
      .send({ targetRole: 'Software Engineer', useAi: false })
      .expect(201);
    const paths = [
      'dashboard',
      'jobs',
      'matches',
      'applications',
      'automation',
      'resumes',
      'profile',
      'preferences',
      'billing',
      'settings',
      'admin',
      'interview',
      ...[
        'questions',
        'projects',
        'jobs',
        'mock',
        'library',
        'analytics',
        'history',
        'roadmap',
        'companies',
        'coding',
        'system-design',
        'jobs/' + job.id,
        'mock/' + session.body.data.session.id,
      ].map((x) => 'interview/' + x),
    ];
    const out = resolve('../test-results/visual', process.env.VISUAL || 'after');
    mkdirSync(out, { recursive: true });
    const data = [];
    const width = Number(process.env.VISUAL_WIDTH);
    if (![375, 768, 1440].includes(width))
      throw Error('Run node frontend/scripts/visual.mjs from the repository root');
    {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: width === 768 ? 'dark' : 'light',
        reducedMotion: 'reduce',
      });
      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      page.on('console', (m) => {
        if (['warning', 'error'].includes(m.type())) issues.push(m.text());
      });
      await page.route('**/*', (r) =>
        r
          .request()
          .url()
          .startsWith(origin + '/')
          ? r.continue()
          : r.abort(),
      );
      page.on('response', (r) => {
        if (r.status() >= 400) issues.push(new URL(r.url()).pathname + ' ' + r.status());
      });
      await page.addInitScript(() => {
        for (const key of Object.keys(localStorage))
          if (key.startsWith('jobpilot-theme:')) localStorage.removeItem(key);
        localStorage.setItem('jobpilot-theme', 'dark');
        window.shifts = 0;
        new PerformanceObserver((l) =>
          l.getEntries().forEach((e) => {
            if (!e.hadRecentInput) window.shifts += e.value;
          }),
        ).observe({ type: 'layout-shift', buffered: true });
        requestAnimationFrame(
          () => (window.firstDark = document.documentElement.classList.contains('dark')),
        );
      });
      for (const [index, path] of paths.entries()) {
        issues.length = 0;
        await page.goto(origin + '/' + path);
        if (!index) await page.reload();
        await page.locator('main').first().waitFor({ timeout: 8000 });
        await page.waitForLoadState('networkidle');
        await page.addScriptTag({
          path: resolve('../test-results/visual/node_modules/axe-core/axe.min.js'),
        });
        for (const mode of ['dark', 'light']) {
          if (mode === 'light') {
            await page
              .locator('button[aria-label^="Theme:"]:visible')
              .first()
              .click({ timeout: 3500 });
            await page.getByRole('menuitemradio', { name: 'Light' }).click();
            await page.waitForTimeout(230);
          }
          const key = width + '-' + mode + '-' + index;
          await page.screenshot({ path: out + '/' + key + '.jpg', quality: 74, fullPage: true });
          const metrics = await page.evaluate(async () => {
            const result = await window.axe.run(document, { runOnly: ['color-contrast'] });
            const nodes = (r) =>
              r.flatMap((v) =>
                v.nodes.map((n) => [
                  n.html.slice(0, 160),
                  n.any[0]?.data?.contrastRatio,
                  n.any[0]?.data?.fgColor,
                  n.any[0]?.data?.bgColor,
                ]),
              );
            return {
              overflow: document.scrollingElement.scrollWidth - innerWidth,
              headings: document.querySelectorAll('h1').length,
              first: window.firstDark,
              cls: window.shifts,
              theme: document.documentElement.style.colorScheme,
              fail: nodes(result.violations),
              unknown: nodes(result.incomplete).length,
            };
          });
          data.push({ key, path, ...metrics, issues: issues.splice(0) });
          writeFileSync(out + '/' + width + '.json', JSON.stringify(data));
        }
      }
      if (width < 1024) {
        const launcher = page.getByRole('button', { name: 'Open navigation' });
        await launcher.click();
        const mobile = page.getByRole('dialog', { name: 'Mobile navigation' });
        await mobile.waitFor();
        await page.keyboard.press('Tab');
        if (!(await mobile.evaluate((el) => el.contains(document.activeElement))))
          throw Error('focus escaped navigation');
        await page.keyboard.press('Escape');
        await mobile.waitFor({ state: 'hidden' });
        if (!(await launcher.evaluate((el) => el === document.activeElement)))
          throw Error('navigation focus lost');
        await page.getByRole('button', { name: 'Search pages' }).click();
        await page.getByRole('combobox', { name: 'Filter pages' }).fill('mtchs');
        await page.keyboard.press('Enter');
        await page.waitForURL('**/matches');
      }
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});
