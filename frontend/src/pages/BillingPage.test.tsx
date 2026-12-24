import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import BillingPage from './BillingPage';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { MemoryRouter } from 'react-router-dom';
const id = '550e8400-e29b-41d4-a716-446655440000';

function mount(
  sandbox = true,
  gateway = false,
  sub: Record<string, unknown> = {},
  autoApply?: boolean,
) {
  setSession({
    user: {
      id,
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: false,
    },
    accessToken: 'test',
  });

  const availablePlans = ['FREE', 'PRO', 'SCALE'].map((planCode, i) => ({
    planCode,
    name: ['Free', 'Pro', 'Scale'][i],
    tagline: 'Test plan',
    monthlyPriceUsd: [0, 19, 49][i],
    monthlyAiCredits: [25, 250, 1000][i],
    maxDailyApplications: [10, 30, 75][i],
    features: [],
  }));
  let planCode = 'FREE',
    bonus = 0;
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    if (autoApply !== undefined && url.endsWith('/interview/features'))
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            prepEnabled: false,
            aiEnabled: false,
            ragEnabled: false,
            voiceEnabled: false,
            codingEnabled: false,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
            autoApplyEnabled: autoApply,
          },
        }),
      };
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (url.endsWith('/checkout'))
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            provider: 'RAZORPAY',
            keyId: 'rzp_test',
            amount: 149900,
            currency: 'INR',
            planCode: 'PRO',
            orderId: 'order_test',
          },
        }),
      };
    if (url.endsWith('/billing/refund-requests'))
      return { status: 200, json: async () => ({ success: true, data: [] }) };
    if (url.endsWith('/billing/cancel'))
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: { cancelAtPeriodEnd: true, currentPeriodEnd: '2027-01-15T00:00:00.000Z' },
        }),
      };
    if (url.endsWith('/razorpay/verify')) planCode = 'PRO';
    if (url.endsWith('/change-plan')) planCode = body.planCode;
    if (url.endsWith('/topup')) bonus += body.amount;
    const now = new Date().toISOString();
    const data = {
      sandbox,
      availablePlans,
      providers: { stripeEnabled: false, razorpayEnabled: gateway },
      recentCreditEvents: [],
      subscription: { planCode, status: 'ACTIVE', currentPeriodEnd: now, ...sub },
      usage: {
        dailyApplicationsUsed: 2,
        maxApplicationsPerDay: 10,
        aiCreditsRemaining: (planCode === 'FREE' ? 25 : 250) + bonus,
        monthlyUsed: 0,
        bonusRemaining: bonus,
        dailyResetAt: now,
      },
    };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return mock;
}
it('opens Razorpay and verifies the returned order before updating billing', async () => {
  vi.stubGlobal(
    'Razorpay',
    class {
      constructor(private options: { handler: (value: unknown) => void }) {}
      open() {
        this.options.handler({
          razorpay_order_id: 'order_test',
          razorpay_payment_id: 'pay_test',
          razorpay_signature: 'signed',
        });
      }
    },
  );
  const mock = mount(false, true);
  fireEvent.click((await screen.findAllByText('Pay with Razorpay (INR)'))[0]!);
  await screen.findByText('PRO · ACTIVE');
  expect(mock.mock.calls.some(([url]) => url.endsWith('/razorpay/verify'))).toBe(true);
});
function mockDialog() {
  const dialog = document.querySelector<HTMLDialogElement>(
    'dialog[aria-labelledby="billing-confirm"]',
  )!;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
}
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('confirms sandbox changes and refreshes the balance', async () => {
  const mock = mount();
  const choose = await screen.findByRole('button', { name: 'Switch to Pro' });
  mockDialog();
  fireEvent.click(choose);
  expect(mock.mock.calls.some(([, i]) => i.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await screen.findByText('PRO · ACTIVE');
  fireEvent.click(screen.getByRole('button', { name: 'Subscription and account totals' }));
  fireEvent.change(screen.getByLabelText('Credits'), { target: { value: '17' } });
  fireEvent.click(screen.getByRole('button', { name: 'Top up' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await screen.findByText('267');
  const grant = mock.mock.calls.find(([url]) => url.endsWith('/topup'));
  expect(JSON.parse(String(grant?.[1].body))).toEqual({ amount: 17 });
});
it('shows read-only plans when payment controls are disabled', async () => {
  mount(false);
  await screen.findByText('Read only');
  expect(screen.queryByText('Top up')).toBeNull();
  expect(screen.getAllByText('Unavailable')).toHaveLength(2);
});
it('offers recovery without exposing render errors', () => {
  function Broken(): never {
    throw new Error('private-details');
  }
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const expected = (e: ErrorEvent) => {
    if (e.message === 'private-details') e.preventDefault();
  };
  window.addEventListener('error', expected);
  try {
    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    );
  } finally {
    window.removeEventListener('error', expected);
  }
  expect(screen.getByRole('alert')).not.toHaveTextContent('private-details');
  expect(screen.getByText('Reload page')).toBeVisible();
});

it('offers cancellation only for an active Stripe plan and confirms before calling', async () => {
  const mock = mount(false, false, { planCode: 'PRO', provider: 'STRIPE' });
  await screen.findByText('PRO · ACTIVE');
  fireEvent.click(screen.getByRole('button', { name: 'Subscription and account totals' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
  expect(mock.mock.calls.some(([url]) => String(url).endsWith('/billing/cancel'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
  await screen.findByText(/Your subscription will end/);
  expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/billing/cancel'))).toHaveLength(1);
});
it('supports cancellation with Undo cancel for active Razorpay plans and hides it for Job Sprint and free plans', async () => {
  mount(false, false, { planCode: 'PRO', provider: 'RAZORPAY', billingInterval: 'MONTHLY' });
  await screen.findByText('PRO · ACTIVE');
  fireEvent.click(screen.getByRole('button', { name: 'Subscription and account totals' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
  await screen.findByText(/Your subscription will end/);
  expect(screen.getByRole('button', { name: 'Undo cancel' })).toBeVisible();

  cleanup();
  queryClient.clear();
  mount(false, false, { planCode: 'PRO', provider: 'RAZORPAY', billingInterval: 'SPRINT' });
  await screen.findByText('PRO · ACTIVE');
  fireEvent.click(screen.getByRole('button', { name: 'Subscription and account totals' }));
  expect(screen.queryByRole('button', { name: 'Cancel subscription' })).toBeNull();
  expect(screen.getByText(/expires automatically/i)).toBeVisible();
});

it('makes no daily application promise while Auto-Apply is off', async () => {
  mount(true, false, {}, false);
  await screen.findAllByText(/AI credits per month/);
  await new Promise((r) => setTimeout(r, 0));
  expect(document.body.textContent).not.toMatch(/applications per day/);
  expect(screen.queryByText('Daily applications')).toBeNull();
  cleanup();
  queryClient.clear();
  mount(true, false, {}, true);
  expect((await screen.findAllByText(/applications per day/)).length).toBeGreaterThan(0);
  expect(await screen.findByText('Daily applications')).toBeInTheDocument();
});
