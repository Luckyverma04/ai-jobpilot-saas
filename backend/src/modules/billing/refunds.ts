import { Prisma, type Invoice, type RefundRequest, type Subscription } from '@prisma/client';
import {
  LEGAL,
  PlanCode,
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
import { serial } from '../applications/applications.service.js';
import { event, getConfiguredPlans } from './ledger.js';
import { createCreditNoteForRefund } from './invoices.js';
import { reverseReferralForRefund } from './referrals.js';

type Tx = Prisma.TransactionClient;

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
        body: JSON.stringify({ cancel_at_cycle_end: 1 }),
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
): Promise<{ applied: boolean; duplicate: boolean; reverseReferral: boolean; newlyDecided: boolean }> {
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
      const nextStatus: RefundRequestStatusDto =
        params.targetRequestStatus === 'REFUNDED' || linkedRequest.status === 'REFUNDED'
          ? 'REFUNDED'
          : (linkedRequest.status as RefundRequestStatusDto);
      const data: Prisma.RefundRequestUpdateInput = {};
      if (nextStatus !== linkedRequest.status) {
        data.status = nextStatus;
      }
      if (!linkedRequest.providerRefundId) {
        data.providerRefundId = params.refundId;
      }
      if (params.adminDecision && !linkedRequest.decidedByAdminId) {
        data.decidedByAdmin = { connect: { id: params.adminDecision.adminUserId } };
        data.adminNote = params.adminDecision.adminNote;
        data.decidedAt = linkedRequest.decidedAt ?? new Date();
        newlyDecided = true;
      }
      if (Object.keys(data).length > 0) {
        await tx.refundRequest.update({
          where: { id: linkedRequest.id },
          data,
        });
      }
      if (newlyDecided && params.adminDecision) {
        await tx.adminAuditEvent.create({
          data: {
            adminUserId: params.adminDecision.adminUserId,
            action: 'billing.refund_approved',
            targetType: 'RefundRequest',
            targetId: params.adminDecision.requestId,
            summary: `Approved refund ${params.refundId} (webhook arrived first): ${params.adminDecision.adminNote}`.slice(0, 300),
            metadata: {
              refundId: params.refundId,
              amountPaise: params.refundAmountPaise,
              note: params.adminDecision.adminNote,
              webhookArrivedFirst: true,
            },
          },
        });
      }
    }
    return { applied: false, duplicate: true, reverseReferral: false, newlyDecided };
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
        status: params.targetRequestStatus,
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
    await tx.adminAuditEvent.create({
      data: {
        adminUserId: params.adminDecision.adminUserId,
        action: 'billing.refund_approved',
        targetType: 'RefundRequest',
        targetId: params.adminDecision.requestId,
        summary: `Approved refund ${params.refundId} (${matchingInvoice?.invoiceNumber ?? 'invoice'}): ${params.adminDecision.adminNote}`.slice(0, 300),
        metadata: {
          refundId: params.refundId,
          amountPaise: params.refundAmountPaise,
          note: params.adminDecision.adminNote,
        },
      },
    });
    await tx.notification.create({
      data: {
        userId: params.userId,
        title: 'Refund approved',
        body: `Your refund request for ${matchingInvoice?.invoiceNumber ?? 'your invoice'} (${formatInrPaise(params.refundAmountPaise ?? matchingInvoice?.totalPaise ?? 0)}) has been approved.`,
      },
    });
  }

  return { applied: true, duplicate: false, reverseReferral, newlyDecided: Boolean(params.adminDecision) };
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
    where: { kind: 'SPRINT_PAYMENT_CONFLICT', externalEventId: { not: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
    select: { userId: true, externalEventId: true },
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
    },
  });

  for (const inv of invoices) {
    if (!inv.userId || !inv.providerPaymentId) continue;
    try {
      await db().refundRequest.create({
        data: {
          userId: inv.userId,
          invoiceId: inv.id,
          reason: 'Auto-flagged: Job Sprint payment conflict (refund due)',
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
  return rows.map((row) => serializeRefundRequest(row));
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

    return serializeRefundRequest(updated);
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
    return serializeRefundRequest(finalizedRow);
  }

  const targetRow = lockedCheck.row;
  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  let rpResponse: Response | null = null;
  let fetchError = false;
  try {
    rpResponse = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(targetRow.providerPaymentId!)}/refund`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: 'Basic ' + auth,
          'Content-Type': 'application/json',
          'X-Razorpay-Idempotency': `jp-refund-${targetRow.id}`,
        },
        body: JSON.stringify({
          amount: targetRow.amountPaise,
          notes: {
            refundRequestId: targetRow.id,
            invoiceNumber: targetRow.invoice.invoiceNumber,
            userId: targetRow.userId,
          },
        }),
      },
    );
  } catch {
    fetchError = true;
  }

  if (fetchError || !rpResponse || !rpResponse.ok) {
    await serial(targetRow.userId, async (tx) => {
      await tx.refundRequest.update({
        where: { id: targetRow.id },
        data: {
          status: 'FAILED',
          adminNote: input.note,
          decidedByAdminId: adminUserId,
          decidedAt: new Date(),
        },
      });
      await tx.adminAuditEvent.create({
        data: {
          adminUserId,
          action: 'billing.refund_failed',
          targetType: 'RefundRequest',
          targetId: targetRow.id,
          summary: `Razorpay refund failed for ${targetRow.invoice.invoiceNumber} (HTTP ${rpResponse?.status ?? 'ERR'})`.slice(0, 300),
          metadata: {
            invoiceNumber: targetRow.invoice.invoiceNumber,
            statusCode: rpResponse?.status ?? null,
          },
        },
      });
    });
    throw new AppError(
      502,
      'RAZORPAY_REFUND_FAILED',
      'Razorpay refund request failed. Please retry shortly.',
    );
  }

  const parsedRefund = z
    .object({
      id: z.string().min(1),
      amount: z.number().int().positive().optional(),
      status: z.string().optional(),
    })
    .parse(await rpResponse.json());

  const targetStatus: 'APPROVED' | 'REFUNDED' =
    parsedRefund.status === 'processed' ? 'REFUNDED' : 'APPROVED';
  const refundEventId = `razorpay:refund:${parsedRefund.id}`;

  const outcome = await serial(targetRow.userId, async (tx) => {
    const res = await applyRazorpayRefundInTx(tx, {
      userId: targetRow.userId,
      paymentId: targetRow.providerPaymentId!,
      refundId: parsedRefund.id,
      refundAmountPaise: parsedRefund.amount ?? targetRow.amountPaise,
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

  return serializeRefundRequest(outcome.updatedRow);
}
