import express from 'express';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { chromium } from 'playwright';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingOverviewSchema, OnboardingSchema, UsageMeterSchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { deliver } from '../src/modules/auth/mail.js';
import {
  debit,
  expireDueTrialCredits,
  grantBonusCredits,
  grantTrialCreditsIfEligible,
  clawbackBonusCredits,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from '../src/modules/billing/ledger.js';
import {
  readActiveTrialSummarySafe,
  resetTrialSchemaCache,
} from '../src/modules/billing/trialCredits.js';
import { remove } from '../src/modules/profiles/profile.service.js';
import { getUsageMeter } from '../src/modules/billing/entitlements.js';
import { runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';
import {
  completeOnboarding,
  onboarding,
  saveOnboardingStep,
  skipOnboarding,
} from '../src/modules/onboarding/onboarding.service.js';
import { serial } from '../src/modules/applications/applications.service.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({
  deliver: vi.fn(async () => {}),
  sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
}));

async function bootPglite(skipPhase33aMigration = false) {
  const instance = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort()) {
    if (skipPhase33aMigration && name.includes('_phase33a_')) continue;
    await instance.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  const port = randomInt(30000, 49000);
  const sock = new PGLiteSocketServer({ db: instance, host: '127.0.0.1', port });
  await sock.start();
  const prisma = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
  return {
    instance,
    sock,
    prisma,
    stop: async () => {
      await prisma.$disconnect();
      await sock.stop();
      await instance.close();
    },
  };
}

const api = request(createApp());
const password = 'test-only-password';

async function signupAndVerify(email: string, via: 'code' | 'link' = 'code') {
  const res = await api
    .post('/api/v1/auth/signup')
    .send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  const [, , token, code] = vi.mocked(deliver).mock.calls.at(-1)!;
  const auth = 'Bearer ' + res.body.data.accessToken;
  if (via === 'code') {
    await api.post('/api/v1/auth/verify-code').set('Authorization', auth).send({ code }).expect(200);
  } else {
    await api.post('/api/v1/auth/verify-email').send({ token }).expect(200);
  }
  return {
    userId: res.body.data.user.id as string,
    email,
    auth,
    token: token as string,
    code: code as string,
  };
}

async function createBearerForUser(userId: string) {
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return (
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: userId,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    })
  );
}

