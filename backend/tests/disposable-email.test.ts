/** Signup refuses throwaway addresses before anything is created. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.js';
import { startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));

const api = request(createApp());
beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  await stop?.();
});

it('rejects a disposable address whatever its capitals', async () => {
  for (const email of ['someone@mailinator.com', 'Someone@YopMail.com']) {
    const res = await api
      .post('/api/v1/auth/signup')
      .send({
        email,
        fullName: 'Person',
        password: 'test-only-password',
        acceptedTerms: true,
        termsVersion: '2026-12-v1',
      })
      .expect(400);
    expect(res.body.error).toMatchObject({
      code: 'EMAIL_NOT_ALLOWED',
      message: 'Please use a permanent email address.',
    });
  }
  expect(await db.user.count()).toBe(0);
});
