import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AccountStatus,
  defaultIngestionSettings,
  UserRole,
  type IngestionOverviewDto,
} from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import IngestionPage from './IngestionPage';

const id = '550e8400-e29b-41d4-a716-446655440000';
const overview: IngestionOverviewDto = {
  databaseReady: true,
  encryptionReady: true,
  gmail: { status: 'NOT_CONNECTED', emailAddress: null, connectedAt: null },
  settings: defaultIngestionSettings,
  accountEmail: 'admin@example.org',
  nextSyncAt: null,
  nextDigestAt: null,
  lastSyncAt: null,
  totals: {
    jobs: 0,
    jobsThisWeek: 0,
    alertCompanies: 0,
    emailsProcessed: 0,
    emailsFailed: 0,
    duplicatesPrevented: 0,
  },
  sources: [],
};
const withData: IngestionOverviewDto = {
  ...overview,
  totals: { ...overview.totals, jobs: 1, alertCompanies: 1 },
  sources: [
    {
      id,
      companyName: 'Acme',
      senderEmail: 'careers@acme.example',
      senderDomain: 'acme.example',
      category: 'CONFIRMED_ALERTS',
      reviewed: false,
      enabled: true,
      alertEmails: 12,
      jobs: 40,
      directLinks: true,
      averageGapDays: 7,
      lastEmailAt: '2026-12-21T20:00:00.000Z',
      lastSyncedAt: null,
    },
  ],
};
const job = {
  id,
  title: 'Backend Engineer',
  companyName: 'Acme',
  location: null,
  applyUrl: 'https://careers.acme.example/job/1',
  externalJobId: 'R-1',
  confidence: 95,
  loginRequired: true,
  matchScore: null,
  closed: false,
  foundAt: '2026-12-21T20:00:00.000Z',
};
const requests: { url: string; method: string; body: unknown }[] = [];
function open(tab: string, data = overview, jobs = [job]) {
  requests.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      requests.push({ url, method, body: init.body && JSON.parse(String(init.body)) });
      const body = url.includes('/ingestion/jobs')
        ? { items: jobs, total: jobs.length, page: 1, pageSize: 25 }
        : url.includes('/activity')
          ? { items: [] }
          : data;
      return new Response(JSON.stringify({ success: true, data: body }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/admin/ingestion?tab=' + tab]}>
        <IngestionPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const sent = () => requests.filter((request) => request.method === 'PATCH');

beforeEach(() =>
  setSession({
    user: {
      id,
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

it('shows every section and never invents companies or jobs', async () => {
  open('overview');
  expect(await screen.findAllByText('After Gmail is connected')).toHaveLength(2);
  expect(screen.getAllByRole('tab')).toHaveLength(8);
  fireEvent.click(screen.getByRole('tab', { name: 'Discovered Companies' }));
  expect(screen.getByText('No companies discovered yet')).toBeTruthy();
  expect(screen.queryByText(/Wipro|Infosys/)).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Extracted Jobs' }));
  expect(screen.getByText('No jobs extracted yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Activity Logs' }));
  expect(await screen.findByText('No activity yet')).toBeTruthy();
});

it('keeps connecting and syncing unavailable in this phase', async () => {
  open('gmail', { ...overview, encryptionReady: false });
  expect(await screen.findByRole('button', { name: 'Connect Gmail' })).toHaveProperty(
    'disabled',
    true,
  );
  expect(screen.getByText('AI_CONFIG_ENCRYPTION_KEY')).toBeTruthy();
  cleanup();
  queryClient.clear();
  open('companies', withData);
  expect(await screen.findByRole('button', { name: 'Sync Acme' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Sync all enabled' })).toHaveProperty('disabled', true);
});

it('lists companies in IST and turns them off', async () => {
  open('companies', withData);
  const row = within((await screen.findByText('careers@acme.example')).closest('tr')!);
  expect(row.getByText('Weekly')).toBeTruthy();
  // 20:00 UTC on the 21st is already the 22nd in India.
  expect(row.getByText(/22 Dec/)).toBeTruthy();
  fireEvent.click(row.getByRole('button', { name: 'Disable Acme' }));
  await waitFor(() =>
    expect(sent()).toMatchObject([
      { url: expect.stringContaining('/sources/' + id), body: { enabled: false } },
    ]),
  );
});

it('moves a sender between subscription groups', async () => {
  open('subscriptions', withData);
  fireEvent.change(await screen.findByLabelText('Group for Acme'), {
    target: { value: 'REGISTRATION' },
  });
  await waitFor(() => expect(sent()[0]?.body).toEqual({ category: 'REGISTRATION' }));
});

it('shows unknown details honestly and refuses unsafe links', async () => {
  open('jobs', withData, [
    job,
    { ...job, id: id.replace('550', '551'), title: 'Bad link', applyUrl: 'javascript:alert(1)' },
  ]);
  expect(await screen.findByText('Backend Engineer')).toBeTruthy();
  expect(screen.getAllByText(/Location unknown/)).toHaveLength(2);
  expect(screen.getAllByText('Login required')).toHaveLength(2);
  const links = screen.getAllByRole('link', { name: /Open job/ });
  expect(links).toHaveLength(1);
  expect(links[0]!.getAttribute('href')).toBe(job.applyUrl);
});

it('saves the schedule and refuses one without days', async () => {
  open('schedule');
  const monday = await screen.findByRole('button', { name: 'Monday' });
  expect(monday.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(monday);
  fireEvent.click(screen.getByRole('button', { name: 'Thursday' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Choose at least one day');
  expect(sent()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Friday' }));
  fireEvent.change(screen.getByLabelText('Time (IST)'), { target: { value: '18:30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Saved');
  expect(sent()[0]?.body).toEqual({
    syncDays: [5],
    syncTime: '18:30',
    syncPaused: false,
    historyDays: 90,
    retentionDays: 90,
  });
});

it('saves digest settings with an empty recipient as the account email', async () => {
  open('notifications');
  fireEvent.change(await screen.findByLabelText('Preferred roles'), {
    target: { value: 'Backend Developer\n\n  AI Engineer ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Saved');
  expect(sent()[0]?.body).toMatchObject({
    digestDay: 1,
    digestRecipient: null,
    digestRoles: ['Backend Developer', 'AI Engineer'],
  });
});

it('explains a missing database update and blocks saving', async () => {
  open('schedule', { ...overview, databaseReady: false });
  expect((await screen.findByRole('alert')).textContent).toMatch(/database update/);
  expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', true);
});
