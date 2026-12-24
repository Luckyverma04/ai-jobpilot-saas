import {
  PlanCode,
  type AdminReconciliationReportDto,
  type BillingIntervalDto,
  type InvoiceDto,
  type InvoiceLineItemDto,
  type ReconciliationMismatchDto,
} from '@jobpilot/shared';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { extractGstFromInclusiveTotal } from './proration.js';
import { parseBillingInterval } from './planPrices.js';

type Tx = Prisma.TransactionClient;

async function nextSequence(tx: Tx, sequenceKey: number, prefix: string, displayYear: number) {
  const rows = await tx.$queryRaw<Array<{ lastValue: number }>>`
    INSERT INTO "InvoiceSequence" ("year", "lastValue", "updatedAt")
    VALUES (${sequenceKey}, 1, NOW())
    ON CONFLICT ("year") DO UPDATE
      SET "lastValue" = "InvoiceSequence"."lastValue" + 1,
          "updatedAt" = NOW()
    RETURNING "lastValue"
  `;
  const seq = rows[0]?.lastValue ?? 1;
  return `${prefix}-${displayYear}-${String(seq).padStart(6, '0')}`;
}

export async function nextInvoiceNumber(tx: Tx, now = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  return nextSequence(tx, year, env.INVOICE_PREFIX, year);
}

export async function nextCreditNoteNumber(tx: Tx, now = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  // Negative sequence key keeps credit-note counters separate per year without another table.
  return nextSequence(tx, -year, 'CN', year);
}

