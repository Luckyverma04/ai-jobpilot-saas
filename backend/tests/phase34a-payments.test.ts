import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';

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
  RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
  STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET,
  ADMIN_EMAILS: [...env.ADMIN_EMAILS],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.assign(env, origEnv);
  env.ADMIN_EMAILS = [...origEnv.ADMIN_EMAILS];
});

const api = request(createApp());
let seq = 0;

async function makeUser(role: 'USER' | 'ADMIN' = 'USER') {
  const email = `p34a-pay-${++seq}@example.com`;
  if (role === 'ADMIN' && !env.ADMIN_EMAILS.includes(email)) {
    env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email];
  }
  const user = await db.user.create({
    data: {
      email,
      passwordHash: '!',
      fullName: `Phase34A pay ${role}`,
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

describe('Stripe sells only monthly and yearly plans', () => {
  const stripeTestMode = () => {
    env.STRIPE_SECRET_KEY = 'sk_test_34a';
    env.STRIPE_WEBHOOK_SECRET = 'whsec_34a';
    env.ENABLE_LIVE_PAYMENTS = false;
  };

  it.each(['SPRINT', 'QUARTERLY'])('rejects a Stripe %s checkout before calling Stripe', async (billingInterval) => {
    stripeTestMode();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { token } = await makeUser();
    const response = await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', token)
      .send({ provider: 'STRIPE', planCode: 'PRO', billingInterval })
      .expect(400);
    expect(response.body.error.message).toBe(
      'Job Sprint and quarterly plans are paid through Razorpay.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['SPRINT', 'QUARTERLY', 'WEEKLY'])(
    'ignores and logs a Stripe payment for interval %s instead of storing Monthly',
    async (billingInterval) => {
      stripeTestMode();
      const { userId, token } = await makeUser();
      await api.get('/api/v1/billing/overview').set('Authorization', token).expect(200);
      const warn = vi.spyOn(logger, 'warn');
      const raw = JSON.stringify({
        id: 'evt_interval_' + billingInterval,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_interval_' + billingInterval,
            payment_status: 'paid',
            invoice: 'in_interval_' + billingInterval,
            client_reference_id: userId,
            subscription: 'sub_interval_' + billingInterval,
            metadata: { userId, planCode: 'PRO', billingInterval },
          },
        },
      });
      const ts = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET!)
        .update(ts + '.' + raw)
        .digest('hex');
      const response = await api
        .post('/api/v1/billing/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', `t=${ts},v1=${signature}`)
        .send(raw)
        .expect(200);
      expect(JSON.stringify(response.body)).toContain('"ignored":true');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ billingInterval }),
        'Stripe payment ignored: unsupported billing interval',
      );
      expect(await db.invoice.count({ where: { userId } })).toBe(0);
      const sub = await db.subscription.findUnique({ where: { userId } });
      expect(sub?.planCode ?? 'FREE').toBe('FREE');
    },
  );
});

