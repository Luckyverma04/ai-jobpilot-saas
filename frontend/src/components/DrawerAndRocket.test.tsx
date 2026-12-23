import { ThemeProvider } from './theme/ThemeProvider';
import { AppShell } from './layout/AppShell';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { clearLoginRocket, RocketLaunch, triggerLoginRocket } from '@/components/RocketLaunch';
import AdminPage from '@/pages/AdminPage';
import { AuthPage } from '@/pages/AuthPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { JobsPage } from '@/pages/JobsPage';
import { SettingsPage } from '@/pages/ProfilePage';

const userId = '550e8400-e29b-41d4-a716-446655440000';

function renderWithClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

function signIn(id = userId) {
  setSession({
    user: {
      id,
      fullName: 'Priya Nair',
      email: 'priya@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'token',
  });
}

function jsonResponse(data: unknown) {
  return Promise.resolve({
    status: 200,
    json: async () => ({ success: true, data }),
  });
}

it('resets and deletes only the active account’s browser preferences', async () => {
  signIn();
  const keys = ['studio-pins:', 'studio-recent:', 'jobpilot:display:', 'practice:', 'verification-read:', 'jobpilot-theme:', 'jobpilot-palette:'];
  for (const key of keys) {
    localStorage.setItem(key + userId, '1');
    localStorage.setItem(key + 'another', '1');
  }
  vi.stubGlobal('fetch', vi.fn(() => jsonResponse({ ok: true })));
  renderWithClient(<SettingsPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Reset UI state' }));
  expect(localStorage.getItem('studio-pins:' + userId)).toBeNull();
  expect(localStorage.getItem('studio-recent:' + userId)).toBeNull();
  expect(localStorage.getItem('practice:' + userId)).toBe('1');
  expect(localStorage.getItem('jobpilot:display:another')).toBe('1');
  fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
  fireEvent.change(screen.getByLabelText(/Type DELETE to confirm/i), { target: { value: 'DELETE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
  await waitFor(() => expect(localStorage.getItem('practice:' + userId)).toBeNull());
  for (const key of keys) {
    expect(localStorage.getItem(key + userId)).toBeNull();
    expect(localStorage.getItem(key + 'another')).toBe('1');
  }
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  clearLoginRocket();
  setSession(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('InterviewSubNav drawer & primary strip', () => {
  it('renders shared interview tabs and opens the studio drawer via button and Alt+I with filter and shortcuts', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/interview/features')) {
          return jsonResponse({
            prepEnabled: true,
            aiEnabled: true,
            ragEnabled: true,
            voiceEnabled: false,
            codingEnabled: true,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        }
        if (url.endsWith('/interview/roadmap/remind')) return jsonResponse({ sent: false });
        if (url.endsWith('/interview/analytics')) {
          return jsonResponse({
            active: 'sess-active-1',
            topics: [
              { name: 'Redis', score: 42 },
              { name: 'SQL', score: 88 },
            ],
            learning: { total: 4, done: 2, next: { topic: 'Redis caching', date: '2026-12-20' } },
          });
        }
        if (url.endsWith('/interview/dashboard')) {
          return jsonResponse({
            features: {
              prepEnabled: true,
              aiEnabled: true,
              ragEnabled: true,
              voiceEnabled: false,
              codingEnabled: true,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
            resumes: [],
            profiles: [],
            recentQuestionSets: [],
            recentSessions: [],
            stats: {
              profileCount: 0,
              questionSetCount: 0,
              sessionCount: 0,
              completedSessionCount: 0,
            },
          });
        }
        return jsonResponse({});
      }),
    );

    renderWithClient(<InterviewSubNav />);

    const nav = screen.getByRole('navigation', { name: 'Interview Preparation sections' });
    expect(nav.querySelectorAll('a').length).toBe(11);
    expect(screen.getByRole('link', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roadmap' })).toBeInTheDocument();
    expect(screen.queryByText('Interview Prep Studio')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open Interview Prep menu' }));
    expect(screen.getByText('Interview Prep Studio')).toBeInTheDocument();
    expect(await screen.findByText('12 modules')).toBeInTheDocument();

    await waitFor(() => expect(screen.getByText('Weak topic · Redis')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: /Starred questions/i })).toHaveAttribute(
      'href',
      '/interview/questions?bookmarked=1',
    );
    expect(await screen.findByRole('link', { name: /Resume active mock/i })).toHaveAttribute(
      'href',
      '/interview/mock/sess-active-1',
    );
    expect(screen.getByText(/Redis caching/)).toBeInTheDocument();

    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '2');
    const studioDialog = screen.getByRole('dialog', { name: 'Interview Prep Studio' });
    const searchInput = within(studioDialog).getByRole('searchbox', {
      name: 'Filter Interview Prep modules',
    });
    fireEvent.change(searchInput, { target: { value: 'System Design' } });
    expect(within(studioDialog).getByRole('link', { name: /System Design/i })).toBeInTheDocument();
    expect(
      within(studioDialog).queryByRole('link', { name: /Companies Deep Dive/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Pin System Design' }));
    expect(screen.getByRole('button', { name: 'Pin System Design' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByText('Reset filters'));
    expect(searchInput).toHaveValue('');
    expect(screen.getByText('Pinned')).toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: 'redis' } });
    // Keyboard shortcut toggles drawer closed cleanly
    fireEvent.keyDown(window, { key: 'i', altKey: true });
    expect(screen.queryByText('Interview Prep Studio')).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'i', altKey: true });
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('lists the drawer modules under Prepare, Practice and Progress', () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => jsonResponse({})),
    );
    renderWithClient(<InterviewSubNav />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Interview Prep menu' }));
    const modules = (name: string) => within(screen.getByRole('region', { name }));
    expect(modules('Prepare modules').getByRole('link', { name: /^Job Prep/ })).toBeInTheDocument();
    expect(
      modules('Practice modules').getByRole('link', { name: /^Mock Interview/ }),
    ).toBeInTheDocument();
    expect(modules('Progress modules').getByRole('link', { name: /^Analytics/ })).toBeInTheDocument();
    // Rows already sit under their section heading, so they carry no group badge.
    for (const link of modules('Prepare modules').getAllByRole('link'))
      expect(within(link).queryByText(/^(Prepare|Practice|Progress)$/)).toBeNull();
  });

  it('sends POST /interview/roadmap/remind at most once per hour per user and tolerates 429', async () => {
    signIn();
    let remindCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/interview/features')) {
          return jsonResponse({
            prepEnabled: true,
            aiEnabled: true,
            ragEnabled: true,
            voiceEnabled: false,
            codingEnabled: true,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        }
        if (url.endsWith('/interview/roadmap/remind')) {
          remindCalls += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                success: false,
                error: { code: 'RATE_LIMITED', message: 'Slow down' },
              }),
              { status: 429, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return jsonResponse({});
      }),
    );

    const first = renderWithClient(<InterviewSubNav />);
    await waitFor(() => expect(remindCalls).toBe(1));
    expect(screen.getByRole('button', { name: 'Open Interview Prep menu' })).toBeInTheDocument();
    first.unmount();

    const second = renderWithClient(<InterviewSubNav />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open Interview Prep menu' })).toBeInTheDocument(),
    );
    expect(remindCalls).toBe(1);
    second.unmount();

    localStorage.setItem('study-reminder:' + userId, String(Date.now() - 3_600_001));
    renderWithClient(<InterviewSubNav />);
    await waitFor(() => expect(remindCalls).toBe(2));
  });
});

describe('RocketLaunch & login integration', () => {
  it('triggers bottom-to-top rocket animation on successful login and auto-dismisses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/auth/login')) {
          return jsonResponse({
            accessToken: 'jwt-token',
            user: {
              id: userId,
              fullName: 'Priya Nair',
              email: 'priya@example.org',
              role: UserRole.USER,
              accountStatus: AccountStatus.ACTIVE,
              emailVerified: true,
            },
          });
        }
        return jsonResponse({});
      }),
    );

    renderWithClient(
      <>
        <RocketLaunch />
        <AuthPage mode="login" />
      </>,
    );

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'priya@example.org' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const rocket = await screen.findByTestId('login-rocket-launch');
    expect(rocket).toHaveAttribute('data-status', 'launching');

    const vessel = rocket.querySelector('.rocket-launch-vessel');
    expect(vessel).not.toBeNull();
    fireEvent.animationEnd(vessel!);
    await waitFor(() =>
      expect(screen.queryByTestId('login-rocket-launch')).not.toBeInTheDocument(),
    );
  });

  it('skips rocket overlay when prefers-reduced-motion matches', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    renderWithClient(<RocketLaunch />);
    triggerLoginRocket();
    expect(screen.queryByTestId('login-rocket-launch')).not.toBeInTheDocument();
  });
});

