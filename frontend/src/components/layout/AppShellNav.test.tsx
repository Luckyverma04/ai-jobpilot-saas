import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { AppShell } from './AppShell';

afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('groups Interview pages by section in the sidebar, mobile drawer and breadcrumb', () => {
  setSession({
    accessToken: 'fixture',
    user: {
      id: '550e8400-e29b-41d4-a716-446655440000',
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ status: 200, json: async () => ({ success: true, data: {} }) })),
  );
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/interview/mock']}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <AppShell>
            <p>Mock page</p>
          </AppShell>
        </QueryClientProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
  const sections = (area: HTMLElement) => {
    for (const name of ['Prepare', 'Practice', 'Progress'])
      expect(within(area).getByRole('group', { name })).toBeInTheDocument();
    expect(
      within(within(area).getByRole('group', { name: 'Practice' })).getByRole('link', {
        name: 'Mock Interview',
      }),
    ).toHaveAttribute('href', '/interview/mock');
  };

  fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
  sections(screen.getByRole('navigation', { name: 'Main navigation' }));
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
    'Interview / Practice / Mock Interview',
  );
  expect(screen.queryByText('Admin')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  sections(screen.getByRole('dialog', { name: 'Mobile navigation' }));
});

it('names a flag-disabled page in the breadcrumb', () => {
  setSession({
    accessToken: 'fixture',
    user: {
      id: '550e8400-e29b-41d4-a716-446655440000',
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ status: 200, json: async () => ({ success: true, data: {} }) })),
  );
  // Coding is off until the features answer says otherwise.
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/interview/coding']}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <AppShell>
            <p>Coding page</p>
          </AppShell>
        </QueryClientProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
    'Interview / Practice / Coding',
  );
});
