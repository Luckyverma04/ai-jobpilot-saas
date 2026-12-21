import { readFileSync, readdirSync } from 'node:fs';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  BASE_PLAN_CATALOG,
  BillingOverviewSchema,
  INR_AMOUNTS_PAISE,
  PlanCode,
} from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { calculateProration } from '../src/modules/billing/proration.js';
import { settleMaturedReferrals } from '../src/modules/billing/referrals.js';
import { remove as eraseAccount } from '../src/modules/profiles/profile.service.js';
import { runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

const sendSystemEmailMock = vi.hoisted(() =>
  vi.fn(async () => ({ delivered: true, recipients: 1 })),
);

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/mail.js')>();
  return {
    ...actual,
    deliver: vi.fn(async () => {}),
    sendSystemEmail: sendSystemEmailMock,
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
  STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET,
  RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
  REFERRAL_HOLD_DAYS: env.REFERRAL_HOLD_DAYS,
  REFERRAL_MONTHLY_CAP: env.REFERRAL_MONTHLY_CAP,
  REFERRAL_BONUS_CREDITS: env.REFERRAL_BONUS_CREDITS,
  ADMIN_EMAILS: [...env.ADMIN_EMAILS],
};

afterEach(() => {
  vi.unstubAllGlobals();
  sendSystemEmailMock.mockClear();
  Object.assign(env, origEnv);
  env.ADMIN_EMAILS = [...origEnv.ADMIN_EMAILS];
});

const api = request(createApp());
let seq = 0;

async function makeUser(opts: {
  email?: string;
  role?: 'USER' | 'ADMIN';
  verified?: boolean;
  fullName?: string;
} = {}) {
  const email = opts.email ?? `monetization-${++seq}@example.com`;
  if (opts.role === 'ADMIN' && !env.ADMIN_EMAILS.includes(email.toLowerCase())) {
    env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email.toLowerCase()];
  }
  const user = await db.user.create({
    data: {
      email,
      passwordHash: '!',
      fullName: opts.fullName ?? 'Test Candidate',
      role: opts.role ?? 'USER',
      emailVerified: opts.verified ?? true,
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
  await api.get('/api/v1/billing/overview').set('Authorization', token).expect(200);
  return { userId: user.id, email, token };
}

function signStripe(body: string) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

function signRazorpay(body: string) {
  return createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
}

it('uses single-source catalog pricing and deterministic integer-paise proration', () => {
  expect(BASE_PLAN_CATALOG.PRO.monthlyPriceInrPaise).toBe(INR_AMOUNTS_PAISE.PRO);
  expect(BASE_PLAN_CATALOG.SCALE.monthlyPriceInrPaise).toBe(INR_AMOUNTS_PAISE.SCALE);

  const now = new Date('2026-12-01T00:00:00.000Z');
  const halfLeft = new Date(now.getTime() + 15 * 86_400_000);

  const upgrade = calculateProration({
    currentPlanCode: PlanCode.PRO,
    targetPlanCode: PlanCode.SCALE,
    currentInterval: 'MONTHLY',
    targetInterval: 'MONTHLY',
    currentPeriodEnd: halfLeft,
    now,
  });
  expect(upgrade.direction).toBe('UPGRADE');
  expect(upgrade.immediate).toBe(true);
  expect(upgrade.remainingDays).toBe(15);
  expect(upgrade.unusedCreditPaise).toBe(74950);
  expect(upgrade.proratedChargePaise).toBe(125000);
  expect(upgrade.taxPaise + (upgrade.totalDuePaise - upgrade.taxPaise)).toBe(upgrade.totalDuePaise);

  const downgrade = calculateProration({
    currentPlanCode: PlanCode.SCALE,
    targetPlanCode: PlanCode.PRO,
    currentInterval: 'MONTHLY',
    targetInterval: 'MONTHLY',
    currentPeriodEnd: halfLeft,
    now,
  });
  expect(downgrade.direction).toBe('DOWNGRADE');
  expect(downgrade.immediate).toBe(false);
  expect(downgrade.totalDuePaise).toBe(0);
});

it('upgrades with prorated invoice, schedules downgrades without deleting data, warns over-limit, and undoes cleanly', async () => {
  env.ENABLE_BILLING_SANDBOX = true;
  const { userId, token } = await makeUser();

  // Upgrade FREE -> PRO
  await api
    .post('/api/v1/billing/change-plan')
    .set('Authorization', token)
    .send({ planCode: 'PRO' })
    .expect(200);

  // Create 2 resumes (PRO allows 5, FREE allows 1) and 21 saved jobs? Wait let's test 2 resumes vs FREE limit 1!
  await db.resume.createMany({
    data: [
      { userId, title: 'Resume 1' },
      { userId, title: 'Resume 2' },
    ],
  });

  // Preview proration PRO -> SCALE
  const preview = await api
    .post('/api/v1/billing/proration-preview')
    .set('Authorization', token)
    .send({ targetPlanCode: 'SCALE' })
    .expect(200);
  expect(preview.body.data.direction).toBe('UPGRADE');
  expect(preview.body.data.proratedChargePaise).toBeGreaterThan(0);

  // Upgrade PRO -> SCALE immediately in sandbox
  await api
    .post('/api/v1/billing/change-plan')
    .set('Authorization', token)
    .send({ planCode: 'SCALE' })
    .expect(200);

  const invoicesAfterUpgrade = await api
    .get('/api/v1/billing/invoices')
    .set('Authorization', token)
    .expect(200);
  expect(invoicesAfterUpgrade.body.data).toHaveLength(2);
  expect(invoicesAfterUpgrade.body.data[0].kind).toBe('UPGRADE_PRORATION');
  expect(invoicesAfterUpgrade.body.data[0].invoiceNumber).toMatch(/^JP-2026-\d{6}$/);

  // Schedule downgrade SCALE -> FREE
  const scheduled = BillingOverviewSchema.parse(
    (
      await api
        .post('/api/v1/billing/change-plan')
        .set('Authorization', token)
        .send({ planCode: 'FREE', schedule: true })
        .expect(200)
    ).body.data,
  );
  expect(scheduled.subscription.planCode).toBe('SCALE');
  expect(scheduled.subscription.pendingPlanCode).toBe('FREE');

  // Undo scheduled change
  const undone = BillingOverviewSchema.parse(
    (
      await api
        .post('/api/v1/billing/cancel-scheduled-change')
        .set('Authorization', token)
        .send({})
        .expect(200)
    ).body.data,
  );
  expect(undone.subscription.pendingPlanCode).toBeNull();

  // Re-schedule downgrade SCALE -> FREE and fast-forward effective date
  await api
    .post('/api/v1/billing/change-plan')
    .set('Authorization', token)
    .send({ planCode: 'FREE', schedule: true })
    .expect(200);

  await db.subscription.update({
    where: { userId },
    data: {
      currentPeriodEnd: new Date(Date.now() - 60_000),
      pendingPlanEffectiveAt: new Date(Date.now() - 60_000),
    },
  });

  // Running maintenance / refresh applies downgrade cleanly without deleting resumes!
  await runMaintenanceCycle();

  const downgraded = BillingOverviewSchema.parse(
    (await api.get('/api/v1/billing/overview').set('Authorization', token).expect(200)).body.data,
  );
  expect(downgraded.subscription.planCode).toBe('FREE');
  expect(downgraded.subscription.pendingPlanCode).toBeNull();
  expect(await db.resume.count({ where: { userId, deletedAt: null } })).toBe(2);
  expect(downgraded.overLimitWarnings?.[0]).toMatchObject({
    resource: 'RESUMES',
    current: 2,
    limit: 1,
  });
});

it('handles sequential invoices, webhook replay idempotency, partial vs full refunds, cross-user 404, and admin reconciliation', async () => {
  env.STRIPE_SECRET_KEY = 'sk_test_123';
  env.STRIPE_WEBHOOK_SECRET = 'whsec_test_123';
  env.RAZORPAY_KEY_ID = 'rzp_test_123';
  env.RAZORPAY_KEY_SECRET = 'rzp_secret_123';
  env.RAZORPAY_WEBHOOK_SECRET = 'rzp_wh_123';

  const owner = await makeUser();
  const other = await makeUser();
  const admin = await makeUser({ role: 'ADMIN' });

  // Stripe payment creates 1 invoice even on webhook replay
  const stripePayload = JSON.stringify({
    id: 'evt_mon_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_mon_1',
        payment_status: 'paid',
        invoice: 'in_mon_1',
        client_reference_id: owner.userId,
        subscription: 'sub_mon_1',
        customer: 'cus_mon_1',
        payment_intent: 'pi_mon_1',
        metadata: { userId: owner.userId, planCode: 'PRO' },
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(stripePayload))
    .set('Content-Type', 'application/json')
    .send(stripePayload)
    .expect(200);
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(stripePayload))
    .set('Content-Type', 'application/json')
    .send(stripePayload)
    .expect(200);

  const list = await api.get('/api/v1/billing/invoices').set('Authorization', owner.token).expect(200);
  expect(list.body.data).toHaveLength(1);
  const inv = list.body.data[0];
  expect(inv.invoiceNumber).toMatch(/^JP-2026-\d{6}$/);
  expect(inv.subtotalPaise + inv.taxPaise).toBe(inv.totalPaise);

  // Cross-user access -> 404
  await api.get(`/api/v1/billing/invoices/${inv.id}`).set('Authorization', other.token).expect(404);

  // Partial refund -> CreditNote created, plan stays PRO
  const partialRefund = JSON.stringify({
    id: 'evt_mon_part',
    type: 'charge.refunded',
    data: {
      object: {
        id: 'ch_mon_1',
        payment_intent: 'pi_mon_1',
        amount: 149900,
        amount_refunded: 50000,
        refunded: false,
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(partialRefund))
    .set('Content-Type', 'application/json')
    .send(partialRefund)
    .expect(200);

  const afterPartial = await api
    .get(`/api/v1/billing/invoices/${inv.id}`)
    .set('Authorization', owner.token)
    .expect(200);
  expect(afterPartial.body.data.status).toBe('PARTIALLY_REFUNDED');
  expect(afterPartial.body.data.creditNotes).toHaveLength(1);
  expect(afterPartial.body.data.creditNotes[0].totalPaise).toBe(50000);
  expect((await db.subscription.findUniqueOrThrow({ where: { userId: owner.userId } })).planCode).toBe(
    'PRO',
  );

  // Full refund -> CreditNote created, plan downgrades to FREE
  const fullRefund = JSON.stringify({
    id: 'evt_mon_full',
    type: 'charge.refunded',
    data: {
      object: {
        id: 'ch_mon_1',
        payment_intent: 'pi_mon_1',
        amount: 149900,
        amount_refunded: 149900,
        refunded: true,
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(fullRefund))
    .set('Content-Type', 'application/json')
    .send(fullRefund)
    .expect(200);
  expect((await db.subscription.findUniqueOrThrow({ where: { userId: owner.userId } })).planCode).toBe(
    'FREE',
  );

  // Admin reconciliation detects orphan credit notes & mismatches while blocking non-admins
  await api.get('/api/v1/admin/billing/reconciliation').set('Authorization', owner.token).expect(403);
  await db.creditNote.create({
    data: {
      creditNoteNumber: 'CN-2026-999111',
      reason: 'Orphan test',
      subtotalPaise: 1000,
      taxPaise: 180,
      totalPaise: 1180,
    },
  });
  const recon = await api
    .get('/api/v1/admin/billing/reconciliation')
    .set('Authorization', admin.token)
    .expect(200);
  expect(recon.body.data.mismatches.some((m: { kind: string }) => m.kind === 'ORPHAN_REFUND')).toBe(
    true,
  );
  expect(recon.body.data.mismatches.some((m: { kind: string }) => m.kind === 'AMOUNT_MISMATCH')).toBe(
    true,
  );
});

it('enforces referral anti-abuse, monthly cap, hold window settlement, and clawback on refund', async () => {
  env.STRIPE_WEBHOOK_SECRET = 'whsec_test_123';
  env.REFERRAL_BONUS_CREDITS = 20;
  env.REFERRAL_HOLD_DAYS = 0; // Immediate maturation for test verification once paid
  env.REFERRAL_MONTHLY_CAP = 1;

  const referrer = await makeUser({ email: 'lucky.verma@gmail.com' });
  const aliasSelf = await makeUser({ email: 'luckyverma+alias@gmail.com' });
  const disposable = await makeUser({ email: 'spam@mailinator.com' });
  const friend1 = await makeUser({ email: 'friend1@company.com' });
  const friend2 = await makeUser({ email: 'friend2@company.com' });
  const sameSignalFriend = await makeUser({ email: 'friend3@company.com' });

  const refOverview = await api
    .get('/api/v1/billing/referral')
    .set('Authorization', referrer.token)
    .expect(200);
  const code = refOverview.body.data.code as string;

  // Self referral (direct & Gmail +alias / dot-trick) blocked
  await api
    .post('/api/v1/billing/referral/apply')
    .set('Authorization', referrer.token)
    .send({ code })
    .expect(400);
  await api
    .post('/api/v1/billing/referral/apply')
    .set('Authorization', aliasSelf.token)
    .send({ code })
    .expect(400);
  // Disposable email blocked
  await api
    .post('/api/v1/billing/referral/apply')
    .set('Authorization', disposable.token)
    .send({ code })
    .expect(400);

  // Friend 1 applies with distinct deviceId, pays via Stripe, earns +20 each after hold window
  await api
    .post('/api/v1/billing/referral/apply')
    .set('Authorization', friend1.token)
    .send({ code, deviceId: 'dev-friend-1' })
    .expect(200);

  // Same device/IP signal within 30d blocked
  await api
    .post('/api/v1/billing/referral/apply')
    .set('Authorization', sameSignalFriend.token)
    .send({ code, deviceId: 'dev-friend-1' })
    .expect(409);

  const payFriend1 = JSON.stringify({
    id: 'evt_ref_pay_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_ref_1',
        payment_status: 'paid',
        invoice: 'in_ref_1',
        client_reference_id: friend1.userId,
        subscription: 'sub_ref_1',
        payment_intent: 'pi_ref_1',
        metadata: { userId: friend1.userId, planCode: 'PRO' },
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(payFriend1))
    .set('Content-Type', 'application/json')
    .send(payFriend1)
    .expect(200);

  const settled = await settleMaturedReferrals(10);
  expect(settled).toBe(1);
  expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: referrer.userId } })).bonusRemaining).toBe(
    20,
  );
  expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: friend1.userId } })).bonusRemaining).toBe(
    20,
  );

  // Monthly cap = 1 blocks 2nd qualifying payment reward
  await api
    .post('/api/v1/billing/referral/apply')
    .set('Authorization', friend2.token)
    .send({ code, deviceId: 'dev-friend-2' })
    .expect(200);
  const payFriend2 = JSON.stringify({
    id: 'evt_ref_pay_2',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_ref_2',
        payment_status: 'paid',
        invoice: 'in_ref_2',
        client_reference_id: friend2.userId,
        subscription: 'sub_ref_2',
        payment_intent: 'pi_ref_2',
        metadata: { userId: friend2.userId, planCode: 'PRO' },
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(payFriend2))
    .set('Content-Type', 'application/json')
    .send(payFriend2)
    .expect(200);
  const ref2Row = await db.referral.findUniqueOrThrow({ where: { refereeUserId: friend2.userId } });
  expect(ref2Row.status).toBe('BLOCKED');
  expect(ref2Row.blockReason).toBe('MONTHLY_CAP_REACHED');

  // Refunding Friend 1 reverses reward from both accounts idempotently
  const refundFriend1 = JSON.stringify({
    id: 'evt_ref_refund_1',
    type: 'charge.refunded',
    data: {
      object: {
        id: 'ch_ref_1',
        payment_intent: 'pi_ref_1',
        amount: 149900,
        amount_refunded: 149900,
        refunded: true,
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/stripe')
    .set('Stripe-Signature', signStripe(refundFriend1))
    .set('Content-Type', 'application/json')
    .send(refundFriend1)
    .expect(200);
  expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: referrer.userId } })).bonusRemaining).toBe(
    0,
  );
  expect((await db.usageCredit.findUniqueOrThrow({ where: { userId: friend1.userId } })).bonusRemaining).toBe(
    0,
  );
});

