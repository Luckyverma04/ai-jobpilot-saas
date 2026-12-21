import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, afterEach, beforeEach, describe } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { JobsPage } from './JobsPage';
import ApplicationsPage from './ApplicationsPage';
import { DiscoverySettings } from '@/components/discovery/DiscoverySettings';
import { OnboardingCard } from '@/components/OnboardingCard';
import { DeadlineBadge, deadlineLabel } from '@/components/discovery/deadline';

const id = '550e8400-e29b-41d4-a716-446655440000';
const listing = {
  id,
  externalId: '1',
  title: 'Test Engineer',
  companyName: 'Fixture Co',
  companySlug: 'fixture-co',
  companyWebsite: null,
  location: 'Remote',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  employmentType: null,
  experienceLevel: null,
  description: 'Test description',
  skills: [],
  requirements: [],
  postedAt: null,
  jobUrl: 'https://example.org/role',
  applyUrl: 'https://example.org/role/apply',
  sourcePlatform: 'GREENHOUSE',
  atsIdentifier: 'test',
  isExpired: false,
  isSaved: false,
};
function signIn() {
  setSession({
    user: {
      id,
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test',
  });
}
type Handler = (url: string, init: RequestInit) => unknown;
function stub(handler: Handler) {
  const mock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const data = handler(url, init);
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
const calls = (mock: ReturnType<typeof stub>, method: string, part: string) =>
  mock.mock.calls
    .map(([url, init]) => [url, init ?? {}] as [string, RequestInit])
    .filter(([url, init]) => (init.method ?? 'GET') === method && url.includes(part));
const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
beforeEach(() => {
  localStorage.clear();
  signIn();
});
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('job feedback', () => {
  function mountJobs() {
    let feedback: string | undefined;
    const mock = stub((url, init) => {
      if (url.includes('/feedback')) {
        feedback = init.method === 'PUT' ? JSON.parse(String(init.body)).kind : undefined;
        return { jobId: id, kind: feedback };
      }
      if (url.includes('/hidden-companies')) return { id, company: 'Fixture Co', createdAt: new Date().toISOString() };
      if (url.endsWith('/job-sources')) return [];
      if (url.endsWith('/saved-searches')) return [];
      return { items: [{ ...listing, feedback }], total: 1, page: 1, limit: 12 };
    });
    wrap(<JobsPage />);
    return mock;
  }
  it('marks a job interested and toggles it off again', async () => {
    const mock = mountJobs();
    const interested = await screen.findByRole('button', { name: 'Interested' });
    expect(interested).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(interested);
    await waitFor(() => expect(interested).toHaveAttribute('aria-pressed', 'true'));
    const put = calls(mock, 'PUT', '/jobs/' + id + '/feedback')[0]!;
    expect(JSON.parse(String(put[1].body))).toEqual({ kind: 'INTERESTED' });
    fireEvent.click(interested);
    await waitFor(() => expect(calls(mock, 'DELETE', '/jobs/' + id + '/feedback')).toHaveLength(1));
    await waitFor(() => expect(interested).toHaveAttribute('aria-pressed', 'false'));
  });

  it('offers to hide the company while marking a job not interested', async () => {
    const mock = mountJobs();
    fireEvent.click(await screen.findByRole('button', { name: 'Not interested' }));
    const options = screen.getByRole('group', { name: 'Not interested options' });
    fireEvent.click(within(options).getByRole('button', { name: /Hide this company/ }));
    await waitFor(() => expect(calls(mock, 'PUT', '/feedback')).toHaveLength(1));
    const hide = calls(mock, 'POST', '/jobs/hidden-companies')[0]!;
    expect(JSON.parse(String(hide[1].body))).toEqual({ company: 'Fixture Co' });
    expect(JSON.parse(String(calls(mock, 'PUT', '/feedback')[0]![1].body))).toEqual({
      kind: 'NOT_INTERESTED',
    });
  });

  it('marks only the job when the company stays visible', async () => {
    const mock = mountJobs();
    fireEvent.click(await screen.findByRole('button', { name: 'Not interested' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide this job' }));
    await waitFor(() => expect(calls(mock, 'PUT', '/feedback')).toHaveLength(1));
    expect(calls(mock, 'POST', '/hidden-companies')).toHaveLength(0);
  });
});

describe('saved searches', () => {
  it('saves the current filters, lists them and re-runs one', async () => {
    let saved: unknown[] = [];
    const mock = stub((url, init) => {
      if (url.endsWith('/saved-searches') && init.method === 'POST') {
        const body = JSON.parse(String(init.body));
        saved = [
          {
            id,
            name: body.name,
            query: body.query,
            frequency: body.frequency,
            lastRunAt: null,
            lastNotifiedAt: null,
            createdAt: new Date().toISOString(),
          },
        ];
        return saved[0];
      }
      if (url.endsWith('/saved-searches')) return saved;
      if (url.endsWith('/job-sources')) return [];
      return { items: [listing], total: 1, page: 1, limit: 12 };
    });
    wrap(<JobsPage />);
    await screen.findByText('Test Engineer');
    fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
    fireEvent.change(screen.getByLabelText('Search jobs'), { target: { value: 'Rust' } });
    fireEvent.click(screen.getByLabelText('Remote only'));
    fireEvent.click(screen.getByText('Done'));
    await waitFor(() =>
      expect(mock.mock.calls.some(([u]) => u.includes('q=Rust') && u.includes('remoteOnly=true'))).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save this search' }));
    fireEvent.change(screen.getByLabelText('Search name'), { target: { value: 'Remote Rust' } });
    fireEvent.change(screen.getByLabelText('Email me'), { target: { value: 'DAILY' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create saved search' }));
    await waitFor(() => expect(calls(mock, 'POST', '/saved-searches')).toHaveLength(1));
    expect(JSON.parse(String(calls(mock, 'POST', '/saved-searches')[0]![1].body))).toEqual({
      name: 'Remote Rust',
      frequency: 'DAILY',
      query: expect.objectContaining({ q: 'Rust', remoteOnly: true }),
    });
    await screen.findByText('Remote Rust');
    // Clear the feed filters, then re-running restores the stored ones.
    fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
    fireEvent.click(screen.getByText('Reset all filters'));
    await waitFor(() => expect(screen.getByLabelText('Search jobs')).toHaveValue(''));
    const before = mock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Run Remote Rust' }));
    await waitFor(() =>
      expect(
        mock.mock.calls.slice(before).some(([u]) => u.includes('/jobs?') && u.includes('q=Rust')),
      ).toBe(true),
    );
    expect(screen.getByLabelText('Search jobs')).toHaveValue('Rust');
    expect(screen.getByLabelText('Remote only')).toBeChecked();
    fireEvent.change(screen.getByLabelText('Email frequency for Remote Rust'), {
      target: { value: 'WEEKLY' },
    });
    await waitFor(() => expect(calls(mock, 'PATCH', '/saved-searches/' + id)).toHaveLength(1));
    expect(JSON.parse(String(calls(mock, 'PATCH', '/saved-searches/')[0]![1].body))).toEqual({
      frequency: 'WEEKLY',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Remote Rust' }));
    await waitFor(() => expect(calls(mock, 'DELETE', '/saved-searches/' + id)).toHaveLength(1));
  });
});

describe('deadline badge', () => {
  const now = new Date(2026, 11, 21, 10);
  const at = (days: number) => new Date(2026, 11, 21 + days, 18).toISOString();
  it('describes the remaining time and marks estimates', () => {
    expect(deadlineLabel(at(5), 'SOURCE', now)?.text).toBe('Closes in 5 days');
    expect(deadlineLabel(at(1), 'SOURCE', now)?.text).toBe('Closes in 1 day');
    expect(deadlineLabel(at(0), 'SOURCE', now)?.text).toBe('Closes today');
    expect(deadlineLabel(at(5), 'PARSED', now)).toMatchObject({ text: 'Closes ~in 5 days', estimated: true });
    expect(deadlineLabel(at(0), 'PARSED', now)?.text).toBe('Closes ~today');
    expect(deadlineLabel(at(-1), 'SOURCE', now)?.text).toBe('Closed');
    expect(deadlineLabel(null, null, now)).toBeNull();
  });
  it('shows the estimate tooltip only for parsed dates', () => {
    const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
    render(<DeadlineBadge deadline={future} source="PARSED" />);
    expect(screen.getByTitle('Estimated from the job description')).toHaveTextContent(/^Closes ~/);
    cleanup();
    render(<DeadlineBadge deadline={future} source="SOURCE" />);
    expect(screen.getByText(/^Closes in/)).not.toHaveAttribute('title');
  });
});

describe('application board', () => {
  const row = (over: Record<string, unknown>) => ({
    id,
    userId: id,
    jobId: id,
    status: 'SAVED',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    appliedAt: null,
    confirmationCode: null,
    errorMessage: null,
    submissionMode: 'SEARCH_ONLY',
    engineMode: 'DETERMINISTIC_FALLBACK',
    coverLetter: null,
    tailoredSummary: null,
    screenshotUrl: null,
    awaitingApproval: false,
    job: { title: 'Developer', companyName: 'Fixture', applyUrl: 'https://example.org/job' },
    resume: null,
    answers: [],
    automationLogs: [],
    ...over,
  });
  const other = '650e8400-e29b-41d4-a716-446655440001';
  function mountBoard() {
    const items = [
      row({ nextFollowUpAt: new Date(Date.now() + 86_400_000).toISOString() }),
      row({ id: other, status: 'FAILED', job: { title: 'Broken Run', companyName: 'Acme', applyUrl: 'https://example.org/x' } }),
    ];
    const mock = stub((url, init) => {
      if (url.endsWith('/resumes')) return [];
      if (init.method === 'PATCH') return items[0];
      return { items, total: 2, counts: { SAVED: 1, FAILED: 1 } };
    });
    wrap(<ApplicationsPage />);
    return mock;
  }
  it('persists the view choice and groups statuses into columns', async () => {
    mountBoard();
    await screen.findByText('Developer');
    expect(screen.queryByRole('list', { name: 'Application board' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    expect(localStorage.getItem('jobpilot:applications:view')).toBe('board');
    const saved = await screen.findByRole('listitem', { name: 'Saved column' });
    expect(within(saved).getByText('Developer')).toBeInTheDocument();
    expect(within(saved).getByText(/Follow up:/)).toBeInTheDocument();
    const applied = screen.getByRole('listitem', { name: 'Applied column' });
    expect(within(applied).getByText('Broken Run')).toBeInTheDocument();
    expect(within(applied).getByText('Failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(localStorage.getItem('jobpilot:applications:view')).toBe('list');
  });

  it('moves a card with the accessible menu using the existing status endpoint', async () => {
    localStorage.setItem('jobpilot:applications:view', 'board');
    const mock = mountBoard();
    const saved = await screen.findByRole('listitem', { name: 'Saved column' });
    const trigger = within(saved).getByRole('button', { name: /Move to/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Move Developer to' });
    expect(within(menu).queryByRole('menuitem', { name: 'Saved' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Interview' }));
    await waitFor(() => expect(calls(mock, 'PATCH', '/applications/' + id + '/status')).toHaveLength(1));
    expect(JSON.parse(String(calls(mock, 'PATCH', '/status')[0]![1].body))).toEqual({
      status: 'INTERVIEW',
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes the menu with Escape', async () => {
    localStorage.setItem('jobpilot:applications:view', 'board');
    mountBoard();
    const saved = await screen.findByRole('listitem', { name: 'Saved column' });
    fireEvent.click(within(saved).getByRole('button', { name: /Move to/ }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('settings and onboarding', () => {
  it('toggles email preferences and unhides companies', async () => {
    let prefs = { digestEmail: true, followUpEmail: true };
    let hidden = [{ id, company: 'Acme', createdAt: new Date().toISOString() }];
    const mock = stub((url, init) => {
      if (url.endsWith('/notifications/preferences')) {
        if (init.method === 'PATCH') prefs = { ...prefs, ...JSON.parse(String(init.body)) };
        return prefs;
      }
      if (init.method === 'DELETE') hidden = [];
      return hidden;
    });
    wrap(<DiscoverySettings />);
    const digest = await screen.findByLabelText(/Job digest emails/);
    await waitFor(() => expect(digest).toBeChecked());
    fireEvent.click(digest);
    await waitFor(() => expect(digest).not.toBeChecked());
    expect(JSON.parse(String(calls(mock, 'PATCH', '/preferences')[0]![1].body))).toEqual({ digestEmail: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Unhide Acme' }));
    await screen.findByText(/No hidden companies/);
    expect(JSON.parse(String(calls(mock, 'DELETE', '/hidden-companies')[0]![1].body))).toEqual({ company: 'Acme' });
  });

  const steps = (done: boolean[]) => ({
    steps: ['profile', 'resume', 'preferences', 'firstMatch', 'savedSearch'].map((key, i) => ({ key, done: !!done[i] })),
    completed: done.filter(Boolean).length,
    total: 5,
  });
  it('shows progress with links, can be dismissed and stays hidden', async () => {
    stub(() => steps([true, true, false, false, false]));
    wrap(<OnboardingCard />);
    expect(await screen.findByText('2 of 5 steps done')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute('aria-valuenow', '2');
    expect(screen.getByRole('link', { name: 'Set job preferences' })).toHaveAttribute('href', '/preferences');
    expect(screen.queryByRole('link', { name: 'Upload a resume' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss getting started' }));
    expect(screen.queryByText('2 of 5 steps done')).toBeNull();
    cleanup();
    wrap(<OnboardingCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/steps done/)).toBeNull();
  });
  it('hides itself once every step is complete', async () => {
    const mock = stub(() => steps([true, true, true, true, true]));
    wrap(<OnboardingCard />);
    await waitFor(() => expect(mock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/steps done/)).toBeNull();
  });
});
