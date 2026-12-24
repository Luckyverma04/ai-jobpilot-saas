import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { LEGAL, RefundRequestItemSchema } from '@jobpilot/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import * as mailModule from '../src/modules/auth/mail.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

const sendSystemEmailSpy = vi.fn(
  async (_params: { to: string | string[]; subject: string; text: string; respectDailyCap?: boolean }) => ({
    delivered: true,
    recipients: 1,
  }),
);

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', async () => {
  const actual = await vi.importActual<typeof mailModule>('../src/modules/auth/mail.js');
  return {
    ...actual,
    deliver: vi.fn(),
    sendSystemEmail: async (params: {
      to: string | string[];
      subject: string;
      text: string;
      respectDailyCap?: boolean;
    }) => {
      if (params.respectDailyCap && (await actual.isDailyEmailCapReached())) {
        return { delivered: false, recipients: 0 };
      }
      return sendSystemEmailSpy(params);
    },
  };
});

const app = createApp();
const api = request(app);

const signRazorpay = (body: string) =>
  createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET!).update(body).digest('hex');

async function makeUser(overrides: { role?: 'USER' | 'ADMIN'; email?: string } = {}) {
  const id = randomUUID();
  const email = overrides.email ?? `p34b-${id.slice(0, 8)}@example.org`;
  if (overrides.role === 'ADMIN' && !env.ADMIN_EMAILS.includes(email.toLowerCase())) {
    env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email.toLowerCase()];
  }
  await db.user.create({
    data: {
      id,
      email,
      passwordHash: '!',
      fullName: 'Phase34B User',
      emailVerified: true,
      role: overrides.role ?? 'USER',
    },
  });
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  await db.subscription.create({ data: { userId: id } });
  await db.usageCredit.create({
    data: { userId: id, dailyResetAt: new Date(Date.now() + 86_400_000) },
  });
  await db.jobPreference.create({ data: { userId: id } });
  const token =
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: id,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    });
  return {
    userId: id,
    email,
    token,
  };
}

const savedEnv = {
  ENABLE_LIVE_PAYMENTS: env.ENABLE_LIVE_PAYMENTS,
  ENABLE_BILLING_SANDBOX: env.ENABLE_BILLING_SANDBOX,
  RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
  EMAIL_DAILY_LIMIT: env.EMAIL_DAILY_LIMIT,
};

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
  Object.assign(env, savedEnv);
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sendSystemEmailSpy.mockClear();
  env.ENABLE_LIVE_PAYMENTS = false;
  env.ENABLE_BILLING_SANDBOX = false;
  env.RAZORPAY_KEY_ID = 'rzp_test_34b';
  env.RAZORPAY_KEY_SECRET = 'rzp_secret_34b';
  env.RAZORPAY_WEBHOOK_SECRET = 'rzp_wh_34b';
  env.EMAIL_DAILY_LIMIT = 300;
});

