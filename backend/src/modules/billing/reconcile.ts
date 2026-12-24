import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { RazorpayReconcileRowDto, RazorpayReconcileStoredDto } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { db } from '../auth/session.js';

/**
 * Compares Razorpay's payments with our invoices. Report only: it never changes money, invoices
 * or plans. Stored reports hold payment ids, invoice numbers, amounts and statuses and nothing
 * else, because Razorpay payment objects also carry emails, phone numbers and card details.
 */

const WINDOW_MS = 48 * 3600_000;
const DAY_MS = 24 * 3600_000;
const RETRY_AFTER_FAILURE_MS = 3600_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_LOOKUPS = 50;
const MAX_ROWS = 200;
const TIMEOUT_MS = 15_000;

// z.object drops every key not listed here, so personal fields never leave the parser.
const PaymentSchema = z.object({
  id: z.string().regex(/^pay_[A-Za-z0-9_]{1,60}$/),
  amount: z.number().int().nonnegative(),
  status: z.string().regex(/^[a-z_]{1,30}$/),
  amount_refunded: z.number().int().nonnegative().nullish(),
});
type Payment = z.infer<typeof PaymentSchema>;
const PageSchema = z.object({ items: z.array(PaymentSchema) });

type Options = { from?: Date; to?: Date; fetchImpl?: typeof fetch; deadline?: number };
type Report = Extract<RazorpayReconcileStoredDto, { matched: number }>;

