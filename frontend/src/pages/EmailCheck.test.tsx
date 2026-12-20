import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';

import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '@/routes/AppRouter';
import { AuthPage } from './AuthPage';
afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
});
it('routes pending users to their code and unlocks only after server confirmation', async () => {
  const user = {
    id: '550e8400-e29b-41d4-a716-446655440000',
    fullName: 'User',
    email: 'user@example.org',
    role: UserRole.USER,
    accountStatus: AccountStatus.ACTIVE,
    emailVerified: false,
  };
  localStorage.removeItem('verification-read:' + user.id);
  setSession({ user, accessToken: 'test' });
  let verified = false;
  let requests = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/resend-verification')) requests++;
      if (url.endsWith('/verify-code')) verified = JSON.parse(String(init.body)).code === '123456';
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: url.endsWith('/me')
            ? { ...user, emailVerified: verified }
            : url.endsWith('/verification')
              ? { available: requests > 0, retryAfter: requests ? 60 : 0 }
              : { ok: true },
        }),
      };
    }),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/profile']}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/profile" element={<p>Private profile</p>} />
          </Route>
          <Route path="/verify-email" element={<AuthPage mode="verify-email" />} />
          <Route path="/dashboard" element={<p>Verified workspace</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const input = await screen.findByLabelText('Verification code');
  expect(screen.queryByText('Private profile')).toBeNull();
  await screen.findByText(/No active code/);
  const resend = screen.getByRole('button', { name: 'Resend code' });
  expect(resend.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(requests).toBe(0);
  fireEvent.click(resend);
  await screen.findByText(/New code requested/);
  expect(requests).toBe(1);
  expect((resend as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /1 unread/ }));
  expect(screen.queryByRole('button', { name: /1 unread/ })).toBeNull();
  fireEvent.click(screen.getByText(/Verify your email to unlock/));
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: '123456' } });
  fireEvent.click(screen.getByText('Verify and continue'));
  expect(await screen.findByText('Verified workspace')).toBeTruthy();
});
