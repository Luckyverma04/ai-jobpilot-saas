import { CancelSubscriptionResultSchema, type CancelSubscriptionResultDto } from '@jobpilot/shared';
import { authorized } from './client';

/** Stops renewal of the caller's recurring Stripe subscription at the end of the paid period. */
export async function cancelSubscription(): Promise<CancelSubscriptionResultDto> {
  return CancelSubscriptionResultSchema.parse(await authorized('/billing/cancel', 'POST', {}));
}
