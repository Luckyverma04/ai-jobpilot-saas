import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, BASE_PLAN_CATALOG, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import BillingPage from './BillingPage';
import { AdminBillingPanels } from '@/components/billing/AdminBillingPanels';

const userId = '550e8400-e29b-41d4-a716-446655440001';

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('renders yearly toggle, coupon validation, scheduled downgrade banner, referral card, and printable invoice view', async () => {
  setSession({
    user: {
      id: userId,
      fullName: 'Lucky Verma',
      email: 'lucky@example.com',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test-token',
  });

  const now = new Date().toISOString();
  const future = new Date(Date.now() + 20 * 86_400_000).toISOString();
  let pendingPlanCode: 'FREE' | null = 'FREE';

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/billing/invoices')) {
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: [
            {
              id: '550e8400-e29b-41d4-a716-446655440099',
              invoiceNumber: 'JP-2026-000042',
              kind: 'SUBSCRIPTION',
              status: 'PAID',
              planCode: 'PRO',
              billingInterval: 'MONTHLY',
              currency: 'INR',
              subtotalPaise: 127034,
              prorationCreditPaise: 0,
              discountPaise: 0,
              taxRateBps: 1800,
              taxPaise: 22866,
              totalPaise: 149900,
              couponCode: null,
              provider: 'RAZORPAY',
              periodStart: now,
              periodEnd: future,
              customerName: 'Lucky Verma',
              customerEmail: 'lucky@example.com',
              lines: [
                {
                  description: 'AI JobPilot PRO plan (monthly)',
                  quantity: 1,
                  unitAmountPaise: 149900,
                  amountPaise: 149900,
                },
              ],
              creditNotes: [],
              createdAt: now,
            },
          ],
        }),
      };
    }
    if (url.endsWith('/billing/referral')) {
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            code: 'JP123ABC',
            referralLink: 'http://localhost:5173/signup?ref=JP123ABC',
            bonusCreditsPerReferral: 20,
            monthlyRewardCap: 5,
            rewardsThisMonth: 1,
            totalReferred: 1,
            pendingCount: 0,
            rewardedCount: 1,
            reversedCount: 0,
            blockedCount: 0,
            totalCreditsEarned: 20,
            appliedByUser: null,
            recentReferrals: [],
          },
        }),
      };
    }
    if (url.endsWith('/billing/coupon/validate')) {
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            valid: true,
            code: 'SAVE20',
            discountType: 'PERCENT',
            discountValue: 20,
            discountPaise: 29980,
            finalSubtotalPaise: 119920,
          },
        }),
      };
    }
    if (url.endsWith('/billing/cancel-scheduled-change') && init?.method === 'POST') {
      pendingPlanCode = null;
    }
    return {
      status: 200,
      json: async () => ({
        success: true,
        data: {
          sandbox: false,
          providers: { stripeEnabled: false, razorpayEnabled: true, livePaymentsEnabled: false },
          subscription: {
            planCode: 'PRO',
            status: 'ACTIVE',
            currentPeriodEnd: future,
            provider: 'RAZORPAY',
            billingInterval: 'MONTHLY',
            pendingPlanCode,
            pendingPlanEffectiveAt: pendingPlanCode ? future : null,
          },
          usage: {
            aiCreditsRemaining: 100,
            dailyApplicationsUsed: 1,
            maxApplicationsPerDay: 30,
            monthlyUsed: 0,
            bonusRemaining: 0,
            dailyResetAt: now,
          },
          availablePlans: Object.values(BASE_PLAN_CATALOG),
          recentCreditEvents: [],
          overLimitWarnings: [
            {
              resource: 'RESUMES',
              current: 2,
              limit: 1,
              message: 'Existing resumes are preserved; remove extra resumes or upgrade.',
            },
          ],
        },
      }),
    };
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText('Payments are in test mode.')).toBeVisible();
  expect(screen.getByText(/Over current plan allowance/i)).toBeVisible();
  expect(screen.getByText(/Scheduled change: your plan will switch to/i)).toBeVisible();
  expect(await screen.findByText('JP123ABC')).toBeVisible();

  // Yearly billing toggle switches INR copy
  fireEvent.click(screen.getByRole('button', { name: /Yearly/i }));
  expect(screen.getByText(/INR 14,990 per year/i)).toBeVisible();

  // Coupon validation UI
  fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'save20' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(await screen.findByText(/Coupon SAVE20 applied/i)).toBeVisible();

  // Invoice modal print view
  fireEvent.click(await screen.findByRole('button', { name: /View \/ Print/i }));
  expect(await screen.findByRole('heading', { name: 'JP-2026-000042' })).toBeVisible();
  expect(screen.getByRole('button', { name: /Print \/ Save PDF/i })).toBeVisible();
  fireEvent.click(screen.getByLabelText('Close invoice'));

  // Undo scheduled downgrade button calls API
  fireEvent.click(screen.getByRole('button', { name: /Undo scheduled change/i }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/cancel-scheduled-change'))).toBe(
      true,
    ),
  );
});

it('renders Admin reconciliation, cost-per-user analytics, and coupon creation panels', async () => {
  setSession({
    user: {
      id: userId,
      fullName: 'Admin',
      email: 'admin@example.com',
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'admin-token',
  });

  const now = new Date().toISOString();
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/admin/billing/reconciliation')) {
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            generatedAt: now,
            summary: {
              totalPaymentsRecorded: 1,
              totalInvoicesIssued: 1,
              totalCreditNotesIssued: 0,
              grossBilledPaise: 149900,
              refundedPaise: 0,
              netBilledPaise: 149900,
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
            usdToInrPaiseRate: 8500,
            byPlan: [
              {
                planCode: 'PRO',
                activeUsers: 1,
                grossRevenuePaise: 149900,
                refundedPaise: 0,
                netRevenuePaise: 149900,
                aiRequests30d: 4,
                aiCostUsd30d: 0.02,
                aiCostPaiseApprox: 170,
                estimatedMarginPaise: 149730,
              },
            ],
            items: [
              {
                userId,
                email: 'buyer@example.com',
                planCode: 'PRO',
                netRevenue30dPaise: 149900,
                aiRequests30d: 4,
                aiCostUsd30d: 0.02,
                creditsUsed30d: 2,
                marginPaiseApprox: 149730,
              },
            ],
            total: 1,
            page: 1,
            limit: 10,
          },
        }),
      };
    }
    return {
      status: 200,
      json: async () => ({
        success: true,
        data: [],
      }),
    };
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AdminBillingPanels />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText(/All 1 invoices and 0 credit notes reconcile cleanly/i)).toBeVisible();
  expect(await screen.findByText('buyer@example.com')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create coupon' })).toBeVisible();
});
