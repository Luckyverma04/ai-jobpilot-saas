import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, afterEach, expect, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { PreferencesPage } from './PreferencesPage';

const id = '550e8400-e29b-41d4-a716-446655440000';
const initial = {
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
function mount(withResume = false) {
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
  const resumes = withResume
    ? [
        {
          id,
          title: 'My CV',
          targetRole: null,
          isDefault: false,
          activeVersionId: null,
          activeVersion: null,
          versionCount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]
    : [];
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const data = url.endsWith('/resumes')
      ? resumes
      : { ...initial, ...JSON.parse(String(init.body ?? '{}')) };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  // These tests cover the automation controls, so the server flag is on here.
  queryClient.setQueryData(['interview', 'features'], { autoApplyEnabled: true });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PreferencesPage />
      </MemoryRouter>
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
it('shows empty resumes, validates salary and saves search criteria', async () => {
  const mock = mount();
  await screen.findByText('Upload a resume');
  expect(screen.getByLabelText('Default resume')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Minimum salary'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('Maximum salary'), { target: { value: '50' } });
  fireEvent.click(screen.getByText('Save preferences'));
  await screen.findByText('Maximum salary must be at least the minimum');
  expect(mock.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false);
  fireEvent.change(screen.getByLabelText(/Maximum salary/), { target: { value: '150' } });
  fireEvent.change(screen.getByLabelText('Job titles'), {
    target: { value: ' Engineer, Designer ' },
  });
  fireEvent.click(screen.getByLabelText('Freelance'));
  fireEvent.change(screen.getByLabelText('Minimum match score'), { target: { value: '85' } });
  fireEvent.click(screen.getByText('Save preferences'));
  await screen.findByText('Preferences saved');
  const put = mock.mock.calls.find(([, init]) => init.method === 'PUT');
  expect(JSON.parse(String(put?.[1].body))).toEqual({
    salaryMin: 100,
    salaryMax: 150,
    jobTitles: ['Engineer', 'Designer'],
    employmentTypes: ['FREELANCE'],
    minMatchScore: 85,
  });
});
it('saves a selected resume and discards unsaved changes', async () => {
  const mock = mount(true);
  await screen.findByText('My CV');
  fireEvent.change(screen.getByLabelText('Default resume'), { target: { value: id } });
  fireEvent.click(screen.getByText('Save preferences'));
  await screen.findByText('Preferences saved');
  expect(
    JSON.parse(String(mock.mock.calls.find(([, init]) => init.method === 'PUT')?.[1].body))
      .defaultResumeId,
  ).toBe(id);
  fireEvent.change(screen.getByLabelText('Default resume'), { target: { value: '' } });
  fireEvent.click(screen.getByText('Save preferences'));
  await screen.findByText('Preferences saved');
  const second = mock.mock.calls.filter(([, init]) => init.method === 'PUT')[1];
  expect(JSON.parse(String(second?.[1].body))).toEqual({ defaultResumeId: null });
  fireEvent.change(screen.getByLabelText('Daily application cap'), { target: { value: '3' } });
  fireEvent.click(screen.getByText('Discard'));
  expect(screen.getByLabelText('Daily application cap')).toHaveValue(10);
});
it('patches only automation controls without starting a browser run', async () => {
  const mock = mount();
  fireEvent.click(await screen.findByText('Active'));
  fireEvent.change(screen.getByLabelText('Submission mode'), { target: { value: 'FILL_ONLY' } });
  fireEvent.click(screen.getByText('Save preferences'));
  await waitFor(() => expect(screen.getByText('Preferences saved')).toBeVisible());
  const patch = mock.mock.calls.find(([, init]) => init.method === 'PATCH');
  expect(patch?.[0]).toMatch(/job-preferences\/automation-state$/);
  expect(JSON.parse(String(patch?.[1].body))).toEqual({
    submissionMode: 'FILL_ONLY',
    automationState: 'ACTIVE',
  });
  expect(screen.getByText(/browser runs you start in Applications/)).toBeVisible();
  expect(mock.mock.calls.some(([url]) => String(url).endsWith('/automate'))).toBe(false);
});
it('retains edits on failed saves and accepts a retry', async () => {
  const mock = mount();
  await screen.findByText('Upload a resume');
  fireEvent.change(screen.getByLabelText('Locations'), { target: { value: 'Pune' } });
  mock.mockRejectedValueOnce(new Error('Connection lost'));
  fireEvent.click(screen.getByText('Save preferences'));
  await screen.findByText('Connection lost');
  expect(screen.getByLabelText('Locations')).toHaveValue('Pune');
  fireEvent.click(screen.getByText('Save preferences'));
  await screen.findByText('Preferences saved');
  expect(screen.getByLabelText('Locations')).toHaveValue('Pune');
});
