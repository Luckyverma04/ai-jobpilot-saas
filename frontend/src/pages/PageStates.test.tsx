// Every page, three ways: all requests fail, only page data fails, and requests never finish.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import AdminPage from './AdminPage';
import Applications from './ApplicationsPage';
import AutomationPage from './AutomationPage';
import Billing from './BillingPage';
import { CareerAgentPage } from './CareerAgentPage';
import { DashboardPage } from './DashboardPage';
import IngestionPage from './ingestion/IngestionPage';
import InterviewJobPrepPage from './InterviewJobPrepPage';
import InterviewLibraryPage from './InterviewLibraryPage';
import InterviewMockPage from './InterviewMockPage';
import InterviewPage from './InterviewPage';
import ProgressPage from './InterviewProgress';
import InterviewProjectsPage from './InterviewProjectsPage';
import InterviewQuestionsPage from './InterviewQuestionsPage';
import { JobsPage } from './JobsPage';
import { MatchesPage } from './MatchesPage';
import { PreferencesPage } from './PreferencesPage';
import PreparationPage from './PreparationPage';
import { ProfilePage, SettingsPage } from './ProfilePage';
import RepositoryPage from './RepositoryPage';
import { ResumePage } from './ResumePage';
import { WelcomePage } from './WelcomePage';

const ID = '550e8400-e29b-41d4-a716-446655440001';
type Row = [path: string, element: ReactNode, route?: string];

const INTERVIEW: Row[] = [
  ['/interview', <InterviewPage />],
  ['/interview/questions', <InterviewQuestionsPage />],
  ['/interview/jobs', <InterviewJobPrepPage />],
  ['/interview/library', <InterviewLibraryPage />],
  ['/interview/projects', <InterviewProjectsPage />],
  ['/interview/mock', <InterviewMockPage />],
  ['/interview/analytics', <ProgressPage />],
  ['/interview/history', <ProgressPage />],
  ['/interview/roadmap', <PreparationPage />],
  ['/interview/companies', <PreparationPage />],
  ['/interview/coding', <PreparationPage />],
  ['/interview/system-design', <PreparationPage />],
  [`/interview/jobs/${ID}`, <InterviewJobPrepPage />, '/interview/jobs/:jobId'],
  [`/interview/mock/${ID}`, <InterviewMockPage />, '/interview/mock/:sessionId'],
  [`/interview/projects/repo/${ID}`, <RepositoryPage />, '/interview/projects/repo/:id'],
];
const PAGES: Row[] = [
  ['/dashboard', <DashboardPage />],
  ['/welcome', <WelcomePage />],
  ['/agent', <CareerAgentPage />],
  ['/jobs', <JobsPage />],
  ['/matches', <MatchesPage />],
  ['/applications', <Applications />],
  ['/automation', <AutomationPage />],
  ['/resumes', <ResumePage />],
  ['/profile', <ProfilePage />],
  ['/settings', <SettingsPage />],
  ['/preferences', <PreferencesPage />],
  ['/billing', <Billing />],
  ['/admin', <AdminPage />],
  ['/admin/ingestion', <IngestionPage />],
  ...INTERVIEW,
];
// n/a rows, with the reason:
// - /settings is an account form drawn from the session; no request has to succeed to use it.
const NO_REQUIRED_DATA = new Set(['/settings']);

const FEATURES = {
  prepEnabled: true,
  aiEnabled: true,
  ragEnabled: true,
  voiceEnabled: true,
  codingEnabled: true,
  maxQuestions: 10,
  maxAnswerLength: 4000,
  maxSessionMinutes: 60,
  autoApplyEnabled: false,
};
const reply = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  json: async () => body,
  blob: async () => new Blob(),
});
const fail = () =>
  reply(500, { success: false, error: { code: 'INTERNAL_ERROR', message: 'Test outage' } });

function open([path, element, route]: Row) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <ErrorBoundary>
          <Routes>
            <Route path={route ?? path} element={element} />
          </Routes>
        </ErrorBoundary>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function expectRetryableError() {
  await waitFor(() => {
    expect(screen.queryAllByRole('alert').length).toBeGreaterThan(0);
    expect(
      screen.queryAllByRole('button', { name: /retry|try again|reload/i }).length,
    ).toBeGreaterThan(0);
  });
  expect(screen.queryByText('This page could not load')).toBeNull();
}

beforeEach(() => {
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
  });
});
afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
});

describe('every request fails', () => {
  it.each(PAGES.filter(([path]) => !NO_REQUIRED_DATA.has(path)))(
    '%s shows an error with a retry',
    async (...row) => {
      vi.stubGlobal('fetch', vi.fn(async () => fail()));
      open(row as Row);
      await expectRetryableError();
    },
  );
});

// /interview/companies is built-in practice text: once the feature check passes it needs no data.
const NO_PAGE_DATA = new Set(['/interview/companies']);

describe('features load but page data fails', () => {
  it.each(INTERVIEW.filter(([path]) => !NO_PAGE_DATA.has(path)))(
    '%s shows an error with a retry',
    async (...row) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) =>
          String(input).includes('/interview/features')
            ? reply(200, { success: true, data: FEATURES })
            : fail(),
        ),
      );
      open(row as Row);
      await expectRetryableError();
    },
  );
});

describe('requests never finish', () => {
  it.each(PAGES.filter(([path]) => !NO_REQUIRED_DATA.has(path)))(
    '%s announces loading',
    async (...row) => {
      vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})));
      open(row as Row);
      expect((await screen.findAllByRole('status')).length).toBeGreaterThan(0);
    },
  );
});

it('a failed mock session list is an error, not an empty history', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/interview/features')
        ? reply(200, { success: true, data: FEATURES })
        : fail(),
    ),
  );
  open(['/interview/mock', <InterviewMockPage />]);
  expect(await screen.findByText('Could not load your mock sessions')).toBeInTheDocument();
  expect(screen.queryByText(/No mock interview sessions recorded yet/)).toBeNull();
});
