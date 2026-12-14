import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { assertOwnership } from '../src/utils/assertOwnership.js';

vi.mock('../src/config/prisma.js', () => ({
  getPrismaClient: () => ({ $queryRaw: async () => { throw new Error('private-host'); } }),
}));

const app = createApp();

it('rejects foreign, missing and invalid owners', () => {
  const userId = randomUUID();
  assertOwnership(userId, { userId });
  expect(() => assertOwnership(randomUUID(), { userId })).toThrow('Resource not found');
  expect(() => assertOwnership(userId, null)).toThrow('Resource not found');
  expect(() => assertOwnership('', { userId: '' })).toThrow('Resource not found');
});

it('reports database failure without exposing driver details', async () => {
  const res = await request(app).get('/api/health').set('X-Request-Id', 'bad id')
    .set('Origin', 'https://untrusted.example').expect(503);
  expect(res.body.data.checks.database.status).toBe('down');
  expect(res.text).not.toContain('private-host');
  expect(res.headers['x-request-id']).not.toBe('bad id');
  expect(res.headers['access-control-allow-origin']).toBeUndefined();
  expect(res.headers['x-content-type-options']).toBe('nosniff');
});

it('handles malformed JSON without echoing input', async () => {
  const res = await request(app).post('/api/health').type('json').send('{secret').expect(400);
  expect(res.text).not.toContain('secret');
});
