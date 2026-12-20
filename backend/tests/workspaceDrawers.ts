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
    ['dashboard', 'Skill gaps & activity'],
    ['jobs', 'Search & filters'],
    ['jobs', 'View details'],
    ['jobs', 'Selection and export'],
    ['admin', 'User filters and totals'],
    ['interview/questions', 'Search and filter questions'],
    ['interview/analytics', 'Practice allowances'],
    ['interview/coding', 'Choose practice topic'],
    ['interview/companies', 'Company and role settings'],
    ['matches', 'Search & filters'],
    ['matches', 'View details'],
    ['applications', 'Search & filters'],
    ['applications', 'Software Engineer'],
    ['resumes', 'More actions'],
    ['resumes', 'Version tools'],
    ['profile', 'Profile sections'],
    ['settings', 'Delete account'],
    ['settings', 'Password security'],
    ['settings', 'Workspace and practice preferences'],
    ['preferences', 'Company & keyword exclusions'],
    ['billing', 'Ledger & credit rules'],
    ['admin', 'Activity logs'],
    ['admin', 'Manage access'],
    ['interview/questions?bookmarked=1&topic=SQL', 'Open Interview Prep menu'],
  ] as const;
  let exits = 0;
  await page.route('**/api/v1/auth/logout', (route) => {
    exits++;
    return route.fulfill({ json: { success: true, data: {} } });
  });
  const failures: string[] = [];
  page.setDefaultTimeout(6000);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await page.goto(origin + '/dashboard');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const rail = page.locator('aside:visible');
    const workspace = page.locator('.pilot-workspace');
    await button('Switch to dark mode').click();
    await page.reload();
    await button('Switch to light mode').waitFor();
    expect(await workspace.getAttribute('data-theme')).toBe('dark');
    await page.getByText('Daily activity', { exact: true }).first().waitFor();
    if (process.env.UI_PREVIEW)
      await page.screenshot({ path: '../test-results/interview/dark-' + width + '.png' });
    if (width === 390) await button('Open navigation').click();
    else await button('Expand sidebar').press('Enter');
    await rail.getByRole('button', { name: 'Plan and usage' }).click();
    await sheet.getByText('Plan & live usage meter').waitFor();
    expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await sheet.getByRole('button', { name: 'Near limit' }).click();
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    expect(await rail.locator('.quota-list').count()).toBe(0);
    await rail.getByRole('button', { name: 'Logout' }).click();
    await sheet.getByText('Are you sure you want to log out?').waitFor();
    const before = exits;
    await sheet.getByText('Cancel').click();
    expect(exits).toBe(before);
    await rail.getByRole('button', { name: 'Interview Prep' }).click();
    await sheet.getByText('Open in full view').waitFor();
    expect(await rail.locator('[aria-label="Interview Prep menu"]').count()).toBe(0);
    expect(
      Math.abs((await sheet.evaluate((el) => el.getBoundingClientRect().right)) - width),
    ).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await button('Switch to light mode').click();
    expect(await workspace.getAttribute('data-theme')).toBe('light');
    await page.goto(origin + '/settings');
    const leave = page.locator('main').getByRole('button', { name: 'Logout' });
    await leave.click();
    await sheet.getByText('Are you sure you want to log out?').waitFor();
    expect(exits).toBe(before);
    await sheet.getByText('Confirm').click();
    await page.waitForURL('**/login');
    expect(exits).toBe(before + 1);
    expect(await workspace.count()).toBe(0);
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
        if (name === 'Search & filters') expect(await sheet.count()).toBe(0);
        await trigger.focus();
        await trigger.press('Enter');
        await sheet.waitFor();
        if (name === 'Password security')
          await sheet.getByText('Change password', { exact: true }).waitFor();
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
        if (name === 'Selection and export') await sheet.getByText('Select page').waitFor();
        if (name === 'User filters and totals') await sheet.getByText('Reset filters').waitFor();
        if (name === 'Open Interview Prep menu') {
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
        if (path === 'jobs' && name === 'Search & filters') {
          await sheet.getByLabel('Include expired').check();
          if (process.env.UI_PREVIEW)
            await page.screenshot({ path: '../test-results/interview/filter-' + width + '.png' });
        }
        if (path === 'admin' && name === 'Activity logs')
          await sheet.getByText('Filter activity').waitFor();
        if (name === 'Dashboard actions & export') {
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
