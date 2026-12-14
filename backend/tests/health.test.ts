import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('Health and core API middleware', () => {
  const app = createApp();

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
});
