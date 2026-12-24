import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BASE_PLAN_CATALOG,
  BillingOverviewSchema,
  DEFAULT_CREDIT_PACKS,
  DEFAULT_PLAN_ENTITLEMENTS,
  PlanCode,
  PlanPriceItemSchema,
  buildPlanFeatures,
} from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { calculateProration, periodDaysForInterval } from '../src/modules/billing/proration.js';
import { getConfiguredPlans } from '../src/modules/billing/ledger.js';
import { runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/mail.js')>();
  return {
    ...actual,
    deliver: vi.fn(async () => {}),
    sendSystemEmail: vi.fn(async () => ({ delivered: true, recipients: 1 })),
  };
});

beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort()) {
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
}, 60000);

afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

const origEnv = {
  ENABLE_BILLING_SANDBOX: env.ENABLE_BILLING_SANDBOX,
  ENABLE_LIVE_PAYMENTS: env.ENABLE_LIVE_PAYMENTS,
  RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
  ADMIN_EMAILS: [...env.ADMIN_EMAILS],
};

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(env, origEnv);
  env.ADMIN_EMAILS = [...origEnv.ADMIN_EMAILS];
});

const api = request(createApp());
let seq = 0;

async function makeUser(role: 'USER' | 'ADMIN' = 'USER') {
  const email = `p34a-${++seq}@example.com`;
  if (role === 'ADMIN' && !env.ADMIN_EMAILS.includes(email)) {
    env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email];
  }
  const user = await db.user.create({
    data: {
      email,
      passwordHash: '!',
      fullName: `Phase34A ${role}`,
      role,
      emailVerified: true,
    },
  });
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: user.id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token =
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: user.id,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    });
  return { userId: user.id, email, token };
}

