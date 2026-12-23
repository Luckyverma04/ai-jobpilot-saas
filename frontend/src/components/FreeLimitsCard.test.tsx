import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FreeLimitsCard } from './FreeLimitsCard';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import * as client from '@/api/client';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderCard() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <FreeLimitsCard />
    </QueryClientProvider>,
  );
}

describe('FreeLimitsCard', () => {
  it('renders numeric text values, status labels, and "not tracked yet" state', async () => {
    vi.spyOn(client, 'useSession').mockReturnValue({
      id: '00000000-0000-4000-8000-000000000001',
      email: 'admin@example.org',
      fullName: 'Admin',
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: true,
    });

    vi.spyOn(client, 'authorized').mockResolvedValue({
      checkedAt: '2026-12-23T15:00:00.000Z',
      meters: [
        {
          key: 'email',
          name: 'Emails today',
          unit: 'emails',
          used: 240,
          limit: 300,
          percent: 80,
          status: 'warning',
        },
        {
          key: 'ai_gemini',
          name: 'AI: Google Gemini',
          unit: 'requests',
          used: 20,
          limit: 20,
          percent: 100,
          status: 'full',
        },
        {
          key: 'job_adzuna_in',
          name: 'Job API: Adzuna India',
          unit: 'requests',
          used: 1,
          limit: 2,
          percent: 50,
          status: 'ok',
        },
        {
          key: 'db_storage',
          name: 'Database storage',
          unit: 'MB',
          used: null,
          limit: null,
          percent: null,
          status: 'unknown',
        },
        {
          key: 'ai_groq',
          name: 'AI: Groq',
          unit: 'requests',
          used: 0,
          limit: null,
          percent: null,
          status: 'disabled',
        },
      ],
    });

    renderCard();

    expect(await screen.findByText('240 / 300 emails (80%)')).toBeInTheDocument();
    expect(screen.getByText('Free limits')).toBeInTheDocument();
    expect(screen.getByText('warning')).toBeInTheDocument();
    expect(screen.getByText('20 / 20 requests (100%)')).toBeInTheDocument();
    expect(screen.getByText('full')).toBeInTheDocument();
    expect(screen.getByText('1 / 2 requests (50%)')).toBeInTheDocument();
    expect(screen.getByText('ok')).toBeInTheDocument();
    expect(screen.getAllByText('not tracked yet').length).toBeGreaterThanOrEqual(1);
    const emails = screen.getByRole('progressbar', { name: 'Emails today' });
    expect(emails).toHaveAttribute('aria-valuenow', '80');
    expect(emails).toHaveAttribute('aria-valuetext', '240 of 300 emails (80%)');
    const unknown = screen.getByRole('progressbar', { name: 'Database storage' });
    expect(unknown).not.toHaveAttribute('aria-valuenow');
    expect(unknown).toHaveAttribute('aria-valuetext', 'not tracked yet');
    const off = screen.getByRole('progressbar', { name: 'AI: Groq' });
    expect(off).not.toHaveAttribute('aria-valuenow');
    expect(off).toHaveAttribute('aria-valuetext', 'turned off');
    expect(screen.getByText('disabled')).toBeInTheDocument();
  });

  it('shows an accessible error state when free-limits fails to load', async () => {
    vi.spyOn(client, 'useSession').mockReturnValue({
      id: '00000000-0000-4000-8000-000000000001',
      email: 'admin@example.org',
      fullName: 'Admin',
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: true,
    });
    vi.spyOn(client, 'authorized').mockRejectedValue(new Error('503 unavailable'));

    renderCard();

    expect(await screen.findByText('Could not load free-limit meters right now.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load free-limit meters');
  });
});