describe('Page-level action and filter drawers', () => {
  it('keeps Dashboard actions inside the Tools drawer', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        jsonResponse({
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
          dailyActivity: Array.from({ length: 30 }, (_, i) => ({
            date: new Date(Date.UTC(2026, 1, i + 1)).toISOString().slice(0, 10),
            matchedCount: i === 0 ? 1 : 0,
            applicationsCreated: 0,
            applicationsSubmitted: 0,
          })),
        }),
      ),
    );

    renderWithClient(<DashboardPage />);
    const toolsBtn = await screen.findByRole('button', { name: 'Dashboard actions & export' });
    fireEvent.click(toolsBtn);
    expect(screen.getByText('Dashboard tools & export')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: /Export CSV/i });
    await waitFor(() => expect(button).toBeEnabled());
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw Error('blocked');
    });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    await screen.findByText(/Export failed/);
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('moves secondary Jobs filters into the Search & filter jobs drawer', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/job-sources')) return jsonResponse([]);
        if (url.endsWith('/interview/features'))
          return jsonResponse({
            prepEnabled: false,
            aiEnabled: false,
            ragEnabled: false,
            voiceEnabled: false,
            codingEnabled: false,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        return jsonResponse({ items: [], total: 0, page: 1, limit: 12 });
      }),
    );

    renderWithClient(<JobsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Search & filters/i }));
    expect(screen.getByText('Search & filter jobs')).toBeInTheDocument();
    expect(screen.getByLabelText('Employment type')).toBeInTheDocument();
    expect(screen.getByLabelText('Include expired')).toBeInTheDocument();
  });
});

