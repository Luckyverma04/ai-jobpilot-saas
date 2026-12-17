import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { UsageMeter } from '@/components/UsageMeter';
import AdminPage from './AdminPage';

const userId = '550e8400-e29b-41d4-a716-446655440000';

function renderWithClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
});

it('renders the live ChatGPT-style usage meter with credits, searches, matches, and reset timing', async () => {
  setSession({
    user: {
      id: userId,
      fullName: 'Usage User',
      email: 'usage@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'token',
  });

  const now = new Date().toISOString();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      status: 200,
      json: async () => ({
        success: true,
        data: {
          planCode: 'FREE',
          complimentary: false,
          status: 'ACTIVE',
          aiCreditsRemaining: 2,
          monthlyAllowance: 3,
          monthlyUsed: 1,
          bonusRemaining: 0,
          dailySearchesUsed: 2,
          maxSearchesPerDay: 3,
          dailyMatchRunsUsed: 1,
          maxMatchRunsPerDay: 3,
          maxJobsPerMatchRun: 30,
          resumesUsed: 1,
          maxResumes: 1,
          savedJobsUsed: 12,
          maxSavedJobs: 20,
          dailyApplicationsUsed: 0,
          maxApplicationsPerDay: 10,
          advancedAnalytics: false,
          scheduledMatching: false,
          dailyResetAt: now,
          currentPeriodEnd: now,
          resetTimezone: 'UTC',
        },
      }),
    })),
  );

  renderWithClient(<UsageMeter />);
  expect(await screen.findAllByText('2 of 3')).toHaveLength(2);
  expect(screen.getByText('1 of 3')).toBeInTheDocument();
  expect(screen.getByText('12 of 20')).toBeInTheDocument();
  expect(screen.getByText('1 of 1')).toBeInTheDocument();
});

it('renders Admin AI Control Center with masked keys, budget metrics, and emergency switch', async () => {
  setSession({
    user: {
      id: userId,
      fullName: 'Admin',
      email: 'admin@example.org',
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: true,
    },
    accessToken: 'admin-token',
  });

  const now = new Date().toISOString();
  const fetchMock = vi.fn(async (url: string) => {
    let data: unknown = {};
    if (url.endsWith('/admin/overview')) {
      data = {
        totalUsers: 1,
        proUsers: 0,
        scaleUsers: 0,
        complimentaryUsers: 0,
        totalApplications: 0,
      };
    } else if (url.includes('/admin/users')) {
      data = { items: [], total: 0, page: 1, limit: 15 };
    } else if (url.endsWith('/admin/ai/overview')) {
      data = {
        settings: {
          failoverEnabled: true,
          paidProvidersEnabled: false,
          emergencyDisableExternalAi: false,
          configVersion: 1,
          updatedAt: now,
        },
        encryptionConfigured: true,
        redisAvailable: false,
        overallDailyRequests: 4,
        overallMonthlyEstimatedCostUsd: 0,
        providers: [
          {
            vendor: 'gemini',
            name: 'Google Gemini',
            enabled: true,
            role: 'PRIMARY',
            priority: 1,
            selectedModel: 'gemini-3.6-flash',
            availableModels: ['gemini-3.6-flash', 'gemini-3.5-flash-lite'],
            hasApiKey: true,
            keySource: 'DATABASE',
            keyMask: 'AIza••••9988',
            baseUrl: null,
            healthStatus: 'HEALTHY',
            isPaid: false,
            observedRequestsToday: 4,
            dailyRequestBudget: 20,
            remainingAppBudget: 16,
            freePoolDailyBudget: null,
            premiumPoolDailyBudget: null,
            monthlySpendLimitUsd: 0,
            estimatedCostTodayUsd: 0,
            estimatedCostMonthUsd: 0,
            successfulCallsToday: 4,
            failedCallsToday: 0,
            inputTokensToday: 120,
            outputTokensToday: 40,
            avgLatencyMs: 310,
            lastSuccessAt: now,
            lastFailureAt: null,
            lastError: null,
            lastErrorKind: null,
            cooldownUntil: null,
            quotaWindowNote: 'Daily RPD resets at midnight PT.',
          },
        ],
        recentFailures: [],
        auditEvents: [],
        planAllowances: {
          FREE: {
            quickSearchesPerDay: 3,
            matchRunsPerDay: 3,
            maxJobsPerMatchRun: 30,
            maxResumes: 1,
            monthlyAiCredits: 3,
            maxSavedJobs: 20,
            advancedAnalytics: false,
            scheduledMatching: false,
            maxDailyApplications: 10,
          },
          PRO: {
            quickSearchesPerDay: 20,
            matchRunsPerDay: 15,
            maxJobsPerMatchRun: 200,
            maxResumes: 5,
            monthlyAiCredits: 100,
            maxSavedJobs: 200,
            advancedAnalytics: true,
            scheduledMatching: true,
            maxDailyApplications: 30,
          },
          SCALE: {
            quickSearchesPerDay: 50,
            matchRunsPerDay: 30,
            maxJobsPerMatchRun: 500,
            maxResumes: 15,
            monthlyAiCredits: 300,
            maxSavedJobs: null,
            advancedAnalytics: true,
            scheduledMatching: true,
            maxDailyApplications: 75,
          },
        },
      };
    }
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', fetchMock);

  renderWithClient(<AdminPage />);
  fireEvent.click(await screen.findByRole('tab', { name: 'AI Control Center' }));
  expect(await screen.findByText('Google Gemini')).toBeInTheDocument();
  expect(screen.getByText('AIza••••9988 (DATABASE)')).toBeInTheDocument();
  expect(screen.getByText('4 / 20')).toBeInTheDocument();
  expect(screen.getByText('Emergency Disable External AI')).toBeInTheDocument();
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
});
