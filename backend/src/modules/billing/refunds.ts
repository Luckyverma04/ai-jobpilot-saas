import { Prisma, type Invoice, type RefundRequest, type Subscription } from '@prisma/client';
import {
  LEGAL,
  PlanCode,
  REFUND_PROCESSING_STALE_MS,
  RefundRequestItemSchema,
  RefundRequestStatus,
  type AdminDecideRefundRequestDto,
  type CreateRefundRequestDto,
  type RefundRequestItemDto,
  type RefundRequestStatusDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { sendSystemEmail } from '../auth/mail.js';
import { logger } from '../../config/logger.js';
import { serial } from '../applications/applications.service.js';
import { event, getConfiguredPlans } from './ledger.js';
import { createCreditNoteForRefund } from './invoices.js';
import { reverseReferralForRefund } from './referrals.js';

type Tx = Prisma.TransactionClient;

// Audit actor when a refund arrives by webhook and no admin was involved.
const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

export const refundedSubscriptionEventId = (id: string) => `razorpay:sub-refunded:${id}`;
const closedSubscriptionEventId = (id: string) => `razorpay:sub-cancel-confirmed:${id}`;

function formatInrPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function assertRazorpayTestSafe() {
  if (env.ENABLE_LIVE_PAYMENTS) return;
  if (!env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) {
    throw new AppError(
      503,
      'LIVE_PAYMENTS_DISABLED',
      'Live Razorpay keys are blocked while ENABLE_LIVE_PAYMENTS=false. Use test-mode keys.',
    );
  }
}

export async function cancelRazorpaySubscriptionAtPeriodEnd(
  subscriptionId: string,
): Promise<{ currentPeriodEnd: Date | null }> {
  return cancelRazorpaySubscription(subscriptionId, 1);
}

async function cancelRazorpaySubscription(
  subscriptionId: string,
  cancelAtCycleEnd: 0 | 1,
): Promise<{ currentPeriodEnd: Date | null }> {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError(
      502,
      'SUBSCRIPTION_CANCEL_FAILED',
      'We could not cancel your subscription. Please try again.',
    );
  }
  assertRazorpayTestSafe();
  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  let response: Response;
  try {
    response = await fetch(
      `https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: 'Basic ' + auth,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cancel_at_cycle_end: cancelAtCycleEnd }),
      },
    );
  } catch {
    throw new AppError(
      502,
      'SUBSCRIPTION_CANCEL_FAILED',
      'We could not cancel your subscription. Please try again.',
    );
  }
  if (!response.ok) {
    const errBody = (await response.json().catch(() => null)) as {
      error?: { description?: string; code?: string };
    } | null;
    const desc = errBody?.error?.description ?? '';
    if (response.status === 400 && /already.{0,20}cancel/i.test(desc)) {
      return { currentPeriodEnd: null };
    }
    throw new AppError(
      502,
      'SUBSCRIPTION_CANCEL_FAILED',
      'We could not cancel your subscription. Please try again.',
    );
  }
  const body = (await response.json().catch(() => null)) as {
    current_end?: unknown;
  } | null;
  const endSec = body?.current_end;
  return {
    currentPeriodEnd:
      typeof endSec === 'number' && Number.isFinite(endSec) && endSec > 0
        ? new Date(endSec * 1000)
        : null,
  };
}

/** Records that Razorpay no longer charges a refunded subscription and drops its id. */
export async function confirmRefundedSubscriptionClosed(userId: string, subscriptionId: string) {
  await serial(userId, async (tx) => {
    await tx.subscription.updateMany({
      where: { userId, providerSubscriptionId: subscriptionId },
      data: { providerSubscriptionId: null },
    });
    const externalEventId = closedSubscriptionEventId(subscriptionId);
    const seen = await tx.billingEvent.findUnique({
      where: { externalEventId },
      select: { id: true },
    });
    if (seen) return;
    const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId } });
    await event(
      tx,
      userId,
      'SUBSCRIPTION_CANCELED',
      'Razorpay subscription closed after refund',
      0,
      usage.aiCreditsRemaining,
      externalEventId,
    );
  });
}

/**
 * Stops future charges after a full refund. Call after the refund transaction commits.
 * Never throws: the refund already happened, so a failure is left for an admin to finish.
 */
export async function cancelRefundedSubscription(params: {
  userId: string;
  subscriptionId: string;
  refundRequestId: string | null;
  adminUserId: string | null;
}): Promise<void> {
  try {
    await cancelRazorpaySubscription(params.subscriptionId, 0);
    await confirmRefundedSubscriptionClosed(params.userId, params.subscriptionId);
  } catch {
    try {
      await db().adminAuditEvent.create({
        data: {
          adminUserId: params.adminUserId ?? SYSTEM_ACTOR_ID,
          action: 'billing.subscription_cancel_failed',
          targetType: params.refundRequestId ? 'RefundRequest' : 'Subscription',
          targetId: params.refundRequestId ?? params.subscriptionId,
          summary: `Cancel the Razorpay subscription manually: ${params.subscriptionId}`.slice(0, 300),
          metadata: { subscriptionId: params.subscriptionId, userId: params.userId },
        },
      });
    } catch (err) {
      logger.error(
        { err, subscriptionId: params.subscriptionId },
        'Cancel the Razorpay subscription manually: cancel and audit write both failed',
      );
    }
  }
}

/** Refund requests whose subscription still has to be cancelled by hand. */
async function cancelFailedRequestIds(requestIds: string[]): Promise<Set<string>> {
  if (!requestIds.length) return new Set();
  const failures = await db().adminAuditEvent.findMany({
    where: {
      action: 'billing.subscription_cancel_failed',
      targetType: 'RefundRequest',
      targetId: { in: requestIds },
    },
    select: { targetId: true, metadata: true },
  });
  const pending = failures.map((f) => ({
    requestId: f.targetId,
    closedEventId: closedSubscriptionEventId(
      String((f.metadata as { subscriptionId?: unknown } | null)?.subscriptionId),
    ),
  }));
  const closed = await db().billingEvent.findMany({
    where: { externalEventId: { in: pending.map((p) => p.closedEventId) } },
    select: { externalEventId: true },
  });
  const closedIds = new Set(closed.map((c) => c.externalEventId));
  return new Set(pending.filter((p) => !closedIds.has(p.closedEventId)).map((p) => p.requestId));
}

async function serializeForAdmin(
  row: Parameters<typeof serializeRefundRequest>[0],
): Promise<RefundRequestItemDto> {
  const failed = await cancelFailedRequestIds([row.id]);
  return { ...serializeRefundRequest(row), subscriptionCancelFailed: failed.has(row.id) };
}

/** Status only moves forward: a confirmed refund is never downgraded. */
function nextRefundStatus(current: string, target: 'APPROVED' | 'REFUNDED'): RefundRequestStatusDto {
  if (current === 'REFUNDED' || target === 'REFUNDED') return 'REFUNDED';
  return 'APPROVED';
}

/** Writes the approval audit entry and user notification once per refund request. */
async function recordRefundApproval(
  tx: Tx,
  params: {
    userId: string;
    requestId: string;
    adminUserId: string;
    adminNote: string;
    refundId: string | null;
    amountPaise: number;
    invoiceNumber: string;
  },
): Promise<boolean> {
  const seen = await tx.adminAuditEvent.findFirst({
    where: {
      action: 'billing.refund_approved',
      targetType: 'RefundRequest',
      targetId: params.requestId,
    },
    select: { id: true },
  });
  if (seen) return false;
  await tx.adminAuditEvent.create({
    data: {
      adminUserId: params.adminUserId,
      action: 'billing.refund_approved',
      targetType: 'RefundRequest',
      targetId: params.requestId,
      summary: `Approved refund ${params.refundId ?? ''} (${params.invoiceNumber}): ${params.adminNote}`.slice(0, 300),
      metadata: {
        refundId: params.refundId,
        amountPaise: params.amountPaise,
        note: params.adminNote,
      },
    },
  });
  await tx.notification.create({
    data: {
      userId: params.userId,
      title: 'Refund approved',
      body: `Your refund request for ${params.invoiceNumber} (${formatInrPaise(params.amountPaise)}) has been approved.`,
    },
  });
  return true;
}

function serializeRefundRequest(
  row: RefundRequest & {
    invoice: Invoice;
    user?: { email: string } | null;
  },
): RefundRequestItemDto {
  return RefundRequestItemSchema.parse({
    id: row.id,
    userId: row.userId,
    ...(row.user?.email ? { userEmail: row.user.email } : {}),
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoice.invoiceNumber,
    invoiceTotalPaise: row.invoice.totalPaise,
    invoicePlanCode: row.invoice.planCode,
    invoiceBillingInterval: row.invoice.billingInterval,
    invoiceStatus: row.invoice.status,
    invoiceCreatedAt: row.invoice.createdAt.toISOString(),
    provider: row.invoice.provider,
    providerPaymentId: row.providerPaymentId,
    reason: row.reason,
    status: row.status as RefundRequestStatusDto,
    amountPaise: row.amountPaise,
    providerRefundId: row.providerRefundId,
    adminNote: row.adminNote,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

async function subscriptionStale(tx: Tx, userId: string, at?: Date) {
  if (!at) return false;
  const [row] = await tx.$queryRaw<
    { providerEventAt: Date | null }[]
  >`SELECT "providerEventAt" FROM "Subscription" WHERE "userId"=${userId}::uuid`;
  return !!(row?.providerEventAt && row.providerEventAt > at);
}

async function advanceSubscriptionClock(tx: Tx, userId: string, at?: Date) {
  if (at) {
    await tx.$executeRaw`UPDATE "Subscription" SET "providerEventAt"=${at} WHERE "userId"=${userId}::uuid`;
  }
}

export async function applyRazorpayRefundInTx(
  tx: Tx,
  params: {
    userId: string;
    paymentId: string;
    refundId: string;
    refundAmountPaise: number | null;
    isFullRefund: boolean;
    reason: string;
    refundEventId: string;
    eventAt?: Date;
    targetRequestStatus: 'APPROVED' | 'REFUNDED';
    adminDecision?: {
      adminUserId: string;
      adminNote: string;
      requestId: string;
    };
  },
): Promise<{
  applied: boolean;
  duplicate: boolean;
  reverseReferral: boolean;
  newlyDecided: boolean;
  /** Recurring subscription to cancel at Razorpay after this transaction commits. */
  cancelSubscriptionId: string | null;
  refundRequestId: string | null;
  decidedByAdminId: string | null;
}> {
  const existingEvent = await tx.billingEvent.findUnique({
    where: { externalEventId: params.refundEventId },
    select: { id: true, userId: true },
  });

  const matchingInvoice = await tx.invoice.findFirst({
    where: { userId: params.userId, providerPaymentId: params.paymentId },
    orderBy: { createdAt: 'desc' },
  });

  const linkedRequest = await tx.refundRequest.findFirst({
    where: params.adminDecision
      ? { id: params.adminDecision.requestId, userId: params.userId }
      : matchingInvoice
        ? { invoiceId: matchingInvoice.id, userId: params.userId }
        : { providerPaymentId: params.paymentId, userId: params.userId },
  });

  if (existingEvent) {
    assertOwnership(params.userId, existingEvent);
    let newlyDecided = false;
    // Keep RefundRequest synchronized cleanly if API approval and refund.processed race.
    if (linkedRequest) {
      await tx.refundRequest.update({
        where: { id: linkedRequest.id },
        data: {
          status: nextRefundStatus(linkedRequest.status, params.targetRequestStatus),
          providerRefundId: linkedRequest.providerRefundId ?? params.refundId,
          ...(params.adminDecision
            ? {
                adminNote: params.adminDecision.adminNote,
                decidedByAdmin: { connect: { id: params.adminDecision.adminUserId } },
                decidedAt: linkedRequest.decidedAt ?? new Date(),
              }
            : {}),
        },
      });
      if (params.adminDecision) {
        newlyDecided = await recordRefundApproval(tx, {
          userId: params.userId,
          requestId: linkedRequest.id,
          adminUserId: params.adminDecision.adminUserId,
          adminNote: params.adminDecision.adminNote,
          refundId: params.refundId,
          amountPaise: params.refundAmountPaise ?? linkedRequest.amountPaise,
          invoiceNumber: matchingInvoice?.invoiceNumber ?? 'your invoice',
        });
      }
    }
    return {
      applied: false,
      duplicate: true,
      reverseReferral: false,
      newlyDecided,
      cancelSubscriptionId: null,
      refundRequestId: linkedRequest?.id ?? null,
      decidedByAdminId: linkedRequest?.decidedByAdminId ?? null,
    };
  }

  const current: Subscription | null = await tx.subscription.findUnique({
    where: { userId: params.userId },
  });
  const usage = await tx.usageCredit.findUniqueOrThrow({ where: { userId: params.userId } });
  const free = (await getConfiguredPlans(tx)).FREE;
  let balance = usage.aiCreditsRemaining;

  const isStale = await subscriptionStale(tx, params.userId, params.eventAt);
  const matchesActiveSub =
    current?.provider === 'RAZORPAY' &&
    !current.complimentary &&
    !isStale &&
    current.providerPaymentId === params.paymentId;

  const hasOwnedInvoice = Boolean(matchingInvoice && !current?.complimentary && !isStale);

  if (matchesActiveSub || hasOwnedInvoice) {
    await createCreditNoteForRefund(tx, {
      userId: params.userId,
      providerPaymentId: params.paymentId,
      providerRefundId: params.refundId,
      externalEventId: params.refundEventId,
      refundAmountPaise: params.refundAmountPaise,
      isFullRefund: params.isFullRefund,
      reason: params.reason,
    });
  }

  let reverseReferral = false;
  let cancelSubscriptionId: string | null = null;
  if (matchesActiveSub && params.isFullRefund && matchingInvoice?.kind !== 'CREDIT_PACK') {
    balance = Math.max(0, free.monthlyAiCredits - usage.monthlyUsed) + usage.bonusRemaining;
    await advanceSubscriptionClock(tx, params.userId, params.eventAt);
    await tx.subscription.update({
      where: { userId: params.userId },
      data: {
        planCode: PlanCode.FREE,
        status: 'CANCELED',
        gracePeriodEndsAt: null,
        pendingPlanCode: null,
        pendingBillingInterval: null,
        pendingPlanEffectiveAt: null,
        dailyOverride: null,
      },
    });
    await tx.usageCredit.update({
      where: { userId: params.userId },
      data: { aiCreditsRemaining: balance },
    });
    reverseReferral = true;

    const subId = current?.providerSubscriptionId;
    if (subId?.startsWith('sub_')) {
      cancelSubscriptionId = subId;
      // Committed with the downgrade, so a later charge is refused even if the cancel call fails.
      await event(
        tx,
        params.userId,
        'SUBSCRIPTION_REFUNDED',
        'Recurring subscription ended by a full refund',
        0,
        balance,
        refundedSubscriptionEventId(subId),
      );
    }
  }

  await event(
    tx,
    params.userId,
    'PAYMENT_REFUNDED',
    params.isFullRefund ? 'Razorpay payment refunded' : 'Razorpay partial refund',
    balance - usage.aiCreditsRemaining,
    balance,
    params.refundEventId,
  );

  if (linkedRequest) {
    await tx.refundRequest.update({
      where: { id: linkedRequest.id },
      data: {
        status: nextRefundStatus(linkedRequest.status, params.targetRequestStatus),
        providerRefundId: linkedRequest.providerRefundId ?? params.refundId,
        ...(params.adminDecision
          ? {
              adminNote: params.adminDecision.adminNote,
              decidedByAdmin: { connect: { id: params.adminDecision.adminUserId } },
              decidedAt: linkedRequest.decidedAt ?? new Date(),
            }
          : {}),
      },
    });
  }

  if (params.adminDecision) {
    await recordRefundApproval(tx, {
      userId: params.userId,
      requestId: params.adminDecision.requestId,
      adminUserId: params.adminDecision.adminUserId,
      adminNote: params.adminDecision.adminNote,
      refundId: params.refundId,
      amountPaise: params.refundAmountPaise ?? matchingInvoice?.totalPaise ?? 0,
      invoiceNumber: matchingInvoice?.invoiceNumber ?? 'your invoice',
    });
  }

  return {
    applied: true,
    duplicate: false,
    reverseReferral,
    newlyDecided: Boolean(params.adminDecision),
    cancelSubscriptionId,
    refundRequestId: linkedRequest?.id ?? null,
    decidedByAdminId: linkedRequest?.decidedByAdminId ?? null,
  };
}

export async function createRefundRequest(
  userId: string,
  input: CreateRefundRequestDto,
): Promise<RefundRequestItemDto> {
  let userEmail: string | null = null;
  let invoiceNumber = '';
  let amountPaise = 0;

  let created: RefundRequest & { invoice: Invoice };
  try {
    created = await serial(userId, async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id: input.invoiceId },
        include: { refundRequest: true, creditNotes: true },
      });
      if (!invoice || invoice.userId !== userId) {
        throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
      }
      assertOwnership(userId, { userId: invoice.userId });
      if (invoice.status !== 'PAID') {
        throw new AppError(409, 'INVOICE_NOT_ELIGIBLE', 'Only paid invoices can be refunded.');
      }
      if (invoice.refundRequest || invoice.creditNotes.length > 0) {
        throw new AppError(
          409,
          'REFUND_ALREADY_REQUESTED',
          'A refund has already been requested or issued for this invoice.',
        );
      }
      if (invoice.totalPaise <= 0) {
        throw new AppError(
          409,
          'INVOICE_NOT_ELIGIBLE',
          'Zero-amount invoices cannot be refunded.',
        );
      }
      if (invoice.provider !== 'RAZORPAY' || !invoice.providerPaymentId) {
        throw new AppError(
          409,
          'INVOICE_NOT_ELIGIBLE',
          'Only captured Razorpay invoices are eligible for self-serve refund requests.',
        );
      }
      const windowMs = LEGAL.refundWindowDays * 86_400_000;
      if (Date.now() - invoice.createdAt.getTime() > windowMs) {
        throw new AppError(
          409,
          'REFUND_WINDOW_EXPIRED',
          `Refunds can only be requested within ${LEGAL.refundWindowDays} days of purchase.`,
        );
      }

      const row = await tx.refundRequest.create({
        data: {
          userId,
          invoiceId: invoice.id,
          reason: input.reason,
          status: 'REQUESTED',
          amountPaise: invoice.totalPaise,
          providerPaymentId: invoice.providerPaymentId,
        },
        include: { invoice: true },
      });

      await tx.notification.create({
        data: {
          userId,
          title: 'Refund request submitted',
          body: `We received your refund request for invoice ${invoice.invoiceNumber} (${formatInrPaise(invoice.totalPaise)}).`,
        },
      });

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      userEmail = user?.email ?? null;
      invoiceNumber = invoice.invoiceNumber;
      amountPaise = invoice.totalPaise;
      return row;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new AppError(
        409,
        'REFUND_ALREADY_REQUESTED',
        'A refund has already been requested for this invoice.',
      );
    }
    throw err;
  }

  if (userEmail) {
    void sendSystemEmail({
      to: userEmail,
      subject: `AI JobPilot · Refund request received (${invoiceNumber})`,
      text: `We have received your refund request for invoice ${invoiceNumber} (${formatInrPaise(amountPaise)}). Our team will review it under our ${LEGAL.refundWindowDays}-day refund policy and update you by email.`,
      respectDailyCap: true,
    }).catch(() => {});
  }

  return serializeRefundRequest(created);
}

export async function listUserRefundRequests(userId: string): Promise<RefundRequestItemDto[]> {
  const rows = await db().refundRequest.findMany({
    where: { userId },
    include: { invoice: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
  });
  return rows.map((row) => {
    assertOwnership(userId, row);
    return serializeRefundRequest(row);
  });
}

async function syncSprintConflictRefunds(): Promise<void> {
  const conflicts = await db().billingEvent.findMany({
    where: {
      kind: { in: ['SPRINT_PAYMENT_CONFLICT', 'SUBSCRIPTION_CHARGE_AFTER_REFUND'] },
      externalEventId: { not: null },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
    select: { userId: true, externalEventId: true, kind: true },
  });
  const extIds = conflicts
    .map((c) => c.externalEventId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (!extIds.length) return;

  const invoices = await db().invoice.findMany({
    where: {
      externalEventId: { in: extIds },
      status: 'PAID',
      userId: { not: null },
      providerPaymentId: { not: null },
      refundRequest: null,
      creditNotes: { none: {} },
    },
    select: {
      id: true,
      userId: true,
      totalPaise: true,
      providerPaymentId: true,
      externalEventId: true,
    },
  });
  const chargedAfterRefund = new Set(
    conflicts
      .filter((c) => c.kind === 'SUBSCRIPTION_CHARGE_AFTER_REFUND')
      .map((c) => c.externalEventId),
  );

  for (const inv of invoices) {
    if (!inv.userId || !inv.providerPaymentId) continue;
    try {
      await db().refundRequest.create({
        data: {
          userId: inv.userId,
          invoiceId: inv.id,
          reason: chargedAfterRefund.has(inv.externalEventId)
            ? 'Auto-flagged: subscription charged after a refund (refund due)'
            : 'Auto-flagged: Job Sprint payment conflict (refund due)',
          status: 'REQUESTED',
          amountPaise: inv.totalPaise,
          providerPaymentId: inv.providerPaymentId,
        },
      });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) {
        throw err;
      }
    }
  }
}

export async function adminListRefundRequests(status?: string): Promise<RefundRequestItemDto[]> {
  const parsedStatus = status ? RefundRequestStatus.parse(status) : undefined;
  await syncSprintConflictRefunds();
  const rows = await db().refundRequest.findMany({
    where: parsedStatus ? { status: parsedStatus } : {},
    include: {
      invoice: true,
      user: { select: { email: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });
  const cancelFailed = await cancelFailedRequestIds(rows.map((row) => row.id));
  return rows.map((row) => ({
    ...serializeRefundRequest(row),
    subscriptionCancelFailed: cancelFailed.has(row.id),
  }));
}

const refundInProgress = () =>
  new AppError(409, 'REFUND_IN_PROGRESS', 'This refund is already being processed.');

const RazorpayRefundSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int().positive().optional(),
  status: z.string().optional(),
  // Razorpay sends an empty array when a refund has no notes.
  notes: z.unknown().optional(),
});

/**
 * Refunds the full payment, first reusing a refund Razorpay already holds. An earlier attempt may
 * have succeeded even though we never saw the response.
 */
async function refundAtRazorpay(
  row: RefundRequest & { invoice: Invoice },
): Promise<
  | { ok: true; refund: { id: string; amount: number; status?: string } }
  | { ok: false; statusCode: number | null }
> {
  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const base = `https://api.razorpay.com/v1/payments/${encodeURIComponent(row.providerPaymentId!)}`;
  let statusCode: number | null = null;
  try {
    const listed = await fetch(`${base}/refunds`, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Basic ' + auth },
    });
    statusCode = listed.status;
    if (!listed.ok) return { ok: false, statusCode };
    const live = z
      .object({ items: z.array(RazorpayRefundSchema) })
      .parse(await listed.json())
      .items.filter((r) => r.status !== 'failed');
    const own = live.find(
      (r) => (r.notes as { refundRequestId?: unknown } | null)?.refundRequestId === row.id,
    );
    const total = live.reduce((sum, r) => sum + (r.amount ?? 0), 0);
    const existing = own ?? (total >= row.amountPaise ? live[0] : undefined);
    if (existing) {
      return {
        ok: true,
        refund: {
          id: existing.id,
          amount: (own ? own.amount : undefined) ?? row.amountPaise,
          status: existing.status,
        },
      };
    }

    statusCode = null;
    const created = await fetch(`${base}/refund`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Basic ' + auth,
        'Content-Type': 'application/json',
        'X-Razorpay-Idempotency': `jp-refund-${row.id}`,
      },
      body: JSON.stringify({
        amount: row.amountPaise,
        notes: {
          refundRequestId: row.id,
          invoiceNumber: row.invoice.invoiceNumber,
          userId: row.userId,
        },
      }),
    });
    statusCode = created.status;
    if (!created.ok) return { ok: false, statusCode };
    const refund = RazorpayRefundSchema.parse(await created.json());
    if (refund.status === 'failed') return { ok: false, statusCode };
    return {
      ok: true,
      refund: { id: refund.id, amount: refund.amount ?? row.amountPaise, status: refund.status },
    };
  } catch {
    return { ok: false, statusCode };
  }
}