it('skips coarse pointers and low-core devices and clears a launch without animation events', () => {
  vi.useFakeTimers();
  const cores = vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(2);
  renderWithClient(<RocketLaunch />);
  act(() => triggerLoginRocket());
  expect(screen.queryByTestId('login-rocket-launch')).toBeNull();
  cores.mockReturnValue(8);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse') }));
  act(() => triggerLoginRocket());
  expect(screen.queryByTestId('login-rocket-launch')).toBeNull();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  act(() => triggerLoginRocket());
  act(() => vi.advanceTimersByTime(1150));
  expect(screen.getByTestId('login-rocket-launch')).toHaveAttribute('aria-hidden', 'true');
  act(() => vi.advanceTimersByTime(150));
  expect(screen.queryByTestId('login-rocket-launch')).toBeNull();
});
it('shows pending analytics and retries a failed lookup', async () => {
  signIn();
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const features = {
        prepEnabled: true,
        aiEnabled: false,
        ragEnabled: false,
        voiceEnabled: false,
        codingEnabled: false,
        maxQuestions: 5,
        maxAnswerLength: 4000,
        maxSessionMinutes: 30,
      };
      if (input.endsWith('/features')) return jsonResponse(features);
      if (input.endsWith('/analytics')) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        if (++calls === 1) throw Error('offline');
        return jsonResponse({ topics: [{ name: 'SQL', score: 50 }] });
      }
      if (input.endsWith('/dashboard'))
        return jsonResponse({
          features,
          profiles: [],
          resumes: [],
          recentQuestionSets: [],
          recentSessions: [],
          stats: {
            profileCount: 0,
            questionSetCount: 0,
            sessionCount: 0,
            completedSessionCount: 0,
          },
        });
      return jsonResponse({ sent: false });
    }),
  );
  renderWithClient(<InterviewSubNav />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Interview Prep menu' }));
  expect(await screen.findByText(/Checking topics/)).toBeInTheDocument();
  fireEvent.click(await screen.findByText('Retry'));
  expect(await screen.findByText(/Weak topic · SQL/)).toBeInTheDocument();
  expect(calls).toBe(2);
});

