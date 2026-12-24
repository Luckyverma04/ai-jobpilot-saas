import { readFileSync, readdirSync } from 'node:fs';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { INR_AMOUNTS_PAISE } from '@jobpilot/shared';
import {
  releaseCredits,
  releaseStaleReservations,
  reserveCredits,
  settleCredits,
} from '../src/modules/billing/ledger.js';
import { coach as runCoach } from '../src/modules/ai/coach.js';
import { runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';
import { allowPersonalAi, removeProvider } from './aiPrivacyHarness.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));
const completion = vi.hoisted(() => vi.fn());
vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: completion } };
  },
}));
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
afterEach(() => {
  vi.unstubAllGlobals();
  env.STRIPE_SECRET_KEY = '';
});
const api = request(createApp());
const billing = '/api/v1/billing/';
let counter = 0;
// Accounts are minted directly: signup is rate limited and not under test here.
async function account(overrides: Record<string, unknown> = {}) {
  const user = await db.user.create({
    data: {
      email: `safeguard-${++counter}@example.org`,
      passwordHash: '!',
      fullName: 'Test User',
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
  const userId = user.id;
  const token =
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: userId,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    });
  await api.get(billing + 'overview').set('Authorization', token).expect(200); // initialises rows
  if (Object.keys(overrides).length)
    await db.subscription.update({ where: { userId }, data: overrides });
  return { userId, token };
}
const stripeSub = (id: string) => ({
  planCode: 'PRO',
  status: 'ACTIVE',
  provider: 'STRIPE',
  providerSubscriptionId: id,
  currentPeriodEnd: new Date(Date.now() + 20 * 86400000),
});
const stripeCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter(([url]) => String(url).startsWith('https://api.stripe.com/'));

// ---------------------------------------------------------------- B1: account deletion
it('cancels an active Stripe subscription once, then deletes the account', async () => {
  const { userId, token } = await account(stripeSub('sub_del_1'));
  env.STRIPE_SECRET_KEY = 'sk_test_fixture';
  const gateway = vi.fn(async () => Response.json({ id: 'sub_del_1', status: 'canceled' }));
  vi.stubGlobal('fetch', gateway);
  await api.delete('/api/v1/profile/account').set('Authorization', token).expect(200);
  expect(stripeCalls(gateway)).toHaveLength(1);
  const [url, init] = gateway.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://api.stripe.com/v1/subscriptions/sub_del_1');
  expect(init.method).toBe('DELETE');
  expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk_test_fixture');
  expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).deletedAt).not.toBeNull();
  expect(await db.subscription.count({ where: { userId } })).toBe(0);
});
it('treats an already-missing Stripe subscription as canceled', async () => {
  const { userId, token } = await account(stripeSub('sub_gone'));
  env.STRIPE_SECRET_KEY = 'sk_test_fixture';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: { code: 'resource_missing' } }, { status: 404 })),
  );
  await api.delete('/api/v1/profile/account').set('Authorization', token).expect(200);
  expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).deletedAt).not.toBeNull();
});
it('keeps every record when Stripe cancellation fails or Stripe is unconfigured', async () => {
  const { userId, token } = await account(stripeSub('sub_fail'));
  await db.userSkill.create({ data: { userId, name: 'SQL' } });
  const intact = async () => {
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).deletedAt).toBeNull();
    expect(await db.subscription.count({ where: { userId } })).toBe(1);
    expect(await db.usageCredit.count({ where: { userId } })).toBe(1);
    expect(await db.userSkill.count({ where: { userId } })).toBe(1);
  };
  env.STRIPE_SECRET_KEY = 'sk_test_fixture';
  const failing = vi.fn(async () => Response.json({ error: { code: 'api_error' } }, { status: 500 }));
  vi.stubGlobal('fetch', failing);
  const res = await api.delete('/api/v1/profile/account').set('Authorization', token).expect(502);
  expect(res.body.error.code).toBe('SUBSCRIPTION_CANCEL_FAILED');
  await intact();
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('network'))));
  await api.delete('/api/v1/profile/account').set('Authorization', token).expect(502);
  await intact();
  env.STRIPE_SECRET_KEY = '';
  const unconfigured = vi.fn();
  vi.stubGlobal('fetch', unconfigured);
  const none = await api.delete('/api/v1/profile/account').set('Authorization', token).expect(502);
  expect(none.body.error.code).toBe('SUBSCRIPTION_CANCEL_FAILED');
  expect(unconfigured).not.toHaveBeenCalled();
  await intact();
});
it('makes no Stripe call when deleting Razorpay, complimentary or free accounts', async () => {
  env.STRIPE_SECRET_KEY = 'sk_test_fixture';
  const gateway = vi.fn();
  vi.stubGlobal('fetch', gateway);
  const cases = [
    { planCode: 'PRO', provider: 'RAZORPAY', providerSubscriptionId: null },
    { ...stripeSub('sub_comp'), complimentary: true },
    {},
  ];
  for (const overrides of cases) {
    const { userId, token } = await account(overrides);
    await api.delete('/api/v1/profile/account').set('Authorization', token).expect(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).deletedAt).not.toBeNull();
  }
  expect(gateway).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- B1: POST /billing/cancel
it('schedules cancellation at period end idempotently for the caller only', async () => {
  const owner = await account(stripeSub('sub_cancel_1'));
  const other = await account();
  env.STRIPE_SECRET_KEY = 'sk_test_fixture';
  const end = Math.floor(Date.now() / 1000) + 20 * 86400;
  const gateway = vi.fn(async () =>
    Response.json({ id: 'sub_cancel_1', cancel_at_period_end: true, current_period_end: end }),
  );
  vi.stubGlobal('fetch', gateway);
  const cancel = (token: string) =>
    api.post(billing + 'cancel').set('Authorization', token).send({});
  await api.post(billing + 'cancel').send({}).expect(401);
  // Another account has nothing to cancel and can never touch the owner's subscription.
  expect((await cancel(other.token).expect(409)).body.error.code).toBe('NO_CANCELABLE_SUBSCRIPTION');
  expect(gateway).not.toHaveBeenCalled();
  const first = await cancel(owner.token).expect(200);
  expect(first.body.data).toEqual({
    cancelAtPeriodEnd: true,
    currentPeriodEnd: new Date(end * 1000).toISOString(),
  });
  const [url, init] = gateway.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://api.stripe.com/v1/subscriptions/sub_cancel_1');
  expect(init.method).toBe('POST');
  expect(String(init.body)).toBe('cancel_at_period_end=true');
  await cancel(owner.token).expect(200); // repeat
  const events = await db.billingEvent.findMany({
    where: { userId: owner.userId, kind: 'CANCEL_REQUESTED' },
  });
  expect(events).toHaveLength(1);
  expect(events[0]!.delta).toBe(0);
  // Downgrade is left to the webhook.
  expect(await db.subscription.findUniqueOrThrow({ where: { userId: owner.userId } })).toMatchObject({
    planCode: 'PRO',
    status: 'ACTIVE',
  });
  expect(await db.billingEvent.count({ where: { userId: other.userId, kind: 'CANCEL_REQUESTED' } })).toBe(0);
});
it('rejects cancellation for free, complimentary and Job Sprint plans, cancels Razorpay order/subscription plans, and surfaces gateway failures', async () => {
  env.STRIPE_SECRET_KEY = 'sk_test_fixture';
  env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
  env.RAZORPAY_KEY_SECRET = 'rzp_secret_fixture';
  const gateway = vi.fn();
  vi.stubGlobal('fetch', gateway);
  for (const overrides of [
    {},
    { ...stripeSub('sub_comp_2'), complimentary: true },
    {
      planCode: 'PRO',
      provider: 'RAZORPAY',
      providerSubscriptionId: null,
      billingInterval: 'SPRINT',
    },
  ]) {
    const { token } = await account(overrides);
    expect(
      (await api.post(billing + 'cancel').set('Authorization', token).send({}).expect(409)).body.error
        .code,
    ).toBe('NO_CANCELABLE_SUBSCRIPTION');
  }
  expect(gateway).not.toHaveBeenCalled();

  // Order-based Razorpay monthly plan stops renewal without calling external subscription API
  const rzpOrderUser = await account({
    planCode: 'PRO',
    provider: 'RAZORPAY',
    providerSubscriptionId: null,
    billingInterval: 'MONTHLY',
    currentPeriodEnd: new Date(Date.now() + 15 * 86_400_000),
  });
  const rzpOrderRes = await api
    .post(billing + 'cancel')
    .set('Authorization', rzpOrderUser.token)
    .send({})
    .expect(200);
  expect(rzpOrderRes.body.data.cancelAtPeriodEnd).toBe(true);
  expect(gateway).not.toHaveBeenCalled();

  // Recurring Razorpay subscription calls cancel_at_cycle_end: 1
  const rzpSubUser = await account({
    planCode: 'PRO',
    provider: 'RAZORPAY',
    providerSubscriptionId: 'sub_rzp_safeguard_1',
    billingInterval: 'MONTHLY',
    currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000),
  });
  const rzpEnd = Math.floor(Date.now() / 1000) + 20 * 86_400;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ id: 'sub_rzp_safeguard_1', current_end: rzpEnd })),
  );
  const rzpSubRes = await api
    .post(billing + 'cancel')
    .set('Authorization', rzpSubUser.token)
    .send({})
    .expect(200);
  expect(rzpSubRes.body.data.cancelAtPeriodEnd).toBe(true);

  const { token, userId } = await account(stripeSub('sub_cancel_fail'));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 500 })));
  const res = await api.post(billing + 'cancel').set('Authorization', token).send({}).expect(502);
  expect(res.body.error.code).toBe('SUBSCRIPTION_CANCEL_FAILED');
  expect(await db.billingEvent.count({ where: { userId, kind: 'CANCEL_REQUESTED' } })).toBe(0);
});

