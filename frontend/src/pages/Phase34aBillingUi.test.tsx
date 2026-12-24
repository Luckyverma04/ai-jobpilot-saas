import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AccountStatus,
  BASE_PLAN_CATALOG,
  DEFAULT_CREDIT_PACKS,
  UserRole,
} from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import BillingPage from './BillingPage';
import { AdminBillingPanels } from '@/components/billing/AdminBillingPanels';
import { UpgradeUnlockPrompt } from '@/components/billing/UpgradeUnlockPrompt';

const userId = '550e8400-e29b-41d4-a716-446655440077';

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setSignedIn(role: UserRole = UserRole.USER) {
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

describe('Phase 34A Billing & Upgrade Prompt UI', () => {
  it('shows test-mode badge, Monthly/Quarterly/Yearly switch, GST prices, Pro+, Job Sprint & Credit Packs', async () => {
    setSignedIn(UserRole.USER);
    const now = new Date().toISOString();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/billing/overview')) {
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
                planCode: 'FREE',
                status: 'ACTIVE',
                billingInterval: 'MONTHLY',
                currentPeriodEnd: now,
              },
              usage: {
                aiCreditsRemaining: 3,
                dailyApplicationsUsed: 0,
                dailyResetAt: now,
                maxApplicationsPerDay: 10,
                monthlyUsed: 0,
                bonusRemaining: 0,
              },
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
          <BillingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Test mode, no real money')).toBeVisible();
    expect(screen.getByText('Pro+')).toBeVisible();
    expect(screen.getByText(/INR 499 per month · incl\. 18% GST/i)).toBeVisible();
    expect(screen.getByText('Job Sprint · 30-day pass')).toBeVisible();
    expect(screen.getByText('50 AI credits')).toBeVisible();
    expect(screen.getByText('200 AI credits')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Quarterly' }));
    expect(screen.getByText(/INR 1,299 per quarter · incl\. 18% GST/i)).toBeVisible();
    expect(screen.getByText(/INR 2,699 per quarter · incl\. 18% GST/i)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Yearly' }));
    expect(screen.getByText(/INR 4,499 per year · incl\. 18% GST/i)).toBeVisible();
    expect(screen.getByText(/INR 8,999 per year · incl\. 18% GST/i)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/applications per day|auto[- ]?apply/i);
  });

  it('disables Job Sprint and explains why while a recurring plan is running', async () => {
    setSignedIn(UserRole.USER);
    const now = new Date().toISOString();
    const end = new Date(Date.now() + 20 * 86_400_000).toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({
        status: 200,
        json: async () => ({
          success: true,
          data: url.endsWith('/billing/overview')
            ? {
                sandbox: false,
                providers: {
                  razorpayEnabled: true,
                  stripeEnabled: false,
                  livePaymentsEnabled: false,
                },
                availablePlans: Object.values(BASE_PLAN_CATALOG),
                creditPacks: Object.values(DEFAULT_CREDIT_PACKS),
                recentCreditEvents: [],
                subscription: {
                  planCode: 'PRO',
                  status: 'ACTIVE',
                  billingInterval: 'MONTHLY',
                  currentPeriodEnd: end,
                },
                usage: {
                  aiCreditsRemaining: 100,
                  dailyApplicationsUsed: 0,
                  dailyResetAt: now,
                  maxApplicationsPerDay: 10,
                  monthlyUsed: 0,
                  bonusRemaining: 0,
                },
              }
            : [],
        }),
      })),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <BillingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/Job Sprint is for accounts without an active plan/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Buy Job Sprint (Razorpay INR)' })).toBeDisabled();
  });

  it('shows inline What Pro would unlock card once per limit per day and closes with Close', async () => {
    setSignedIn(UserRole.USER);
    const err1 = Object.assign(new Error('Daily quick search limit reached (3/3).'), {
      code: 'QUOTA_EXCEEDED',
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <UpgradeUnlockPrompt limitKey="quick_search" error={err1} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const card = await screen.findByRole('region', { name: 'What Pro would unlock' });
    expect(card).toBeVisible();
    expect(screen.getByRole('link', { name: 'Job Sprint (₹299)' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Pro (₹499/mo)' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'What Pro would unlock' })).toBeNull();

    // A second limit hit on the same day stays suppressed
    const err2 = Object.assign(new Error('Daily quick search limit reached (3/3).'), {
      code: 'QUOTA_EXCEEDED',
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <UpgradeUnlockPrompt limitKey="quick_search" error={err2} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('region', { name: 'What Pro would unlock' })).toBeNull();
  });

  it('renders Admin Plan Pricing editor and submits PATCH /admin/billing/prices', async () => {
    setSignedIn(UserRole.ADMIN);
    const prices = [
      {
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        label: 'Pro · Monthly',
        amountPaise: 49900,
        defaultAmountPaise: 49900,
        active: true,
        isCustom: false,
        updatedAt: null,
      },
    ];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/admin/billing/prices') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: [{ ...prices[0], amountPaise: body.amountPaise, isCustom: true }],
          }),
        };
      }
      if (url.endsWith('/admin/billing/prices')) {
        return { status: 200, json: async () => ({ success: true, data: prices }) };
      }
      if (url.endsWith('/admin/billing/reconciliation')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              generatedAt: new Date().toISOString(),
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
              usdToInrPaiseRate: 8500,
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

    const input = await screen.findByLabelText('Pro · Monthly INR');
    fireEvent.change(input, { target: { value: '599' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u).endsWith('/admin/billing/prices') &&
            i?.method === 'PATCH' &&
            JSON.parse(String(i.body)).amountPaise === 59900,
        ),
      ).toBe(true),
    );
  });
});
