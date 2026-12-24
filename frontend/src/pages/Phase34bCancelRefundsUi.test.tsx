import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AccountStatus,
  BASE_PLAN_CATALOG,
  DEFAULT_CREDIT_PACKS,
  LEGAL,
  UserRole,
} from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import BillingPage from './BillingPage';
import { AdminBillingPanels } from '@/components/billing/AdminBillingPanels';

const userId = '550e8400-e29b-41d4-a716-446655440099';
const invoiceId = '550e8400-e29b-41d4-a716-446655440101';
const refundReqId = '550e8400-e29b-41d4-a716-446655440102';

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function signIn(role: UserRole = UserRole.USER) {
  setSession({
    user: {
      id: userId,
      fullName: 'Lucky Verma',
      email: 'lucky@example.com',
      role,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test-token',
  });
}

describe('Phase 34B Cancel, Undo Cancel & Refund Requests UI', () => {
  it('supports Razorpay Cancel -> Undo cancel and inline invoice Refund Request within refund window', async () => {
    signIn(UserRole.USER);
    const now = new Date().toISOString();
    const endIso = new Date(Date.now() + 20 * 86_400_000).toISOString();
    let pendingPlanCode: string | null = null;
    const refundRequests: unknown[] = [];

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/billing/cancel') && init?.method === 'POST') {
        pendingPlanCode = 'FREE';
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: { cancelAtPeriodEnd: true, currentPeriodEnd: endIso },
          }),
        };
      }
      if (url.endsWith('/billing/cancel-scheduled-change') && init?.method === 'POST') {
        pendingPlanCode = null;
      }
      if (url.endsWith('/billing/refund-requests') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { invoiceId: string; reason: string };
        const row = {
          id: refundReqId,
          userId,
          invoiceId: body.invoiceId,
          invoiceNumber: 'JP-2026-000101',
          invoiceTotalPaise: 49900,
          invoicePlanCode: 'PRO',
          invoiceBillingInterval: 'MONTHLY',
          invoiceStatus: 'PAID',
          invoiceCreatedAt: now,
          provider: 'RAZORPAY',
          providerPaymentId: 'pay_ui_1',
          reason: body.reason,
          status: 'REQUESTED',
          amountPaise: 49900,
          providerRefundId: null,
          adminNote: null,
          decidedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        refundRequests.push(row);
        return { status: 200, json: async () => ({ success: true, data: row }) };
      }
      if (url.endsWith('/billing/refund-requests')) {
        return { status: 200, json: async () => ({ success: true, data: refundRequests }) };
      }
      if (url.endsWith('/billing/invoices')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: invoiceId,
                invoiceNumber: 'JP-2026-000101',
                kind: 'SUBSCRIPTION',
                status: 'PAID',
                planCode: 'PRO',
                billingInterval: 'MONTHLY',
                currency: 'INR',
                subtotalPaise: 42288,
                prorationCreditPaise: 0,
                discountPaise: 0,
                taxRateBps: 1800,
                taxPaise: 7612,
                totalPaise: 49900,
                provider: 'RAZORPAY',
                periodStart: now,
                periodEnd: endIso,
                lines: [
                  { description: 'Pro Plan', quantity: 1, unitAmountPaise: 42288, amountPaise: 42288 },
                ],
                creditNotes: [],
                createdAt: now,
              },
            ],
          }),
        };
      }
      if (url.endsWith('/billing/overview') || url.endsWith('/billing/cancel-scheduled-change')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              sandbox: false,
              providers: { razorpayEnabled: true, stripeEnabled: false, livePaymentsEnabled: false },
              availablePlans: Object.values(BASE_PLAN_CATALOG),
              creditPacks: Object.values(DEFAULT_CREDIT_PACKS),
              recentCreditEvents: [],
              subscription: {
                planCode: 'PRO',
                status: 'ACTIVE',
                provider: 'RAZORPAY',
                billingInterval: 'MONTHLY',
                currentPeriodEnd: endIso,
                pendingPlanCode,
                pendingPlanEffectiveAt: pendingPlanCode ? endIso : null,
              },
              usage: {
                aiCreditsRemaining: 250,
                dailyApplicationsUsed: 0,
                dailyResetAt: now,
                maxApplicationsPerDay: 30,
                monthlyUsed: 0,
                bonusRemaining: 0,
              },
            },
          }),
        };
      }
      return { status: 200, json: async () => ({ success: true, data: {} }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <BillingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Subscription and account totals' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    await screen.findByRole('button', { name: 'Undo cancel' });
    fireEvent.click(screen.getByRole('button', { name: 'Undo cancel' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).endsWith('/billing/cancel-scheduled-change')),
      ).toBe(true);
    });

    // Inline Refund Request form on invoice within LEGAL.refundWindowDays
    fireEvent.click(await screen.findByRole('button', { name: 'Request refund' }));
    expect(screen.getByText(new RegExp(`Within ${LEGAL.refundWindowDays}-day refund window`))).toBeVisible();
    fireEvent.change(screen.getByLabelText('Refund reason'), {
      target: { value: 'Accidental duplicate renewal' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit refund request' }));
    await screen.findByText(/Refund: REQUESTED/);
  });

  it('allows admins to review and approve or reject refund requests with a note', async () => {
    signIn(UserRole.ADMIN);
    const now = new Date().toISOString();
    let status = 'REQUESTED';
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/admin/billing/refund-requests/${refundReqId}/decide`) && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { decision: string; note: string };
        status = body.decision === 'APPROVED' ? 'REFUNDED' : 'REJECTED';
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              id: refundReqId,
              userId,
              userEmail: 'buyer@example.com',
              invoiceId,
              invoiceNumber: 'JP-2026-000101',
              invoiceTotalPaise: 49900,
              invoicePlanCode: 'PRO',
              invoiceBillingInterval: 'MONTHLY',
              invoiceStatus: 'REFUNDED',
              invoiceCreatedAt: now,
              provider: 'RAZORPAY',
              providerPaymentId: 'pay_ui_1',
              reason: 'Accidental purchase',
              status,
              amountPaise: 49900,
              providerRefundId: 'rfnd_ui_1',
              adminNote: body.note,
              decidedAt: now,
              createdAt: now,
              updatedAt: now,
            },
          }),
        };
      }
      if (url.endsWith('/admin/billing/refund-requests')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: refundReqId,
                userId,
                userEmail: 'buyer@example.com',
                invoiceId,
                invoiceNumber: 'JP-2026-000101',
                invoiceTotalPaise: 49900,
                invoicePlanCode: 'PRO',
                invoiceBillingInterval: 'MONTHLY',
                invoiceStatus: 'PAID',
                invoiceCreatedAt: now,
                provider: 'RAZORPAY',
                providerPaymentId: 'pay_ui_1',
                reason: 'Accidental purchase',
                status,
                amountPaise: 49900,
                providerRefundId: null,
                adminNote: null,
                decidedAt: null,
                createdAt: now,
                updatedAt: now,
              },
            ],
          }),
        };
      }
      if (url.endsWith('/admin/billing/reconciliation')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              generatedAt: now,
              summary: {
                totalPaymentsRecorded: 0,
                totalInvoicesIssued: 0,
                totalCreditNotesIssued: 0,
                grossBilledPaise: 0,
                refundedPaise: 0,
                netBilledPaise: 0,
                mismatchCount: 0,
              },
              mismatches: [],
            },
          }),
        };
      }
      if (url.includes('/admin/billing/cost-per-user')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              windowDays: 30,
              usdToInrPaiseRate: 8400,
              byPlan: [],
              items: [],
              total: 0,
              page: 1,
              limit: 10,
            },
          }),
        };
      }
      return { status: 200, json: async () => ({ success: true, data: [] }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AdminBillingPanels />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const noteInput = await screen.findByLabelText('Decision note for JP-2026-000101');
    fireEvent.change(noteInput, { target: { value: 'Verified within policy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve refund' }));
    await screen.findByText(/Refund request refunded/i);
  });
});