describe('Phase 33A onboarding wizard and trial credits', () => {
  let stopMain: () => Promise<void>;

  beforeAll(async () => {
    const booted = await bootPglite(false);
    pg = booted.instance;
    server = booted.sock;
    db = booted.prisma;
    stopMain = booted.stop;
  }, 60000);

  afterAll(async () => {
    await stopMain?.();
  }, 20000);

  beforeEach(() => {
    vi.mocked(deliver).mockClear();
  });

  it('persists wizard progress per user, validates inputs, supports complete/skip, and leaves existing users out', async () => {
    await api.get('/api/v1/onboarding').expect(401);
    await api.post('/api/v1/onboarding/step').send({ step: 2 }).expect(401);

    const a = await signupAndVerify('wiz-a@example.org');
    const b = await signupAndVerify('wiz-b@example.org');

    const startA = OnboardingSchema.parse(
      (await api.get('/api/v1/onboarding').set('Authorization', a.auth).expect(200)).body.data,
    );
    expect(startA.wizard).toMatchObject({
      step: 1,
      completedAt: null,
      skippedAt: null,
      needsOnboarding: true,
    });

    for (const invalid of [{ step: 0 }, { step: 4 }, { step: 2, userId: b.userId }, {}]) {
      await api.post('/api/v1/onboarding/step').set('Authorization', a.auth).send(invalid).expect(400);
    }
    await api
      .post('/api/v1/onboarding/complete')
      .set('Authorization', a.auth)
      .send({ userId: b.userId })
      .expect(400);
    await api
      .post('/api/v1/onboarding/skip')
      .set('Authorization', a.auth)
      .send({ userId: b.userId })
      .expect(400);

    const step2A = OnboardingSchema.parse(
      (
        await api
          .post('/api/v1/onboarding/step')
          .set('Authorization', a.auth)
          .send({ step: 2 })
          .expect(200)
      ).body.data,
    );
    expect(step2A.wizard).toMatchObject({ step: 2, needsOnboarding: true });

    // User B state remains isolated at step 1.
    const stateB = OnboardingSchema.parse(
      (await api.get('/api/v1/onboarding').set('Authorization', b.auth).expect(200)).body.data,
    );
    expect(stateB.wizard).toMatchObject({ step: 1, needsOnboarding: true });

    const doneA = OnboardingSchema.parse(
      (await api.post('/api/v1/onboarding/complete').set('Authorization', a.auth).send({}).expect(200))
        .body.data,
    );
    expect(doneA.wizard?.step).toBe(3);
    expect(doneA.wizard?.completedAt).not.toBeNull();
    expect(doneA.wizard?.needsOnboarding).toBe(false);

    const skippedB = OnboardingSchema.parse(
      (await api.post('/api/v1/onboarding/skip').set('Authorization', b.auth).send({}).expect(200))
        .body.data,
    );
    expect(skippedB.wizard?.skippedAt).not.toBeNull();
    expect(skippedB.wizard?.needsOnboarding).toBe(false);

    // Existing user who already has a CV and job preferences without a UserOnboarding row is not forced into wizard.
    const existing = await db.user.create({
      data: { email: 'existing-wiz@example.org', passwordHash: '!', emailVerified: true },
    });
    await db.resume.create({ data: { userId: existing.id, title: 'Existing CV' } });
    await db.jobPreference.create({ data: { userId: existing.id, jobTitles: ['Staff Engineer'] } });
    const existingAuth = await createBearerForUser(existing.id);
    const existingState = OnboardingSchema.parse(
      (await api.get('/api/v1/onboarding').set('Authorization', existingAuth).expect(200)).body.data,
    );
    expect(existingState.wizard?.needsOnboarding).toBe(false);
  });

  it('grants 15 trial credits exactly once on email verification and never to pre-existing accounts', async () => {
    const codeUser = await signupAndVerify('trial-code@example.org', 'code');
    const linkUser = await signupAndVerify('trial-link@example.org', 'link');

    // Re-verifying or racing concurrent calls never double-grants.
    await api.post('/api/v1/auth/verify-email').send({ token: codeUser.token }).expect(400);
    await api.post('/api/v1/auth/verify-email').send({ token: linkUser.token }).expect(400);
    await Promise.all([
      grantTrialCreditsIfEligible(codeUser.userId),
      grantTrialCreditsIfEligible(codeUser.userId),
    ]);

    const meter = UsageMeterSchema.parse(
      (await api.get('/api/v1/billing/usage-meter').set('Authorization', codeUser.auth).expect(200))
        .body.data,
    );
    expect(meter.aiCreditsRemaining).toBe(18);
    expect(meter.bonusRemaining).toBe(15);
    expect(meter.trialCredits).toMatchObject({ granted: 15, remaining: 15, daysLeft: 7 });

    const overview = BillingOverviewSchema.parse(
      (await api.get('/api/v1/billing/overview').set('Authorization', linkUser.auth).expect(200))
        .body.data,
    );
    expect(overview.usage.aiCreditsRemaining).toBe(18);
    expect(overview.usage.trialCredits).toMatchObject({ granted: 15, remaining: 15, daysLeft: 7 });
    expect(overview.recentCreditEvents.some((e) => e.kind === 'TRIAL_GRANT' && e.delta === 15)).toBe(
      true,
    );

    // Simulated pre-existing account marked ineligible (granted = 0) gets no trial credits on verification.
    const preSignup = await api
      .post('/api/v1/auth/signup')
      .send({
        email: 'pre-existing@example.org',
        fullName: 'Existing User',
        password,
        acceptedTerms: true,
        termsVersion: '2026-12-v1',
      })
      .expect(201);
    const [, , , preCode] = vi.mocked(deliver).mock.calls.at(-1)!;
    const preId = preSignup.body.data.user.id as string;
    const now = new Date();
    await db.trialCreditGrant.create({
      data: { userId: preId, granted: 0, remaining: 0, expiresAt: now, expiredAt: now },
    });
    await api
      .post('/api/v1/auth/verify-code')
      .set('Authorization', 'Bearer ' + preSignup.body.data.accessToken)
      .send({ code: preCode })
      .expect(200);
    const preMeter = UsageMeterSchema.parse(
      (
        await api
          .get('/api/v1/billing/usage-meter')
          .set('Authorization', 'Bearer ' + preSignup.body.data.accessToken)
          .expect(200)
      ).body.data,
    );
    expect(preMeter.aiCreditsRemaining).toBe(3);
    expect(preMeter.bonusRemaining).toBe(0);
    expect(preMeter.trialCredits).toBeNull();
  });

  it('expires only unused trial credits after 7 days while preserving purchased bonus and preventing negative balances', async () => {
    // 1. Unspent trial expires completely, leaving monthly allowance (3).
    const unspent = await signupAndVerify('trial-unspent@example.org');
    await db.trialCreditGrant.update({
      where: { userId: unspent.userId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await expireDueTrialCredits(50);
    const afterUnspent = await getUsageMeter(unspent.userId);
    expect(afterUnspent.aiCreditsRemaining).toBe(3);
    expect(afterUnspent.bonusRemaining).toBe(0);
    expect(afterUnspent.trialCredits).toBeNull();

    // 2. Partly spent trial + purchased bonus credits: removes only unused trial portion.
    const partial = await signupAndVerify('trial-partial@example.org');
    await serial(partial.userId, async (tx) => {
      await grantBonusCredits(
        tx,
        partial.userId,
        10,
        'PURCHASE',
        'Purchased 10 bonus credits',
        'purchase:' + partial.userId,
      );
      // 3 monthly + 15 trial + 10 purchased = 28 total. Spend 8 -> 3 monthly + 5 trial -> 20 left.
      const ok = await debit(tx, partial.userId, 8, 'Spend 8 credits');
      expect(ok).toBe(true);
    });
    await db.trialCreditGrant.update({
      where: { userId: partial.userId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const cycleResult = await runMaintenanceCycle({ trigger: 'test', deadlineMs: 30_000 });
    expect(cycleResult.acquired).toBe(true);

    const afterPartial = await getUsageMeter(partial.userId);
    expect(afterPartial.bonusRemaining).toBe(10);
    expect(afterPartial.aiCreditsRemaining).toBe(10);
    expect(afterPartial.trialCredits).toBeNull();

    // 3. Fully spent trial + reservation refund test + clamped zero balance on expiry.
    const spent = await signupAndVerify('trial-spent@example.org');
    const res = await reserveCredits(spent.userId, 5, {
      idempotencyKey: 'res-1',
      operation: 'TEST',
      description: 'Test reservation',
    });
    expect(res.reserved).toBe(true);
    await releaseCredits(spent.userId, 'res-1');
    await serial(spent.userId, async (tx) => {
      expect(await debit(tx, spent.userId, 18, 'Spend all 18 credits')).toBe(true);
    });
    await db.trialCreditGrant.update({
      where: { userId: spent.userId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await expireDueTrialCredits(50);
    const afterSpent = await getUsageMeter(spent.userId);
    expect(afterSpent.aiCreditsRemaining).toBe(0);
    expect(afterSpent.bonusRemaining).toBe(0);
  });

  describe('trial holds and hardening', () => {
    // Created directly: the signup route is rate limited.
    const account = async (email: string) => {
      const user = await db.user.create({
        data: { email, passwordHash: '!', emailVerified: true },
      });
      expect(await grantTrialCreditsIfEligible(user.id)).toBe(true);
      return { userId: user.id, auth: await createBearerForUser(user.id) };
    };
    const reserve = (userId: string, amount: number, key: string) =>
      reserveCredits(userId, amount, { idempotencyKey: key, operation: 'TEST', description: 'Test' });
    const buy = (userId: string, amount: number, ref: string) =>
      serial(userId, (tx) =>
        grantBonusCredits(tx, userId, amount, 'PURCHASE', 'Purchased', ref + ':' + userId),
      );
    const spend = (userId: string, amount: number) =>
      serial(userId, async (tx) => expect(await debit(tx, userId, amount, 'Spend')).toBe(true));
    const overdue = (userId: string) =>
      db.trialCreditGrant.update({
        where: { userId },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
    const holds = (userId: string) => db.trialCreditHold.findMany({ where: { userId } });
    const balance = async (userId: string) => {
      const c = await db.usageCredit.findUniqueOrThrow({ where: { userId } });
      return [c.aiCreditsRemaining, c.bonusRemaining];
    };
    const trialLeft = async (userId: string) =>
      (await db.trialCreditGrant.findUniqueOrThrow({ where: { userId } })).remaining;

    it('never lets a released non-trial reservation refill the trial', async () => {
      const { userId } = await account('hold-repro@example.org');
      await buy(userId, 10, 'repro');
      await spend(userId, 18);
      await reserve(userId, 4, 'r');
      expect(await holds(userId)).toEqual([]);
      await releaseCredits(userId, 'r');
      expect(await trialLeft(userId)).toBe(0);
      await overdue(userId);
      await expireDueTrialCredits(50);
      expect(await balance(userId)).toEqual([10, 10]);
    });

    it('returns exactly the held trial credits, and drops the hold when settled', async () => {
      const { userId } = await account('hold-exact@example.org');
      await reserve(userId, 8, 'a');
      expect(await holds(userId)).toMatchObject([{ idempotencyKey: 'a', amount: 5 }]);
      await releaseCredits(userId, 'a');
      expect(await trialLeft(userId)).toBe(15);
      expect(await holds(userId)).toEqual([]);
      await reserve(userId, 8, 'b');
      await settleCredits(userId, 'b');
      expect(await holds(userId)).toEqual([]);
      expect(await trialLeft(userId)).toBe(10);
    });

    it('does not turn expired trial credits into permanent bonus on release', async () => {
      for (const claimed of [true, false]) {
        const { userId } = await account(`hold-late-${claimed}@example.org`);
        await reserve(userId, 8, 'late');
        await overdue(userId);
        if (claimed) await expireDueTrialCredits(50);
        await releaseCredits(userId, 'late');
        await expireDueTrialCredits(50);
        // Only the 3 monthly credits come back.
        expect(await balance(userId)).toEqual([3, 0]);
      }
    });

    it('expires once under concurrent runs', async () => {
      const { userId } = await account('hold-race@example.org');
      await buy(userId, 10, 'race');
      await overdue(userId);
      await Promise.all([expireDueTrialCredits(50), getUsageMeter(userId), expireDueTrialCredits(50)]);
      expect(await balance(userId)).toEqual([13, 10]);
      expect(await db.billingEvent.count({ where: { userId, kind: 'TRIAL_EXPIRED' } })).toBe(1);
    });

    it('never shows or expires more than the bonus left after a clawback', async () => {
      const { userId } = await account('hold-claw@example.org');
      await serial(userId, (tx) =>
        clawbackBonusCredits(tx, userId, 9, 'CLAWBACK', 'Clawback', 'claw:' + userId),
      );
      expect((await getUsageMeter(userId)).trialCredits?.remaining).toBe(6);
      expect(await trialLeft(userId)).toBe(6);
      // A balance lowered some other way is still capped on screen.
      await db.usageCredit.update({
        where: { userId },
        data: { bonusRemaining: 2, aiCreditsRemaining: 5 },
      });
      expect((await getUsageMeter(userId)).trialCredits?.remaining).toBe(2);
      await serial(userId, (tx) =>
        clawbackBonusCredits(tx, userId, 2, 'CLAWBACK', 'Clawback', 'claw2:' + userId),
      );
      await buy(userId, 10, 'after-claw');
      await overdue(userId);
      await expireDueTrialCredits(50);
      expect(await balance(userId)).toEqual([13, 10]);
    });

    it('leaves no grant row behind when the credits were already recorded', async () => {
      const user = await db.user.create({
        data: { email: 'hold-seen@example.org', passwordHash: '!', emailVerified: true },
      });
      await db.billingEvent.create({
        data: {
          userId: user.id,
          kind: 'TRIAL_GRANT',
          description: 'Earlier',
          delta: 15,
          balance: 18,
          externalEventId: 'trial-grant:' + user.id,
        },
      });
      expect(await grantTrialCreditsIfEligible(user.id)).toBe(false);
      expect(await db.trialCreditGrant.count({ where: { userId: user.id } })).toBe(0);
    });

    it('does not let deleted accounts block the expiry batch', async () => {
      const gone = await account('hold-gone@example.org');
      const next = await account('hold-next@example.org');
      await db.trialCreditGrant.update({
        where: { userId: gone.userId },
        data: { expiresAt: new Date(0) },
      });
      await db.user.update({ where: { id: gone.userId }, data: { deletedAt: new Date() } });
      await db.trialCreditGrant.update({
        where: { userId: next.userId },
        data: { expiresAt: new Date(1000) },
      });
      await expireDueTrialCredits(1);
      expect(await balance(next.userId)).toEqual([3, 0]);
    });

    it('sends a new account to the wizard but never one that predates it', async () => {
      const fresh = await account('wiz-new@example.org');
      expect((await onboarding(fresh.userId)).wizard?.needsOnboarding).toBe(true);
      const old = await db.user.create({
        data: { email: 'wiz-old@example.org', passwordHash: '!', emailVerified: true },
      });
      // What the migration backfills for accounts that already existed.
      await db.trialCreditGrant.create({
        data: { userId: old.id, granted: 0, expiresAt: new Date(), expiredAt: new Date() },
      });
      expect((await onboarding(old.id)).wizard?.needsOnboarding).toBe(false);
      expect((await saveOnboardingStep(old.id, 2)).wizard).toMatchObject({
        step: 2,
        needsOnboarding: false,
      });
    });

    it('limits onboarding reads per account, not per address', async () => {
      const a = await account('rate-a@example.org');
      const b = await account('rate-b@example.org');
      let status = 200;
      for (let i = 0; i < 61 && status === 200; i++) {
        status = (await api.get('/api/v1/onboarding').set('Authorization', a.auth)).status;
      }
      expect(status).toBe(429);
      await api.get('/api/v1/onboarding').set('Authorization', b.auth).expect(200);
    });

    it('erases holds with the account', async () => {
      const { userId } = await account('hold-erase@example.org');
      await reserve(userId, 8, 'erase');
      await remove(userId);
      expect(await holds(userId)).toEqual([]);
    });

    it('keeps reserving and releasing while only the hold table is missing', async () => {
      const { userId } = await account('hold-lag@example.org');
      await pg.exec('ALTER TABLE "TrialCreditHold" RENAME TO "TrialCreditHoldPending"');
      try {
        expect((await reserve(userId, 8, 'x')).reserved).toBe(true);
        expect(await releaseCredits(userId, 'x')).toBe(true);
        expect((await reserve(userId, 8, 'y')).reserved).toBe(true);
        expect(await settleCredits(userId, 'y')).toBe(true);
        expect(await balance(userId)).toEqual([10, 10]);
      } finally {
        await pg.exec('ALTER TABLE "TrialCreditHoldPending" RENAME TO "TrialCreditHold"');
      }
    });

    it('remembers a missing grant table only for a few minutes', async () => {
      const { userId } = await account('hold-cache@example.org');
      const read = () => readActiveTrialSummarySafe(db, userId, 15);
      const clock = vi.spyOn(Date, 'now');
      const start = new Date().getTime();
      try {
        await pg.exec('ALTER TABLE "TrialCreditGrant" RENAME TO "TrialCreditGrantPending"');
        try {
          clock.mockReturnValue(start);
          expect(await read()).toBeNull();
        } finally {
          await pg.exec('ALTER TABLE "TrialCreditGrantPending" RENAME TO "TrialCreditGrant"');
        }
        expect(await read()).toBeNull();
        clock.mockReturnValue(start + 6 * 60_000);
        expect((await read())?.remaining).toBe(15);
      } finally {
        clock.mockRestore();
        resetTrialSchemaCache();
      }
    });
  });

  if (process.env.ROUTE_SMOKE === '1') {
    it('completes the production SPA signup -> verify -> welcome wizard -> matches flow', async () => {
      const site = express();
      const app = createApp();
      const dist = resolve('../frontend/dist');
      site.use((req, res, next) => (req.path.startsWith('/api/') ? app(req, res, next) : next()));
      site.get('/favicon.ico', (_, res) => {
        res.sendStatus(204);
      });
      site.use(express.static(dist));
      site.use((_, res) => {
        res.sendFile(resolve(dist, 'index.html'));
      });
      const http = site.listen(0, '127.0.0.1');
      await once(http, 'listening');
      const address = http.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback server');
      const origin = 'http://127.0.0.1:' + address.port;
      env.corsOrigins.push(origin);
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      try {
        const source = await db.jobSource.create({
          data: { type: 'REMOTIVE', name: 'Playwright Board', baseUrl: 'https://board.invalid' },
        });
        await db.job.create({
          data: {
            sourceId: source.id,
            sourcePlatform: 'REMOTIVE',
            externalId: 'pw-1',
            fingerprint: 'pw-1',
            title: 'Backend Engineer',
            importedCompany: 'Acme India',
            location: 'Bengaluru, India',
            description: 'Node.js and TypeScript backend engineer.',
            skills: ['TypeScript', 'Node.js'],
            jobUrl: 'https://board.invalid/jobs/pw-1',
            applyUrl: 'https://board.invalid/apply/pw-1',
          },
        });

        browser = await chromium.launch({ chromiumSandbox: true });
        const page = await browser.newPage({ baseURL: origin });
        await page.route('**/*', (route) =>
          route.request().url().startsWith(origin + '/') ? route.continue() : route.abort(),
        );
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto('/signup', { waitUntil: 'networkidle' });
        await page.getByLabel('Full name').fill('Playwright User');
        await page.getByLabel('Email').fill('pw-wizard@example.org');
        await page.getByLabel('Password').fill('play-wright-pass-123');
        await page.getByLabel(/I agree to the/).check();
        await page.getByRole('button', { name: 'Create account' }).click();
        const codeInput = await page.getByLabel('Verification code');
        await codeInput.waitFor({ state: 'visible', timeout: 15_000 });
        const [, , , code] = vi.mocked(deliver).mock.calls.at(-1)!;
        await codeInput.fill(code!);
        await page.getByRole('button', { name: 'Verify and continue' }).click();
        await page.waitForURL('**/welcome', { timeout: 15_000 });
        await page.getByText('1. Upload your CV').waitFor({ state: 'visible' });
        await page.getByRole('button', { name: /I’ll do this later/ }).click();
        await page.getByText('2. Target roles & city').waitFor({ state: 'visible' });
        await page.getByLabel(/Target roles/).fill('Backend Engineer');
        await page.getByLabel(/Preferred city/).fill('Bengaluru');
        await page.getByRole('button', { name: /Save & find matches/ }).click();
        await page.getByText('3. Your first job matches').waitFor({ state: 'visible' });
        await page.getByText('Backend Engineer').first().waitFor({ state: 'visible', timeout: 15_000 });
        await page.getByRole('button', { name: /View all matches/ }).click();
        await page.waitForURL('**/matches', { timeout: 15_000 });
        await page.getByRole('link', { name: 'Via Remotive' }).waitFor({ state: 'visible' });
        await page.getByRole('link', { name: 'Tailor CV' }).click();
        await page.waitForURL(/\/resumes\?job=/, { timeout: 15_000 });
      } finally {
        env.corsOrigins.pop();
        try {
          await browser?.close();
        } finally {
          http.close();
          http.closeAllConnections();
        }
      }
    }, 100000);
  }
});

describe('Phase 33A table-missing schema-lag safety', () => {
  let prevDb: PrismaClient;
  let stopLag: () => Promise<void>;

  beforeAll(async () => {
    prevDb = db;
    const booted = await bootPglite(true);
    db = booted.prisma;
    stopLag = booted.stop;
  }, 60000);

  afterAll(async () => {
    await stopLag?.();
    db = prevDb;
  }, 20000);

  it('treats missing UserOnboarding and TrialCreditGrant tables as not-started without failing auth or billing', async () => {
    const user = await db.user.create({
      data: { email: 'lag-user@example.org', passwordHash: '!', emailVerified: false },
    });
    const state = await onboarding(user.id);
    expect(state.wizard).toMatchObject({
      step: 1,
      completedAt: null,
      skippedAt: null,
      needsOnboarding: false,
    });
    expect((await saveOnboardingStep(user.id, 2)).wizard?.step).toBe(1);
    expect((await completeOnboarding(user.id)).wizard?.completedAt).toBeNull();
    expect((await skipOnboarding(user.id)).wizard?.skippedAt).toBeNull();

    // Verification & trial helper never throw when TrialCreditGrant is not migrated yet.
    expect(await grantTrialCreditsIfEligible(user.id)).toBe(false);
    expect(await expireDueTrialCredits(20)).toBe(0);
    await db.subscription.create({ data: { userId: user.id } });
    await db.usageCredit.create({
      data: { userId: user.id, dailyResetAt: new Date(Date.now() + 86_400_000) },
    });
    await db.jobPreference.create({ data: { userId: user.id } });
    const meter = await getUsageMeter(user.id);
    expect(meter.aiCreditsRemaining).toBe(3);
    expect(meter.trialCredits).toBeNull();
  });
});