describe('Phase 34B: Razorpay self-serve cancel, refund requests & webhook replay idempotency', () => {
  it('supports Razorpay subscription cancel (cancel_at_cycle_end), order-based stop-renewal + Undo cancel, and rejects Sprint cancel', async () => {
    // 1. Recurring Razorpay subscription cancel calls Razorpay API with cancel_at_cycle_end: 1
    const subUser = await makeUser();
    const cycleEnd = new Date(Date.now() + 25 * 86_400_000);
    await db.subscription.update({
      where: { userId: subUser.userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerSubscriptionId: 'sub_rzp_livecancel_1',
        billingInterval: 'MONTHLY',
        currentPeriodEnd: cycleEnd,
      },
    });
    const rzpFetch = vi.fn(async () =>
      Response.json({
        id: 'sub_rzp_livecancel_1',
        status: 'active',
        current_end: Math.floor(cycleEnd.getTime() / 1000),
      }),
    );
    vi.stubGlobal('fetch', rzpFetch);

    const cancelRes = await api
      .post('/api/v1/billing/cancel')
      .set('Authorization', subUser.token)
      .send({})
      .expect(200);
    expect(cancelRes.body.data.cancelAtPeriodEnd).toBe(true);
    expect(rzpFetch).toHaveBeenCalledTimes(1);
    const [url, init] = rzpFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/subscriptions/sub_rzp_livecancel_1/cancel');
    expect(JSON.parse(String(init.body))).toEqual({ cancel_at_cycle_end: 1 });

    // Second call is idempotent (no duplicate gateway call)
    await api.post('/api/v1/billing/cancel').set('Authorization', subUser.token).send({}).expect(200);
    expect(rzpFetch).toHaveBeenCalledTimes(1);

    // 2. Order-based Razorpay plan stops renewal locally & supports Undo cancel
    const orderUser = await makeUser();
    const qtrEnd = new Date(Date.now() + 80 * 86_400_000);
    await db.subscription.update({
      where: { userId: orderUser.userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerSubscriptionId: null,
        providerOrderId: 'order_qtr_1',
        providerPaymentId: 'pay_qtr_1',
        billingInterval: 'QUARTERLY',
        currentPeriodEnd: qtrEnd,
      },
    });
    const orderCancel = await api
      .post('/api/v1/billing/cancel')
      .set('Authorization', orderUser.token)
      .send({})
      .expect(200);
    expect(orderCancel.body.data).toEqual({
      cancelAtPeriodEnd: true,
      currentPeriodEnd: qtrEnd.toISOString(),
    });
    const undo = await api
      .post('/api/v1/billing/cancel-scheduled-change')
      .set('Authorization', orderUser.token)
      .send({})
      .expect(200);
    expect(undo.body.data.subscription.pendingPlanCode).toBeNull();
    // Can re-cancel after Undo cancel
    await api.post('/api/v1/billing/cancel').set('Authorization', orderUser.token).send({}).expect(200);

    // 3. Job Sprint pass expires automatically (cancel & undo-cancel leave Sprint untouched)
    const sprintUser = await makeUser();
    const sprintEnd = new Date(Date.now() + 20 * 86_400_000);
    await db.subscription.update({
      where: { userId: sprintUser.userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerSubscriptionId: null,
        billingInterval: 'SPRINT',
        currentPeriodEnd: sprintEnd,
      },
    });
    const sprintRes = await api
      .post('/api/v1/billing/cancel')
      .set('Authorization', sprintUser.token)
      .send({})
      .expect(409);
    expect(sprintRes.body.error.code).toBe('NO_CANCELABLE_SUBSCRIPTION');
    expect(sprintRes.body.error.message).toMatch(/Job Sprint/i);

    const sprintUndoRes = await api
      .post('/api/v1/billing/cancel-scheduled-change')
      .set('Authorization', sprintUser.token)
      .send({})
      .expect(409);
    expect(sprintUndoRes.body.error.code).toBe('NO_CANCELABLE_SUBSCRIPTION');
    expect(sprintUndoRes.body.error.message).toMatch(/Job Sprint/i);
    expect(
      await db.subscription.findUniqueOrThrow({ where: { userId: sprintUser.userId } }),
    ).toMatchObject({
      planCode: 'PRO',
      billingInterval: 'SPRINT',
      providerSubscriptionId: null,
      pendingPlanCode: null,
    });
  });

  it('resolves credit-pack and Sprint-conflict refunds via Invoice.providerPaymentId and surfaces SPRINT_PAYMENT_CONFLICT in admin refund queue', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const proUser = await makeUser();

    // User already has an active recurring PRO MONTHLY subscription on sub_keep_pro
    await db.subscription.update({
      where: { userId: proUser.userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerSubscriptionId: 'sub_keep_pro',
        providerPaymentId: 'pay_keep_pro',
        billingInterval: 'MONTHLY',
        currentPeriodEnd: new Date(Date.now() + 25 * 86_400_000),
      },
    });

    // 1. Late Job Sprint conflict: BillingEvent SPRINT_PAYMENT_CONFLICT + PAID invoice
    const conflictEventId = 'razorpay:pay_sprint_conflict_1';
    await db.billingEvent.create({
      data: {
        userId: proUser.userId,
        kind: 'SPRINT_PAYMENT_CONFLICT',
        description:
          'Job Sprint payment not applied, refund due · payment=pay_sprint_conflict_1 · order=order_sc_1 · total=29900',
        delta: 0,
        balance: 250,
        externalEventId: conflictEventId,
      },
    });
    const conflictInv = await db.invoice.create({
      data: {
        userId: proUser.userId,
        invoiceNumber: 'JP-2026-880101',
        kind: 'SUBSCRIPTION',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'SPRINT',
        currency: 'INR',
        subtotalPaise: 25339,
        taxRateBps: 1800,
        taxPaise: 4561,
        totalPaise: 29900,
        provider: 'RAZORPAY',
        providerOrderId: 'order_sc_1',
        providerPaymentId: 'pay_sprint_conflict_1',
        externalEventId: conflictEventId,
        periodStart: new Date(),
        periodEnd: new Date(),
        lines: [{ description: 'Conflict Sprint', quantity: 1, unitAmountPaise: 25339, amountPaise: 25339 }],
      },
    });

    // Admin refund queue surfaces SPRINT_PAYMENT_CONFLICT automatically as refund-ready
    const queue = (
      await api.get('/api/v1/admin/billing/refund-requests').set('Authorization', admin.token).expect(200)
    ).body.data;
    const conflictReq = queue.find((r: { invoiceId: string }) => r.invoiceId === conflictInv.id);
    expect(conflictReq).toBeTruthy();
    expect(conflictReq.status).toBe('REQUESTED');
    expect(conflictReq.reason).toMatch(/Job Sprint payment conflict/i);

    // Webhook refund.processed for the Sprint conflict finds owner via Invoice.providerPaymentId
    const conflictWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_sprint_conflict_1',
            payment_id: 'pay_sprint_conflict_1',
            amount: 29900,
            currency: 'INR',
          },
        },
      },
    });
    const conflictWhRes = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(conflictWh))
      .set('Content-Type', 'application/json')
      .send(conflictWh)
      .expect(200);
    expect(conflictWhRes.body.data.applied).toBe(true);
    expect(await db.creditNote.count({ where: { invoiceId: conflictInv.id } })).toBe(1);
    expect(await db.invoice.findUniqueOrThrow({ where: { id: conflictInv.id } })).toMatchObject({
      status: 'REFUNDED',
    });
    // Real active PRO MONTHLY subscription was NOT downgraded!
    expect(
      await db.subscription.findUniqueOrThrow({ where: { userId: proUser.userId } }),
    ).toMatchObject({
      planCode: 'PRO',
      status: 'ACTIVE',
      providerSubscriptionId: 'sub_keep_pro',
    });

    // 2. Credit pack refund webhook also resolves via Invoice.providerPaymentId without downgrading PRO
    const packInv = await db.invoice.create({
      data: {
        userId: proUser.userId,
        invoiceNumber: 'JP-2026-880102',
        kind: 'CREDIT_PACK',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 8390,
        taxRateBps: 1800,
        taxPaise: 1510,
        totalPaise: 9900,
        provider: 'RAZORPAY',
        providerOrderId: 'order_pack_ref_1',
        providerPaymentId: 'pay_pack_ref_1',
        externalEventId: 'razorpay:pay_pack_ref_1',
        periodStart: new Date(),
        periodEnd: new Date(),
        lines: [{ description: 'Pack 50', quantity: 1, unitAmountPaise: 8390, amountPaise: 8390 }],
      },
    });
    const packWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_pack_ref_1',
            payment_id: 'pay_pack_ref_1',
            amount: 9900,
            currency: 'INR',
          },
        },
      },
    });
    const packWhRes = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(packWh))
      .set('Content-Type', 'application/json')
      .send(packWh)
      .expect(200);
    expect(packWhRes.body.data.applied).toBe(true);
    expect(await db.creditNote.count({ where: { invoiceId: packInv.id } })).toBe(1);
    expect(await db.invoice.findUniqueOrThrow({ where: { id: packInv.id } })).toMatchObject({
      status: 'REFUNDED',
    });
    expect(
      await db.subscription.findUniqueOrThrow({ where: { userId: proUser.userId } }),
    ).toMatchObject({
      planCode: 'PRO',
      status: 'ACTIVE',
      providerSubscriptionId: 'sub_keep_pro',
    });
  });

  it('enforces refund window, single request per invoice, user ownership, admin reject/approve with Razorpay test refund & email daily cap', async () => {
    const admin = await makeUser({ role: 'ADMIN', email: 'admin-34b@example.org' });
    const buyer = await makeUser({ email: 'buyer-34b@example.org' });
    const stranger = await makeUser({ email: 'stranger-34b@example.org' });

    // Capture a real Pro checkout for buyer
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ id: 'order_ref_1', amount: 49900, currency: 'INR' })),
    );
    await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', buyer.token)
      .send({ provider: 'RAZORPAY', planCode: 'PRO', billingInterval: 'MONTHLY' })
      .expect(200);
    const capturePayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_ref_1',
            order_id: 'order_ref_1',
            amount: 49900,
            currency: 'INR',
            status: 'captured',
            notes: { userId: buyer.userId, planCode: 'PRO' },
          },
        },
      },
    });
    await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(capturePayload))
      .set('Content-Type', 'application/json')
      .send(capturePayload)
      .expect(200);

    const inv = await db.invoice.findFirstOrThrow({
      where: { userId: buyer.userId, providerPaymentId: 'pay_ref_1' },
    });

    // Old invoice outside LEGAL.refundWindowDays is rejected
    const expiredInv = await db.invoice.create({
      data: {
        userId: buyer.userId,
        invoiceNumber: 'JP-2026-880001',
        kind: 'SUBSCRIPTION',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 42288,
        taxRateBps: 1800,
        taxPaise: 7612,
        totalPaise: 49900,
        provider: 'RAZORPAY',
        providerPaymentId: 'pay_expired_1',
        periodStart: new Date(Date.now() - (LEGAL.refundWindowDays + 2) * 86_400_000),
        periodEnd: new Date(Date.now() + 20 * 86_400_000),
        lines: [{ description: 'Old', quantity: 1, unitAmountPaise: 49900, amountPaise: 49900 }],
        createdAt: new Date(Date.now() - (LEGAL.refundWindowDays + 2) * 86_400_000),
      },
    });
    const expiredErr = await api
      .post('/api/v1/billing/refund-requests')
      .set('Authorization', buyer.token)
      .send({ invoiceId: expiredInv.id, reason: 'Too late request' })
      .expect(409);
    expect(expiredErr.body.error.code).toBe('REFUND_WINDOW_EXPIRED');

    // Other user cannot request refund on buyer's invoice (404)
    await api
      .post('/api/v1/billing/refund-requests')
      .set('Authorization', stranger.token)
      .send({ invoiceId: inv.id, reason: 'Not my invoice' })
      .expect(404);

    // Buyer creates refund request -> REQUESTED + confirmation email
    const createdRes = await api
      .post('/api/v1/billing/refund-requests')
      .set('Authorization', buyer.token)
      .send({ invoiceId: inv.id, reason: 'Purchased wrong billing interval' })
      .expect(200);
    const created = RefundRequestItemSchema.parse(createdRes.body.data);
    expect(created.status).toBe('REQUESTED');
    expect(created.amountPaise).toBe(49900);
    await new Promise((r) => setTimeout(r, 20));
    expect(sendSystemEmailSpy).toHaveBeenCalledTimes(1);

    // Duplicate refund request for same invoice blocked (409)
    const dupErr = await api
      .post('/api/v1/billing/refund-requests')
      .set('Authorization', buyer.token)
      .send({ invoiceId: inv.id, reason: 'Duplicate attempt' })
      .expect(409);
    expect(dupErr.body.error.code).toBe('REFUND_ALREADY_REQUESTED');

    // Non-admin blocked from admin refund endpoints (403)
    await api.get('/api/v1/admin/billing/refund-requests').set('Authorization', buyer.token).expect(403);

    // Daily send cap respected: hit limit -> refund approval still succeeds, no extra email sent
    const utcDay = new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()),
    );
    await db.emailSendDaily.create({
      data: { day: utcDay, provider: 'brevo', count: env.EMAIL_DAILY_LIMIT },
    });
    sendSystemEmailSpy.mockClear();

    const rzpRefundFetch = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json({ id: 'rfnd_34b_1', status: 'pending', amount: 49900 })
        : Response.json({ entity: 'collection', count: 0, items: [] }),
    );
    vi.stubGlobal('fetch', rzpRefundFetch);

    const approveRes = await api
      .post(`/api/v1/admin/billing/refund-requests/${created.id}/decide`)
      .set('Authorization', admin.token)
      .send({ decision: 'APPROVED', note: 'Approved within 7-day policy' })
      .expect(200);
    expect(approveRes.body.data.status).toBe('APPROVED');
    expect(approveRes.body.data.providerRefundId).toBe('rfnd_34b_1');
    expect(approveRes.body.data.adminNote).toBe('Approved within 7-day policy');
    await new Promise((r) => setTimeout(r, 20));
    expect(sendSystemEmailSpy).not.toHaveBeenCalled();

    // Check Razorpay idempotency header was sent
    expect(rzpRefundFetch).toHaveBeenCalledTimes(2);
    const [refundUrl, refundInit] = rzpRefundFetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(refundUrl).toBe('https://api.razorpay.com/v1/payments/pay_ref_1/refund');
    expect((refundInit.headers as Record<string, string>)['X-Razorpay-Idempotency']).toBe(
      `jp-refund-${created.id}`,
    );

    // Credit note issued once and plan downgraded to FREE
    expect(await db.creditNote.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await db.invoice.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({
      status: 'REFUNDED',
    });
    expect(await db.subscription.findUniqueOrThrow({ where: { userId: buyer.userId } })).toMatchObject({
      planCode: 'FREE',
      status: 'CANCELED',
    });

    // Webhook refund.processed arriving AFTER admin approval promotes APPROVED -> REFUNDED with ZERO extra credit notes
    const refundWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: { id: 'rfnd_34b_1', payment_id: 'pay_ref_1', amount: 49900, currency: 'INR' },
        },
        payment: {
          entity: {
            id: 'pay_ref_1',
            amount: 49900,
            amount_refunded: 49900,
            status: 'refunded',
          },
        },
      },
    });
    const whRes = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(refundWh))
      .set('Content-Type', 'application/json')
      .send(refundWh)
      .expect(200);
    expect(whRes.body.data.duplicate).toBe(true);
    expect(await db.creditNote.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await db.refundRequest.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
      status: 'REFUNDED',
      providerRefundId: 'rfnd_34b_1',
    });

    // Admin rejection flow (under daily email cap -> sends rejection email)
    await db.emailSendDaily.deleteMany();
    const paidInv2 = await db.invoice.create({
      data: {
        userId: buyer.userId,
        invoiceNumber: 'JP-2026-880002',
        kind: 'CREDIT_PACK',
        status: 'PAID',
        planCode: 'FREE',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 8390,
        taxRateBps: 1800,
        taxPaise: 1510,
        totalPaise: 9900,
        provider: 'RAZORPAY',
        providerPaymentId: 'pay_reject_1',
        periodStart: new Date(),
        periodEnd: new Date(),
        lines: [{ description: 'Pack 50', quantity: 1, unitAmountPaise: 8390, amountPaise: 8390 }],
      },
    });
    const req2 = (
      await api
        .post('/api/v1/billing/refund-requests')
        .set('Authorization', buyer.token)
        .send({ invoiceId: paidInv2.id, reason: 'Changed my mind' })
        .expect(200)
    ).body.data;
    const rejRes = await api
      .post(`/api/v1/admin/billing/refund-requests/${req2.id}/decide`)
      .set('Authorization', admin.token)
      .send({ decision: 'REJECTED', note: 'Credits already consumed' })
      .expect(200);
    expect(rejRes.body.data.status).toBe('REJECTED');
    expect(rejRes.body.data.adminNote).toBe('Credits already consumed');
    await new Promise((r) => setTimeout(r, 20));
    expect(sendSystemEmailSpy).toHaveBeenCalledTimes(2);
  });

  it('handles refund.processed webhook arriving BEFORE admin approval safely without double credit notes or extra Razorpay call', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeUser();
    const inv = await db.invoice.create({
      data: {
        userId: buyer.userId,
        invoiceNumber: 'JP-2026-880009',
        kind: 'SUBSCRIPTION',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 42288,
        taxRateBps: 1800,
        taxPaise: 7612,
        totalPaise: 49900,
        provider: 'RAZORPAY',
        providerPaymentId: 'pay_race_1',
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
        lines: [{ description: 'Pro', quantity: 1, unitAmountPaise: 42288, amountPaise: 42288 }],
      },
    });
    await db.subscription.update({
      where: { userId: buyer.userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerPaymentId: 'pay_race_1',
      },
    });
    const reqRow = (
      await api
        .post('/api/v1/billing/refund-requests')
        .set('Authorization', buyer.token)
        .send({ invoiceId: inv.id, reason: 'Webhook arrives first test' })
        .expect(200)
    ).body.data;

    // Webhook arrives first
    const refundWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: { id: 'rfnd_race_1', payment_id: 'pay_race_1', amount: 49900, currency: 'INR' },
        },
      },
    });
    await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(refundWh))
      .set('Content-Type', 'application/json')
      .send(refundWh)
      .expect(200);
    expect(await db.creditNote.count({ where: { invoiceId: inv.id } })).toBe(1);

    // Admin approves afterwards -> finalizes without re-calling Razorpay or creating second credit note
    const gatewaySpy = vi.fn();
    vi.stubGlobal('fetch', gatewaySpy);
    const approveAfter = await api
      .post(`/api/v1/admin/billing/refund-requests/${reqRow.id}/decide`)
      .set('Authorization', admin.token)
      .send({ decision: 'APPROVED', note: 'Confirming already-processed refund' })
      .expect(200);
    expect(approveAfter.body.data.status).toBe('REFUNDED');
    expect(approveAfter.body.data.providerRefundId).toBe('rfnd_race_1');
    expect(approveAfter.body.data.adminNote).toBe('Confirming already-processed refund');
    expect(gatewaySpy).not.toHaveBeenCalled();
    expect(await db.creditNote.count({ where: { invoiceId: inv.id } })).toBe(1);
  });

  it('replays payment.captured, subscription.charged, subscription.cancelled, and refund.processed idempotently with zero second-pass mutations', async () => {
    const user = await makeUser();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ id: 'order_replay_1', amount: 49900, currency: 'INR' })),
    );
    await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', user.token)
      .send({ provider: 'RAZORPAY', planCode: 'PRO', billingInterval: 'MONTHLY' })
      .expect(200);

    // 1. payment.captured
    const cap = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_replay_cap',
            order_id: 'order_replay_1',
            amount: 49900,
            currency: 'INR',
            status: 'captured',
            notes: { userId: user.userId, planCode: 'PRO' },
          },
        },
      },
    });
    const cap1 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(cap))
      .set('Content-Type', 'application/json')
      .send(cap)
      .expect(200);
    expect(cap1.body.data.applied).toBe(true);
    const invCountAfterCap = await db.invoice.count({ where: { userId: user.userId } });
    const creditsAfterCap = (await db.usageCredit.findUniqueOrThrow({ where: { userId: user.userId } }))
      .aiCreditsRemaining;

    const cap2 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(cap))
      .set('Content-Type', 'application/json')
      .send(cap)
      .expect(200);
    expect(cap2.body.data.duplicate).toBe(true);
    expect(await db.invoice.count({ where: { userId: user.userId } })).toBe(invCountAfterCap);
    expect(
      (await db.usageCredit.findUniqueOrThrow({ where: { userId: user.userId } })).aiCreditsRemaining,
    ).toBe(creditsAfterCap);

    // 2. subscription.charged
    const subCharged = JSON.stringify({
      event: 'subscription.charged',
      payload: {
        subscription: {
          entity: {
            id: 'sub_replay_1',
            notes: { userId: user.userId, planCode: 'PRO', billingInterval: 'MONTHLY' },
          },
        },
        payment: {
          entity: {
            id: 'pay_replay_sub_1',
            amount: 49900,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    const ch1 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(subCharged))
      .set('Content-Type', 'application/json')
      .send(subCharged)
      .expect(200);
    expect(ch1.body.data.applied).toBe(true);
    const invCountAfterCh = await db.invoice.count({ where: { userId: user.userId } });

    const ch2 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(subCharged))
      .set('Content-Type', 'application/json')
      .send(subCharged)
      .expect(200);
    expect(ch2.body.data.duplicate).toBe(true);
    expect(await db.invoice.count({ where: { userId: user.userId } })).toBe(invCountAfterCh);

    // 3. refund.processed
    const refEvent = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_replay_1',
            payment_id: 'pay_replay_sub_1',
            amount: 49900,
            currency: 'INR',
          },
        },
      },
    });
    const rf1 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(refEvent))
      .set('Content-Type', 'application/json')
      .send(refEvent)
      .expect(200);
    expect(rf1.body.data.applied).toBe(true);
    const cnCountAfterRf = await db.creditNote.count({ where: { userId: user.userId } });

    const rf2 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(refEvent))
      .set('Content-Type', 'application/json')
      .send(refEvent)
      .expect(200);
    expect(rf2.body.data.duplicate).toBe(true);
    expect(await db.creditNote.count({ where: { userId: user.userId } })).toBe(cnCountAfterRf);

    // 4. subscription.cancelled (test on an active recurring sub)
    await db.subscription.update({
      where: { userId: user.userId },
      data: {
        planCode: 'PRO',
        status: 'ACTIVE',
        provider: 'RAZORPAY',
        providerSubscriptionId: 'sub_replay_1',
      },
    });
    const subCancel = JSON.stringify({
      event: 'subscription.cancelled',
      payload: {
        subscription: {
          entity: { id: 'sub_replay_1', notes: { userId: user.userId } },
        },
      },
    });
    const can1 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(subCancel))
      .set('Content-Type', 'application/json')
      .send(subCancel)
      .expect(200);
    expect(can1.body.data.applied).toBe(true);
    const evCountAfterCan = await db.billingEvent.count({ where: { userId: user.userId } });

    const can2 = await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(subCancel))
      .set('Content-Type', 'application/json')
      .send(subCancel)
      .expect(200);
    expect(can2.body.data.duplicate).toBe(true);
    expect(await db.billingEvent.count({ where: { userId: user.userId } })).toBe(evCountAfterCan);
  });
});