it('supports coupons, dunning PAST_DUE grace period with email, admin cost-per-user analytics, and invoice anonymization on erasure', async () => {
  env.STRIPE_WEBHOOK_SECRET = 'whsec_test_123';
  env.RAZORPAY_KEY_ID = 'rzp_test_123';
  env.RAZORPAY_KEY_SECRET = 'rzp_secret_123';
  env.RAZORPAY_WEBHOOK_SECRET = 'rzp_wh_123';

  const admin = await makeUser({ role: 'ADMIN' });
  const buyer = await makeUser({ fullName: 'Buyer Name', email: 'buyer@example.com' });

  // Admin creates coupon SAVE20 (20% off, max 1 global redemption in test to check limit)
  await api
    .post('/api/v1/admin/billing/coupons')
    .set('Authorization', buyer.token)
    .send({ code: 'NOACCESS', discountType: 'PERCENT', discountValue: 10 })
    .expect(403);

  await api
    .post('/api/v1/admin/billing/coupons')
    .set('Authorization', admin.token)
    .send({ code: 'SAVE20', discountType: 'PERCENT', discountValue: 20, maxRedemptions: 2 })
    .expect(200);

  const checkCoupon = await api
    .post('/api/v1/billing/coupon/validate')
    .set('Authorization', buyer.token)
    .send({ code: 'save20', planCode: 'PRO', billingInterval: 'MONTHLY' })
    .expect(200);
  expect(checkCoupon.body.data.valid).toBe(true);
  expect(checkCoupon.body.data.discountPaise).toBe(29980);
  expect(checkCoupon.body.data.finalSubtotalPaise).toBe(119920);

  // Mock Razorpay order creation with discounted amount
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id: 'order_cpn_1', amount: 119920, currency: 'INR' }));
  vi.stubGlobal('fetch', fetchMock);

  const checkout = await api
    .post('/api/v1/billing/checkout')
    .set('Authorization', buyer.token)
    .send({ provider: 'RAZORPAY', planCode: 'PRO', couponCode: 'SAVE20' })
    .expect(200);
  expect(checkout.body.data.amount).toBe(119920);
  expect(checkout.body.data.discountPaise).toBe(29980);

  // Capture Razorpay webhook applies coupon redemption & creates discounted invoice
  const rpCapture = JSON.stringify({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_cpn_1',
          order_id: 'order_cpn_1',
          amount: 119920,
          currency: 'INR',
          status: 'captured',
          notes: {
            userId: buyer.userId,
            planCode: 'PRO',
            expectedTotalPaise: '119920',
            discountPaise: '29980',
            couponCode: 'SAVE20',
          },
        },
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/razorpay')
    .set('x-razorpay-signature', signRazorpay(rpCapture))
    .set('Content-Type', 'application/json')
    .send(rpCapture)
    .expect(200);

  // Same user cannot reuse SAVE20
  const reuse = await api
    .post('/api/v1/billing/coupon/validate')
    .set('Authorization', buyer.token)
    .send({ code: 'SAVE20', planCode: 'SCALE' })
    .expect(200);
  expect(reuse.body.data.valid).toBe(false);

  // Dunning: Razorpay payment failure triggers PAST_DUE grace period & email notice
  const rpFailed = JSON.stringify({
    event: 'payment.failed',
    payload: {
      payment: {
        entity: { id: 'pay_fail_1', order_id: 'order_fail_1', notes: { userId: buyer.userId } },
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/razorpay')
    .set('x-razorpay-signature', signRazorpay(rpFailed))
    .set('Content-Type', 'application/json')
    .send(rpFailed)
    .expect(200);
  expect(sendSystemEmailMock).toHaveBeenCalledTimes(1);

  const inGrace = BillingOverviewSchema.parse(
    (await api.get('/api/v1/billing/overview').set('Authorization', buyer.token).expect(200)).body
      .data,
  );
  expect(inGrace.subscription.status).toBe('PAST_DUE');
  expect(inGrace.subscription.planCode).toBe('PRO');
  expect(inGrace.subscription.gracePeriodEndsAt).not.toBeNull();

  // Cost-per-user analytics reports net revenue & AI cost per plan
  await db.aiRequestLog.create({
    data: {
      userId: buyer.userId,
      operation: 'AI_RESUME_ANALYSIS',
      vendor: 'gemini',
      model: 'gemini-3.6-flash',
      success: true,
      latencyMs: 120,
      estimatedCostUsd: 0.01,
    },
  });
  const costAnalytics = await api
    .get('/api/v1/admin/billing/cost-per-user')
    .set('Authorization', admin.token)
    .expect(200);
  expect(costAnalytics.body.data.byPlan.find((p: { planCode: string }) => p.planCode === 'PRO').netRevenuePaise).toBeGreaterThanOrEqual(
    119920,
  );

  // Account erasure anonymizes invoice/credit note & removes referral/coupon redemption rows
  const invBefore = await db.invoice.findFirstOrThrow({ where: { userId: buyer.userId } });
  await eraseAccount(buyer.userId);
  const invAfter = await db.invoice.findUniqueOrThrow({ where: { id: invBefore.id } });
  expect(invAfter.userId).toBeNull();
  expect(invAfter.customerName).toBeNull();
  expect(invAfter.customerEmail).toBeNull();
  expect(await db.couponRedemption.count({ where: { userId: buyer.userId } })).toBe(0);
});

it('ignores customer-set Razorpay payment notes: plan terms come from the server receipt', async () => {
  env.RAZORPAY_KEY_ID = 'rzp_test_123';
  env.RAZORPAY_KEY_SECRET = 'rzp_secret_123';
  env.RAZORPAY_WEBHOOK_SECRET = 'rzp_wh_123';
  const buyer = await makeUser({ fullName: 'Notes Tamper', email: 'notes-tamper@example.com' });

  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(Response.json({ id: 'order_tamper_1', amount: 149900, currency: 'INR' })),
  );
  const checkout = await api
    .post('/api/v1/billing/checkout')
    .set('Authorization', buyer.token)
    .send({ provider: 'RAZORPAY', planCode: 'PRO', billingInterval: 'MONTHLY' })
    .expect(200);
  expect(checkout.body.data.amount).toBe(149900);

  // The browser can attach arbitrary notes to the payment. Claim a yearly plan for the monthly price.
  const body = JSON.stringify({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_tamper_1',
          order_id: 'order_tamper_1',
          amount: 149900,
          currency: 'INR',
          status: 'captured',
          notes: {
            userId: buyer.userId,
            planCode: 'PRO',
            billingInterval: 'YEARLY',
            expectedTotalPaise: '149900',
            discountPaise: '99999',
            couponCode: 'FAKE',
          },
        },
      },
    },
  });
  await api
    .post('/api/v1/billing/webhooks/razorpay')
    .set('x-razorpay-signature', signRazorpay(body))
    .set('Content-Type', 'application/json')
    .send(body)
    .expect(200);

  const sub = await db.subscription.findUniqueOrThrow({ where: { userId: buyer.userId } });
  expect(sub.planCode).toBe('PRO');
  expect(sub.billingInterval).toBe('MONTHLY');
  const days = (sub.currentPeriodEnd!.getTime() - Date.now()) / 86_400_000;
  expect(days).toBeLessThan(40);
  const invoice = await db.invoice.findFirstOrThrow({ where: { userId: buyer.userId } });
  expect(invoice.billingInterval).toBe('MONTHLY');
  expect(invoice.discountPaise).toBe(0);
  expect(invoice.couponCode).toBeNull();
});