// ---------------------------------------------------------------- B2: webhooks for erased accounts
function signedStripe(payload: object) {
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET!).update(ts + '.' + body).digest('hex');
  return api
    .post(billing + 'webhooks/stripe')
    .set('Stripe-Signature', `t=${ts},v1=${sig}`)
    .set('Content-Type', 'application/json')
    .send(body);
}
function signedRazorpay(payload: object) {
  const body = JSON.stringify(payload);
  const sig = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET!).update(body).digest('hex');
  return api
    .post(billing + 'webhooks/razorpay')
    .set('X-Razorpay-Signature', sig)
    .set('Content-Type', 'application/json')
    .send(body);
}
it('acknowledges but ignores webhooks for erased accounts without writing anything', async () => {
  env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_123456';
  env.RAZORPAY_WEBHOOK_SECRET = 'rp_webhook_secret_123456';
  const { userId, token } = await account();
  await api.delete('/api/v1/profile/account').set('Authorization', token).expect(200);
  const snapshot = async () => ({
    events: await db.billingEvent.count({ where: { userId } }),
    subscriptions: await db.subscription.count({ where: { userId } }),
    credits: await db.usageCredit.count({ where: { userId } }),
    notifications: await db.notification.count({ where: { userId } }),
  });
  const before = await snapshot();
  expect(before.subscriptions + before.credits).toBe(0);
  const meta = { userId, planCode: 'PRO' };
  const stripe = [
    {
      id: 'evt_del_checkout',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          payment_status: 'paid',
          client_reference_id: userId,
          subscription: 'sub_erased',
          invoice: 'in_erased',
          metadata: meta,
        },
      },
    },
    {
      id: 'evt_del_invoice',
      type: 'invoice.paid',
      data: { object: { id: 'in_2', subscription: 'sub_erased', paid: true, metadata: meta } },
    },
    {
      id: 'evt_del_failed',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_3', subscription: 'sub_erased', metadata: meta } },
    },
    {
      id: 'evt_del_refund',
      type: 'charge.refunded',
      data: { object: { id: 'ch_1', payment_intent: 'pi_erased', refunded: true, metadata: meta } },
    },
    {
      id: 'evt_del_sub',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_erased', metadata: meta } },
    },
  ];
  for (const payload of stripe) {
    const res = await signedStripe(payload).expect(200);
    expect(res.body.data).toEqual({ received: true, ignored: true });
  }
  const captured = {
    id: 'pay_erased',
    order_id: 'order_erased',
    amount: INR_AMOUNTS_PAISE.PRO,
    currency: 'INR',
    status: 'captured',
    notes: meta,
  };
  const razorpay = [
    {
      event: 'payment.captured',
      payload: { payment: { entity: captured }, subscription: { entity: { id: 'sub_rp_erased' } } },
    },
    { event: 'payment.failed', payload: { payment: { entity: captured } } },
    {
      event: 'payment.refunded',
      payload: { payment: { entity: { ...captured, status: 'refunded' } } },
    },
    {
      event: 'subscription.cancelled',
      payload: { subscription: { entity: { id: 'sub_rp_erased', notes: meta } } },
    },
  ];
  for (const payload of razorpay) {
    const res = await signedRazorpay(payload).expect(200);
    expect(res.body.data).toEqual({ received: true, ignored: true });
  }
  expect(await snapshot()).toEqual(before);
  // Signature verification still comes first.
  await api
    .post(billing + 'webhooks/stripe')
    .set('Stripe-Signature', 't=1,v1=bad')
    .set('Content-Type', 'application/json')
    .send('{}')
    .expect(400);
});

