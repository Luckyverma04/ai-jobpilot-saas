import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import ApplicationsPage from './ApplicationsPage';
import AutomationPage from './AutomationPage';
import { MemoryRouter } from 'react-router-dom';
const id = '550e8400-e29b-41d4-a716-446655440000';

function mount(automation = false) {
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

  let row = {
    id,
    userId: id,
    jobId: id,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    appliedAt: null,
    confirmationCode: null,
    errorMessage: null,
    submissionMode: 'SEARCH_ONLY',
    engineMode: 'DETERMINISTIC_FALLBACK',
    coverLetter: 'Draft',
    tailoredSummary: 'SQL',
    screenshotUrl: null,
    awaitingApproval: false,
    job: { title: 'Developer', companyName: 'Fixture', applyUrl: 'https://example.org/job' },
    resume: null,
    answers: [],
    automationLogs: [],
  };
  let settings = {
    automationState: 'STOPPED',
    submissionMode: 'SEARCH_ONLY',
    dailyApplicationsUsed: 1,
    maxApplicationsPerDay: 10,
    total: 0,
    items: [],
  };
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    if (url.endsWith('automation-state')) settings = { ...settings, ...body };
    else if (init.method === 'PUT' || init.method === 'PATCH')
      row = {
        ...row,
        ...body,
        ...(body.status ? { appliedAt: new Date().toISOString() } : {}),
        updatedAt: new Date().toISOString(),
      };
    const data = url.endsWith('/resumes')
      ? []
      : url.includes('/automation/') || url.endsWith('automation-state')
        ? settings
        : url.includes('/applications?')
          ? { items: [row], total: 1, counts: { PENDING: 1 } }
          : row;
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{automation ? <AutomationPage /> : <ApplicationsPage />}</MemoryRouter>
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
it('updates the daily control center and mode', async () => {
  mount(true);
  await screen.findByText('1 / 10');
  fireEvent.click(screen.getByText('Active'));
  await screen.findByText('ACTIVE');
  fireEvent.change(screen.getByLabelText('Submission mode'), { target: { value: 'FILL_ONLY' } });
  await waitFor(() => expect(screen.getByLabelText('Submission mode')).toHaveValue('FILL_ONLY'));
});
it('saves the draft and tracks manual submission', async () => {
  const mock = mount();
  fireEvent.click(await screen.findByText('Developer'));
  fireEvent.change(await screen.findByLabelText('Cover letter'), {
    target: { value: 'Edited letter' },
  });
  fireEvent.click(screen.getByText('Save draft'));
  await waitFor(() =>
    expect(
      mock.mock.calls.some(
        ([, init]) => init.method === 'PUT' && String(init.body).includes('Edited letter'),
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(screen.getByLabelText('Update tracking status')).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Update tracking status'), {
    target: { value: 'SUBMITTED' },
  });
  await waitFor(() => expect(screen.getByLabelText('Cover letter')).toBeDisabled());
});

it('navigates modes without sending a PATCH and requires confirmation for live submissions', async () => {
  const mock = mount(true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  try {
    const radios = await screen.findAllByRole('radio');
    const selected = screen.getByRole('radio', { checked: true });
    fireEvent.keyDown(selected, { key: 'ArrowRight' });
    expect(radios[1]).toHaveFocus();
    fireEvent.keyDown(radios[1]!, { key: 'End' });
    expect(radios.at(-1)).toHaveFocus();
    fireEvent.click(radios.at(-1)!);
    fireEvent.change(screen.getByLabelText('Submission mode'), {
      target: { value: 'AUTO_SUBMIT' },
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(mock.mock.calls.filter(([, init]) => init.method === 'PATCH')).toHaveLength(0);
    expect(selected).toHaveAttribute('aria-checked', 'true');
  } finally {
    confirm.mockRestore();
  }
});
