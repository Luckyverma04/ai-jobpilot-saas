import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { ChannelPostsPanel } from './ChannelPostsPanel';

const item = {
  status: 'READY',
  message: null,
  postText: 'Acme hiring',
  title: 'Backend Engineer',
  companyName: 'Acme',
  location: null,
  description: 'Build reliable services for our payments team.',
  applyUrl: 'https://jobs.example.org/1',
  postedAt: null,
  applicationDeadline: null,
  riskLevel: 'LOW',
  riskReasons: [],
};
const items = [
  item,
  {
    ...item,
    status: 'NEEDS_DETAILS',
    title: '',
    companyName: '',
    description: '',
    applyUrl: 'https://www.naukri.com/job-1',
  },
  { ...item, title: 'Easy Money', riskLevel: 'HIGH', riskReasons: ['Asks for a fee'] },
];
beforeEach(() =>
  setSession({
    user: {
      id: '550e8400-e29b-41d4-a716-446655440000',
      fullName: 'Admin',
      email: 'admin@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: true,
    },
    accessToken: 'test',
  }),
);
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('publishes only the jobs the admin approved', async () => {
  const mock = vi.fn(async (url: string, _init?: RequestInit) => ({
    status: 200,
    json: async () => ({
      success: true,
      data: url.endsWith('/preview')
        ? { items, ignoredLinks: 1, omittedLinks: 0 }
        : { added: 1, refreshed: 0, skipped: 0 },
    }),
  }));
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <ChannelPostsPanel />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Channel messages'), { target: { value: 'post' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find jobs' }));
  await screen.findByText('Backend Engineer');
  expect(screen.getByText(/Possible scam: Asks for a fee/)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Publish Easy Money').checked).toBe(false);
  const manual = screen.getByLabelText<HTMLInputElement>('Publish https://www.naukri.com/job-1');
  expect(manual.checked).toBe(false);
  fireEvent.click(manual);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Publish 2 jobs' }).disabled).toBe(true);
  fireEvent.click(manual);
  fireEvent.click(screen.getByRole('button', { name: 'Publish 1 job' }));
  await screen.findByText(/1 added/);
  const [, init] = mock.mock.calls.find(([url]) => url.endsWith('/publish'))!;
  const { jobs } = JSON.parse(String(init!.body)) as { jobs: { title: string }[] };
  expect(jobs.map((job) => job.title)).toEqual(['Backend Engineer']);
  await waitFor(() => expect(screen.queryByText('Backend Engineer')).toBeNull());
});
