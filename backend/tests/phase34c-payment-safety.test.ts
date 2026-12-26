import { readFileSync, readdirSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { InvoiceDtoSchema, PaymentsModeSchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env, parseEnv } from '../src/config/env.js';
import { getPaymentsMode } from '../src/modules/billing/paymentMode.js';
import { reconcileRazorpay } from '../src/modules/billing/reconcile.js';
import { runMaintenanceCycle } from '../src/modules/job-sources/sources.service.js';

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

const original = { ...env, ADMIN_EMAILS: [...env.ADMIN_EMAILS] };
beforeEach(async () => {
  env.RAZORPAY_KEY_ID = 'rzp_test_SECRETPART';
  env.RAZORPAY_KEY_SECRET = 'key-secret-value';
  await db.invoice.deleteMany();
  await db.maintenanceRun.deleteMany();
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(env, original);
  env.ADMIN_EMAILS = [...original.ADMIN_EMAILS];
});

const api = request(createApp());
const PERSONAL = ['buyer@private.example', '+919812345678', '4111', 'Private Buyer', 'vpa@okbank'];

function payment(id: string, amount = 19900, status = 'captured', extra = {}) {
  return {
    id,
    amount,
    status,
    amount_refunded: 0,
    email: PERSONAL[0],
    contact: PERSONAL[1],
    card: { last4: PERSONAL[2], name: PERSONAL[3] },
    vpa: PERSONAL[4],
    notes: { email: PERSONAL[0] },
    ...extra,
  };
}

let sequence = 0;
function invoice(paymentId: string, totalPaise = 19900, status = 'PAID') {
  return db.invoice.create({
    data: {
      invoiceNumber: `JP-TEST-${++sequence}`,
      status,
      kind: 'SUBSCRIPTION',
      planCode: 'PRO',
      subtotalPaise: totalPaise,
      taxRateBps: 0,
      taxPaise: 0,
      totalPaise,
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + 86400000),
      provider: 'RAZORPAY',
      providerPaymentId: paymentId,
      customerEmail: PERSONAL[0],
      lines: [],
    },
  });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Serves the payment list in pages and single payments by id. */
function razorpay(list: ReturnType<typeof payment>[], single: Record<string, unknown> = {}) {
  return vi.fn(async (input: unknown, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/v1/payments') {
      const skip = Number(url.searchParams.get('skip'));
      return json({ items: list.slice(skip, skip + Number(url.searchParams.get('count'))) });
    }
    const found = single[url.pathname.split('/').at(-1)!];
    return found ? json(found) : json({ error: { code: 'BAD_REQUEST_ERROR' } }, 400);
  });
}

async function adminToken(role: 'USER' | 'ADMIN') {
  const email = `p34c-${++sequence}@example.com`;
  if (role === 'ADMIN') env.ADMIN_EMAILS = [...env.ADMIN_EMAILS, email];
  const user = await db.user.create({
    data: { email, passwordHash: '!', fullName: 'Test', role, emailVerified: true },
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
  return {
    userId: user.id,
    token:
      'Bearer ' +
      jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
        subject: user.id,
        issuer: 'jobpilot',
        audience: 'access',
        jwtid: randomUUID(),
        expiresIn: 3600,
      }),
  };
}

