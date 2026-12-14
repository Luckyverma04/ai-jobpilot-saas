import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import AutomationPage from './AutomationPage';
const id = '550e8400-e29b-41d4-a716-446655440000';
function mount(online: boolean) {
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
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const data = url.endsWith('queue-status')
      ? {
          redisConnected: online,
          workersEnabled: online,
          queues: [],
          tasks: [
            {
              id,
              status: 'NEEDS_MANUAL_ACTION',
              taskType: 'BROWSER_AUTOMATION',
              createdAt: new Date().toISOString(),
              errorMessage: 'Check form',
              logs: [],
            },
          ],
        }
      : init.method === 'POST'
        ? { queue: 'JOB_MATCHING', taskId: id, jobId: id, deduplicated: false }
        : {
            automationState: 'ACTIVE',
            submissionMode: 'SEARCH_ONLY',
            dailyApplicationsUsed: 1,
            maxApplicationsPerDay: 10,
            total: 0,
            items: [],
          };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <AutomationPage />
    </QueryClientProvider>,
  );
  return mock;
}
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});
it('keeps direct controls visible offline', async () => {
  mount(false);
  await screen.findByText(/Offline \/ Fallback/);
  expect(screen.getByText('Queue Job Sync')).toBeDisabled();
  expect(screen.getByText('1 / 10')).toBeVisible();
});
it('renders personal queue history and enqueues without a client user id', async () => {
  const mock = mount(true);
  await screen.findByText('Needs manual action');
  fireEvent.click(screen.getByText('Queue Job Matching'));
  await screen.findByText(/Job matching accepted/);
  expect(mock.mock.calls.find(([url]) => url.endsWith('/enqueue/matching'))?.[1].body).toBe('{}');
});
