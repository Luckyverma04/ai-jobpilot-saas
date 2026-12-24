import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { AdminBillingPanels } from '@/components/billing/AdminBillingPanels';

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

const row = (n: number, extra: Record<string, unknown>) => ({
  id: `550e8400-e29b-41d4-a716-44665544020${n}`,
  userId: '550e8400-e29b-41d4-a716-446655440099',
  invoiceId: `550e8400-e29b-41d4-a716-44665544030${n}`,
  invoiceNumber: `JP-2026-00020${n}`,
  invoiceTotalPaise: 49900,
  invoicePlanCode: 'PRO',
  invoiceBillingInterval: 'MONTHLY',
  invoiceStatus: 'PAID',
  invoiceCreatedAt: new Date().toISOString(),
  provider: 'RAZORPAY',
  providerPaymentId: `pay_state_${n}`,
  reason: 'Please refund',
  status: 'PROCESSING',
  amountPaise: 49900,
  providerRefundId: null,
  adminNote: null,
  decidedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...extra,
});

it('locks a processing refund, allows retry when stuck and flags a failed subscription cancel', async () => {
  setSession({
    user: {
      id: '550e8400-e29b-41d4-a716-446655440001',
      fullName: 'Admin',
      email: 'admin@example.com',
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test-token',
  });
  const rows = [
    row(1, {}),
    row(2, { updatedAt: new Date(Date.now() - 11 * 60_000).toISOString() }),
    row(3, { status: 'REFUNDED', subscriptionCancelFailed: true }),
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      status: url.endsWith('/refund-requests') ? 200 : 404,
      json: async () =>
        url.endsWith('/refund-requests')
          ? { success: true, data: rows }
          : { success: false, error: { code: 'NOT_FOUND', message: 'Not found' } },
    })),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <AdminBillingPanels />
    </QueryClientProvider>,
  );

  await screen.findByText('Cancel the Razorpay subscription manually');
  for (const note of screen.getAllByLabelText(/Decision note for/)) {
    fireEvent.change(note, { target: { value: 'Checked' } });
  }
  const approve = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Approve refund' });
  const reject = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Reject' });
  expect(approve.map((b) => b.disabled)).toEqual([true, false]);
  expect(reject.map((b) => b.disabled)).toEqual([true, true]);
});
