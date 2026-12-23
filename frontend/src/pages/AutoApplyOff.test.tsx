import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { getSearchablePages, getVisibleNavGroups } from '@/config/nav';
import { AppShell } from '@/components/layout/AppShell';
import AutomationRoute from './AutomationRoute';
import ApplicationsPage from './ApplicationsPage';
import { PreferencesPage } from './PreferencesPage';

const id = '550e8400-e29b-41d4-a716-446655440000';
const now = new Date().toISOString();
const features = (autoApplyEnabled: boolean) => ({
  prepEnabled: false,
  aiEnabled: false,
  ragEnabled: false,
  voiceEnabled: false,
  codingEnabled: false,
  maxQuestions: 5,
  maxAnswerLength: 4000,
  maxSessionMinutes: 30,
  autoApplyEnabled,
});
const preferences = {
  jobTitles: [],
  preferredCountries: [],
  locations: [],
  employmentTypes: [],
  experienceLevels: [],
  remotePreference: 'ANY',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  defaultResumeId: null,
  minMatchScore: 70,
  maxApplicationsPerDay: 10,
  searchSchedule: 'MANUAL',
  submissionMode: 'SEARCH_ONLY',
  automationState: 'STOPPED',
  includedCompanies: [],
  excludedCompanies: [],
  includedKeywords: [],
  excludedKeywords: [],
};
const application = {
  id,
  userId: id,
  jobId: id,
  status: 'NEEDS_MANUAL_ACTION',
  createdAt: now,
  updatedAt: now,
  appliedAt: null,
  confirmationCode: null,
  errorMessage: null,
  submissionMode: 'SEARCH_ONLY',
  engineMode: 'DETERMINISTIC_FALLBACK',
  coverLetter: 'Draft',
  tailoredSummary: 'SQL',
  screenshotUrl: null,
  awaitingApproval: true,
  job: { title: 'Developer', companyName: 'Fixture', applyUrl: 'https://example.org/job' },
  resume: null,
  answers: [],
  automationLogs: [],
};

function mount(node: React.ReactNode, { enabled = false, admin = false, path = '/' } = {}) {
  setSession({
    user: {
      id,
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: admin,
    },
    accessToken: 'test',
  });
  const mock = vi.fn(async (url: string, _init?: RequestInit) => {
    const data = url.endsWith('/interview/features')
      ? features(enabled)
      : url.endsWith('/resumes')
          ? []
          : url.endsWith('/job-preferences')
            ? preferences
            : url.includes('/applications?')
              ? { items: [application], total: 1, counts: { NEEDS_MANUAL_ACTION: 1 } }
              : url.includes('/applications/')
                ? application
                : url.includes('/health')
                  ? {
                      status: 'ok',
                      service: 'AI JobPilot API',
                      version: '0.1.0',
                      environment: 'test',
                      uptimeSeconds: 1,
                      timestamp: now,
                      checks: {
                        api: { status: 'up', message: 'ok' },
                        database: { status: 'up', message: 'ok' },
                      },
                    }
                  : null;
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data, meta: { timestamp: now } }),
    };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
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

it('leaves Automation out of navigation and search when auto-apply is off', () => {
  const flags = { autoApplyEnabled: false };
  expect(getSearchablePages(true, flags).map((p) => p.to)).not.toContain('/automation');
  expect(
    getVisibleNavGroups(false, flags).flatMap((g) => g.items.map((i) => i.to)),
  ).not.toContain('/automation');
  expect(getSearchablePages(false, { autoApplyEnabled: true }).map((p) => p.to)).toContain(
    '/automation',
  );
});

it('redirects the Automation route to Applications when auto-apply is off', async () => {
  mount(
    <Routes>
      <Route path="/automation" element={<AutomationRoute />} />
      <Route path="/applications" element={<p>Applications screen</p>} />
    </Routes>,
    { path: '/automation' },
  );
  expect(await screen.findByText('Applications screen')).toBeVisible();
});

it('offers no submission modes in Preferences when auto-apply is off', async () => {
  mount(<PreferencesPage />);
  expect(
    await screen.findByLabelText('Daily application goal (for your own planning)'),
  ).toHaveValue(10);
  expect(screen.queryByLabelText('Submission mode')).toBeNull();
  expect(screen.queryByText(/auto submit|review before submit|browser runs/i)).toBeNull();
  expect(screen.getByText('Background tasks')).toBeVisible();
});

it('offers no browser run or approval on a draft when auto-apply is off', async () => {
  const mock = mount(<ApplicationsPage />);
  fireEvent.click(await screen.findByText('Developer'));
  await screen.findByLabelText('Cover letter');
  await waitFor(() =>
    expect(mock.mock.calls.some(([url]) => url.endsWith('/interview/features'))).toBe(true),
  );
  expect(screen.queryByText('Browser autofill')).toBeNull();
  expect(screen.queryByText('Run browser autofill')).toBeNull();
  expect(screen.queryByText(/Approve & Submit/)).toBeNull();
});

it.each([
  [false, false],
  [true, true],
])('shows the health badge to administrators only (admin: %s)', async (admin, visible) => {
  const mock = mount(<AppShell>page</AppShell>, { admin });
  await waitFor(() => expect(mock.mock.calls.some(([url]) => url.includes('/health'))).toBe(true));
  if (visible) expect(await screen.findByText('System Healthy')).toBeInTheDocument();
  else expect(screen.queryByText(/System Healthy|Checking API|Health unavailable/)).toBeNull();
});