function serializeInvoice(
  row: {
    id: string;
    invoiceNumber: string;
    kind: string;
    status: string;
    planCode: string;
    billingInterval: string;
    currency: string;
    subtotalPaise: number;
    prorationCreditPaise: number;
    discountPaise: number;
    taxRateBps: number;
    taxPaise: number;
    totalPaise: number;
    couponCode: string | null;
    provider: string | null;
    periodStart: Date;
    periodEnd: Date;
    customerName: string | null;
    customerEmail: string | null;
    lines: unknown;
    createdAt: Date;
    creditNotes: Array<{
      id: string;
      creditNoteNumber: string;
      reason: string;
      subtotalPaise: number;
      taxPaise: number;
      totalPaise: number;
      createdAt: Date;
    }>;
  },
): InvoiceDto {
  const lines = Array.isArray(row.lines) ? (row.lines as InvoiceLineItemDto[]) : [];
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    kind: (['UPGRADE_PRORATION', 'RENEWAL', 'CREDIT_PACK'].includes(row.kind)
      ? row.kind
      : 'SUBSCRIPTION') as InvoiceDto['kind'],
    status: (['ISSUED', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOID'].includes(row.status)
      ? row.status
      : 'PAID') as InvoiceDto['status'],
    planCode:
      row.planCode === PlanCode.SCALE
        ? PlanCode.SCALE
        : row.planCode === PlanCode.PRO
          ? PlanCode.PRO
          : PlanCode.FREE,
    billingInterval: parseBillingInterval(row.billingInterval),
    currency: row.currency,
    subtotalPaise: row.subtotalPaise,
    prorationCreditPaise: row.prorationCreditPaise,
    discountPaise: row.discountPaise,
    taxRateBps: row.taxRateBps,
    taxPaise: row.taxPaise,
    totalPaise: row.totalPaise,
    couponCode: row.couponCode,
    provider: row.provider,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    customerName: row.customerName,
    customerEmail: row.customerEmail,
    lines,
    creditNotes: row.creditNotes.map((cn) => ({
      id: cn.id,
      creditNoteNumber: cn.creditNoteNumber,
      reason: cn.reason,
      subtotalPaise: cn.subtotalPaise,
      taxPaise: cn.taxPaise,
      totalPaise: cn.totalPaise,
      createdAt: cn.createdAt.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    ...(env.BUSINESS_LEGAL_NAME ? { businessLegalName: env.BUSINESS_LEGAL_NAME } : {}),
    ...(gstinApplies(row.createdAt) ? { businessGstin: env.BUSINESS_GSTIN } : {}),
  };
}

/** A GSTIN may only appear on invoices issued on or after the GST registration date. */
export function gstinApplies(issuedAt: Date) {
  if (!env.BUSINESS_GSTIN || !env.BUSINESS_GSTIN_FROM) return false;
  return issuedAt.getTime() >= Date.parse(env.BUSINESS_GSTIN_FROM + 'T00:00:00+05:30');
}

export async function createInvoiceForPayment(
  tx: Tx,
  params: {
    userId: string;
    kind: 'SUBSCRIPTION' | 'UPGRADE_PRORATION' | 'RENEWAL' | 'CREDIT_PACK';
    planCode: PlanCode;
    billingInterval?: BillingIntervalDto;
    totalPaise: number;
    prorationCreditPaise?: number;
    discountPaise?: number;
    couponCode?: string | null;
    provider?: string | null;
    providerOrderId?: string | null;
    providerPaymentId?: string | null;
    externalEventId?: string | null;
    periodStart: Date;
    periodEnd: Date;
    description: string;
  },
) {
  if (params.externalEventId) {
    const existing = await tx.invoice.findUnique({
      where: { externalEventId: params.externalEventId },
      include: { creditNotes: { orderBy: { createdAt: 'asc' } } },
    });
    if (existing) {
      if (existing.userId) assertOwnership(params.userId, { userId: existing.userId });
      return existing;
    }
  }

  const user = await tx.user.findUnique({
    where: { id: params.userId },
    select: { fullName: true, email: true },
  });
  const now = new Date();
  const invoiceNumber = await nextInvoiceNumber(tx, now);
  const taxRateBps = env.GST_RATE_BPS;
  const totalPaise = Math.max(0, Math.trunc(params.totalPaise));
  const { subtotalPaise, taxPaise } = extractGstFromInclusiveTotal(totalPaise, taxRateBps);
  const billingInterval = params.billingInterval ?? 'MONTHLY';
  const prorationCreditPaise = Math.max(0, Math.trunc(params.prorationCreditPaise ?? 0));
  const discountPaise = Math.max(0, Math.trunc(params.discountPaise ?? 0));

  const lines: InvoiceLineItemDto[] = [
    {
      description: `${params.description} (${billingInterval.toLowerCase()})`,
      quantity: 1,
      unitAmountPaise: totalPaise + prorationCreditPaise + discountPaise,
      amountPaise: totalPaise + prorationCreditPaise + discountPaise,
    },
  ];
  if (prorationCreditPaise > 0) {
    lines.push({
      description: 'Unused period proration credit',
      quantity: 1,
      unitAmountPaise: -prorationCreditPaise,
      amountPaise: -prorationCreditPaise,
    });
  }
  if (discountPaise > 0) {
    lines.push({
      description: params.couponCode ? `Coupon discount (${params.couponCode})` : 'Discount',
      quantity: 1,
      unitAmountPaise: -discountPaise,
      amountPaise: -discountPaise,
    });
  }

  return tx.invoice.create({
    data: {
      userId: params.userId,
      invoiceNumber,
      kind: params.kind,
      status: 'PAID',
      planCode: params.planCode,
      billingInterval,
      currency: 'INR',
      subtotalPaise,
      prorationCreditPaise,
      discountPaise,
      taxRateBps,
      taxPaise,
      totalPaise,
      couponCode: params.couponCode ?? null,
      provider: params.provider ?? null,
      providerOrderId: params.providerOrderId ?? null,
      providerPaymentId: params.providerPaymentId ?? null,
      externalEventId: params.externalEventId ?? null,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      customerName: user?.fullName ?? null,
      customerEmail: user?.email ?? null,
      lines: lines as unknown as Prisma.InputJsonValue,
    },
    include: { creditNotes: true },
  });
}

export async function createCreditNoteForRefund(
  tx: Tx,
  params: {
    userId: string;
    providerPaymentId?: string | null;
    providerRefundId?: string | null;
    externalEventId: string;
    refundAmountPaise: number | null;
    isFullRefund: boolean;
    reason: string;
  },
) {
  const existing = await tx.creditNote.findUnique({
    where: { externalEventId: params.externalEventId },
  });
  if (existing) {
    if (existing.userId) assertOwnership(params.userId, { userId: existing.userId });
    return existing;
  }

  const invoice = params.providerPaymentId
    ? await tx.invoice.findFirst({
        where: { userId: params.userId, providerPaymentId: params.providerPaymentId },
        orderBy: { createdAt: 'desc' },
      })
    : await tx.invoice.findFirst({
        where: { userId: params.userId },
        orderBy: { createdAt: 'desc' },
      });

  const refundTotal =
    typeof params.refundAmountPaise === 'number' && params.refundAmountPaise > 0
      ? Math.trunc(params.refundAmountPaise)
      : (invoice?.totalPaise ?? 0);

  const taxRateBps = invoice?.taxRateBps ?? env.GST_RATE_BPS;
  const { subtotalPaise, taxPaise } = extractGstFromInclusiveTotal(refundTotal, taxRateBps);
  const creditNoteNumber = await nextCreditNoteNumber(tx, new Date());

  const note = await tx.creditNote.create({
    data: {
      userId: params.userId,
      invoiceId: invoice?.id ?? null,
      creditNoteNumber,
      reason: params.reason,
      subtotalPaise,
      taxPaise,
      totalPaise: refundTotal,
      providerRefundId: params.providerRefundId ?? null,
      externalEventId: params.externalEventId,
    },
  });

  if (invoice) {
    const existingCreditSum = await tx.creditNote.aggregate({
      where: { invoiceId: invoice.id },
      _sum: { totalPaise: true },
    });
    const refundedTotal = existingCreditSum._sum.totalPaise ?? refundTotal;
    const nextStatus =
      params.isFullRefund || refundedTotal >= invoice.totalPaise
        ? 'REFUNDED'
        : 'PARTIALLY_REFUNDED';
    await tx.invoice.update({
      where: { id: invoice.id },
      data: { status: nextStatus },
    });
  }

  return note;
}

export async function listUserInvoices(userId: string): Promise<InvoiceDto[]> {
  const rows = await db().invoice.findMany({
    where: { userId },
    include: { creditNotes: { orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return rows.map((row) => {
    assertOwnership(userId, row.userId ? { userId: row.userId } : null);
    return serializeInvoice(row);
  });
}

export async function getUserInvoiceDetail(userId: string, invoiceId: string): Promise<InvoiceDto> {
  const row = await db().invoice.findFirst({
    where: { id: invoiceId, userId },
    include: { creditNotes: { orderBy: { createdAt: 'asc' } } },
  });
  if (!row) {
    throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
  }
  assertOwnership(userId, row.userId ? { userId: row.userId } : null);
  return serializeInvoice(row);
}

export async function getReconciliationReport(): Promise<AdminReconciliationReportDto> {
  const client = db();
  const [paymentEvents, invoices, creditNotes] = await Promise.all([
    client.billingEvent.findMany({
      where: {
        kind: {
          in: [
            'SUBSCRIPTION_PAYMENT',
            'PLAN_CHANGE_UPGRADE',
            'SPRINT_PAYMENT_CONFLICT',
            'SUBSCRIPTION_CHARGE_AFTER_REFUND',
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    client.invoice.findMany({
      include: { creditNotes: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    client.creditNote.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
  ]);

  const invoiceByExternal = new Map(
    invoices.filter((i) => i.externalEventId).map((i) => [i.externalEventId!, i]),
  );

  const mismatches: ReconciliationMismatchDto[] = [];

  for (const ev of paymentEvents) {
    if (!ev.externalEventId) continue;
    const inv = invoiceByExternal.get(ev.externalEventId);
    if (!inv) {
      mismatches.push({
        kind: 'MISSING_INVOICE',
        referenceId: ev.externalEventId,
        userId: ev.userId,
        expectedPaise: null,
        actualPaise: null,
        details: `Payment event "${ev.description}" has no matching invoice.`,
        createdAt: ev.createdAt.toISOString(),
      });
    }
  }

  for (const inv of invoices) {
    const refunded = inv.creditNotes.reduce((acc, c) => acc + c.totalPaise, 0);
    if (refunded > inv.totalPaise) {
      mismatches.push({
        kind: 'AMOUNT_MISMATCH',
        referenceId: inv.invoiceNumber,
        userId: inv.userId,
        expectedPaise: inv.totalPaise,
        actualPaise: refunded,
        details: `Credit notes (${refunded} paise) exceed invoice total (${inv.totalPaise} paise).`,
        createdAt: inv.createdAt.toISOString(),
      });
    }
  }

  for (const cn of creditNotes) {
    if (!cn.invoiceId) {
      mismatches.push({
        kind: 'ORPHAN_REFUND',
        referenceId: cn.creditNoteNumber,
        userId: cn.userId,
        expectedPaise: null,
        actualPaise: cn.totalPaise,
        details: `Credit note ${cn.creditNoteNumber} (${cn.reason}) is not linked to an invoice.`,
        createdAt: cn.createdAt.toISOString(),
      });
    }
  }

  const grossBilledPaise = invoices.reduce((acc, i) => acc + i.totalPaise, 0);
  const refundedPaise = creditNotes.reduce((acc, c) => acc + c.totalPaise, 0);

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalPaymentsRecorded: paymentEvents.length,
      totalInvoicesIssued: invoices.length,
      totalCreditNotesIssued: creditNotes.length,
      grossBilledPaise,
      refundedPaise,
      netBilledPaise: grossBilledPaise - refundedPaise,
      mismatchCount: mismatches.length,
    },
    mismatches,
  };
}
