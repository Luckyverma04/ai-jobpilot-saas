import request from 'supertest';
import { env, parseEnv } from '../src/config/env.js';
import * as redis from '../src/queues/redis.js';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

describe('Health and core API middleware', () => {
  const app = createApp();
  it('rejects invalid Redis database paths before starting workers',()=>{
    const base={JWT_ACCESS_SECRET:'a'.repeat(48),JWT_REFRESH_SECRET:'b'.repeat(48)};
    for(const path of ['abc','-1','1/2','1.1']) expect(()=>parseEnv({...base,REDIS_URL:'redis://localhost/'+path})).toThrow(/REDIS_URL/);
    expect(parseEnv({...base,REDIS_URL:'rediss://localhost/2'}).REDIS_URL).toBe('rediss://localhost/2');
  });
  it('does not probe Redis from Render readiness with workers off', async () => {
    const previous = { ...env };
    const probe = vi.spyOn(redis, 'health').mockResolvedValue({ redisConnected: false, workersEnabled: false });
    try {
      Object.assign(env, { REDIS_URL: 'rediss://example.invalid', ENABLE_BULLMQ_WORKERS: false, ENABLE_JOB_SYNC_WORKER: false });
      const response = await request(app).get('/ready');
      expect([200, 503]).toContain(response.status);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      Object.assign(env, previous);
      probe.mockRestore();
    }
  });

  it('GET /api/v1/health returns structured health status', async () => {
    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(response.body.success).toBe(true);
    expect(response.body.data).toMatchObject({
      service: 'AI JobPilot API',
      checks: {
        api: {
          status: 'up',
        },
      },
    });
    expect(response.body.data.checks.database.status).toBe('unconfigured');
  });

  it('GET /api/health alias returns identical structure', async () => {
    const response = await request(app).get('/api/health');

    expect([200, 503]).toContain(response.status);
    expect(response.body.success).toBe(true);
    expect(response.body.data.checks.api.status).toBe('up');
  });

  it('returns structured 404 for unknown routes', async () => {
    const response = await request(app).get('/api/v1/nonexistent');

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('ROUTE_NOT_FOUND');
  });

  it('normalizes whitespace, casing, and empty optional Vercel environment variables safely', () => {
    const parsed = parseEnv({
      JWT_ACCESS_SECRET: 'a-very-long-access-secret-at-least-32-chars',
      JWT_REFRESH_SECRET: 'b-very-long-refresh-secret-at-least-32-chars',
      ENABLE_INTERVIEW_PREP: ' TRUE \n',
      ENABLE_INTERVIEW_AI: '',
      ENABLE_INTERVIEW_RAG: 'yes',
      ENABLE_BULLMQ_WORKERS: 'false ',
      INTERVIEW_MAX_QUESTIONS: ' ',
      GEMINI_DAILY_BUDGET: '',
      SESSION_COOKIE_SECURE: ' AUTO ',
    });
    expect(parsed.ENABLE_INTERVIEW_PREP).toBe(true);
    expect(parsed.ENABLE_INTERVIEW_AI).toBe(false);
    expect(parsed.ENABLE_INTERVIEW_RAG).toBe(true);
    expect(parsed.ENABLE_BULLMQ_WORKERS).toBe(false);
    expect(parsed.INTERVIEW_MAX_QUESTIONS).toBe(5);
    expect(parsed.GEMINI_DAILY_BUDGET).toBe(20);
    expect(parsed.SESSION_COOKIE_SECURE).toBe('auto');
  });
});
