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
};

afterEach(() => {
  env.DISABLE_SCHEDULED_JOBS = originalEnvSnapshot.DISABLE_SCHEDULED_JOBS;
  env.ENABLE_MAINTENANCE_CRON = originalEnvSnapshot.ENABLE_MAINTENANCE_CRON;
  env.CRON_SECRET = originalEnvSnapshot.CRON_SECRET;
  env.SERVE_FRONTEND = originalEnvSnapshot.SERVE_FRONTEND;
  env.isAllowedCorsOrigin = originalEnvSnapshot.isAllowedCorsOrigin;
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
    ];
    for (const key of sensitiveKeys) {
      expect(byKey.get(key)).toEqual({ key, sync: false });
    }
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
    env.CRON_SECRET = 'c'.repeat(40);

    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const stopSched = startScheduler(true);
    const stopAi = startAiNotificationScheduler(true);
    const stopW = await startWorkers(true);
    const stopSync = await startSyncWorker(true);
    expect(intervalSpy).not.toHaveBeenCalled();
    stopSched();
    stopAi();
    await stopW();
    await stopSync();

    const api = request(createApp());
    const headers = { Authorization: 'Bearer ' + env.CRON_SECRET };
    const maintRes = await api.post('/api/v1/internal/maintenance/run').set(headers).expect(200);
    expect(maintRes.body.data).toEqual({ status: 'DISABLED' });

    const ingRes = await api.post('/api/v1/internal/ingestion/run').set(headers).expect(200);
    expect(ingRes.body.data).toEqual({ status: 'DISABLED' });
  });

  it('serves built frontend SPA only when SERVE_FRONTEND=true without breaking /api/* JSON 404 or /health', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'jobpilot-render-spa-'));
    tempDirs.push(tmp);
    const fakeDist = path.join(tmp, 'frontend', 'dist');
    mkdirSync(path.join(fakeDist, 'assets'), { recursive: true });
    writeFileSync(path.join(fakeDist, 'index.html'), '<!doctype html><html><body>SPA OK</body></html>');
    writeFileSync(path.join(fakeDist, 'assets', 'app.js'), 'console.log("ok");');

    vi.spyOn(process, 'cwd').mockReturnValue(tmp);
    env.SERVE_FRONTEND = true;

    const app = createApp();
    const api = request(app);

    const html = await api.get('/matches').expect(200);
    expect(html.text).toContain('SPA OK');
    expect(html.headers['cache-control']).toContain('no-store');
    expect(html.headers['content-security-policy']).toContain("default-src 'self'");

    const asset = await api.get('/assets/app.js').expect(200);
    expect(asset.headers['cache-control']).toContain('immutable');

    const health = await api.get('/health').expect(200);
    expect(['ok', 'degraded']).toContain(health.body.data.status);
    expect(health.body.data.checks.api.status).toBe('up');

    const apiMiss = await api.get('/api/v1/does-not-exist').expect(404);
    expect(apiMiss.body.success).toBe(false);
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
