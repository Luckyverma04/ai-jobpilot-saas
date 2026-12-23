import express from 'express';
import { expect, vi } from 'vitest';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Response } from 'playwright';
import { getSearchablePages } from '../../frontend/src/config/nav.js';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { deliver } from '../src/modules/auth/mail.js';

const require = createRequire(import.meta.url);
const AXE_SCRIPT_PATH = require.resolve('axe-core/axe.min.js');

const __dirname = dirname(fileURLToPath(import.meta.url));
export const FRONTEND_DIST_DIR = resolve(__dirname, '../../frontend/dist');

export interface SpaServer {
  origin: string;
  close: () => Promise<void>;
}

export async function startSpa(): Promise<SpaServer> {
  const site = express();
  const app = createApp();
  site.use((req, res, next) => (req.path.startsWith('/api/') ? app(req, res, next) : next()));
  site.get('/favicon.ico', (_, res) => {
    res.sendStatus(204);
  });
  site.use(express.static(FRONTEND_DIST_DIR));
  site.use((_, res) => {
    res.sendFile(resolve(FRONTEND_DIST_DIR, 'index.html'));
  });

  const server = site.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Missing loopback server address for SPA harness');
  }
  const origin = `http://127.0.0.1:${address.port}`;
  env.corsOrigins.push(origin);

  return {
    origin,
    close: async () => {
      const idx = env.corsOrigins.indexOf(origin);
      if (idx !== -1) env.corsOrigins.splice(idx, 1);
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
    },
  };
}

export async function launch(): Promise<Browser> {
  return chromium.launch({ chromiumSandbox: true });
}

export interface ConsoleEntry {
  text: string;
  url: string;
}

export interface FailedResponse {
  url: string;
  pathname: string;
  status: number;
  method: string;
}

export interface PageWatcher {
  pageerrors: string[];
  consoleErrors: ConsoleEntry[];
  consoleWarnings: ConsoleEntry[];
  failedResponses: FailedResponse[];
  clear: () => void;
}

export async function watch(page: Page, origin: string): Promise<PageWatcher> {
  const pageerrors: string[] = [];
  const consoleErrors: ConsoleEntry[] = [];
  const consoleWarnings: ConsoleEntry[] = [];
  const failedResponses: FailedResponse[] = [];

  // Routed on the context so popups are blocked too.
  await page.context().route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origin + '/') || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue();
    }
    return route.abort();
  });

  page.on('pageerror', (err) => {
    pageerrors.push(`${err.name}: ${err.message}`);
  });

  page.on('console', (msg) => {
    const entry = {
      text: msg.text(),
      url: msg.location()?.url ?? '',
    };
    if (msg.type() === 'error') {
      consoleErrors.push(entry);
    } else if (msg.type() === 'warning') {
      consoleWarnings.push(entry);
    }
  });

  page.on('response', (res: Response) => {
    if (res.status() >= 400) {
      let pathname = res.url();
      try {
        pathname = new URL(res.url()).pathname;
      } catch {
        // Keep raw url if URL parsing fails
      }
      failedResponses.push({
        url: res.url(),
        pathname,
        status: res.status(),
        method: res.request().method(),
      });
    }
  });

  return {
    pageerrors,
    consoleErrors,
    consoleWarnings,
    failedResponses,
    clear: () => {
      pageerrors.length = 0;
      consoleErrors.length = 0;
      consoleWarnings.length = 0;
      failedResponses.length = 0;
    },
  };
}

export interface OverflowReport {
  scrollWidth: number;
  clientWidth: number;
  overflowPx: number;
  hasOverflow: boolean;
}

export async function overflow(page: Page): Promise<OverflowReport> {
  return page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    const overflowPx = Math.max(0, scrollWidth - clientWidth);
    return { scrollWidth, clientWidth, overflowPx, hasOverflow: overflowPx > 1 };
  });
}

const PASSWORD = 'test-only-password-33d2';

