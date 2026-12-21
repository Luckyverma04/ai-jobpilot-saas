import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import {
  apiFetch,
  logout,
  logoutUnconfirmed,
  queryClient,
  setSession,
  authorized,
} from '@/api/client';
import { ProfilePage } from './ProfilePage';
import { AuthPage } from './AuthPage';
const user = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  fullName: 'Test User',
  email: 'test@example.org',
  role: UserRole.USER,
  accountStatus: AccountStatus.ACTIVE,
  emailVerified: false,
};
const session = { user, accessToken: 'test-session' };
const profile = {
  profile: {
    fullName: user.fullName,
    email: user.email,
    preferredCountries: [],
    preferredJobTitles: [],
  },
  skills: [],
  experience: [],
  education: [],
};
function response(data: unknown, status = 200) {
  return { status, json: async () => ({ success: true, data }) };
}
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});
it('saves basic information without inventing preferences and validates salary', async () => {
  setSession(session);
  const fetchMock = vi.fn().mockResolvedValue(response(profile));
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={queryClient}>
      <ProfilePage />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText('Full name'), { target: { value: 'Changed' } });
  fireEvent.click(screen.getAllByText('Save changes')[0]!);
  await screen.findByText('Saved');
  const put = fetchMock.mock.calls.find((call) => call[1].method === 'PUT');
  expect(JSON.parse(put?.[1].body)).toMatchObject({ fullName: 'Changed', yearsOfExperience: null });
  fireEvent.change(screen.getByLabelText('Minimum salary'), { target: { value: '200' } });
  fireEvent.change(screen.getByLabelText('Maximum salary'), { target: { value: '100' } });
  fireEvent.click(screen.getAllByText('Save changes')[1]!);
  await screen.findByText(/Maximum salary must/);
  fireEvent.click(screen.getByText('+ Add education'));
  fireEvent.change(screen.getByLabelText('Institution'), { target: { value: 'School' } });
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2020-01-01' } });
  fireEvent.click(screen.getByLabelText('Currently here'));
  fireEvent.click(screen.getByText('Save entry'));
  await screen.findByText('Entry saved');
});
it('submits login through validated form', async () => {
  const mock = vi.fn().mockResolvedValue(response(session));
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthPage mode="login" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: user.email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password' } });
  fireEvent.click(screen.getByText('Sign in'));
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(1));
});
it('refreshes once for simultaneous 401 responses', async () => {
  setSession(session);
  const mock = vi
    .fn()
    .mockResolvedValueOnce(response({}, 401))
    .mockResolvedValueOnce(response({}, 401))
    .mockResolvedValueOnce(response({ ...session, accessToken: 'new' }))
    .mockResolvedValue(response(profile));
  vi.stubGlobal('fetch', mock);
  await Promise.all([authorized('/profile'), authorized('/profile')]);
  expect(mock.mock.calls.filter((c) => c[0].endsWith('/auth/refresh'))).toHaveLength(1);
});

it('keeps the current account after a transient refresh failure', async () => {
  setSession(session);
  const mock = vi
    .fn()
    .mockResolvedValueOnce(response({}, 401))
    .mockResolvedValueOnce(response({}, 503))
    .mockResolvedValueOnce(response({}, 401))
    .mockResolvedValueOnce(response({ ...session, accessToken: 'renewed' }))
    .mockResolvedValueOnce(response(profile));
  vi.stubGlobal('fetch', mock);
  await expect(authorized('/profile')).rejects.toMatchObject({ status: 503 });
  expect(await authorized('/profile')).toEqual(profile);
});

it('clears local private data on offline logout until explicit login', async () => {
  setSession(session);
  queryClient.setQueryData(['private'], 42);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  await logout();
  expect(queryClient.getQueryData(['private'])).toBeUndefined();
  expect(logoutUnconfirmed()).toBe(true);
  await expect(authorized('/profile')).rejects.toThrow();
  setSession(session);
  expect(logoutUnconfirmed()).toBe(false);
});
it('aborts stalled session requests without replaying them', async () => {
  vi.useFakeTimers();
  try {
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(Error('aborted'))),
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    const check = expect(
      apiFetch('/auth/refresh', () => true, { method: 'POST' }),
    ).rejects.toMatchObject({ status: 408, code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(15001);
    await check;
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