// ---------------------------------------------------------------- B3: credit reservations
async function funded(credits: number) {
  const { userId, token } = await account({ planCode: 'PRO' });
  await db.usageCredit.update({
    where: { userId },
    data: { aiCreditsRemaining: credits, monthlyUsed: 100 - credits, bonusRemaining: 0 },
  });
  await db.subscription.update({
    where: { userId },
    data: { currentPeriodEnd: new Date(Date.now() + 20 * 86400000) },
  });
  return { userId, token };
}
const balance = async (userId: string) =>
  (await db.usageCredit.findUniqueOrThrow({ where: { userId } })).aiCreditsRemaining;
const ledger = (userId: string, key: string) =>
  db.aiOperationLedger.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } });
const opts = (key: string) => ({ idempotencyKey: key, operation: 'TEST', description: 'Test op' });

it('reserves, settles and releases credits exactly, splitting bonus and monthly portions', async () => {
  const { userId } = await funded(3);
  await db.usageCredit.update({
    where: { userId },
    data: { aiCreditsRemaining: 3, monthlyUsed: 99, bonusRemaining: 2 },
  });
  expect(await reserveCredits(userId, 2, opts('k1'))).toEqual({ reserved: true, existing: false });
  expect(await balance(userId)).toBe(1);
  expect(await ledger(userId, 'k1')).toMatchObject({ status: 'RESERVED', creditsCharged: 2 });
  // Repeating the same key never double-charges.
  expect(await reserveCredits(userId, 2, opts('k1'))).toEqual({ reserved: true, existing: true });
  expect(await balance(userId)).toBe(1);
  expect(await reserveCredits(userId, 2, opts('k2'))).toEqual({ reserved: false });
  expect(await ledger(userId, 'k2')).toBeNull();
  expect(await releaseCredits(userId, 'k1')).toBe(true);
  expect(await db.usageCredit.findUniqueOrThrow({ where: { userId } })).toMatchObject({
    aiCreditsRemaining: 3,
    monthlyUsed: 99,
    bonusRemaining: 2,
  });
  expect(await releaseCredits(userId, 'k1')).toBe(false); // no-op
  expect(await balance(userId)).toBe(3);
  expect((await ledger(userId, 'k1'))!.status).toBe('RELEASED');
  expect(await db.billingEvent.count({ where: { userId, kind: 'AI_REFUND', delta: 2 } })).toBe(1);
  // A released key can be reserved again, then settled.
  expect(await reserveCredits(userId, 1, opts('k1'))).toEqual({ reserved: true, existing: false });
  expect(await settleCredits(userId, 'k1', { vendor: 'v', model: 'm' })).toBe(true);
  expect(await settleCredits(userId, 'k1')).toBe(false);
  expect(await releaseCredits(userId, 'k1')).toBe(false); // CHARGED is never refunded
  expect(await ledger(userId, 'k1')).toMatchObject({ status: 'CHARGED', vendor: 'v', model: 'm' });
  expect(await balance(userId)).toBe(2);
});
it('cannot settle or release another user\'s reservation', async () => {
  const a = await funded(5);
  const b = await funded(5);
  await reserveCredits(a.userId, 1, opts('shared-key'));
  expect(await settleCredits(b.userId, 'shared-key')).toBe(false);
  expect(await releaseCredits(b.userId, 'shared-key')).toBe(false);
  expect(await balance(a.userId)).toBe(4);
  expect(await balance(b.userId)).toBe(5);
  expect((await ledger(a.userId, 'shared-key'))!.status).toBe('RESERVED');
});
it('releases stale reservations through the maintenance cycle', async () => {
  const { userId } = await funded(4);
  await reserveCredits(userId, 1, opts('old'));
  await reserveCredits(userId, 1, opts('fresh'));
  await db.aiOperationLedger.update({
    where: { userId_idempotencyKey: { userId, idempotencyKey: 'old' } },
    data: { reservedAt: new Date(Date.now() - 16 * 60000) },
  });
  expect(await balance(userId)).toBe(2);
  const run = await runMaintenanceCycle({ trigger: 'test', deadlineMs: 60000 });
  expect(run.result?.reservations.released).toBeGreaterThanOrEqual(1);
  expect((await ledger(userId, 'old'))!.status).toBe('RELEASED');
  expect((await ledger(userId, 'fresh'))!.status).toBe('RESERVED');
  expect(await balance(userId)).toBe(3);
  expect(await releaseStaleReservations()).toBe(0);
});

