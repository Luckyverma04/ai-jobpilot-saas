import type { Page } from 'playwright';
import type { PrismaClient } from '@prisma/client';
import { expect } from 'vitest';

export async function checkDrawers(page: Page, origin: string, db: PrismaClient, userId: string) {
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
  await page.route('**/api/v1/interview/analytics', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 350));
    await route.continue();
  });
  const sheet = page.locator('dialog.side-sheet[open]');
  const cases = [
    ['dashboard', 'Dashboard actions & export'],
    ['jobs', 'More filters'],
    ['jobs', 'View details'],
    ['matches', 'More filters'],
    ['matches', 'View details'],
    ['applications', 'All statuses'],
    ['applications', 'Software Engineer'],
    ['resumes', 'More actions'],
    ['resumes', 'Version tools'],
    ['profile', 'Profile sections'],
    ['settings', 'Delete account'],
    ['preferences', 'Company & keyword exclusions'],
    ['billing', 'Ledger & credit rules'],
    ['admin', 'Activity logs'],
    ['admin', 'Manage access'],
    ['interview/questions?bookmarked=1&topic=SQL', 'Open Interview Prep menu'],
  ] as const;
  const failures: string[] = [];
  page.setDefaultTimeout(6000);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    for (const [path, name] of cases) {
      if (!page.url().endsWith('/' + path)) await page.goto(origin + '/' + path);
      const trigger = page.getByRole('button', { name: new RegExp(name, 'i') }).first();
      try {
        if (name === 'Version tools')
          await page.getByRole('button', { name: 'Review', exact: true }).first().click();
        if (path === 'dashboard' && width === 1366) {
          await trigger.hover();
          expect(await trigger.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
          await page.mouse.move(500, 200);
        }
        await trigger.focus();
        await trigger.press('Enter');
        await sheet.waitFor();
        if (path === 'dashboard') {
          expect(
            await sheet.evaluate((el) => {
              const a = document.activeElement;
              return (
                a &&
                el.contains(a) &&
                a.matches(':focus-visible') &&
                getComputedStyle(a).outlineStyle !== 'none'
              );
            }),
          ).toBe(true);
        }
        if (path.startsWith('interview')) {
          await sheet.getByText(/Checking topics/).waitFor();
          await sheet.getByRole('button', { name: 'Reset filters' }).click();
          expect(new URL(page.url()).search).toBe('');
          await sheet.getByRole('searchbox').fill('Coding');
          await sheet.getByRole('button', { name: 'Pin Coding' }).click();
          await page.keyboard.press('Alt+i');
          await sheet.waitFor({ state: 'hidden' });
          await page.keyboard.press('Alt+i');
          await sheet.waitFor();
          expect(await sheet.getByRole('searchbox').inputValue()).toBe('');
        }
        if (path === 'billing') {
          await page.route(
            '**/api/v1/billing/overview',
            async (route) => {
              await new Promise((resolve) => setTimeout(resolve, 300));
              await route.continue();
            },
            { times: 1 },
          );
          await sheet.getByRole('button', { name: 'Refresh ledger' }).click();
          await sheet.getByText('Updating ledger…').waitFor();
          await sheet.getByRole('button', { name: 'Refresh ledger' }).waitFor();
        }
        if (path === 'jobs' && name === 'More filters') {
          await sheet.getByLabel('Include expired').check();
        }
        if (path === 'admin' && name === 'Activity logs')
          await sheet.getByText('Filter activity').waitFor();
        if (path === 'dashboard') {
          const download = page.waitForEvent('download');
          await sheet.getByRole('button', { name: /Export CSV/ }).click();
          await download;
          await sheet.locator('header button:enabled').waitFor();
        }
        await sheet.locator('header button').first().focus();
        await page.keyboard.press('Shift+Tab');
        expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        await page.keyboard.press('Tab');
        expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        expect(
          await sheet.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (width > 700) await page.mouse.click(500, 200);
        else await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'hidden' });
        if (await trigger.count())
          expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
      } catch (error) {
        failures.push(
          [
            width,
            path,
            name,
            String(error).slice(0, 850),
            error instanceof Error ? error.stack?.split('\n')[1] : '',
          ].join(' '),
        );
        console.log(failures.at(-1));
        await page.goto('about:blank');
      }
    }
  }
  expect(failures).toEqual([]);
}
