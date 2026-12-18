// Local only. Discard inherited app credentials before loading the built handler.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import request from 'supertest';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const safe = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(path|home|userprofile|systemroot|temp|tmp|comspec|pathext|localappdata)$/i.test(k),
  ),
);
for (const k of Object.keys(process.env)) if (!(k in safe)) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: 'test',
  VERCEL: '1',
  JWT_ACCESS_SECRET: randomBytes(36).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(36).toString('hex'),
});
const dir = resolve('../test-results/interview');
mkdirSync(dir, { recursive: true });
const output = resolve(dir, 'readiness.json');
const report = { created: new Date().toISOString(), scope: 'isolated local checks', passed: false };
try {
  const replay = spawnSync(process.execPath, ['check-migrations.mjs'], { stdio: 'inherit' });
  report.migration = {
    exit: replay.status,
    latest: readdirSync('prisma/migrations')
      .filter((n) => /^\d/.test(n))
      .sort()
      .at(-1),
  };
  assert.equal(replay.status, 0);
  const { default: app } = await import('../api/index.mjs');
  const health = await request(app).get('/health').expect(200);
  const ready = await request(app).get('/ready');
  await request(app).get('/api/v1/interview/analytics').expect(401);
  report.health = {
    http: health.status,
    ready: ready.status,
    checks: ready.body.data.checks.map(({ name, status, required }) => ({
      name,
      status,
      required,
    })),
  };
  assert.equal(ready.status, 503, 'No live database should be configured');
  report.queue = {
    redisConfigured: ready.body.data.redisConfigured,
    workers: report.health.checks.find((c) => c.name === 'workers')?.status,
  };
  assert.equal(report.queue.workers, 'unconfigured');
  const assets = '../frontend/dist/assets/';
  const files = readdirSync(assets).filter((f) => f.endsWith('.js'));
  assert(files.length);
  const pattern =
    /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|(?:postgres(?:ql)?|rediss?):\/\/[^\s"']+@|(?:sk_(?:live|test)_|AIzaSy|gsk_|sk-proj-)[\w-]{20,}/;
  const hits = files.filter((f) => pattern.test(readFileSync(assets + f, 'utf8')));
  report.bundle = {
    files: files.length,
    largest: Math.max(...files.map((f) => statSync(assets + f).size)),
    secretPatternHits: hits.length,
  };
  assert.equal(hits.length, 0);
  assert(report.bundle.largest <= 500000);
  report.passed = true;
} finally {
  writeFileSync(output, JSON.stringify(report, null, 2));
  console.log(report);
}
