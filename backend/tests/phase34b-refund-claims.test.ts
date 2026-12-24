import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { RefundRequestItemSchema } from '@jobpilot/shared';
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
  const email = overrides.email ?? `p34c-${id.slice(0, 8)}@example.org`;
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

type Gateway = {
  refunds: { id: string; amount: number; status: string; notes: unknown }[];
  posts: string[];
  cancels: { url: string; body: unknown }[];
};

/** A stateful Razorpay stub: refunds that were POSTed show up on the next GET. */
function stubRazorpay(options: { timeoutFirstPost?: boolean; failCancel?: boolean } = {}) {
  const gateway: Gateway = { refunds: [], posts: [], cancels: [] };
  let timedOut = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/subscriptions/')) {
        gateway.cancels.push({ url, body: JSON.parse(String(init?.body)) });
        return options.failCancel
          ? Response.json({ error: { description: 'gateway down' } }, { status: 500 })
          : Response.json({ status: 'cancelled' });
      }
      if (init?.method !== 'POST') {
        return Response.json({ entity: 'collection', items: gateway.refunds });
      }
      gateway.posts.push(url);
      const sent = JSON.parse(String(init.body)) as { amount: number; notes: unknown };
      const refund = {
        id: `rfnd_${randomUUID().slice(0, 12)}`,
        amount: sent.amount,
        status: 'processed',
        notes: sent.notes,
      };
      gateway.refunds.push(refund);
      if (options.timeoutFirstPost && !timedOut) {
        timedOut = true;
        throw new Error('timeout');
      }
      return Response.json(refund);
    }),
  );
  return gateway;
}

let invoiceSeq = 0;

async function makeRefundable(subscriptionId: string | null = null) {
  const buyer = await makeUser();
  const paymentId = `pay_${randomUUID().slice(0, 12)}`;
  const invoice = await db.invoice.create({
    data: {
      userId: buyer.userId,
      invoiceNumber: `JP-2026-77${String(++invoiceSeq).padStart(4, '0')}`,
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
      providerPaymentId: paymentId,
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
      providerPaymentId: paymentId,
      providerSubscriptionId: subscriptionId,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    },
  });
  const row = await db.refundRequest.create({
    data: {
      userId: buyer.userId,
      invoiceId: invoice.id,
      reason: 'Please refund',
      amountPaise: 49900,
      providerPaymentId: paymentId,
    },
  });
  return { ...buyer, invoice, paymentId, requestId: row.id };
}

const decide = (
  token: string,
  requestId: string,
  decision: 'APPROVED' | 'REJECTED' = 'APPROVED',
) =>
  api
    .post(`/api/v1/admin/billing/refund-requests/${requestId}/decide`)
    .set('Authorization', token)
    .send({ decision, note: 'Within policy' });

const webhook = (event: string, payload: object) => {
  const body = JSON.stringify({ event, payload });
  return api
    .post('/api/v1/billing/webhooks/razorpay')
    .set('x-razorpay-signature', signRazorpay(body))
    .set('Content-Type', 'application/json')
    .send(body)
    .expect(200);
};

const requestRow = (id: string) => db.refundRequest.findUniqueOrThrow({ where: { id } });
const approvals = (id: string) =>
  db.adminAuditEvent.count({ where: { action: 'billing.refund_approved', targetId: id } });

