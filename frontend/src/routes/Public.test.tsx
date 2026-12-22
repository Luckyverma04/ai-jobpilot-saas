import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UserRole, AccountStatus } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { OnboardingCard } from '@/components/OnboardingCard';
import { shouldAnimateRocket } from '@/components/RocketLaunch';
import { AppRouter } from './AppRouter';
vi.mock('@/pages/DashboardPage', () => ({
  DashboardPage: () => <div>Private dashboard</div>,
}));
const id = '550e8400-e29b-41d4-a716-446655440000';
function login() {
  setSession({
    accessToken: 'fixture',
    user: {
      id,
      fullName: 'Example',
      email: 'test@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
  });
}
function open(path: string, card = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ThemeProvider>{card ? <OnboardingCard discovered={1} /> : <AppRouter />}</ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
  localStorage.clear();
});
it('loads the public tour with no session request or API traffic', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  open('/demo');
  for (const name of ['Matches', 'Resume intelligence', 'Interview', 'Dashboard'])
    fireEvent.click(await screen.findByRole('button', { name }, { timeout: 5000 }));
  expect(request).not.toHaveBeenCalled();
});
it('renders landing and lazy help for visitors', async () => {
  setSession(null);
  open('/');
  expect(await screen.findByText(/Find the fit/)).toBeVisible();
  fireEvent.click(screen.getByText('Help'));
  expect(await screen.findByText('Search the guides')).toBeVisible();
});
it('redirects a member to the lazy dashboard and closes the drawer', async () => {
  login();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 503 })),
  );
  open('/');
  expect(await screen.findByText('Private dashboard', {}, { timeout: 5000 })).toBeVisible();
  fireEvent.click(screen.getByLabelText('Open navigation'));
  fireEvent.click(screen.getByLabelText('Close navigation'));
  expect(screen.queryByLabelText('Close navigation')).toBeNull();
});
it('shows six guided steps with discovery and persists dismissal per member', async () => {
  login();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      status: 200,
      json: async () => ({
        success: true,
        data: {
          steps: ['profile', 'resume', 'preferences', 'firstMatch', 'savedSearch'].map((key) => ({
            key,
            done: key === 'profile',
          })),
          completed: 1,
          total: 5,
        },
      }),
    })),
  );
  open('/', true);
  expect(await screen.findByText('2 of 6 steps done')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Dismiss getting started'));
  expect(localStorage.getItem('jobpilot:onboarding-dismissed:' + id)).toBe('1');
});
it('respects reduced motion on login', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduce'),
  }));
  expect(shouldAnimateRocket()).toBe(false);
});
it('still shows the landing page to visitors when the session check fails', async () => {
  setSession(undefined as never);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
  open('/');
  expect(await screen.findByRole('alert')).toHaveTextContent('Session check failed.');
  expect(await screen.findByText(/Find the fit/)).toBeVisible();
});