it('skips without keys and calls nothing', async () => {
  env.RAZORPAY_KEY_SECRET = undefined;
  const fetchImpl = vi.fn();
  expect(await reconcileRazorpay({ fetchImpl })).toEqual({ skipped: 'not_configured' });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('reports matched payments and each mismatch type without personal fields', async () => {
  await invoice('pay_ok');
  await invoice('pay_failed');
  await invoice('pay_refunded');
  await invoice('pay_partial');
  await invoice('pay_amount', 49900);
  await invoice('pay_unknown');
  await invoice('pay_older');
  await invoice('pay_credited', 19900, 'REFUNDED');
  const fetchImpl = razorpay(
    [
      payment('pay_ok'),
      payment('pay_failed', 19900, 'failed'),
      payment('pay_refunded', 19900, 'refunded', { amount_refunded: 19900 }),
      payment('pay_partial', 19900, 'captured', { amount_refunded: 100 }),
      payment('pay_amount'),
      payment('pay_orphan', 500),
      payment('pay_abandoned', 500, 'failed'),
      payment('pay_credited', 19900, 'refunded', { amount_refunded: 19900 }),
    ],
    { pay_older: payment('pay_older') },
  );
  const report = await reconcileRazorpay({ fetchImpl });
  if ('skipped' in report) throw new Error('unexpected skip');

  expect(report).toMatchObject({
    matched: 3, // pay_ok, pay_older (looked up by id) and the already credited refund
    capturedWithoutInvoice: 1,
    invoiceWithoutCapture: 4,
    amountMismatch: 1,
    truncated: false,
  });
  expect(
    Object.fromEntries(report.rows.map((r) => [r.paymentId, `${r.category}:${r.status}`])),
  ).toEqual({
    pay_failed: 'invoice_without_capture:failed',
    pay_refunded: 'invoice_without_capture:refunded',
    pay_partial: 'invoice_without_capture:partially_refunded',
    pay_amount: 'amount_mismatch:captured',
    pay_unknown: 'invoice_without_capture:not_found',
    pay_orphan: 'captured_without_invoice:captured',
  });
  const stored = JSON.stringify(report);
  for (const value of [...PERSONAL, 'SECRETPART', 'key-secret-value'])
    expect(stored).not.toContain(value);
  const [url, init] = fetchImpl.mock.calls[0]!;
  expect(String(url)).toContain('count=100&skip=0');
  expect(init?.headers).toEqual({
    Authorization:
      'Basic ' + Buffer.from('rzp_test_SECRETPART:key-secret-value').toString('base64'),
  });
  expect(init?.method).toBeUndefined(); // read only
});

it('counts invoices at the window edges, also one stamped ahead of this clock', async () => {
  const to = new Date();
  const from = new Date(+to - 48 * 3600_000);
  const at = async (paymentId: string, createdAt: Date) => {
    const row = await invoice(paymentId);
    await db.invoice.update({ where: { id: row.id }, data: { createdAt } });
  };
  await at('pay_from', from);
  await at('pay_to', to);
  await at('pay_ahead', new Date(+to + 60_000));
  // None is in the payment list, so each is found only through its invoice date.
  const fetchImpl = razorpay(
    [],
    Object.fromEntries(['pay_from', 'pay_to', 'pay_ahead'].map((id) => [id, payment(id)])),
  );
  expect(await reconcileRazorpay({ from, to, fetchImpl })).toMatchObject({ matched: 2 });
  expect(await reconcileRazorpay({ fetchImpl, from })).toMatchObject({ matched: 3 });
});

it('pages through results and stops at 20 pages', async () => {
  const many = Array.from({ length: 150 }, (_, i) => payment(`pay_n${i}`, 100, 'failed'));
  await invoice('pay_n149', 100);
  const fetchImpl = razorpay(many);
  const report = await reconcileRazorpay({ fetchImpl });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(report).toMatchObject({ invoiceWithoutCapture: 1, truncated: false });

  await db.invoice.deleteMany();
  const endless = vi.fn(async () =>
    json({ items: Array.from({ length: 100 }, () => payment('pay_same', 100, 'failed')) }),
  );
  expect(await reconcileRazorpay({ fetchImpl: endless })).toMatchObject({ truncated: true });
  expect(endless).toHaveBeenCalledTimes(20);
});

it('runs once a day inside maintenance and survives a Razorpay outage', async () => {
  const down = vi.fn(async () => json({}, 502));
  vi.stubGlobal('fetch', down);
  const failed = await runMaintenanceCycle({ trigger: 'test' });
  expect(failed.result).toMatchObject({
    status: 'PARTIAL',
    problems: ['RAZORPAY_RECONCILE_FAILED'],
    razorpayReconcile: { failed: true },
    storage: { failed: 0 },
  });

  // An hour after a failure it tries again, then not again for a day.
  await db.maintenanceRun.updateMany({
    data: {
      summary: {
        razorpayReconcile: {
          generatedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
          failed: true,
        },
      },
    },
  });
  const up = razorpay([payment('pay_day')]);
  vi.stubGlobal('fetch', up);
  const first = await runMaintenanceCycle({ trigger: 'test' });
  expect(first.result).toMatchObject({ razorpayReconcile: { capturedWithoutInvoice: 1 } });
  const row = await db.maintenanceRun.findUniqueOrThrow({ where: { id: first.result!.runId } });
  expect(row.summary).toMatchObject({ razorpayReconcile: { capturedWithoutInvoice: 1 } });
  for (const value of PERSONAL) expect(JSON.stringify(row.summary)).not.toContain(value);

  const second = await runMaintenanceCycle({ trigger: 'test' });
  expect(second.result).not.toHaveProperty('razorpayReconcile');
  expect(up).toHaveBeenCalledTimes(1);
});

it('lets only an admin read and run the report', async () => {
  const admin = await adminToken('ADMIN');
  const user = await adminToken('USER');
  const path = '/api/v1/admin/billing/reconciliation';
  await api.post(path).set('Authorization', user.token).expect(403);
  await api
    .get('/api/v1/admin/billing/payments-mode')
    .set('Authorization', user.token)
    .expect(403);

  const before = await api.get(path).set('Authorization', admin.token).expect(200);
  expect(before.body.data.razorpay).toBeNull();

  vi.stubGlobal('fetch', razorpay([payment('pay_now')]));
  await api.post(path).set('Authorization', admin.token).expect(200);
  const after = await api.get(path).set('Authorization', admin.token).expect(200);
  expect(after.body.data.razorpay).toMatchObject({ capturedWithoutInvoice: 1 });
  expect(await db.maintenanceRun.findFirstOrThrow()).toMatchObject({ status: 'REPORT' });
  const system = await api
    .get('/api/v1/admin/system-analytics')
    .set('Authorization', admin.token)
    .expect(200);
  expect(system.body.data.maintenance).toEqual([]);

  const mode = await api
    .get('/api/v1/admin/billing/payments-mode')
    .set('Authorization', admin.token)
    .expect(200);
  expect(PaymentsModeSchema.parse(mode.body.data).razorpay.keyPrefix).toBe('rzp_test_');
  expect(JSON.stringify(mode.body)).not.toMatch(/SECRETPART|key-secret-value/);
});

it('warns when the key mode and the live switch disagree', () => {
  env.ENABLE_LIVE_PAYMENTS = true;
  env.RAZORPAY_WEBHOOK_SECRET = 'whsec-value';
  expect(getPaymentsMode()).toMatchObject({
    livePaymentsEnabled: true,
    razorpay: { configured: true, mode: 'TEST', webhookSecretConfigured: true },
    warnings: [expect.stringContaining('test key')],
  });
  env.RAZORPAY_KEY_ID = 'rzp_live_SECRETPART';
  expect(getPaymentsMode().warnings).toEqual([]);
  env.ENABLE_LIVE_PAYMENTS = false;
  expect(getPaymentsMode().warnings).toEqual([expect.stringContaining('blocked')]);
  env.RAZORPAY_KEY_ID = 'not-a-razorpay-key';
  expect(getPaymentsMode().razorpay).toMatchObject({ keyPrefix: null, mode: 'UNKNOWN' });
  expect(JSON.stringify(getPaymentsMode())).not.toMatch(/SECRETPART|not-a-razorpay|whsec/);
});

it('shows the seller GSTIN and legal name on invoices only when set', async () => {
  const user = await adminToken('USER');
  const row = await invoice('pay_gst');
  await db.invoice.update({ where: { id: row.id }, data: { userId: user.userId } });
  const read = async () => {
    const res = await api
      .get(`/api/v1/billing/invoices/${row.id}`)
      .set('Authorization', user.token)
      .expect(200);
    return InvoiceDtoSchema.parse(res.body.data);
  };
  env.BUSINESS_GSTIN = undefined;
  env.BUSINESS_LEGAL_NAME = undefined;
  const unset = await read();
  expect(unset).not.toHaveProperty('businessGstin');
  expect(unset).not.toHaveProperty('businessLegalName');
  env.BUSINESS_GSTIN = '27ABCDE1234F1Z5';
  env.BUSINESS_LEGAL_NAME = 'Example Private Limited';
  env.BUSINESS_GSTIN_FROM = '2020-01-01';
  expect(await read()).toMatchObject({
    businessGstin: '27ABCDE1234F1Z5',
    businessLegalName: 'Example Private Limited',
  });
  // An invoice issued before GST registration never shows the GSTIN.
  env.BUSINESS_GSTIN_FROM = '2999-01-01';
  const before = await read();
  expect(before).not.toHaveProperty('businessGstin');
  expect(before).toMatchObject({ businessLegalName: 'Example Private Limited' });
  env.BUSINESS_GSTIN = undefined;
  env.BUSINESS_GSTIN_FROM = undefined;
});

it('validates BUSINESS_GSTIN at startup', () => {
  const base = { JWT_ACCESS_SECRET: 'a'.repeat(48), JWT_REFRESH_SECRET: 'b'.repeat(48) };
  expect(parseEnv({ ...base, BUSINESS_GSTIN: '  ' }).BUSINESS_GSTIN).toBeUndefined();
  expect(parseEnv({ ...base, BUSINESS_GSTIN: '27abcde1234f1z5', BUSINESS_GSTIN_FROM: '2027-01-31' }).BUSINESS_GSTIN).toBe(
    '27ABCDE1234F1Z5',
  );
  for (const bad of ['27ABCDE1234F1Z', '27ABCDE1234F1Y5', 'ABCDE1234F1Z5AA', 'not a gstin'])
    expect(() => parseEnv({ ...base, BUSINESS_GSTIN: bad, BUSINESS_GSTIN_FROM: '2027-01-31' })).toThrow(/BUSINESS_GSTIN/);
  expect(() => parseEnv({ ...base, BUSINESS_GSTIN: '27ABCDE1234F1Z5' })).toThrow(/BUSINESS_GSTIN_FROM/);
  expect(() =>
    parseEnv({ ...base, BUSINESS_GSTIN: '27ABCDE1234F1Z5', BUSINESS_GSTIN_FROM: '31-01-2027' }),
  ).toThrow(/BUSINESS_GSTIN_FROM/);
});