describe('Phase 34B review: refund claims and subscription cancel', () => {
  it('lets only one of two parallel approvals call Razorpay', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable();
    const gateway = stubRazorpay();

    const results = await Promise.all([
      decide(admin.token, buyer.requestId),
      decide(admin.token, buyer.requestId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(['REFUND_IN_PROGRESS', 'REFUND_ALREADY_DECIDED']).toContain(
      results.find((r) => r.status === 409)!.body.error.code,
    );
    expect(gateway.posts).toHaveLength(1);
    expect(await db.creditNote.count({ where: { invoiceId: buyer.invoice.id } })).toBe(1);
    expect((await requestRow(buyer.requestId)).status).toBe('REFUNDED');
    expect(await approvals(buyer.requestId)).toBe(1);
  });

  it('reuses a refund Razorpay already holds instead of posting another', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable();
    const gateway = stubRazorpay();
    gateway.refunds.push({ id: 'rfnd_existing', amount: 49900, status: 'processed', notes: [] });

    const res = await decide(admin.token, buyer.requestId).expect(200);
    expect(RefundRequestItemSchema.parse(res.body.data)).toMatchObject({
      status: 'REFUNDED',
      providerRefundId: 'rfnd_existing',
    });
    expect(gateway.posts).toHaveLength(0);
    expect(await db.creditNote.count({ where: { invoiceId: buyer.invoice.id } })).toBe(1);
  });

  it('recovers on retry after a timeout when Razorpay had already refunded', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable();
    const gateway = stubRazorpay({ timeoutFirstPost: true });

    const first = await decide(admin.token, buyer.requestId).expect(502);
    expect(first.body.error.code).toBe('RAZORPAY_REFUND_FAILED');
    expect((await requestRow(buyer.requestId)).status).toBe('FAILED');

    const retry = await decide(admin.token, buyer.requestId).expect(200);
    expect(retry.body.data.status).toBe('REFUNDED');
    expect(gateway.posts).toHaveLength(1);
    expect(await db.creditNote.count({ where: { invoiceId: buyer.invoice.id } })).toBe(1);
  });

  it('never overwrites a webhook-confirmed refund with FAILED', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return Response.json({ items: [] });
        // The refund lands and its webhook arrives while our own request is still failing.
        await webhook('refund.created', {
          refund: {
            entity: {
              id: 'rfnd_during_post',
              payment_id: buyer.paymentId,
              amount: 49900,
              currency: 'INR',
            },
          },
        });
        return Response.json({ error: { description: 'already refunded' } }, { status: 400 });
      }),
    );

    const res = await decide(admin.token, buyer.requestId).expect(200);
    expect(res.body.data.status).toBe('REFUNDED');
    expect((await requestRow(buyer.requestId)).status).toBe('REFUNDED');
    expect(await approvals(buyer.requestId)).toBe(1);
    expect(
      await db.adminAuditEvent.count({
        where: { action: 'billing.refund_failed', targetId: buyer.requestId },
      }),
    ).toBe(0);
  });

  it('retries a PROCESSING row only after 10 minutes and never rejects it', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable();
    const gateway = stubRazorpay();
    await db.refundRequest.update({
      where: { id: buyer.requestId },
      data: { status: 'PROCESSING' },
    });

    for (const decision of ['APPROVED', 'REJECTED'] as const) {
      const res = await decide(admin.token, buyer.requestId, decision).expect(409);
      expect(res.body.error.code).toBe('REFUND_IN_PROGRESS');
    }
    expect(gateway.posts).toHaveLength(0);

    await db.refundRequest.update({
      where: { id: buyer.requestId },
      data: { updatedAt: new Date(Date.now() - 11 * 60_000) },
    });
    await decide(admin.token, buyer.requestId, 'REJECTED').expect(409);
    const retry = await decide(admin.token, buyer.requestId).expect(200);
    expect(retry.body.data.status).toBe('REFUNDED');
    expect(gateway.posts).toHaveLength(1);
  });

  it('cancels the recurring subscription immediately and ignores a later charge', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable('sub_refunded_ok');
    const gateway = stubRazorpay();

    const res = await decide(admin.token, buyer.requestId).expect(200);
    expect(res.body.data.subscriptionCancelFailed).toBe(false);
    expect(gateway.cancels).toEqual([
      {
        url: 'https://api.razorpay.com/v1/subscriptions/sub_refunded_ok/cancel',
        body: { cancel_at_cycle_end: 0 },
      },
    ]);
    const sub = () => db.subscription.findUniqueOrThrow({ where: { userId: buyer.userId } });
    expect(await sub()).toMatchObject({ planCode: 'FREE', providerSubscriptionId: null });

    const charged = {
      subscription: {
        entity: {
          id: 'sub_refunded_ok',
          notes: { userId: buyer.userId, planCode: 'PRO', billingInterval: 'MONTHLY' },
        },
      },
      payment: {
        entity: { id: 'pay_after_refund', amount: 49900, currency: 'INR', status: 'captured' },
      },
    };
    const late = await webhook('subscription.charged', charged);
    expect(late.body.data).toMatchObject({ applied: false, conflict: true });
    expect((await webhook('subscription.charged', charged)).body.data.duplicate).toBe(true);
    expect(await sub()).toMatchObject({ planCode: 'FREE', status: 'CANCELED' });
    expect(
      await db.billingEvent.count({
        where: { userId: buyer.userId, kind: 'SUBSCRIPTION_CHARGE_AFTER_REFUND' },
      }),
    ).toBe(1);

    const queue = await api
      .get('/api/v1/admin/billing/refund-requests')
      .set('Authorization', admin.token)
      .expect(200);
    expect(
      queue.body.data.find(
        (r: { providerPaymentId: string }) => r.providerPaymentId === 'pay_after_refund',
      ),
    ).toMatchObject({
      status: 'REQUESTED',
      reason: 'Auto-flagged: subscription charged after a refund (refund due)',
    });
  });

  it('completes the refund and flags it when the subscription cancel fails', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const buyer = await makeRefundable('sub_refunded_stuck');
    stubRazorpay({ failCancel: true });

    const res = await decide(admin.token, buyer.requestId).expect(200);
    expect(res.body.data).toMatchObject({ status: 'REFUNDED', subscriptionCancelFailed: true });
    const sub = () => db.subscription.findUniqueOrThrow({ where: { userId: buyer.userId } });
    expect(await sub()).toMatchObject({
      planCode: 'FREE',
      providerSubscriptionId: 'sub_refunded_stuck',
    });
    expect(
      await db.adminAuditEvent.count({
        where: { action: 'billing.subscription_cancel_failed', targetId: buyer.requestId },
      }),
    ).toBe(1);

    await webhook('subscription.charged', {
      subscription: {
        entity: { id: 'sub_refunded_stuck', notes: { userId: buyer.userId, planCode: 'PRO' } },
      },
      payment: {
        entity: { id: 'pay_still_charging', amount: 49900, currency: 'INR', status: 'captured' },
      },
    });
    expect(await sub()).toMatchObject({ planCode: 'FREE', status: 'CANCELED' });

    // An admin cancels in the Razorpay dashboard: the webhook clears the warning.
    await webhook('subscription.cancelled', {
      subscription: { entity: { id: 'sub_refunded_stuck', notes: { userId: buyer.userId } } },
    });
    expect((await sub()).providerSubscriptionId).toBeNull();
    const queue = await api
      .get('/api/v1/admin/billing/refund-requests')
      .set('Authorization', admin.token)
      .expect(200);
    expect(
      queue.body.data.find((r: { id: string }) => r.id === buyer.requestId)
        .subscriptionCancelFailed,
    ).toBe(false);
  });

  it('cancels the subscription when the refund arrives only by webhook', async () => {
    const buyer = await makeRefundable('sub_dashboard_refund');
    const gateway = stubRazorpay();

    await webhook('refund.processed', {
      refund: {
        entity: {
          id: 'rfnd_dashboard',
          payment_id: buyer.paymentId,
          amount: 49900,
          currency: 'INR',
        },
      },
    });
    expect(gateway.cancels).toHaveLength(1);
    expect((await requestRow(buyer.requestId)).status).toBe('REFUNDED');
    expect(
      (await db.subscription.findUniqueOrThrow({ where: { userId: buyer.userId } }))
        .providerSubscriptionId,
    ).toBeNull();
  });
});