describe('Admin Footprint, Storage Isolation, and Destructive UI Sanity', () => {
  it('renders Admin Footprint KPIs, SVG donut & trend charts, filters, and retry recovery', async () => {
    setSession({
      user: {
        id: userId,
        fullName: 'Admin User',
        email: 'admin@example.org',
        role: UserRole.ADMIN,
        isAdmin: true,
        accountStatus: AccountStatus.ACTIVE,
        emailVerified: true,
      },
      accessToken: 'admin-token',
    });

    let failFootprintOnce = true;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/admin/overview')) {
          return jsonResponse({
            totalUsers: 4,
            proUsers: 1,
            scaleUsers: 1,
            complimentaryUsers: 1,
            totalApplications: 12,
          });
        }
        if (url.includes('/admin/users')) {
          return jsonResponse({ items: [], total: 0, page: 1, limit: 20 });
        }
        if (url.includes('/admin/footprint')) {
          if (failFootprintOnce) {
            failFootprintOnce = false;
            return Promise.resolve({
              status: 500,
              json: async () => ({
                success: false,
                error: { code: 'ERR', message: 'Footprint unavailable' },
              }),
            });
          }
          const isMobile = url.includes('device=mobile');
          return jsonResponse({
            available: true,
            days: url.includes('days=30') ? 30 : 14,
            totalEvents: isMobile ? 2 : 10,
            activeUsers: isMobile ? 1 : 3,
            routes: isMobile
              ? [{ label: '/matches', count: 2 }]
              : [
                  { label: '/jobs', count: 6 },
                  { label: '/matches', count: 4 },
                ],
            actions: isMobile
              ? [{ label: 'visit', count: 2 }]
              : [
                  { label: 'visit', count: 7 },
                  { label: 'search', count: 3 },
                ],
            devices: isMobile
              ? [{ label: 'mobile', count: 2 }]
              : [
                  { label: 'desktop', count: 8 },
                  { label: 'mobile', count: 2 },
                ],
            daily: [
              { date: '2026-12-17', events: isMobile ? 1 : 4, activeUsers: 1 },
              { date: '2026-12-18', events: isMobile ? 1 : 6, activeUsers: isMobile ? 1 : 3 },
            ],
          });
        }
        return jsonResponse({});
      }),
    );

    renderWithClient(<AdminPage />);
    fireEvent.click(await screen.findByRole('tab', { name: /Footprint/i }));

    expect(
      await screen.findByText(/Could not load workspace footprint metrics/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Tracked events (14d)')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /donut chart/i })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /daily trend chart/i })).toBeInTheDocument();
    expect(screen.getByText('20%')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Routes' }));
    expect(
      screen.getByRole('img', { name: /Workspace routes distribution donut chart/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mobile' }));
    await waitFor(() => expect(screen.getByText('100%')).toBeInTheDocument());
  });

  it('isolates pinned/recent Interview Prep modules and resets drawer state across account switches', async () => {
    const userB = '880e8400-e29b-41d4-a716-446655440000';
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/interview/features')) {
          return jsonResponse({
            prepEnabled: true,
            aiEnabled: false,
            ragEnabled: false,
            voiceEnabled: false,
            codingEnabled: true,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        }
        if (url.endsWith('/interview/roadmap/remind')) return jsonResponse({ sent: false });
        if (url.endsWith('/interview/analytics')) return jsonResponse({ topics: [] });
        return jsonResponse({});
      }),
    );

    signIn();
    renderWithClient(<InterviewSubNav />);

    fireEvent.click(screen.getByRole('button', { name: 'Open Interview Prep menu' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pin Coding' }));
    expect(localStorage.getItem('studio-pins:' + userId)).toContain('/interview/coding');
    expect(localStorage.getItem('studio-pins:undefined')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter Interview Prep modules' }), {
      target: { value: 'Coding' },
    });

    await act(async () => {
      setSession({
        user: {
          id: userB,
          fullName: 'Second User',
          email: 'second@example.org',
          role: UserRole.USER,
          accountStatus: AccountStatus.ACTIVE,
          emailVerified: true,
        },
        accessToken: 'token-b',
      });
    });

    expect(screen.queryByText('Interview Prep Studio')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Interview Prep menu' }));
    expect(screen.getByRole('searchbox', { name: 'Filter Interview Prep modules' })).toHaveValue(
      '',
    );
    expect(screen.queryByRole('region', { name: 'Pinned' })).not.toBeInTheDocument();
  });

  it('guards destructive Admin limit reset and Settings delete account behind cancel/confirm steps without mutating', async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/overview')) {
        return jsonResponse({
          totalUsers: 1,
          proUsers: 0,
          scaleUsers: 0,
          complimentaryUsers: 0,
          totalApplications: 0,
        });
      }
      if (url.includes('/admin/users') && (!init?.method || init.method === 'GET')) {
        return jsonResponse({
          total: 1,
          page: 1,
          limit: 20,
          items: [
            {
              id: '990e8400-e29b-41d4-a716-446655440000',
              fullName: 'Target User',
              email: 'target@example.org',
              accountStatus: 'ACTIVE',
              planCode: 'PRO',
              complimentary: false,
              aiCreditsRemaining: 50,
              dailyApplicationsUsed: 0,
              maxApplicationsPerDay: 25,
              applicationCount: 0,
              currentPeriodEnd: null,
              dailySearchesUsed: 0,
              dailyMatchRunsUsed: 0,
              adminNote: null,
              entitlementOverrides: null,
            },
          ],
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchSpy);

    setSession({
      user: {
        id: userId,
        fullName: 'Admin User',
        email: 'admin@example.org',
        role: UserRole.ADMIN,
        isAdmin: true,
        accountStatus: AccountStatus.ACTIVE,
        emailVerified: true,
      },
      accessToken: 'admin-token',
    });

    renderWithClient(<AdminPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to plan limits' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(
      fetchSpy.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'PATCH',
      ),
    ).toHaveLength(0);

    cleanup();
    signIn();
    renderWithClient(<SettingsPage />);
    const deleteTrigger = screen.getByRole('button', { name: 'Delete account…' });
    fireEvent.click(deleteTrigger);
    expect(deleteTrigger).toHaveAttribute('aria-controls', 'settings-delete-account-sheet');
    const confirmDeleteBtn = screen.getByRole('button', { name: 'Delete account' });
    expect(confirmDeleteBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Type DELETE to confirm/i), { target: { value: 'NO' } });
    expect(confirmDeleteBtn).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Danger zone · Delete account')).not.toBeInTheDocument();
    expect(
      fetchSpy.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'DELETE',
      ),
    ).toHaveLength(0);
  });

  it('renders Admin AI Control Center Gemini API Keys controls and Send test alert button', async () => {
    setSession({
      user: {
        id: userId,
        fullName: 'Admin User',
        email: 'admin@example.org',
        role: UserRole.ADMIN,
        isAdmin: true,
        accountStatus: AccountStatus.ACTIVE,
        emailVerified: true,
      },
      accessToken: 'admin-token',
    });

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/overview')) {
        return jsonResponse({
          totalUsers: 1,
          proUsers: 0,
          scaleUsers: 0,
          complimentaryUsers: 0,
          totalApplications: 0,
        });
      }
      if (url.includes('/admin/users'))
        return jsonResponse({ items: [], total: 0, page: 1, limit: 20 });
      if (url.includes('/admin/ai/overview')) {
        return jsonResponse({
          settings: {
            failoverEnabled: true,
            paidProvidersEnabled: false,
            emergencyDisableExternalAi: false,
            geminiDailyReminderEnabled: true,
            geminiDailyReminderHourUtc: 9,
            geminiAdminAlertEmail: null,
            lastGeminiReminderDateKey: '2026-12-19',
            configVersion: 1,
            updatedAt: null,
          },
          encryptionConfigured: true,
          redisAvailable: false,
          overallDailyRequests: 4,
          overallMonthlyEstimatedCostUsd: 0,
          providers: [],
          geminiKeyPool: [
            {
              id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              label: 'Primary Gemini Pool',
              keyMask: 'AIza••••1234',
              enabled: true,
              priority: 1,
              dailyLimit: 20,
              requestsToday: 4,
              healthStatus: 'HEALTHY',
              cooldownUntil: null,
              lastUsedAt: null,
              lastErrorKind: null,
              lastAdminAlertAt: null,
            },
          ],
          recentFailures: [],
          auditEvents: [],
          resumableSummary: { total: 2, byOperation: { RESUME_PARSE: 1, APPLICATION_DRAFT: 1 } },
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
              maxDailyApplications: 5,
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
              maxDailyApplications: 25,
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
              maxDailyApplications: 50,
            },
          },
        });
      }
      if (url.includes('/admin/ai/gemini-keys/test-alert') && init?.method === 'POST') {
        return jsonResponse({ sent: true, recipients: 1, keyCount: 1 });
      }
      if (url.includes('/admin/ai/checkpoints/retry') && init?.method === 'POST') {
        return jsonResponse({
          dryRun: true,
          hours: 24,
          eligibleCount: 2,
          processedCount: 0,
          succeededCount: 0,
          failedCount: 0,
          items: [
            {
              id: 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111',
              operation: 'RESUME_PARSE',
              targetId: 'v1',
              failedStep: 'AI_PARSE',
              errorKind: 'AUTH',
              outcome: 'ELIGIBLE',
              message: 'Ready to resume from checkpoint using updated provider config.',
            },
          ],
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    renderWithClient(<AdminPage />);
    fireEvent.click(await screen.findByRole('tab', { name: /AI Control Center/i }));

    expect(await screen.findByText(/Gemini API Keys & Rotation Alerts/i)).toBeInTheDocument();
    expect(screen.getByText(/Primary Gemini Pool/i)).toBeInTheDocument();
    expect(screen.getByText('AIza••••1234')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Daily Reminder: ON/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset today’s count' }));
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/reset'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    await screen.findByText(/Local count reset/);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/reset'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Test key' }));
    await screen.findByText(/Credential accepted/);
    expect(screen.getByRole('button', { name: 'Inspect workspace activity' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send test alert' }));
    expect(
      await screen.findByText(
        /Test alert processed for 1 admin recipient\(s\) \(1 key\(s\) summarized\)/i,
      ),
    ).toBeInTheDocument();

    expect(screen.getByText(/Recoverable AI Checkpoints \(Last 24h\)/i)).toBeInTheDocument();
    expect(screen.getByText('2 eligible')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Preview failed AI jobs \(dry run\)/i }));
    expect(await screen.findByText(/Dry-run preview: 2 eligible/i)).toBeInTheDocument();
  });
});

it('persists class-based theme across routes including /automation and opens global command search', () => {
  localStorage.clear();
  document.documentElement.classList.remove('dark');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => jsonResponse({})),
  );
  signIn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/automation']}>
        <QueryClientProvider client={client}>
          <AppShell>
            <p>Automation Workspace</p>
          </AppShell>
        </QueryClientProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
  expect(container.querySelector('[data-bg-variant="automation"]')).toBeInTheDocument();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /Theme:/i }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Dark' }));

  expect(document.documentElement.classList.contains('dark')).toBe(true);
  expect(localStorage.getItem('jobpilot-theme')).toBe('dark');
  act(() => signIn('550e8400-e29b-41d4-a716-446655440005'));
  expect(document.documentElement).not.toHaveClass('dark');
  act(() => signIn());
  expect(document.documentElement).toHaveClass('dark');
  const mobileLauncher = screen.getByRole('button', { name: 'Open navigation' });
  mobileLauncher.focus();
  fireEvent.click(mobileLauncher);
  expect(screen.getByRole('button', { name: 'Close navigation' })).toHaveFocus();
  expect(document.body.style.overflow).toBe('hidden');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(mobileLauncher).toHaveFocus();
  expect(document.body.style.overflow).not.toBe('hidden');

  cleanup();
  const nextView = render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/interview']}>
        <QueryClientProvider client={client}>
          <AppShell>
            <p>Interview Workspace</p>
          </AppShell>
        </QueryClientProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
  expect(nextView.container.querySelector('[data-bg-variant="interview"]')).toBeInTheDocument();
  expect(document.documentElement.classList.contains('dark')).toBe(true);

  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  expect(screen.getByRole('dialog', { name: 'Quick page navigation' })).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Quick page navigation' })).toBeNull();
  act(() => setSession(null));
  expect(document.documentElement).not.toHaveClass('dark');
});

