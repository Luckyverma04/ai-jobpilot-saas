import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from './DashboardPage';

describe('DashboardPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [200, 'degraded', 'unconfigured'],
    [503, 'down', 'down'],
  ] as const)('renders live API and database health states from backend response %i', async (status, overall, database) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: status === 200,
      status,
      json: async () => ({
        success: true,
        data: {
          status: overall,
          service: 'AI JobPilot API',
          version: '0.1.0',
          environment: 'development',
          uptimeSeconds: 12,
          timestamp: new Date().toISOString(),
          checks: {
            api: { status: 'up', message: 'Express API server is responding' },
            database: {
              status: database,
              message: 'DATABASE_URL is not set yet.',
            },
          },
        },
        meta: { timestamp: new Date().toISOString() },
      }),
    });

    vi.stubGlobal('fetch', fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByText('AI JobPilot Dashboard')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Express API Server')).toBeInTheDocument();
      expect(screen.getAllByText(database.toUpperCase())).toHaveLength(status === 503 ? 2 : 1);
    });
  });
});
