import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));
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
const api = request(createApp());
const auth = '/api/v1/auth/';

const password = 'test-only-password';
const signup = (email: string) =>
  api
    .post(auth + 'signup')
    .send({ email, fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);

import { createHmac } from 'node:crypto';
import { BillingOverviewSchema, DeploymentReadinessSchema } from '@jobpilot/shared';
import { env } from '../src/config/env.js';
import { debit } from '../src/modules/billing/ledger.js';
import { serial } from '../src/modules/applications/applications.service.js';
const path = '/api/v1/billing/';
it('isolates grants, debits, daily resets and monthly allowances', async () => {
  const first = (await signup('billing-a@example.org')).body.data;
  const second = (await signup('billing-b@example.org')).body.data;
  const userId = first.user.id,
    where = { userId },
    a = 'Bearer ' + first.accessToken,
    b = 'Bearer ' + second.accessToken;
  const overview = async (token = a) =>
    BillingOverviewSchema.parse(
      (
        await api
          .get(path + 'overview')
          .set('Authorization', token)
          .expect(200)
      ).body.data,
    );
  const post = (target: string, body = {}, token = a) =>
    api
      .post(path + target)
      .set('Authorization', token)
      .send(body);
  const plan = (planCode: string) => post('change-plan', { planCode });
  const grant = (amount: number) => post('credits/topup', { amount });
  await api.get(path + 'overview').expect(401);
  await plan('PRO').expect(403);
  await grant(5).expect(403);
  await post('quota/reset-daily').expect(403);
  await db.user.updateMany({
    where: { id: { in: [userId, second.user.id] } },
    data: { emailVerified: true },
  });
  expect((await overview()).usage).toMatchObject({
    aiCreditsRemaining: 3,
    maxApplicationsPerDay: 10,
  });
  const other = await overview(b);
  await api
    .get(path + 'overview?userId=' + userId)
    .set('Authorization', b)
    .expect(400);
  await post('change-plan', { planCode: 'SCALE', userId }, b).expect(400);
  await post('credits/topup', { userId, amount: 1 }, b).expect(400);
  await post('quota/reset-daily', { userId }, b).expect(400);
  for (const n of [0, -1, 1001, 1.2]) await grant(n).expect(400);
  await plan('ADMIN').expect(400);
  await api
    .put('/api/v1/job-preferences')
    .set('Authorization', a)
    .send({ maxApplicationsPerDay: 11 })
    .expect(400);
  expect((await plan('PRO').expect(200)).body.data.usage).toMatchObject({
    aiCreditsRemaining: 100,
    maxApplicationsPerDay: 30,
  });
  await Promise.all([grant(5).expect(200), grant(6).expect(200)]);
  expect(await serial(userId, (tx) => debit(tx, userId, 102, 'Test usage'))).toBe(true);
  expect(await serial(userId, (tx) => debit(tx, userId, 10, 'Unavailable'))).toBe(false);
  expect((await plan('FREE').expect(200)).body.data.usage.aiCreditsRemaining).toBe(9);
  expect((await plan('PRO').expect(200)).body.data.usage.aiCreditsRemaining).toBe(9);
  await db.usageCredit.update({ where, data: { dailyApplicationsUsed: 7 } });
  expect((await post('quota/reset-daily').expect(200)).body.data.usage.dailyApplicationsUsed).toBe(
    0,
  );
  await db.subscription.update({ where, data: { currentPeriodEnd: new Date(0) } });
  const renewed = await overview();
  expect(renewed.usage.aiCreditsRemaining).toBe(109);
  expect(renewed.recentCreditEvents.some((e) => e.kind === 'AI_USAGE' && e.delta === -102)).toBe(
    true,
  );
  expect(await overview(b)).toEqual(other);
  const original = env.NODE_ENV;
  try {
    env.NODE_ENV = 'production';
    await grant(5).expect(403);
    await plan('SCALE').expect(403);
    await post('quota/reset-daily').expect(403);
    expect((await overview()).sandbox).toBe(false);
  } finally {
    env.NODE_ENV = original;
  }
}, 45000);
it('reports readiness and rejects unsafe requests without reflecting secrets', async () => {
  for (const alias of ['/health', '/api/health', '/api/v1/health'])
    await api.get(alias).expect(200);
  const res = await api.get('/ready').set('X-Request-Id', 'secret').expect(503);
  const ready = DeploymentReadinessSchema.parse(res.body.data);
  expect(ready.databaseConfigured).toBe(false);
  expect(res.text).not.toContain('secret');
  expect(res.text).not.toContain(env.JWT_ACCESS_SECRET);
  expect(res.headers['x-frame-options']).toBe('DENY');
  expect(res.headers['x-powered-by']).toBeUndefined();
  await api
    .post(path + 'change-plan')
    .set('Origin', 'https://evil.example')
    .send({})
    .expect(403);
  const oversized = await api
    .post(path + 'change-plan')
    .send({ secret: 'x'.repeat(1050000) })
    .expect(413);
  expect(oversized.text).not.toContain('secret');
});
it('verifies Stripe and Razorpay webhook signatures and applies plan updates idempotently', async () => {
  const user = (await signup('pay@example.org')).body.data;
  const userId = user.user.id;
  const token = 'Bearer ' + user.accessToken;
  await db.user.update({ where: { id: userId }, data: { emailVerified: true } });

  const prev = {
    STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
    RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
    STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET,
    RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
  };
  env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_123456';
  env.RAZORPAY_WEBHOOK_SECRET = 'rp_webhook_secret_123456';
  env.RAZORPAY_KEY_SECRET = 'rp_key_secret_123456';
  try {
    env.STRIPE_SECRET_KEY = 'sk_test_fixture';
    env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
    const captured = {
      id: 'pay_rp_1',
      order_id: 'order_rp_1',
      amount: 399900,
      currency: 'INR',
      status: 'captured',
    };
    const gateway = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/test' }),
      )
      .mockResolvedValueOnce(Response.json({ id: 'order_rp_1', amount: 399900, currency: 'INR' }))
      .mockResolvedValueOnce(Response.json(captured));
    vi.stubGlobal('fetch', gateway);
    for (const [provider, planCode] of [
      ['STRIPE', 'PRO'],
      ['RAZORPAY', 'SCALE'],
    ])
      await api
        .post(path + 'checkout')
        .set('Authorization', token)
        .send({ provider, planCode })
        .expect(200);
    const stripeEvent = JSON.stringify({
      id: 'evt_stripe_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_1',
          payment_status: 'paid',
          invoice: 'in_1',
          client_reference_id: userId,
          subscription: 'sub_test_1',
          customer: 'cus_test_1',
          metadata: { userId, planCode: 'PRO' },
        },
      },
    });
    await api
      .post(path + 'webhooks/stripe')
      .set('Stripe-Signature', 't=1,v1=deadbeef')
      .set('Content-Type', 'application/json')
      .send(stripeEvent)
      .expect(400);

    const ts = Math.floor(Date.now() / 1000);
    const stripeSig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
      .update(`${ts}.${stripeEvent}`)
      .digest('hex');
    await api
      .post(path + 'webhooks/stripe')
      .set('Stripe-Signature', 't=' + ts + ',v1=' + stripeSig + 'a')
      .set('Content-Type', 'application/json')
      .send(stripeEvent)
      .expect(400);
    const firstStripe = await api
      .post(path + 'webhooks/stripe')
      .set('Stripe-Signature', `t=${ts},v1=${stripeSig}`)
      .set('Content-Type', 'application/json')
      .send(stripeEvent)
      .expect(200);
    expect(firstStripe.body.data).toMatchObject({
      received: true,
      applied: true,
      duplicate: false,
    });

    const replayStripe = await api
      .post(path + 'webhooks/stripe')
      .set('Stripe-Signature', `t=${ts},v1=${stripeSig}`)
      .set('Content-Type', 'application/json')
      .send(stripeEvent)
      .expect(200);
    expect(replayStripe.body.data).toMatchObject({ received: true, duplicate: true });

    const overviewAfterStripe = BillingOverviewSchema.parse(
      (
        await api
          .get(path + 'overview')
          .set('Authorization', token)
          .expect(200)
      ).body.data,
    );
    expect(overviewAfterStripe.subscription.planCode).toBe('PRO');
    expect(overviewAfterStripe.subscription.provider).toBe('STRIPE');
    expect(overviewAfterStripe.usage.aiCreditsRemaining).toBe(100);

    const invoice = JSON.stringify({
      type: 'invoice.paid',
      id: 'evt_inv',
      data: { object: { id: 'in_1', subscription: 'sub_test_1', paid: true } },
    });
    const sig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
      .update(ts + '.' + invoice)
      .digest('hex');
    expect(
      (
        await api
          .post(path + 'webhooks/stripe')
          .set('Stripe-Signature', 't=' + ts + ',v1=' + sig)
          .set('Content-Type', 'application/json')
          .send(invoice)
          .expect(200)
      ).body.data.duplicate,
    ).toBe(true);
    const staleFailure = JSON.stringify({
      type: 'invoice.payment_failed',
      created: ts - 3600,
      id: 'evt_late',
      data: { object: { id: 'in_prev', subscription: 'sub_test_1' } },
    });
    const staleSig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
      .update(ts + '.' + staleFailure)
      .digest('hex');
    await api
      .post(path + 'webhooks/stripe')
      .set('Stripe-Signature', 't=' + ts + ',v1=' + staleSig)
      .set('Content-Type', 'application/json')
      .send(staleFailure)
      .expect(200);
    expect((await db.subscription.findUniqueOrThrow({ where: { userId } })).status).toBe('ACTIVE');
    const rpBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            ...captured,
            order_id: 'order_rp_1',
            notes: { userId, planCode: 'SCALE' },
          },
        },
      },
    });
    await api
      .post(path + 'webhooks/razorpay')
      .set('x-razorpay-signature', 'bad')
      .set('Content-Type', 'application/json')
      .send(rpBody)
      .expect(400);

    const rpSig = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(rpBody).digest('hex');
    await api
      .post(path + 'webhooks/razorpay')
      .set('x-razorpay-signature', rpSig)
      .set('x-razorpay-event-id', 'evt_rp_1')
      .set('Content-Type', 'application/json')
      .send(rpBody)
      .expect(200);
    const replayRp = await api
      .post(path + 'webhooks/razorpay')
      .set('x-razorpay-signature', rpSig)
      .set('x-razorpay-event-id', 'evt_rp_1')
      .set('Content-Type', 'application/json')
      .send(rpBody)
      .expect(200);
    expect(replayRp.body.data.duplicate).toBe(true);

    const verify = {
      orderId: 'order_rp_1',
      paymentId: 'pay_rp_1',
      signature: createHmac('sha256', env.RAZORPAY_KEY_SECRET)
        .update('order_rp_1|pay_rp_1')
        .digest('hex'),
    };
    for (const planCode of ['PRO', 'SCALE'])
      await api
        .post(path + 'razorpay/verify')
        .set('Authorization', token)
        .send({ ...verify, planCode })
        .expect(planCode === 'PRO' ? 403 : 200);
    expect(await db.billingEvent.count({ where: { userId, kind: 'SUBSCRIPTION_PAYMENT' } })).toBe(
      2,
    );
    const afterRp = BillingOverviewSchema.parse(
      (
        await api
          .get(path + 'overview')
          .set('Authorization', token)
          .expect(200)
      ).body.data,
    );
    expect(afterRp.subscription.planCode).toBe('SCALE');
    expect(afterRp.subscription.provider).toBe('RAZORPAY');
    expect(afterRp.usage.aiCreditsRemaining).toBe(300);

    await db.subscription.update({ where: { userId }, data: { currentPeriodEnd: new Date(0) } });
    const expired = BillingOverviewSchema.parse(
      (
        await api
          .get(path + 'overview')
          .set('Authorization', token)
          .expect(200)
      ).body.data,
    );
    expect(expired.subscription).toMatchObject({ planCode: 'FREE', status: 'PAST_DUE' });
    expect(expired.usage.aiCreditsRemaining).toBe(3);
    const rpOrderSig = createHmac('sha256', env.RAZORPAY_KEY_SECRET)
      .update('order_rp_2|pay_rp_2')
      .digest('hex');
    await api
      .post(path + 'razorpay/verify')
      .set('Authorization', token)
      .send({
        orderId: 'order_rp_2',
        paymentId: 'pay_rp_2',
        signature: 'invalid_signature_1234',
        planCode: 'PRO',
      })
      .expect(400);
    await api
      .post(path + 'razorpay/verify')
      .set('Authorization', token)
      .send({
        orderId: 'order_rp_2',
        paymentId: 'pay_rp_2',
        signature: rpOrderSig,
        planCode: 'PRO',
      })
      .expect(403);
  } finally {
    vi.unstubAllGlobals();
    Object.assign(env, prev);
  }
}, 45000);
import express from 'express';
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { once } from 'node:events';
if (process.env.ROUTE_SMOKE === '1')
  it('renders the production SPA at desktop and mobile widths against a private fixture database', async () => {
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
    const adminEmails = env.ADMIN_EMAILS;
    // The Automation route exists only with browser automation switched on.
    const autoApply = env.ENABLE_AUTO_APPLY;
    env.ENABLE_AUTO_APPLY = true;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      browser = await chromium.launch({ chromiumSandbox: true });
      const page = await browser.newPage({ baseURL: origin });
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue()
          : route.abort(),
      );
      const errors: string[] = [];
      page.on('console', (m) => {
        if (['error', 'warning'].includes(m.type()))
          errors.push(m.type() + ': ' + m.text().slice(0, 120));
      });
      page.on('pageerror', (e) => errors.push(e.name));
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(new URL(r.url()).pathname + ' ' + r.status());
      });
      const signup = await page.request.post('/api/v1/auth/signup', {
        data: { email: 'routes@example.org', fullName: 'Test User', password, acceptedTerms: true, termsVersion: '2026-12-v1' },
      });
      expect(signup.status()).toBe(201);
      env.ADMIN_EMAILS = ['routes@example.org'];
      await db.user.update({
        where: { email: 'routes@example.org' },
        data: { emailVerified: true },
      });
      for (const width of [1366, 375]) {
        await page.setViewportSize({ width, height: 820 });
        for (const route of [
          'dashboard',
          'profile',
          'resumes',
          'preferences',
          'jobs',
          'matches',
          'applications',
          'automation',
          'billing',
          'admin',
          'settings',
        ]) {
          await page.goto('/' + route, { waitUntil: 'networkidle' });
          expect(new URL(page.url()).pathname).toBe('/' + route);
          expect(await page.locator('main').first().innerText()).not.toContain(
            'This page could not load',
          );
          expect(await page.locator('main').first().innerText()).not.toMatch(
            /Could not load|Unable to load|Billing is unavailable/,
          );
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          if (overflow > 1) errors.push(route + ' ' + width + 'px overflow ' + overflow);
        }
      }
      // Switched off, the same address lands on Applications.
      env.ENABLE_AUTO_APPLY = false;
      await page.goto('/automation', { waitUntil: 'networkidle' });
      expect(new URL(page.url()).pathname).toBe('/applications');
      expect(errors).toEqual([]);
    } finally {
      env.ENABLE_AUTO_APPLY = autoApply;
      env.ADMIN_EMAILS = adminEmails;
      env.corsOrigins.pop();
      try {
        await browser?.close();
      } finally {
        http.close();
        http.closeAllConnections();
      }
    }
  }, 100000);
