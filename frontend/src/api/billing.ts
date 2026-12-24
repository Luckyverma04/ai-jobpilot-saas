import {
  CancelSubscriptionResultSchema,
  RefundRequestItemSchema,
  type AdminDecideRefundRequestDto,
  type CancelSubscriptionResultDto,
  type CreateRefundRequestDto,
  type RefundRequestItemDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { authorized } from './client';

/** Stops renewal of the caller's recurring Stripe or Razorpay plan at the end of the paid period. */
export async function cancelSubscription(): Promise<CancelSubscriptionResultDto> {
  return CancelSubscriptionResultSchema.parse(await authorized('/billing/cancel', 'POST', {}));
}

export async function listRefundRequests(): Promise<RefundRequestItemDto[]> {
  return z.array(RefundRequestItemSchema).parse(await authorized('/billing/refund-requests'));
}

export async function createRefundRequest(
  input: CreateRefundRequestDto,
): Promise<RefundRequestItemDto> {
  return RefundRequestItemSchema.parse(
    await authorized('/billing/refund-requests', 'POST', input),
  );
}

export async function adminListRefundRequests(): Promise<RefundRequestItemDto[]> {
  return z.array(RefundRequestItemSchema).parse(await authorized('/admin/billing/refund-requests'));
}

export async function adminDecideRefundRequest(
  id: string,
  input: AdminDecideRefundRequestDto,
): Promise<RefundRequestItemDto> {
  return RefundRequestItemSchema.parse(
    await authorized(`/admin/billing/refund-requests/${encodeURIComponent(id)}/decide`, 'POST', input),
  );
}