export async function reconcileRazorpay({
  to: until,
  from = new Date(+(until ?? new Date()) - WINDOW_MS),
  fetchImpl = fetch,
  deadline,
}: Options = {}): Promise<Report | { skipped: 'not_configured' }> {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return { skipped: 'not_configured' };
  const to = until ?? new Date();
  const authorization =
    'Basic ' +
    Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const get = (path: string) => {
    const timeout = deadline === undefined ? TIMEOUT_MS : Math.min(TIMEOUT_MS, deadline - Date.now());
    if (timeout <= 0) throw new Error('Reconciliation ran out of time');
    return fetchImpl('https://api.razorpay.com/v1/' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: { Authorization: authorization },
    });
  };

  const payments = new Map<string, Payment>();
  let truncated = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await get(
      `payments?from=${Math.floor(+from / 1000)}&to=${Math.floor(+to / 1000)}` +
        `&count=${PAGE_SIZE}&skip=${page * PAGE_SIZE}`,
    );
    if (!response.ok) throw new Error(`Razorpay responded ${response.status}`);
    const { items } = PageSchema.parse(await response.json());
    for (const item of items) payments.set(item.id, item);
    if (items.length < PAGE_SIZE) break;
    truncated = page === MAX_PAGES - 1;
  }

  // Also match by payment id, so an invoice written just outside the window still counts.
  // A run up to "now" has no upper bound: an invoice stamped by a clock slightly ahead of this one
  // would otherwise be skipped, and its payment (made before the window) never checked.
  const invoices = await db().invoice.findMany({
    where: {
      provider: 'RAZORPAY',
      providerPaymentId: { not: null },
      OR: [{ createdAt: { gte: from, lte: until } }, { providerPaymentId: { in: [...payments.keys()] } }],
    },
    select: {
      invoiceNumber: true,
      providerPaymentId: true,
      totalPaise: true,
      status: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  const rows: RazorpayReconcileRowDto[] = [];
  const counts = { capturedWithoutInvoice: 0, invoiceWithoutCapture: 0, amountMismatch: 0 };
  let matched = 0;
  let lookups = 0;
  const add = (row: RazorpayReconcileRowDto) => {
    if (row.category === 'captured_without_invoice') counts.capturedWithoutInvoice++;
    else if (row.category === 'invoice_without_capture') counts.invoiceWithoutCapture++;
    else counts.amountMismatch++;
    if (rows.length < MAX_ROWS) rows.push(row);
    else truncated = true;
  };

  const invoiced = new Set<string>();
  for (const invoice of invoices) {
    const paymentId = invoice.providerPaymentId!;
    invoiced.add(paymentId);
    let payment = payments.get(paymentId);
    if (!payment) {
      // Paid invoice whose payment was created before the window: ask for that one payment.
      if (invoice.status !== 'PAID') continue;
      if (lookups >= MAX_LOOKUPS) {
        truncated = true;
        continue;
      }
      lookups++;
      const response = await get('payments/' + encodeURIComponent(paymentId));
      // Razorpay answers 400 for an id it does not know (for example one from the other key mode).
      if (response.status === 400 || response.status === 404) {
        add({
          category: 'invoice_without_capture',
          paymentId,
          invoiceNumber: invoice.invoiceNumber,
          invoiceAmountPaise: invoice.totalPaise,
          razorpayAmountPaise: null,
          status: 'not_found',
        });
        continue;
      }
      if (!response.ok) throw new Error(`Razorpay responded ${response.status}`);
      payment = PaymentSchema.parse(await response.json());
    }
    const pair = {
      paymentId,
      invoiceNumber: invoice.invoiceNumber,
      invoiceAmountPaise: invoice.totalPaise,
      razorpayAmountPaise: payment.amount,
    };
    let clean = true;
    const refunded = (payment.amount_refunded ?? 0) > 0;
    if (invoice.status === 'PAID' && (payment.status !== 'captured' || refunded)) {
      add({
        ...pair,
        category: 'invoice_without_capture',
        status: payment.status === 'captured' ? 'partially_refunded' : payment.status,
      });
      clean = false;
    }
    if (payment.amount !== invoice.totalPaise) {
      add({ ...pair, category: 'amount_mismatch', status: payment.status });
      clean = false;
    }
    if (clean) matched++;
  }

  for (const payment of payments.values()) {
    if (payment.status !== 'captured' || invoiced.has(payment.id)) continue;
    add({
      category: 'captured_without_invoice',
      paymentId: payment.id,
      invoiceNumber: null,
      invoiceAmountPaise: null,
      razorpayAmountPaise: payment.amount,
      status: payment.status,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    from: from.toISOString(),
    to: to.toISOString(),
    matched,
    ...counts,
    truncated,
    rows,
  };
}

/** The newest report (or failed attempt) held in the maintenance history. */
export async function getLatestRazorpayReconcile(): Promise<RazorpayReconcileStoredDto | null> {
  const [row] = await db().$queryRaw<{ report: RazorpayReconcileStoredDto }[]>`
    SELECT "summary"->'razorpayReconcile' AS report FROM "MaintenanceRun"
    WHERE "summary"->'razorpayReconcile' IS NOT NULL
    ORDER BY "summary"->'razorpayReconcile'->>'generatedAt' DESC LIMIT 1`;
  return row?.report ?? null;
}

async function attempt(options: Options) {
  try {
    return await reconcileRazorpay(options);
  } catch (error) {
    // The message can quote a response body, so only the error type is logged.
    logger.warn({ name: (error as Error)?.name }, 'Razorpay reconciliation failed');
    return { generatedAt: new Date().toISOString(), failed: true as const };
  }
}

/**
 * Once a day from maintenance (an hour after a failed attempt). Never throws. Returns undefined
 * when there is nothing to store in the run summary.
 */
export async function runDailyRazorpayReconcile(deadline?: number) {
  try {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return undefined;
    const last = await getLatestRazorpayReconcile();
    if (last) {
      const wait = 'failed' in last ? RETRY_AFTER_FAILURE_MS : DAY_MS;
      if (Date.now() - Date.parse(last.generatedAt) < wait) return undefined;
    }
    const result = await attempt({ deadline });
    return 'skipped' in result ? undefined : result;
  } catch {
    logger.warn('Razorpay reconciliation skipped');
    return undefined;
  }
}

/** Admin "run now". Stored as its own REPORT row so it is not mistaken for a maintenance run. */
export async function runRazorpayReconcileNow() {
  const result = await attempt({});
  if (!('skipped' in result))
    await db().maintenanceRun.create({
      data: {
        status: 'REPORT',
        trigger: 'admin-reconcile',
        finishedAt: new Date(),
        summary: { razorpayReconcile: result } as unknown as Prisma.InputJsonValue,
      },
    });
  return result;
}
