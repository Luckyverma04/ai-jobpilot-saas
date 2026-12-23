import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const DIST = resolve(ROOT, 'frontend/dist');
const LH_ROOT = resolve(ROOT, 'test-results/lighthouse/node_modules');
const MIN_SCORE = 80;
// The landing page has a higher performance bar.
const MIN_SCORES = { '/': { performance: 85 } };
const RUNS = 3;
const minFor = (route, category) => MIN_SCORES[route]?.[category] ?? MIN_SCORE;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const ROUTES = ['/', '/help', '/login'];
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

if (!existsSync(resolve(DIST, 'index.html'))) {
  console.error(`Missing built frontend at ${DIST}. Run "npm run build" first.`);
  process.exit(1);
}

const lhEntry = resolve(LH_ROOT, 'lighthouse/core/index.js');
const launcherEntry = resolve(LH_ROOT, 'chrome-launcher/dist/index.js');
if (!existsSync(lhEntry) || !existsSync(launcherEntry)) {
  console.error(
    'Lighthouse is not installed in test-results/lighthouse.\n' +
      'Install it locally (never in package.json) with:\n' +
      '  npm install --prefix test-results/lighthouse --no-save lighthouse@12',
  );
  process.exit(1);
}

const { default: lighthouse } = await import(pathToFileURL(lhEntry).href);
const chromeLauncher = await import(pathToFileURL(launcherEntry).href);

let chromePath = process.env.CHROME_PATH;
if (!chromePath) {
  try {
    const pw = await import('playwright');
    const candidate = pw.chromium.executablePath();
    if (candidate && existsSync(candidate)) chromePath = candidate;
  } catch {
    // Fall back to chrome-launcher auto-discovery
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/api/v1/auth/refresh' && req.method === 'POST') {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Visitor' } }),
    );
    return;
  }
  if (url.pathname.startsWith('/api/') || url.pathname === '/api') {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'Not found' } }));
    return;
  }

  const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  let target = resolve(DIST, relPath);
  if (!target.startsWith(DIST) || !existsSync(target) || statSync(target).isDirectory()) {
    target = resolve(DIST, 'index.html');
  }
  const ext = extname(target).toLowerCase();
  const body = readFileSync(target);
  const compressible = ['.html', '.js', '.mjs', '.css', '.svg', '.json'].includes(ext);
  const acceptsGzip = String(req.headers['accept-encoding'] ?? '').includes('gzip');
  if (compressible && acceptsGzip) {
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
    });
    res.end(gzipSync(body));
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
  res.end(body);
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const addr = server.address();
if (!addr || typeof addr === 'string') throw new Error('Failed to bind local server');
const origin = `http://127.0.0.1:${addr.port}`;

const chrome = await chromeLauncher.launch({
  chromePath,
  chromeFlags: ['--headless=new', '--disable-gpu', '--no-first-run'],
});

const results = [];
let failed = false;

try {
  for (const route of ROUTES) {
    const runs = [];
    for (let run = 0; run < RUNS; run += 1) {
      const runnerResult = await lighthouse(`${origin}${route}`, {
        port: chrome.port,
        logLevel: 'error',
        output: 'json',
        onlyCategories: CATEGORIES,
      });
      runs.push(runnerResult?.lhr?.categories ?? {});
    }
    const scores = {};
    for (const cat of CATEGORIES) {
      const score = median(runs.map((cats) => Math.round((cats[cat]?.score ?? 0) * 100)));
      scores[cat] = score;
      if (score < minFor(route, cat)) failed = true;
    }
    results.push({ route, ...scores });
  }
} finally {
  await chrome.kill();
  await new Promise((resolveClose) => server.close(() => resolveClose()));
}

console.log(
  `=== Lighthouse Mobile Scores (median of ${RUNS}; min ${MIN_SCORE}, / performance ${minFor('/', 'performance')}) ===`,
);
console.log('Route  | Perf | A11y | Best | SEO  | Status');
console.log('-------|------|------|------|------|-------');
for (const row of results) {
  const ok = CATEGORIES.every((c) => row[c] >= minFor(row.route, c));
  console.log(
    `${row.route.padEnd(6)} | ${String(row.performance).padStart(4)} | ${String(row.accessibility).padStart(4)} | ${String(row['best-practices']).padStart(4)} | ${String(row.seo).padStart(4)} | ${ok ? 'PASS' : 'FAIL'}`,
  );
}

if (failed) {
  console.error('\nOne or more Lighthouse scores fell below the minimum.');
  process.exit(1);
}
