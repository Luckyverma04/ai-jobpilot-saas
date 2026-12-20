import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { authorized } from '@/api/client';
import { ImportJobs } from './ImportJobs';
import AdminPage from './AdminPage';
import { Workflow } from '@/components/layout/Workflow';
vi.mock('@/api/client', () => ({ authorized: vi.fn(), useSession: () => ({ id: 'me' }) }));
const id = '550e8400-e29b-41d4-a716-446655440000';
const api = vi.mocked(authorized);
const mount = (element: React.ReactNode) =>
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {element}
      </QueryClientProvider>
    </MemoryRouter>,
  );
afterEach(() => {
  cleanup();
  api.mockReset();
});
it('imports the supplied JD and optionally matches it', async () => {
  let finish!: () => void;
  api.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ jobId: id, saved: true, matched: true, warning: null });
      }),
  );
  mount(<ImportJobs />);
  fireEvent.click(screen.getByRole('button', { name: 'Import a private job description' }));
  for (const [field, value] of Object.entries({
    'Job title': 'Engineer',
    Company: 'Example',
    'Public application URL': 'https://example.org/jobs',
    'Full job description': 'Skills: SQL',
  }))
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
  fireEvent.click(screen.getByLabelText('Calculate match now'));
  const submit = screen.getByText('Import job');
  fireEvent.click(submit);
  expect(await screen.findByText('Importing…')).toBeVisible();
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(api).toHaveBeenCalledTimes(1);
  finish();
  expect(await screen.findByText(/Private job imported/)).toBeVisible();
  expect(submit).toBeEnabled();
  expect(screen.queryByText('Importing…')).toBeNull();
  expect(api).toHaveBeenCalledWith(
    '/jobs/import',
    'POST',
    expect.objectContaining({ match: true, bookmark: true }),
  );
});
it('shows next incomplete step', async () => {
  api.mockResolvedValue({
    profile: true,
    resume: true,
    jobs: false,
    matched: false,
    draft: false,
    review: false,
  });
  mount(<Workflow id={id} />);
  expect((await screen.findByText(/Next · Import/)).closest('a')).toHaveAttribute('href', '/jobs');
});
it('sends access changes to the selected account only', async () => {
  api.mockImplementation(async (path) =>
    path.endsWith('overview')
      ? { totalUsers: 1, proUsers: 0, scaleUsers: 0, complimentaryUsers: 0, totalApplications: 0 }
      : {
          items: [
            {
              id,
              email: 'a@example.org',
              fullName: null,
              planCode: 'FREE',
              accountStatus: 'ACTIVE',
              dailyApplicationsUsed: 0,
              maxApplicationsPerDay: 10,
              aiCreditsRemaining: 25,
              applicationCount: 0,
              complimentary: false,
            },
          ],
          total: 1,
          page: 1,
          limit: 15,
        },
  );
  mount(<AdminPage />);
  fireEvent.click(await screen.findByText('Grant Free SCALE'));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/admin/users/' + id + '/access', 'PATCH', {
      planCode: 'SCALE',
    }),
  );
});
