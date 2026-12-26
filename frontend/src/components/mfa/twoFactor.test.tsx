import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import AdminPage from '@/pages/AdminPage';
import { AdminMfaGate } from '@/routes/AppRouter';
// The admin gate loads the prompt lazily. Loading it now keeps the first load of that module, which
// is slow when the whole suite is running, out of the time a query waits for the prompt.
import './AdminMfaPrompt';
import TwoFactorCard from './TwoFactorCard';

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

function signInAdmin() {
  setSession({
    user: {
      id: '550e8400-e29b-41d4-a716-446655440099',
      fullName: 'Admin',
      email: 'admin@example.com',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: true,
    },
    accessToken: 'test-token',
  });
}
const ok = (data: unknown) => ({ status: 200, json: async () => ({ success: true, data }) });
const fail = (status: number, code: string, message: string) => ({
  status,
  json: async () => ({ success: false, error: { code, message } }),
});
const show = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

describe('Admin two-factor login', () => {
  it('walks through setup and shows the recovery codes once', async () => {
    signInAdmin();
    let enrolled = false;
    const codes = Array.from({ length: 10 }, (_, i) => `aaaa-bbbb-cc${i}c`);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/auth/mfa/status'))
          return ok({
            enrolled,
            required: false,
            verifiedForSession: enrolled,
            recoveryCodesLeft: enrolled ? 10 : 0,
          });
        if (url.endsWith('/auth/mfa/setup'))
          return ok({ secret: 'ABCDEFGHIJKLMNOP', otpauthUri: 'otpauth://totp/test' });
        if (url.endsWith('/auth/mfa/enable')) {
          if (JSON.parse(String(init?.body)).code !== '123456')
            return fail(400, 'INVALID_MFA_CODE', 'That code is wrong.');
          enrolled = true;
          return ok({ recoveryCodes: codes });
        }
        throw new Error('Unexpected ' + url);
      }),
    );
    show(<TwoFactorCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up two-factor login' }));
    expect(await screen.findByLabelText('Setup key')).toHaveTextContent('ABCDEFGHIJKLMNOP');
    expect(screen.getByRole('link', { name: /authenticator app/ })).toHaveAttribute(
      'href',
      'otpauth://totp/test',
    );
    const input = screen.getByLabelText('6-digit code from your authenticator app');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That code is wrong.');
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));

    expect(await screen.findByRole('list', { name: 'Recovery codes' })).toHaveTextContent(codes[0]!);
    expect(screen.getByRole('button', { name: 'Download .txt' })).toBeInTheDocument();
    expect(screen.queryByText('ABCDEFGHIJKLMNOP')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(await screen.findByText(/Recovery codes left: 10/)).toBeInTheDocument();
    expect(screen.queryByText(codes[0]!)).not.toBeInTheDocument();
  });

  it('asks for a code on the admin page, then sends the refused requests again', async () => {
    signInAdmin();
    let verified = false;
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        if (url.endsWith('/auth/mfa/verify')) {
          expect(JSON.parse(String(init?.body))).toEqual({ recoveryCode: 'aaaa-bbbb-cccc' });
          verified = true;
          return ok({ ok: true });
        }
        if (!verified)
          return fail(403, 'ADMIN_MFA_REQUIRED', 'Enter your authenticator code to continue.');
        if (url.endsWith('/admin/overview'))
          return ok({
            totalUsers: 4321,
            proUsers: 0,
            scaleUsers: 0,
            complimentaryUsers: 0,
            totalApplications: 0,
          });
        return ok({ total: 0, page: 1, limit: 20, items: [] });
      }),
    );
    show(
      <>
        <AdminMfaGate />
        <AdminPage />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Use a recovery code' }));
    fireEvent.change(screen.getByLabelText('Recovery code'), {
      target: { value: 'aaaa-bbbb-cccc' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText('4321')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Confirm it is you')).not.toBeInTheDocument());
    expect(calls.filter((url) => url.endsWith('/admin/overview'))).toHaveLength(2);
  });

  it('points an admin without two-factor login to Settings', async () => {
    signInAdmin();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => fail(403, 'ADMIN_MFA_SETUP_REQUIRED', 'Set up two-factor login.')),
    );
    show(
      <>
        <AdminMfaGate />
        <AdminPage />
      </>,
    );
    expect(await screen.findByRole('link', { name: 'Set it up in Settings' })).toHaveAttribute(
      'href',
      '/settings#two-factor-login',
    );
  });
});