export async function adminDecideRefundRequest(
  adminUserId: string,
  requestId: string,
  input: AdminDecideRefundRequestDto,
): Promise<RefundRequestItemDto> {
  const existing = await db().refundRequest.findUnique({
    where: { id: requestId },
    include: {
      invoice: true,
      user: { select: { email: true, deletedAt: true } },
    },
  });
  if (!existing) {
    throw new AppError(404, 'REFUND_REQUEST_NOT_FOUND', 'Refund request not found.');
  }
  if (existing.user.deletedAt) {
    throw new AppError(409, 'ACCOUNT_DELETED', 'Cannot process refund for an erased account.');
  }

  if (input.decision === 'REJECTED') {
    const updated = await serial(existing.userId, async (tx) => {
      const latest = await tx.refundRequest.findUnique({
        where: { id: requestId },
        include: { invoice: true, user: { select: { email: true } } },
      });
      if (!latest) {
        throw new AppError(404, 'REFUND_REQUEST_NOT_FOUND', 'Refund request not found.');
      }
      if (latest.status === 'PROCESSING') {
        throw refundInProgress();
      }
      if (!['REQUESTED', 'FAILED'].includes(latest.status)) {
        throw new AppError(
          409,
          'REFUND_ALREADY_DECIDED',
          `This refund request is already ${latest.status.toLowerCase()}.`,
        );
      }
      const next = await tx.refundRequest.update({
        where: { id: latest.id },
        data: {
          status: 'REJECTED',
          adminNote: input.note,
          decidedByAdminId: adminUserId,
          decidedAt: new Date(),
        },
        include: { invoice: true, user: { select: { email: true } } },
      });
      await tx.adminAuditEvent.create({
        data: {
          adminUserId,
          action: 'billing.refund_rejected',
          targetType: 'RefundRequest',
          targetId: latest.id,
          summary: `Rejected refund for ${latest.invoice.invoiceNumber}: ${input.note}`.slice(0, 300),
          metadata: { invoiceNumber: latest.invoice.invoiceNumber, note: input.note },
        },
      });
      await tx.notification.create({
        data: {
          userId: latest.userId,
          title: 'Refund request declined',
          body: `Your refund request for ${latest.invoice.invoiceNumber} was declined: ${input.note}`,
        },
      });
      return next;
    });

    void sendSystemEmail({
      to: updated.user.email,
      subject: `AI JobPilot · Refund request update (${updated.invoice.invoiceNumber})`,
      text: `Your refund request for invoice ${updated.invoice.invoiceNumber} (${formatInrPaise(updated.amountPaise)}) was declined.\n\nReason: ${input.note}`,
      respectDailyCap: true,
    }).catch(() => {});

    return serializeForAdmin(updated);
  }

  // decision === 'APPROVED'
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError(503, 'PROVIDER_UNCONFIGURED', 'Razorpay is not configured.');
  }
  assertRazorpayTestSafe();

  const lockedCheck = await serial(existing.userId, async (tx) => {
    const latest = await tx.refundRequest.findUnique({
      where: { id: requestId },
      include: { invoice: true, user: { select: { email: true } } },
    });
    if (!latest) {
      throw new AppError(404, 'REFUND_REQUEST_NOT_FOUND', 'Refund request not found.');
    }
    if (
      latest.status === 'REJECTED' ||
      latest.status === 'APPROVED' ||
      (latest.status === 'REFUNDED' && latest.decidedByAdminId !== null)
    ) {
      throw new AppError(
        409,
        'REFUND_ALREADY_DECIDED',
        `This refund request is already ${latest.status.toLowerCase()}.`,
      );
    }
    if (!latest.providerPaymentId) {
      throw new AppError(
        409,
        'INVOICE_NOT_ELIGIBLE',
        'No Razorpay payment ID is associated with this refund request.',
      );
    }
    if (latest.status === 'REFUNDED' && latest.providerRefundId && !latest.decidedByAdminId) {
      const finalized = await tx.refundRequest.update({
        where: { id: latest.id },
        data: {
          adminNote: input.note,
          decidedByAdminId: adminUserId,
          decidedAt: latest.decidedAt ?? new Date(),
        },
        include: { invoice: true, user: { select: { email: true } } },
      });
      await tx.adminAuditEvent.create({
        data: {
          adminUserId,
          action: 'billing.refund_approved',
          targetType: 'RefundRequest',
          targetId: latest.id,
          summary: `Approved refund ${latest.providerRefundId} (${latest.invoice.invoiceNumber}, webhook arrived first)`.slice(0, 300),
          metadata: {
            refundId: latest.providerRefundId,
            amountPaise: latest.amountPaise,
            note: input.note,
            webhookArrivedFirst: true,
          },
        },
      });
      return { alreadyWebhookRefunded: true as const, row: finalized };
    }
    // Claim the row before calling Razorpay so only one approval can move money.
    const claim = await tx.refundRequest.updateMany({
      where: {
        id: latest.id,
        OR: [
          { status: { in: ['REQUESTED', 'FAILED'] } },
          {
            status: 'PROCESSING',
            updatedAt: { lt: new Date(Date.now() - REFUND_PROCESSING_STALE_MS) },
          },
        ],
      },
      data: {
        status: 'PROCESSING',
        decidedByAdminId: adminUserId,
        decidedAt: new Date(),
        adminNote: input.note,
      },
    });
    if (claim.count === 0) {
      if (latest.status === 'PROCESSING') throw refundInProgress();
      throw new AppError(
        409,
        'REFUND_ALREADY_DECIDED',
        `This refund request is already ${latest.status.toLowerCase()}.`,
      );
    }
    return { alreadyWebhookRefunded: false as const, row: latest };
  });

  if (lockedCheck.alreadyWebhookRefunded) {
    const finalizedRow = lockedCheck.row;
    void sendSystemEmail({
      to: finalizedRow.user.email,
      subject: `AI JobPilot · Refund approved (${finalizedRow.invoice.invoiceNumber})`,
      text: `Your refund request for invoice ${finalizedRow.invoice.invoiceNumber} (${formatInrPaise(finalizedRow.amountPaise)}) has been approved (Refund ref: ${finalizedRow.providerRefundId}).\n\nAdmin note: ${input.note}`,
      respectDailyCap: true,
    }).catch(() => {});
    return serializeForAdmin(finalizedRow);
  }

  const targetRow = lockedCheck.row;
  const gateway = await refundAtRazorpay(targetRow);

  if (!gateway.ok) {
    const confirmed = await serial(targetRow.userId, async (tx) => {
      // Only a row still being processed can fail; a webhook-confirmed refund is left alone.
      const failed = await tx.refundRequest.updateMany({
        where: { id: targetRow.id, status: 'PROCESSING' },
        data: { status: 'FAILED' },
      });
      if (failed.count > 0) {
        await tx.adminAuditEvent.create({
          data: {
            adminUserId,
            action: 'billing.refund_failed',
            targetType: 'RefundRequest',
            targetId: targetRow.id,
            summary: `Razorpay refund failed for ${targetRow.invoice.invoiceNumber} (HTTP ${gateway.statusCode ?? 'ERR'})`.slice(0, 300),
            metadata: {
              invoiceNumber: targetRow.invoice.invoiceNumber,
              statusCode: gateway.statusCode,
            },
          },
        });
        return null;
      }
      const row = await tx.refundRequest.findUnique({
        where: { id: targetRow.id },
        include: { invoice: true, user: { select: { email: true } } },
      });
      if (row?.status !== 'REFUNDED') return null;
      await recordRefundApproval(tx, {
        userId: row.userId,
        requestId: row.id,
        adminUserId,
        adminNote: input.note,
        refundId: row.providerRefundId,
        amountPaise: row.amountPaise,
        invoiceNumber: row.invoice.invoiceNumber,
      });
      return row;
    });
    if (confirmed) return serializeForAdmin(confirmed);
    throw new AppError(
      502,
      'RAZORPAY_REFUND_FAILED',
      'Razorpay refund request failed. Please retry shortly.',
    );
  }

  const parsedRefund = gateway.refund;
  const targetStatus: 'APPROVED' | 'REFUNDED' =
    parsedRefund.status === 'processed' ? 'REFUNDED' : 'APPROVED';
  const refundEventId = `razorpay:refund:${parsedRefund.id}`;

  const outcome = await serial(targetRow.userId, async (tx) => {
    const res = await applyRazorpayRefundInTx(tx, {
      userId: targetRow.userId,
      paymentId: targetRow.providerPaymentId!,
      refundId: parsedRefund.id,
      refundAmountPaise: parsedRefund.amount,
      isFullRefund: true,
      reason: `Refund approved (${targetRow.invoice.invoiceNumber})`,
      refundEventId,
      targetRequestStatus: targetStatus,
      adminDecision: {
        adminUserId,
        adminNote: input.note,
        requestId: targetRow.id,
      },
    });
    const updatedRow = await tx.refundRequest.findUniqueOrThrow({
      where: { id: targetRow.id },
      include: { invoice: true, user: { select: { email: true } } },
    });
    return { ...res, updatedRow };
  });

  if (outcome.cancelSubscriptionId) {
    await cancelRefundedSubscription({
      userId: targetRow.userId,
      subscriptionId: outcome.cancelSubscriptionId,
      refundRequestId: targetRow.id,
      adminUserId,
    });
  }
  if (outcome.reverseReferral) {
    await reverseReferralForRefund(targetRow.userId);
  }

  if (outcome.applied || outcome.newlyDecided) {
    void sendSystemEmail({
      to: outcome.updatedRow.user.email,
      subject: `AI JobPilot · Refund approved (${outcome.updatedRow.invoice.invoiceNumber})`,
      text: `Your refund request for invoice ${outcome.updatedRow.invoice.invoiceNumber} (${formatInrPaise(outcome.updatedRow.amountPaise)}) has been approved (Refund ref: ${parsedRefund.id}).\n\nAdmin note: ${input.note}`,
      respectDailyCap: true,
    }).catch(() => {});
  }

  return serializeForAdmin(outcome.updatedRow);
}
