import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env, parseEnv } from '../src/config/env.js';
import { getCookieOptions } from '../src/modules/auth/session.js';
import { startAiNotificationScheduler } from '../src/modules/ai/geminiPool.js';
import { startScheduler } from '../src/modules/job-sources/sources.service.js';
import { startSyncWorker, startWorkers } from '../src/queues/workers.js';

// Workers that start in these tests must never open a Redis connection.
vi.mock('../src/queues/redis.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/queues/redis.js')>()),
  withConnection: vi.fn(async () => undefined),
}));

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

function parseSimpleRenderYaml(raw: string) {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const topKeys = lines
    .filter((l) => /^[a-zA-Z0-9_-]+:/.test(l))
    .map((l) => l.split(':')[0]!.trim());

  const envVars: Array<{ key: string; value?: string; sync?: boolean }> = [];
  let inEnvVars = false;
  let current: { key: string; value?: string; sync?: boolean } | null = null;

  for (const line of lines) {
    if (/^\s+envVars:\s*$/.test(line)) {
      inEnvVars = true;
      continue;
    }
    if (inEnvVars) {
      const keyMatch = /^\s+-\s+key:\s*([A-Z0-9_]+)\s*$/.exec(line);
      if (keyMatch) {
        if (current) envVars.push(current);
        current = { key: keyMatch[1]! };
        continue;
      }
      const valMatch = /^\s+value:\s*(.+?)\s*$/.exec(line);
      if (valMatch && current) {
        current.value = valMatch[1]!.replace(/^['"]|['"]$/g, '');
        continue;
      }
      const syncMatch = /^\s+sync:\s*(true|false)\s*$/.exec(line);
      if (syncMatch && current) {
        current.sync = syncMatch[1] === 'true';
        continue;
      }
    }
  }
  if (current) envVars.push(current);

  return { raw, topKeys, envVars };
}

function githubSlug(headingText: string): string {
  return headingText
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s/g, '-');
}

function extractHeadingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>();
  const seen = new Map<string, number>();
  let inCode = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^```/.test(line.trim())) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const base = githubSlug(m[1]!);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    slugs.add(n === 0 ? base : `${base}-${n}`);
  }
  return slugs;
}

const tempDirs: string[] = [];
const originalEnvSnapshot = {
  DISABLE_SCHEDULED_JOBS: env.DISABLE_SCHEDULED_JOBS,
  ENABLE_MAINTENANCE_CRON: env.ENABLE_MAINTENANCE_CRON,
  CRON_SECRET: env.CRON_SECRET,
  SERVE_FRONTEND: env.SERVE_FRONTEND,
  isAllowedCorsOrigin: env.isAllowedCorsOrigin,
  NODE_ENV: env.NODE_ENV,
  ENABLE_JOB_SYNC_SCHEDULER: env.ENABLE_JOB_SYNC_SCHEDULER,
  ENABLE_BULLMQ_WORKERS: env.ENABLE_BULLMQ_WORKERS,
};

async function startBackgroundJobs() {
  // No argument for the schedulers: their default must read DISABLE_SCHEDULED_JOBS.
  const stops = [startScheduler(), startAiNotificationScheduler()];
  const asyncStops = [startWorkers(true), startSyncWorker(true)];
  return async () => {
    for (const stop of stops) stop();
    for (const stop of asyncStops) await stop();
  };
}

function fakeFrontend() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'jobpilot-render-spa-'));
  tempDirs.push(tmp);
  const dist = path.join(tmp, 'frontend', 'dist');
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body>SPA OK</body></html>');
  writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log("ok");');
  vi.spyOn(process, 'cwd').mockReturnValue(tmp);
}

afterEach(() => {
  env.DISABLE_SCHEDULED_JOBS = originalEnvSnapshot.DISABLE_SCHEDULED_JOBS;
  env.ENABLE_MAINTENANCE_CRON = originalEnvSnapshot.ENABLE_MAINTENANCE_CRON;
  env.CRON_SECRET = originalEnvSnapshot.CRON_SECRET;
  env.SERVE_FRONTEND = originalEnvSnapshot.SERVE_FRONTEND;
  env.isAllowedCorsOrigin = originalEnvSnapshot.isAllowedCorsOrigin;
  env.NODE_ENV = originalEnvSnapshot.NODE_ENV;
  env.ENABLE_JOB_SYNC_SCHEDULER = originalEnvSnapshot.ENABLE_JOB_SYNC_SCHEDULER;
  env.ENABLE_BULLMQ_WORKERS = originalEnvSnapshot.ENABLE_BULLMQ_WORKERS;
  vi.restoreAllMocks();
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 32C render.yaml validation', () => {
  it('defines a free Docker web service with /health, autoDeploy: false, no DB/Redis, and no secret values', () => {
    const raw = readFileSync(path.join(REPO_ROOT, 'render.yaml'), 'utf8');
    const parsed = parseSimpleRenderYaml(raw);

    expect(parsed.topKeys).toEqual(['services']);
    expect(raw).not.toMatch(/^\s*databases:/m);
    expect(raw).toMatch(/^\s*-\s+type:\s+web\s*$/m);
    expect(raw).toMatch(/^\s+runtime:\s+docker\s*$/m);
    expect(raw).toMatch(/^\s+dockerfilePath:\s+\.\/Dockerfile\s*$/m);
    expect(raw).toMatch(/^\s+plan:\s+free\s*$/m);
    expect(raw).toMatch(/^\s+autoDeploy:\s+false\s*$/m);
    expect(raw).toMatch(/^\s+healthCheckPath:\s+\/health\s*$/m);

    const byKey = new Map(parsed.envVars.map((e) => [e.key, e]));
    expect(byKey.get('DISABLE_SCHEDULED_JOBS')).toMatchObject({ value: 'true' });
    expect(byKey.get('SERVE_FRONTEND')).toMatchObject({ value: 'true' });
    expect(byKey.get('ENABLE_AUTO_APPLY')).toMatchObject({ value: 'false' });
    expect(byKey.get('ENABLE_BULLMQ_WORKERS')).toMatchObject({ value: 'false' });
    expect(byKey.get('ENABLE_PAID_AI_PROVIDERS')).toMatchObject({ value: 'false' });
    expect(byKey.get('ENABLE_LIVE_PAYMENTS')).toMatchObject({ value: 'false' });

    const sensitiveKeys = [
      'DATABASE_URL',
      'DIRECT_URL',
      'REDIS_URL',
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'AI_CONFIG_ENCRYPTION_KEY',
      'APP_BASE_URL',
      'CORS_ORIGIN',
      'EXTRA_ALLOWED_ORIGINS',
      'ADMIN_EMAILS',
      'BREVO_API_KEY',
      'BREVO_FROM',
      'SMTP_HOST',
      'SMTP_USER',
      'SMTP_PASS',
      'SMTP_FROM',
      'SMTP_BACKUP_HOST',
      'SMTP_BACKUP_USER',
      'SMTP_BACKUP_PASS',
      'SMTP_BACKUP_FROM',
      'S3_ENDPOINT',
      'S3_BUCKET',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
      'GEMINI_API_KEY',
      'GROQ_API_KEY',
      'OPENROUTER_API_KEY',
      'MISTRAL_API_KEY',
      'ADZUNA_APP_ID',
      'ADZUNA_APP_KEY',
      'JOOBLE_IN_API_KEY',
      'OPENWEBNINJA_API_KEY',
      'SENTRY_DSN',
      'GMAIL_OAUTH_CLIENT_SECRET',
      'GITHUB_APP_CLIENT_SECRET',
      'GITHUB_APP_PRIVATE_KEY',
      'GITHUB_TOKEN',
      'DEEPSEEK_API_KEY',
      'TOGETHER_API_KEY',
      'OPENAI_API_KEY',
    ];
    for (const key of sensitiveKeys) {
      expect(byKey.get(key)).toEqual({ key, sync: false });
    }

    // Only these non-secret flags may carry a value in the public file.
    const literalAllowed = new Set([
      'NODE_ENV',
      'PORT',
      'SERVE_FRONTEND',
      'DISABLE_SCHEDULED_JOBS',
      'ENABLE_AUTO_APPLY',
      'ENABLE_BULLMQ_WORKERS',
      'ENABLE_JOB_SYNC_WORKER',
      'ENABLE_JOB_SYNC_SCHEDULER',
      'ENABLE_MAINTENANCE_CRON',
      'ENABLE_PAID_AI_PROVIDERS',
      'ENABLE_LIVE_PAYMENTS',
      'ENABLE_BILLING_SANDBOX',
      'TRUST_PROXY_HOPS',
      'SESSION_COOKIE_SECURE',
      'SESSION_COOKIE_SAME_SITE',
      'AI_PROVIDER',
      'EMAIL_DAILY_LIMIT',
    ]);
    for (const entry of parsed.envVars) {
      if (entry.value === undefined) expect(entry.sync, entry.key).toBe(false);
      else expect(literalAllowed.has(entry.key), entry.key).toBe(true);
    }
    // Every "value:" line was attributed to a key by the parser above.
    expect(raw.match(/^\s+value:/gm)).toHaveLength(
      parsed.envVars.filter((e) => e.value !== undefined).length,
    );
    expect(byKey.has('CRON_SECRET')).toBe(false);
  });
});

describe('Phase 32C multi-origin CORS, cookie safety, standby frontend, and job guards', () => {
  const baseProdEnv = {
    NODE_ENV: 'production',
    CORS_ORIGIN: 'https://ai-jobpilot-saas.vercel.app',
    APP_BASE_URL: 'https://ai-jobpilot-standby.onrender.com',
    DATABASE_URL: 'postgresql://user:pass@ep-demo.us-east-2.aws.neon.tech/neondb?sslmode=require',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    S3_BUCKET: 'private-bucket',
    S3_ACCESS_KEY_ID: 'key-id',
    S3_SECRET_ACCESS_KEY: 'secret-key',
    BREVO_API_KEY: 'xkeysib-test-only',
    BREVO_FROM: 'noreply@example.org',
  };

  it('supports EXTRA_ALLOWED_ORIGINS, rejects insecure production origins, and routes CORS/cookies accurately', async () => {
    const parsed = parseEnv({
      ...baseProdEnv,
      EXTRA_ALLOWED_ORIGINS: 'https://ai-jobpilot-saas.vercel.app, https://alt-standby.example.org/',
    });

    expect(parsed.isAllowedCorsOrigin('https://ai-jobpilot-standby.onrender.com')).toBe(true);
    expect(parsed.isAllowedCorsOrigin('https://ai-jobpilot-saas.vercel.app')).toBe(true);
    expect(parsed.isAllowedCorsOrigin('https://alt-standby.example.org')).toBe(true);
    expect(parsed.isAllowedCorsOrigin('https://evil.invalid')).toBe(false);

    expect(() =>
      parseEnv({
        ...baseProdEnv,
        EXTRA_ALLOWED_ORIGINS: 'http://insecure.example.org',
      }),
    ).toThrow();

    // Same-origin HTTPS on Render standby -> Lax + Secure
    const sameOriginOpts = getCookieOptions(
      {
        secure: true,
        protocol: 'https',
        get: (h) =>
          h.toLowerCase() === 'origin'
            ? 'https://ai-jobpilot-standby.onrender.com'
            : h.toLowerCase() === 'host'
              ? 'ai-jobpilot-standby.onrender.com'
              : undefined,
      },
      parsed,
    );
    expect(sameOriginOpts).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax' });

    // Cross-origin call from Vercel -> Render standby -> None + Secure
    const crossOriginOpts = getCookieOptions(
      {
        secure: true,
        protocol: 'https',
        get: (h) =>
          h.toLowerCase() === 'origin'
            ? 'https://ai-jobpilot-saas.vercel.app'
            : h.toLowerCase() === 'host'
              ? 'ai-jobpilot-standby.onrender.com'
              : undefined,
      },
      parsed,
    );
    expect(crossOriginOpts).toMatchObject({ httpOnly: true, secure: true, sameSite: 'none' });

    // Express middleware enforces parsed EXTRA_ALLOWED_ORIGINS cleanly
    env.isAllowedCorsOrigin = parsed.isAllowedCorsOrigin;
    const api = request(createApp());
    await api
      .post('/api/v1/auth/login')
      .set('Origin', 'https://alt-standby.example.org')
      .send({})
      .expect(400);
    await api
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.invalid')
      .send({})
      .expect(403);
  });

  it('prevents background schedulers, workers, and cron endpoints from running when DISABLE_SCHEDULED_JOBS=true', async () => {
    env.DISABLE_SCHEDULED_JOBS = true;
    env.ENABLE_MAINTENANCE_CRON = true;
    env.ENABLE_JOB_SYNC_SCHEDULER = true;
    env.ENABLE_BULLMQ_WORKERS = false;
    env.CRON_SECRET = 'c'.repeat(40);

    // The schedulers always stay off under NODE_ENV=test, so only the flag may stop them here.
    env.NODE_ENV = 'production';
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const stop = await startBackgroundJobs();
    expect(intervalSpy).not.toHaveBeenCalled();
    await stop();
    env.NODE_ENV = originalEnvSnapshot.NODE_ENV;

    const api = request(createApp());
    const headers = { Authorization: 'Bearer ' + env.CRON_SECRET };
    const maintRes = await api.post('/api/v1/internal/maintenance/run').set(headers).expect(200);
    expect(maintRes.body.data).toEqual({ status: 'DISABLED' });

    const ingRes = await api.post('/api/v1/internal/ingestion/run').set(headers).expect(200);
    expect(ingRes.body.data).toEqual({ status: 'DISABLED' });
  });

  it('starts all four background loops when DISABLE_SCHEDULED_JOBS=false', async () => {
    env.DISABLE_SCHEDULED_JOBS = false;
    env.ENABLE_JOB_SYNC_SCHEDULER = true;
    env.ENABLE_BULLMQ_WORKERS = false;
    env.NODE_ENV = 'production';
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const stop = await startBackgroundJobs();
    expect(intervalSpy).toHaveBeenCalledTimes(4);
    await stop();
  });

  it('serves built frontend SPA only when SERVE_FRONTEND=true without breaking /api/* JSON 404 or /health', async () => {
    fakeFrontend();
    env.SERVE_FRONTEND = true;

    const app = createApp();
    const api = request(app);

    const html = await api.get('/matches').expect(200);
    expect(html.text).toContain('SPA OK');
    expect(html.headers['cache-control']).toContain('no-store');
    expect(html.headers['content-security-policy']).toContain("default-src 'self'");
    expect(html.headers['content-security-policy']).toContain("img-src 'self' data: blob: https:");

    const direct = await api.get('/index.html').expect(200);
    expect(direct.headers['content-security-policy']).toBe(html.headers['content-security-policy']);
    expect(direct.headers['cache-control']).toContain('no-store');

    const asset = await api.get('/assets/app.js').expect(200);
    expect(asset.headers['cache-control']).toContain('immutable');

    const missing = await api.get('/assets/old-build.js').expect(404);
    expect(missing.body.success).toBe(false);
    expect(missing.text).not.toContain('SPA OK');

    const health = await api.get('/health').expect(200);
    expect(['ok', 'degraded']).toContain(health.body.data.status);
    expect(health.body.data.checks.api.status).toBe('up');

    const apiMiss = await api.get('/api/v1/does-not-exist').expect(404);
    expect(apiMiss.body.success).toBe(false);
  });

  it('serves no pages when SERVE_FRONTEND=false, even if a built frontend exists', async () => {
    fakeFrontend();
    env.SERVE_FRONTEND = false;

    const res = await request(createApp()).get('/matches').expect(404);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.success).toBe(false);
  });
});

describe('Phase 32C docs/runbook.md links and structure', () => {
  it('resolves every relative link and heading in docs/runbook.md and includes all services + monthly drill', () => {
    const docsDir = path.join(REPO_ROOT, 'docs');
    const runbookPath = path.join(docsDir, 'runbook.md');
    const content = readFileSync(runbookPath, 'utf8');
    const runbookSlugs = extractHeadingSlugs(content);

    const mdLinkRe = /\[[^\]]+\]\(([^)]+)\)/g;
    const checkedLinks: string[] = [];
    for (const match of content.matchAll(mdLinkRe)) {
      const target = match[1]!.trim();
      if (/^https?:\/\//i.test(target)) continue;

      const [filePart, anchor] = target.split('#');
      const targetFile = filePart ? path.resolve(docsDir, filePart) : runbookPath;
      expect(existsSync(targetFile), `Missing target file for link: ${target}`).toBe(true);

      if (anchor) {
        const slugs = filePart
          ? extractHeadingSlugs(readFileSync(targetFile, 'utf8'))
          : runbookSlugs;
        expect(slugs.has(anchor), `Missing heading "#${anchor}" in ${filePart || 'runbook.md'}`).toBe(
          true,
        );
      }
      checkedLinks.push(target);
    }

    expect(checkedLinks.length).toBeGreaterThanOrEqual(10);

    for (const requiredHeading of [
      '## Quick Symptom Index',
      '## Vercel (Web & API)',
      '## Neon (Main Database)',
      '## Upstash (Redis Cache & Rate Limits)',
      '## Brevo (Primary Email)',
      '## AI Providers (Gemini, Groq, OpenRouter, Mistral)',
      '## GitHub Actions (Backups, Maintenance, Uptime, Migrations)',
      '## Test It Once a Month',
    ]) {
      expect(content).toContain(requiredHeading);
    }

    for (const part of [
      '**How you notice:**',
      '**How to check:**',
      '**Quick fix:**',
      '**Switch to the backup:**',
      '**Switch back:**',
    ]) {
      const count = content.split(part).length - 1;
      expect(count).toBe(6);
    }
  });
});
