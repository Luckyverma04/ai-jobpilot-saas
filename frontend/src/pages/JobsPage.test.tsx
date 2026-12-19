import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { JobsPage } from './JobsPage';
const id = '550e8400-e29b-41d4-a716-446655440000';
const source = {
  id,
  name: 'Board fixture',
  type: 'GREENHOUSE',
  baseUrl: 'https://boards-api.greenhouse.io/v1/boards/test/jobs?content=true',
  healthStatus: 'HEALTHY',
  isActive: true,
  lastSyncedAt: new Date().toISOString(),
  lastError: null,
  activeJobCount: 1,
};
const listing = {
  id,
  externalId: '1',
  title: 'Test Engineer',
  companyName: 'Fixture',
  companySlug: 'fixture',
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
function mount(empty = false, isAdmin = true) {
  setSession({
    user: {
      id,
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin,
    },
    accessToken: 'test',
  });
  let saved = false;
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    let data: unknown;
    if (url.endsWith('/sync'))
      data = {
        sourceId: id,
        fetchedCount: 3,
        createdCount: 1,
        updatedCount: 2,
        deduplicatedCount: 0,
        expiredCount: 1,
        durationMs: 12,
        errors: [],
      };
    else if (url.endsWith('/job-sources')) data = empty ? [] : [source];
    else if (url.endsWith('/save')) {
      saved = init.method === 'POST';
      data = { isSaved: saved };
    } else if (url.endsWith(id)) data = listing;
    else
      data = {
        items: empty ? [] : [{ ...listing, isSaved: saved }],
        total: empty ? 0 : 1,
        page: 1,
        limit: 12,
      };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <JobsPage />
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
it('guides users from an empty catalog and validates board identifiers', async () => {
  mount(true);
  await screen.findByText('No boards synced yet');
  fireEvent.click(screen.getByText('Manage sources'));
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Fixture' } });
  fireEvent.change(screen.getByLabelText('Board token'), {
    target: { value: 'https://localhost' },
  });
  fireEvent.click(screen.getByText('Add source'));
  expect(screen.getByRole('alert')).toHaveTextContent('identifier');
});
it('filters and bookmarks a public listing with a safe direct link', async () => {
  const mock = mount();
  await screen.findByText('Test Engineer');
  expect(screen.getByText('Direct apply').closest('a')).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
  fireEvent.change(screen.getByLabelText('Search jobs'), { target: { value: 'Engineer' } });
  fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Pune' } });
  fireEvent.click(screen.getByLabelText('Remote only'));
  fireEvent.click(screen.getByLabelText('Match my preferences'));
  await waitFor(() =>
    expect(
      mock.mock.calls.some(([url]) =>
        url.includes('q=Engineer&location=Pune&remoteOnly=true&useMyPreferences=true'),
      ),
    ).toBe(true),
  );
  fireEvent.click(screen.getByText('Done'));
  fireEvent.click(await screen.findByText('Save'));
  await screen.findByText('Saved');
  fireEvent.click(screen.getByText('Saved'));
  await screen.findByText('Save');
  expect(
    mock.mock.calls.some(([url, init]) => url.endsWith('/save') && init.method === 'DELETE'),
  ).toBe(true);
});
it('keeps shared controls out of regular accounts', async () => {
  mount(false, false);
  fireEvent.click(screen.getByText('Sources & health'));
  await screen.findByText('HEALTHY');
  expect(screen.queryByText('Sync now')).toBeNull();
  expect(screen.queryByText('Add source')).toBeNull();
});
it('shows source health and sync counts', async () => {
  mount();
  fireEvent.click(screen.getByText('Sources & health'));
  await screen.findByText('HEALTHY');
  fireEvent.click(screen.getByText('Sync now'));
  await screen.findByText(/3 fetched · 1 created · 2 updated/);
});