describe('A Sprint order paid late never replaces a running plan', () => {
  const keys = () => {
    env.RAZORPAY_KEY_ID = 'rzp_test_conflict';
    env.RAZORPAY_KEY_SECRET = 'secret_conflict';
    env.RAZORPAY_WEBHOOK_SECRET = 'whsec_conflict';
    env.ENABLE_LIVE_PAYMENTS = false;
    env.ENABLE_BILLING_SANDBOX = true;
  };
  const stubRazorpay = (orderId: string, paymentId: string) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/orders')
            ? { id: orderId, amount: 29900, currency: 'INR' }
            : {
                id: paymentId,
                order_id: orderId,
                amount: 29900,
                currency: 'INR',
                status: 'captured',
              },
        ),
      ),
    );
  const createOrder = async (token: string, orderId: string, paymentId: string) => {
    stubRazorpay(orderId, paymentId);
    await api
      .post('/api/v1/billing/checkout')
      .set('Authorization', token)
      .send({ provider: 'RAZORPAY', planCode: 'PRO', billingInterval: 'SPRINT' })
      .expect(200);
  };
  const verify = async (token: string, orderId: string, paymentId: string) => {
    stubRazorpay(orderId, paymentId);
    const signature = createHmac('sha256', env.RAZORPAY_KEY_SECRET!)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    await api
      .post('/api/v1/billing/razorpay/verify')
      .set('Authorization', token)
      .send({ orderId, paymentId, signature, planCode: 'PRO' })
      .expect(200);
  };
  const webhook = async (orderId: string, paymentId: string) => {
    const raw = JSON.stringify({
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: orderId,
            amount: 29900,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    await api
      .post('/api/v1/billing/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set(
        'X-Razorpay-Signature',
        createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET!).update(raw).digest('hex'),
      )
      .send(raw)
      .expect(200);
  };
  const snapshot = async (userId: string) => ({
    sub: await db.subscription.findUniqueOrThrow({ where: { userId } }),
    credit: await db.usageCredit.findUniqueOrThrow({ where: { userId } }),
    invoices: await db.invoice.findMany({ where: { userId, billingInterval: 'SPRINT' } }),
    conflicts: await db.billingEvent.findMany({
      where: { userId, kind: 'SPRINT_PAYMENT_CONFLICT' },
    }),
    notices: await db.notification.findMany({
      where: {
        userId,
        body: 'Your Job Sprint payment arrived after your plan started; we will refund it.',
      },
    }),
  });

  it.each(['verify', 'webhook'])(
    'records a conflict once when %s arrives first, and replays change nothing',
    async (first) => {
      keys();
      const { userId, token } = await makeUser();
      const orderId = 'order_late_' + first;
      const paymentId = 'pay_late_' + first;
      await createOrder(token, orderId, paymentId);
      await db.subscription.update({
        where: { userId },
        data: {
          planCode: 'PRO',
          billingInterval: 'MONTHLY',
          provider: 'RAZORPAY',
          providerSubscriptionId: 'sub_late_' + first,
          currentPeriodEnd: new Date(Date.now() + 25 * 86_400_000),
        },
      });
      const before = await snapshot(userId);
      const pay = [() => verify(token, orderId, paymentId), () => webhook(orderId, paymentId)];
      if (first === 'webhook') pay.reverse();
      await pay[0]!();
      const once = await snapshot(userId);
      await pay[1]!();
      await webhook(orderId, paymentId);
      await verify(token, orderId, paymentId);
      const after = await snapshot(userId);

      expect(once.sub).toMatchObject({
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        providerSubscriptionId: 'sub_late_' + first,
        currentPeriodEnd: before.sub.currentPeriodEnd,
      });
      expect(once.credit.aiCreditsRemaining).toBe(before.credit.aiCreditsRemaining);
      expect(once.invoices).toHaveLength(1);
      expect(once.invoices[0]!.totalPaise).toBe(29900);
      expect(once.conflicts).toHaveLength(1);
      expect(once.conflicts[0]!.description).toContain(paymentId);
      expect(once.notices).toHaveLength(1);
      expect(after).toEqual(once);
    },
  );

  it('still extends with an extension order but not with a second fresh order', async () => {
    keys();
    const { userId, token } = await makeUser();
    await createOrder(token, 'order_first', 'pay_first');
    await createOrder(token, 'order_second', 'pay_second');
    await verify(token, 'order_first', 'pay_first');
    const started = await snapshot(userId);

    await verify(token, 'order_second', 'pay_second');
    const doubled = await snapshot(userId);
    expect(doubled.sub.currentPeriodEnd).toEqual(started.sub.currentPeriodEnd);
    expect(doubled.sub.providerOrderId).toBe('order_first');
    expect(doubled.conflicts).toHaveLength(1);

    await createOrder(token, 'order_extend', 'pay_extend');
    await verify(token, 'order_extend', 'pay_extend');
    const extended = await snapshot(userId);
    const added =
      extended.sub.currentPeriodEnd!.getTime() - started.sub.currentPeriodEnd!.getTime();
    expect(added / 86_400_000).toBeCloseTo(30, 1);
    expect(extended.conflicts).toHaveLength(1);
  });
});
