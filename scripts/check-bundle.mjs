import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'frontend/dist');
const INDEX_HTML = resolve(DIST, 'index.html');

const LIMITS = {
  initialJsGzBytes: 160 * 1024,
  cssGzBytes: 22 * 1024,
  fontsRawBytes: 110 * 1024,
  otherJsGzBytes: 24 * 1024,
};

function parseTagAttrs(tag) {
  const attrs = {};
  const attrRe = /([a-zA-Z0-9:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRe.exec(tag)) !== null) {
    attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? '';
  }
  return attrs;
}

function toDistPath(href) {
  const clean = href.split('?')[0].split('#')[0].replace(/^\/+/, '');
  return resolve(DIST, clean);
}

function fmtKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function measureFile(filePath) {
  const buf = readFileSync(filePath);
  return {
    raw: buf.length,
    gz: gzipSync(buf, { level: 9 }).length,
  };
}

if (!existsSync(INDEX_HTML)) {
  console.error(`Missing built index.html at ${INDEX_HTML}. Run "npm run build" first.`);
  process.exit(1);
}

const html = readFileSync(INDEX_HTML, 'utf8');
const initialJsPaths = new Set();
const cssPaths = new Set();

const scriptTags = html.match(/<script\b[^>]*>/gi) ?? [];
for (const tag of scriptTags) {
  const attrs = parseTagAttrs(tag);
  if (attrs.src && (attrs.type === 'module' || attrs.src.includes('/assets/'))) {
    initialJsPaths.add(toDistPath(attrs.src));
  }
}

const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
for (const tag of linkTags) {
  const attrs = parseTagAttrs(tag);
  const rel = (attrs.rel ?? '').toLowerCase();
  if (!attrs.href) continue;
  if (rel === 'modulepreload') {
    initialJsPaths.add(toDistPath(attrs.href));
  } else if (rel === 'stylesheet') {
    cssPaths.add(toDistPath(attrs.href));
  }
}

const assetsDir = resolve(DIST, 'assets');
const allAssetJs = existsSync(assetsDir)
  ? readdirSync(assetsDir)
      .filter((name) => name.endsWith('.js'))
      .sort()
      .map((name) => resolve(assetsDir, name))
  : [];

// Every shipped font counts, not only the preloaded ones.
const fontsDir = resolve(DIST, 'fonts');
const fontPaths = existsSync(fontsDir)
  ? readdirSync(fontsDir)
      .filter((name) => name.endsWith('.woff2'))
      .map((name) => resolve(fontsDir, name))
  : [];
if (fontPaths.length === 0) {
  console.error(`No fonts found in ${fontsDir}; the font budget cannot be checked.`);
  process.exit(1);
}

const otherJsPaths = allAssetJs.filter((p) => !initialJsPaths.has(p));

const rows = [];
let initialJsGzTotal = 0;
let cssGzTotal = 0;
let fontsRawTotal = 0;
const failures = [];

for (const filePath of [...initialJsPaths].sort()) {
  if (!existsSync(filePath)) {
    failures.push(`Missing referenced initial JS asset: ${filePath}`);
    continue;
  }
  const { raw, gz } = measureFile(filePath);
  initialJsGzTotal += gz;
  rows.push({
    bucket: 'initial-js',
    file: filePath.slice(DIST.length + 1).replace(/\\/g, '/'),
    raw,
    gz,
    status: 'INFO',
  });
}

for (const filePath of [...cssPaths].sort()) {
  if (!existsSync(filePath)) {
    failures.push(`Missing referenced CSS asset: ${filePath}`);
    continue;
  }
  const { raw, gz } = measureFile(filePath);
  cssGzTotal += gz;
  rows.push({
    bucket: 'css',
    file: filePath.slice(DIST.length + 1).replace(/\\/g, '/'),
    raw,
    gz,
    status: 'INFO',
  });
}

for (const filePath of fontPaths.sort()) {
  const { raw, gz } = measureFile(filePath);
  fontsRawTotal += raw;
  rows.push({
    bucket: 'font',
    file: filePath.slice(DIST.length + 1).replace(/\\/g, '/'),
    raw,
    gz,
    status: 'INFO',
  });
}

let lazyChunkOver = false;
for (const filePath of otherJsPaths) {
  const { raw, gz } = measureFile(filePath);
  const ok = gz <= LIMITS.otherJsGzBytes;
  if (!ok) {
    lazyChunkOver = true;
    failures.push(
      `${filePath.slice(DIST.length + 1).replace(/\\/g, '/')} is ${fmtKb(gz)} gz (limit ${fmtKb(LIMITS.otherJsGzBytes)} gz)`,
    );
  }
  rows.push({
    bucket: 'chunk-js',
    file: filePath.slice(DIST.length + 1).replace(/\\/g, '/'),
    raw,
    gz,
    status: ok ? 'PASS' : 'OVER',
  });
}

if (initialJsGzTotal > LIMITS.initialJsGzBytes) {
  failures.push(
    `Initial JS total is ${fmtKb(initialJsGzTotal)} gz (limit ${fmtKb(LIMITS.initialJsGzBytes)} gz)`,
  );
}
if (cssGzTotal > LIMITS.cssGzBytes) {
  failures.push(`CSS total is ${fmtKb(cssGzTotal)} gz (limit ${fmtKb(LIMITS.cssGzBytes)} gz)`);
}
if (fontsRawTotal > LIMITS.fontsRawBytes) {
  failures.push(
    `Font total is ${fmtKb(fontsRawTotal)} raw (limit ${fmtKb(LIMITS.fontsRawBytes)} raw)`,
  );
}

console.log('=== Bundle Budget Check (frontend/dist) ===');
console.log(
  'Bucket      | File                                               | Raw        | Gzip       | Status',
);
console.log(
  '------------|----------------------------------------------------|------------|------------|-------',
);
for (const row of rows) {
  console.log(
    `${row.bucket.padEnd(11)} | ${row.file.padEnd(50)} | ${fmtKb(row.raw).padStart(10)} | ${fmtKb(row.gz).padStart(10)} | ${row.status}`,
  );
}
console.log('');
console.log(
  `Initial JS (gz):  ${fmtKb(initialJsGzTotal)} / ${fmtKb(LIMITS.initialJsGzBytes)} -> ${initialJsGzTotal <= LIMITS.initialJsGzBytes ? 'PASS' : 'OVER'}`,
);
console.log(
  `CSS (gz):         ${fmtKb(cssGzTotal)} / ${fmtKb(LIMITS.cssGzBytes)} -> ${cssGzTotal <= LIMITS.cssGzBytes ? 'PASS' : 'OVER'}`,
);
console.log(
  `Fonts (raw):      ${fmtKb(fontsRawTotal)} / ${fmtKb(LIMITS.fontsRawBytes)} -> ${fontsRawTotal <= LIMITS.fontsRawBytes ? 'PASS' : 'OVER'}`,
);
console.log(
  `Lazy JS chunks:   max ${fmtKb(Math.max(0, ...otherJsPaths.map((p) => measureFile(p).gz)))} / ${fmtKb(LIMITS.otherJsGzBytes)} -> ${lazyChunkOver ? 'OVER' : 'PASS'}`,
);

if (failures.length > 0) {
  console.error('\nBundle budget exceeded:');
  for (const failure of failures) {
    console.error(` - ${failure}`);
  }
  process.exit(1);
}