it('renders SettingsPage inline sections with theme switch, UI state reset, and verification status', () => {
  localStorage.clear();
  signIn();
  localStorage.setItem('jobpilot:display:' + userId, JSON.stringify({ compact: true }));
  renderWithClient(
    <ThemeProvider>
      <SettingsPage />
    </ThemeProvider>,
  );

  expect(screen.getByRole('heading', { name: /Account & verification/i })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: /Appearance & theme/i })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: /Workspace preferences/i })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: /Password security/i })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: /Session & danger zone/i })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();

  const darkBtn = screen.getByRole('button', { name: 'Dark' });
  fireEvent.click(darkBtn);
  expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
  expect(document.documentElement).toHaveClass('dark');

  const burgundyBtn = screen.getByRole('button', { name: /Burgundy & Champagne/i });
  fireEvent.click(burgundyBtn);
  expect(burgundyBtn).toHaveAttribute('aria-pressed', 'true');
  expect(document.documentElement).toHaveAttribute('data-palette', 'burgundy');
  expect(localStorage.getItem('jobpilot-palette')).toBe('burgundy');

  fireEvent.click(screen.getByRole('button', { name: /Reset UI state/i }));
  expect(screen.getByText(/Reset 1 saved browser preference entries/i)).toBeInTheDocument();
  expect(localStorage.getItem('jobpilot:display:' + userId)).toBeNull();
  act(() => setSession(null));
  document.documentElement.removeAttribute('data-palette');
});
