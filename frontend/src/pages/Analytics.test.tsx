import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { DashboardPage } from './DashboardPage';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { MemoryRouter, useLocation } from 'react-router-dom';
const id = '550e8400-e29b-41d4-a716-446655440000';

function mount() {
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

  let read = false;
  const mock = vi.fn(async (url: string, _init: RequestInit) => {
    const total = Number(url.split('rangeDays=')[1] || 7);
    if (url.endsWith('/read-all') || url.endsWith('/read')) read = true;
    const data = url.includes('/analytics/')
      ? {
          kpis: {
            totalDiscoveredJobs: 0,
            matchedJobsCount: 0,
            strongMatchesCount: 0,
            savedJobsCount: 0,
            totalApplications: 0,
            submittedApplications: 0,
            needsManualActionCount: 0,
            interviewCount: 0,
            offerCount: 0,
            rejectedCount: 0,
            interviewRatePct: 0,
            averageMatchScore: 0,
            dailyApplicationsUsed: 0,
            maxApplicationsPerDay: 10,
            aiCreditsRemaining: 25,
            automationState: 'STOPPED',
            submissionMode: 'SEARCH_ONLY',
          },
          hasResume: false,
          statusBreakdown: [],
          topMissingSkills: [],
          recentApplications: [],
          recentAutomationEvents: [],
          dailyActivity: Array.from({ length: total }, (_, i) => ({
            date: new Date(Date.UTC(2026, 1, i + 1)).toISOString().slice(0, 10),
            matchedCount: i === 0 && total === 7 ? 1 : 0,
            applicationsCreated: 0,
            applicationsSubmitted: 0,
          })),
        }
      : url.endsWith('/read-all')
        ? { count: 1 }
        : {
            items: [
              {
                id,
                title: 'Test notification',
                body: 'Please review',
                createdAt: new Date().toISOString(),
                isRead: read,
              },
            ],
            unreadCount: read ? 0 : 1,
            total: 1,
            page: 1,
            limit: 8,
          };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CurrentRoute />
        <DashboardPage />
        <NotificationBell />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return mock;
}
vi.mock('@/hooks/useHealthQuery', () => ({ useHealthQuery: () => ({ data: null }) }));
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});
it('switches activity range from the empty dashboard', async () => {
  const mock = mount();
  fireEvent.click(await screen.findByRole('button', { name: /Quick setup/ }, { timeout: 5000 }));
  await screen.findByText('Set up your job search');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByText('Skill gaps & activity'));
  expect(screen.getByText('No applications yet.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByText('7d'));
  await screen.findByLabelText('Daily activity chart');
  expect(mock.mock.calls.some(([url]) => url.endsWith('rangeDays=7'))).toBe(true);
});
it('opens the bell and clears unread count', async () => {
  const mock = mount();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Notifications"]')!;
  dialog.showModal = () => dialog.setAttribute('open', '');
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications · 1 unread' }));
  expect(screen.getByText('Test notification')).toBeVisible();
  // Opening the bell acknowledges the inbox without an extra click.
  await screen.findByRole('button', { name: 'Notifications · 0 unread' });
  expect(
    mock.mock.calls.some(([url, init]) => url.endsWith('/read-all') && init.method === 'POST'),
  ).toBe(true);
});
function CurrentRoute() {
  return <output>{useLocation().pathname}</output>;
}
it('reads the selected notification and navigates to matches', async () => {
  const mock = mount();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Notifications"]')!;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications · 1 unread' }));
  fireEvent.click(screen.getByRole('button', { name: /Test notification.*View matches/ }));
  await screen.findByText('/matches');
  expect(dialog.open).toBe(false);
  expect(
    mock.mock.calls.some(([url, init]) => url.endsWith('/read') && init.method === 'PATCH'),
  ).toBe(true);
});