describe('Phase 34A pricing catalog, Job Sprint, credit packs, honest copy & admin prices', () => {
  it('matches default catalog prices, Pro+ naming, and honest entitlement-derived features', async () => {
    expect(BASE_PLAN_CATALOG.FREE.monthlyPriceInrPaise).toBe(0);
    expect(BASE_PLAN_CATALOG.PRO.name).toBe('Pro');
    expect(BASE_PLAN_CATALOG.PRO.monthlyPriceInrPaise).toBe(49900);
    expect(BASE_PLAN_CATALOG.PRO.quarterlyPriceInrPaise).toBe(129900);
    expect(BASE_PLAN_CATALOG.PRO.yearlyPriceInrPaise).toBe(449900);
    expect(BASE_PLAN_CATALOG.PRO.sprintPriceInrPaise).toBe(29900);
    expect(BASE_PLAN_CATALOG.SCALE.name).toBe('Pro+');
    expect(BASE_PLAN_CATALOG.SCALE.monthlyPriceInrPaise).toBe(99900);
    expect(BASE_PLAN_CATALOG.SCALE.quarterlyPriceInrPaise).toBe(269900);
    expect(BASE_PLAN_CATALOG.SCALE.yearlyPriceInrPaise).toBe(899900);
    expect(DEFAULT_CREDIT_PACKS.PACK_50).toMatchObject({ credits: 50, amountPaise: 9900 });
    expect(DEFAULT_CREDIT_PACKS.PACK_200).toMatchObject({ credits: 200, amountPaise: 29900 });

    const plans = await getConfiguredPlans(db);
    for (const code of [PlanCode.FREE, PlanCode.PRO, PlanCode.SCALE]) {
      const tier = plans[code];
      const expectedFeatures = buildPlanFeatures(DEFAULT_PLAN_ENTITLEMENTS[code]);
      expect(tier.features).toEqual(expectedFeatures);
      const joined = tier.features.join(' ').toLowerCase();
      expect(joined).toContain(String(tier.monthlyAiCredits));
      expect(joined).toContain(String(tier.quickSearchesPerDay));
      expect(joined).toContain(String(tier.matchRunsPerDay));
      expect(joined).toContain(String(tier.maxResumes));
      expect(joined).not.toMatch(/application|auto[- ]?apply/);
    }
  });

  it('handles quarterly proration, Job Sprint 30-day extension without auto-renew, and clean Sprint expiry', async () => {
    env.RAZORPAY_KEY_ID = 'rzp_test_34a';
    env.RAZORPAY_KEY_SECRET = 'secret_34a';
    env.ENABLE_BILLING_SANDBOX = true;

    const now = new Date('2026-12-01T00:00:00.000Z');
    const q = calculateProration({
      currentPlanCode: PlanCode.PRO,
      targetPlanCode: PlanCode.PRO,
      currentInterval: 'QUARTERLY',
      targetInterval: 'YEARLY',
      currentPeriodEnd: new Date(now.getTime() + 45 * 86_400_000),
      now,
    });
    expect(periodDaysForInterval('QUARTERLY')).toBe(90);
    expect(q.direction).toBe('INTERVAL_CHANGE');
    expect(q.totalPeriodDays).toBe(90);
    expect(q.unusedCreditPaise).toBe(Math.floor((129900 * 45) / 90));
    expect(q.proratedChargePaise).toBe(449900 - q.unusedCreditPaise);

    const { userId, token } = await makeUser();
    // Buy 1st Job Sprint in sandbox
    const first = BillingOverviewSchema.parse(
      (
        await api
          .post('/api/v1/billing/change-plan')
          .set('Authorization', token)
          .send({ planCode: 'PRO', billingInterval: 'SPRINT' })
          .expect(200)
      ).body.data,
    );
    expect(first.subscription.planCode).toBe('PRO');
    expect(first.subscription.billingInterval).toBe('SPRINT');
    const firstEnd = new Date(first.subscription.currentPeriodEnd).getTime();
    const daysAfterFirst = (firstEnd - Date.now()) / 86_400_000;
    expect(daysAfterFirst).toBeGreaterThan(29);
    expect(daysAfterFirst).toBeLessThan(31);

    // Buying a 2nd Job Sprint extends 30 days from the active end date (~60 days total)
    const second = BillingOverviewSchema.parse(
      (
        await api
          .post('/api/v1/billing/change-plan')
          .set('Authorization', token)
          .send({ planCode: 'PRO', billingInterval: 'SPRINT' })
          .expect(200)
      ).body.data,
    );
    const secondEnd = new Date(second.subscription.currentPeriodEnd).getTime();
    expect((secondEnd - firstEnd) / 86_400_000).toBeCloseTo(30, 1);

    // Let Job Sprint expire -> reverts cleanly to FREE ACTIVE (never PAST_DUE)
    await db.subscription.update({
      where: { userId },
      data: { currentPeriodEnd: new Date(Date.now() - 60_000) },
    });
    await runMaintenanceCycle();
    const afterExpire = BillingOverviewSchema.parse(
      (await api.get('/api/v1/billing/overview').set('Authorization', token).expect(200)).body.data,
    );
    expect(afterExpire.subscription.planCode).toBe('FREE');
    expect(afterExpire.subscription.status).toBe('ACTIVE');
  });

  it('supports Razorpay test credit packs (50 and 200 credits) and sandbox pack top-up', async () => {
    env.RAZORPAY_KEY_ID = 'rzp_test_packs';
    env.RAZORPAY_KEY_SECRET = 'secret_packs';
    env.ENABLE_LIVE_PAYMENTS = false;
    env.ENABLE_BILLING_SANDBOX = true;

    const { userId, token } = await makeUser();
    const before = BillingOverviewSchema.parse(
      (await api.get('/api/v1/billing/overview').set('Authorization', token).expect(200)).body.data,
    );
    expect(before.creditPacks).toHaveLength(2);

    // Sandbox pack top-up (+50)
    const sb = BillingOverviewSchema.parse(
      (
        await api
          .post('/api/v1/billing/credits/topup')
          .set('Authorization', token)
          .send({ packCode: 'PACK_50' })
          .expect(200)
      ).body.data,
    );
    expect(sb.usage.bonusRemaining).toBe(50);

    // Razorpay test checkout for 200-credit pack (₹299 = 29900)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: 'order_pack_200', amount: 29900, currency: 'INR' }))
      .mockResolvedValueOnce(
        Response.json({
          id: 'pay_pack_200',
          order_id: 'order_pack_200',
          amount: 29900,
          currency: 'INR',
          status: 'captured',
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const session = await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', token)
      .send({ provider: 'RAZORPAY', creditPackCode: 'PACK_200' })
      .expect(200);
    expect(session.body.data.amount).toBe(29900);
    expect(session.body.data.creditPackCode).toBe('PACK_200');

    const { createHmac } = await import('node:crypto');
    const signature = createHmac('sha256', env.RAZORPAY_KEY_SECRET)
      .update('order_pack_200|pay_pack_200')
      .digest('hex');

    const after = BillingOverviewSchema.parse(
      (
        await api
          .post('/api/v1/billing/razorpay/verify')
          .set('Authorization', token)
          .send({
            orderId: 'order_pack_200',
            paymentId: 'pay_pack_200',
            signature,
            creditPackCode: 'PACK_200',
          })
          .expect(200)
      ).body.data,
    );
    expect(after.usage.bonusRemaining).toBe(250);
    const inv = await db.invoice.findFirstOrThrow({
      where: { userId, kind: 'CREDIT_PACK' },
    });
    expect(inv.totalPaise).toBe(29900);
  });

  it('lets admin update PlanPrice within ₹1–₹1,00,000, audits changes, and applies only to new checkouts', async () => {
    env.RAZORPAY_KEY_ID = 'rzp_test_admin_price';
    env.RAZORPAY_KEY_SECRET = 'secret_admin_price';

    const user = await makeUser('USER');
    const admin = await makeUser('ADMIN');

    // Non-admin blocked
    await api.get('/api/v1/admin/billing/prices').set('Authorization', user.token).expect(403);
    await api
      .patch('/api/v1/admin/billing/prices')
      .set('Authorization', user.token)
      .send({ planCode: 'PRO', billingInterval: 'MONTHLY', amountPaise: 59900 })
      .expect(403);

    // Invalid bounds & invalid SCALE+SPRINT combo rejected
    await api
      .patch('/api/v1/admin/billing/prices')
      .set('Authorization', admin.token)
      .send({ planCode: 'PRO', billingInterval: 'MONTHLY', amountPaise: 50 })
      .expect(400);
    await api
      .patch('/api/v1/admin/billing/prices')
      .set('Authorization', admin.token)
      .send({ planCode: 'SCALE', billingInterval: 'SPRINT', amountPaise: 29900 })
      .expect(400);

    // Existing subscriber already checked out at old price ₹499
    await db.invoice.create({
      data: {
        userId: user.userId,
        invoiceNumber: `JP-TEST-${randomUUID().slice(0, 6)}`,
        kind: 'SUBSCRIPTION',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 42288,
        taxPaise: 7612,
        totalPaise: 49900,
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
        lines: [],
      },
    });

    // Admin updates PRO MONTHLY to ₹599 (59900 paise)
    const updated = await api
      .patch('/api/v1/admin/billing/prices')
      .set('Authorization', admin.token)
      .send({ planCode: 'PRO', billingInterval: 'MONTHLY', amountPaise: 59900, active: true })
      .expect(200);
    const items = PlanPriceItemSchema.array().parse(updated.body.data);
    expect(items.find((i) => i.planCode === 'PRO' && i.billingInterval === 'MONTHLY')?.amountPaise).toBe(
      59900,
    );

    const audit = await db.adminAuditEvent.findFirst({
      where: { adminUserId: admin.userId, action: 'PLAN_PRICE_UPDATED' },
    });
    expect(audit).not.toBeNull();

    // Existing subscriber's earlier invoice stays 49900
    const existingInv = await db.invoice.findFirstOrThrow({ where: { userId: user.userId } });
    expect(existingInv.totalPaise).toBe(49900);

    // New buyer checkout uses 59900
    const buyer = await makeUser('USER');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(Response.json({ id: 'order_new_599', amount: 59900, currency: 'INR' })),
    );
    const checkout = await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', buyer.token)
      .send({ provider: 'RAZORPAY', planCode: 'PRO', billingInterval: 'MONTHLY' })
      .expect(200);
    expect(checkout.body.data.amount).toBe(59900);
  });
});