/** The test file must mock `../src/modules/auth/mail.js` so the code can be read back. */
export async function signupAndVerify(
  page: Page,
  email: string,
  fullName: string,
): Promise<{ userId: string; headers: { Authorization: string } }> {
  const signupRes = await page.request.post('/api/v1/auth/signup', {
    data: {
      email,
      fullName,
      password: PASSWORD,
      acceptedTerms: true,
      termsVersion: '2026-12-v1',
    },
  });
  expect(signupRes.status(), `signup failed for ${email}`).toBe(201);
  const signupJson = await signupRes.json();
  const userId = signupJson.data.user.id as string;
  const token = signupJson.data.accessToken as string;
  const headers = { Authorization: `Bearer ${token}` };

  const call = [...vi.mocked(deliver).mock.calls].reverse().find((c) => c[0] === email);
  expect(call?.[3], `missing verification code for ${email}`).toBeTruthy();

  const verifyRes = await page.request.post('/api/v1/auth/verify-code', {
    headers,
    data: { code: call![3] },
  });
  expect(verifyRes.status(), `verify-code failed for ${email}`).toBe(200);
  return { userId, headers };
}

export interface AllowList {
  failedResponse?: (res: FailedResponse) => boolean;
  consoleError?: (entry: ConsoleEntry) => boolean;
}

/** No page errors, and no failed responses or console errors beyond the allowed ones. */
export function assertClean(watcher: PageWatcher, allow: AllowList = {}, label = 'page'): void {
  expect(watcher.pageerrors, `${label} pageerrors`).toEqual([]);
  expect(
    watcher.failedResponses.filter((r) => !allow.failedResponse?.(r)),
    `${label} unexpected failedResponses`,
  ).toEqual([]);
  expect(
    watcher.consoleErrors.filter((c) => !allow.consoleError?.(c)),
    `${label} unexpected consoleErrors`,
  ).toEqual([]);
}

export interface SmallTarget {
  target: string;
  width: number;
  height: number;
}

/**
 * Visible controls smaller than `min` CSS pixels.
 * When `min >= 44`, enforces the <=640px 44px minimum height on buttons, tabs, and `[data-slot="button"]`.
 */
export async function smallTargets(page: Page, min = 24): Promise<SmallTarget[]> {
  return page.evaluate((size) => {
    const mobileHeightCheck = size >= 44;
    if (mobileHeightCheck && window.innerWidth > 640) return [];
    const selector = mobileHeightCheck
      ? 'button, [role="tab"], [data-slot="button"]'
      : 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [data-slot="button"]';
    const found: { target: string; width: number; height: number }[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const style = getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0' ||
        (!mobileHeightCheck && el.tagName === 'A' && style.display === 'inline')
      ) {
        continue;
      }
      const { width, height } = el.getBoundingClientRect();
      // 1px boxes are screen-reader-only controls.
      if (width <= 1 || height <= 1) continue;
      const fails = mobileHeightCheck ? height < size - 0.5 : width < size && height < size;
      if (!fails) continue;
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60);
      found.push({
        target: `${el.tagName.toLowerCase()} ${name}`.trim(),
        width: Math.round(width * 10) / 10,
        height: Math.round(height * 10) / 10,
      });
    }
    return found;
  }, min);
}

export async function runAxe(page: Page): Promise<string[]> {
  const hasAxe = await page.evaluate(() => Boolean((window as Window & { axe?: unknown }).axe));
  if (!hasAxe) {
    await page.addScriptTag({ path: AXE_SCRIPT_PATH });
  }
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: {
        run: (
          doc: Document,
          options: { runOnly: { type: string; values: string[] } },
        ) => Promise<{
          violations: Array<{ id: string; nodes: Array<{ target: string[] }> }>;
        }>;
      };
    };
    const result = await w.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
    return result.violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    );
  });
}

export function appPaths(features?: {
  prepEnabled?: boolean;
  codingEnabled?: boolean;
  ragEnabled?: boolean;
  autoApplyEnabled?: boolean;
  setupWizardOpen?: boolean;
}): string[] {
  return getSearchablePages(true, {
    prepEnabled: features?.prepEnabled ?? true,
    codingEnabled: features?.codingEnabled ?? true,
    ragEnabled: features?.ragEnabled ?? true,
    autoApplyEnabled: features?.autoApplyEnabled ?? false,
    setupWizardOpen: features?.setupWizardOpen ?? true,
  }).map((p) => p.to);
}
