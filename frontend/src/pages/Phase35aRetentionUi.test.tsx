import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { DiscoverySettings } from '@/components/discovery/DiscoverySettings';
import { AdminGrowthFunnelCard } from '@/components/analytics/AdminGrowthFunnel';
import ApplicationsPage from './ApplicationsPage';

const userId = '550e8400-e29b-41d4-a716-446655440055';
const appId = '550e8400-e29b-41d4-a716-446655440056';
const jobId = '550e8400-e29b-41d4-a716-446655440057';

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
      fullName: 'Retention Tester',
      email: 'retention@example.org',
      role,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test-token',
  });
}

describe('Phase 35A Retention UI', () => {
  it('toggles weeklyEmail in DiscoverySettings preferences', async () => {
    signIn();
    let prefs = { digestEmail: true, followUpEmail: true, weeklyEmail: true };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/notifications/preferences')) {
        if (init?.method === 'PATCH') {
          prefs = { ...prefs, ...(JSON.parse(String(init.body)) as typeof prefs) };
        }
        return { status: 200, json: async () => ({ success: true, data: prefs }) };
      }
      return { status: 200, json: async () => ({ success: true, data: [] }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <DiscoverySettings />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const weeklyToggle = await screen.findByLabelText(/Weekly progress summary/i);
    await waitFor(() => expect(weeklyToggle).toBeChecked());
    fireEvent.click(weeklyToggle);
    await waitFor(() => expect(weeklyToggle).not.toBeChecked());
    expect(
      fetchMock.mock.calls.some(
        ([u, i]) =>
          String(u).endsWith('/notifications/preferences') &&
          String((i as RequestInit | undefined)?.body) === '{"weeklyEmail":false}',
      ),
    ).toBe(true);
  });

  it('shows outcome chips and updates application outcome inline on ApplicationsPage', async () => {
    signIn();
    const now = new Date().toISOString();
    let status = 'SUBMITTED';
    let outcomeSource: 'USER_TAP' | 'MANUAL' | null = 'USER_TAP';

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes(`/applications/${appId}/status`) && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { status: string };
        status = body.status;
        outcomeSource = 'MANUAL';
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              id: appId,
              userId,
              jobId,
              status,
              submissionMode: 'REVIEW_BEFORE_SUBMIT',
              engineMode: 'DETERMINISTIC_FALLBACK',
              createdAt: now,
              updatedAt: now,
              appliedAt: now,
              confirmationCode: null,
              errorMessage: null,
              coverLetter: null,
              tailoredSummary: null,
              screenshotUrl: null,
              awaitingApproval: false,
              outcomeAskedAt: now,
              outcomeSource,
              outcomeUpdatedAt: now,
              job: { title: 'Platform Engineer', companyName: 'Razorpay', applyUrl: 'https://x.test' },
              resume: null,
              answers: [],
              automationLogs: [],
            },
          }),
        };
      }
      if (url.includes('/applications?')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              total: 1,
              counts: { [status]: 1 },
              items: [
                {
                  id: appId,
                  userId,
                  jobId,
                  status,
                  submissionMode: 'REVIEW_BEFORE_SUBMIT',
                  engineMode: 'DETERMINISTIC_FALLBACK',
                  createdAt: now,
                  updatedAt: now,
                  appliedAt: now,
                  confirmationCode: null,
                  errorMessage: null,
                  coverLetter: null,
                  tailoredSummary: null,
                  screenshotUrl: null,
                  awaitingApproval: false,
                  outcomeAskedAt: now,
                  outcomeSource,
                  outcomeUpdatedAt: now,
                  job: {
                    title: 'Platform Engineer',
                    companyName: 'Razorpay',
                    applyUrl: 'https://x.test',
                  },
                  resume: null,
                  answers: [],
                  automationLogs: [],
                },
              ],
            },
          }),
        };
      }
      if (url.endsWith('/resumes') || url.endsWith('/automation/logs')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: url.endsWith('/resumes')
              ? []
              : {
                  items: [],
                  total: 0,
                  dailyApplicationsUsed: 0,
                  maxApplicationsPerDay: 10,
                  submissionMode: 'SEARCH_ONLY',
                  automationState: 'STOPPED',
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
          <ApplicationsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Outcome via tap')).toBeVisible();
    const select = screen.getByLabelText('Update outcome for Platform Engineer');
    fireEvent.change(select, { target: { value: 'INTERVIEW' } });
    await screen.findByText('Outcome updated');
  });

  it('renders aggregate retention cohorts & outcome totals inside AdminGrowthFunnelCard', async () => {
    signIn(UserRole.ADMIN);
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/admin/analytics/funnel')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              retentionDays: 90,
              windowDays: 30,
              totalEvents: 5,
              topPaths: [],
              funnel: { signupStart: 4, signupComplete: 3, firstMatch: 2, firstApplication: 1 },
            },
          }),
        };
      }
      if (url.includes('/admin/analytics/retention')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              windowDays: 56,
              cohorts: [
                {
                  weekKey: '2026-W50',
                  weekStart: '2026-12-07',
                  signups: 10,
                  d1Eligible: 10,
                  d1Count: 6,
                  d1Pct: 60,
                  d7Eligible: 10,
                  d7Count: 4,
                  d7Pct: 40,
                  d30Eligible: 0,
                  d30Count: 0,
                  d30Pct: null,
                },
              ],
              totals: {
                outcomeUpdates: 7,
                dailyEmailsSent: 15,
                weeklyEmailsSent: 8,
                unsubscribes: 2,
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
          <AdminGrowthFunnelCard />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Retention cohorts & email outcomes')).toBeVisible();
    expect(screen.getByText('60% (6/10)')).toBeVisible();
    expect(screen.getByText('2026-W50 (2026-12-07)')).toBeVisible();
  });
});
