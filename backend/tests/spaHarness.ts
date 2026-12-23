import express from 'express';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Response } from 'playwright';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';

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

  await page.route('**/*', (route) => {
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
    const el = document.scrollingElement ?? document.documentElement;
    const overflowPx = Math.max(0, el.scrollWidth - window.innerWidth);
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: window.innerWidth,
      overflowPx,
      hasOverflow: overflowPx > 1,
    };
  });
}