it('lets exactly one of ten parallel coach requests call the provider with one credit', async () => {
  const { userId, token } = await funded(1);
  const source = await db.jobSource.create({
    data: { type: 'GREENHOUSE', name: 'Board', baseUrl: 'https://example.org/job' },
  });
  const job = await db.job.create({
    data: {
      sourceId: source.id,
      sourcePlatform: 'GREENHOUSE',
      title: 'Engineer',
      description: '',
      location: 'Remote',
      skills: ['SQL', 'Java'],
      externalId: 'coach-1',
      fingerprint: 'coach-test',
      jobUrl: 'https://example.org/job',
      applyUrl: 'https://example.org/job',
    },
  });
  await db.userSkill.createMany({ data: ['sql', 'JavaScript'].map((name) => ({ userId, name })) });
  await api.post('/api/v1/matches/score').set('Authorization', token).send({}).expect(200);
  expect(await db.jobMatch.count({ where: { userId, jobId: job.id } })).toBe(1);
  await db.usageCredit.update({ where: { userId }, data: { aiCreditsRemaining: 1, monthlyUsed: 99 } });
  const prev = {
    key: env.OPENAI_API_KEY,
    paid: env.ENABLE_PAID_AI_PROVIDERS,
    budget: env.OPENAI_DAILY_BUDGET,
  };
  env.OPENAI_API_KEY = 'mock';
  // Personal data: consent plus an approved stored credential.
  await allowPersonalAi(db, [userId], 'openai', { key: 'mock' });
  env.ENABLE_PAID_AI_PROVIDERS = true;
  env.OPENAI_DAILY_BUDGET = 20;
  const pick = {
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify({ index: 0, focus: 'gap' }) } },
    ],
  };
  const coach = () => api.post('/api/v1/coach').set('Authorization', token).send({ topic: 'skills' });
  try {
    completion.mockReset();
    completion.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return pick;
    });
    const responses = await Promise.all(Array.from({ length: 10 }, () => coach()));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(completion).toHaveBeenCalledTimes(1);
    expect(responses.filter((r) => r.body.data.mode === 'guided')).toHaveLength(1);
    expect(await balance(userId)).toBe(0);
    expect(
      await db.aiOperationLedger.count({ where: { userId, operation: 'CAREER_COACH', status: 'CHARGED' } }),
    ).toBe(1);

    // Provider failure refunds the reservation and releases the ledger row.
    await db.usageCredit.update({ where: { userId }, data: { aiCreditsRemaining: 1, monthlyUsed: 99 } });
    completion.mockReset();
    completion.mockRejectedValue(new Error('quota'));
    expect((await runCoach(userId, { topic: 'skills' })).mode).toBe('local'); // HTTP throttle is exhausted
    expect(completion).toHaveBeenCalled(); // the provider layer may retry
    expect(await balance(userId)).toBe(1);
    expect(
      await db.aiOperationLedger.count({ where: { userId, operation: 'CAREER_COACH', status: 'RELEASED' } }),
    ).toBe(1);
  } finally {
    env.OPENAI_API_KEY = prev.key;
    await removeProvider(db, 'openai');
    env.ENABLE_PAID_AI_PROVIDERS = prev.paid;
    env.OPENAI_DAILY_BUDGET = prev.budget;
  }
}, 60000);
