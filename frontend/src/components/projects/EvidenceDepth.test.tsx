import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { InterviewProjectGuideDto } from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { EvidenceReports, GuideEvidence, PrivateAccess } from './EvidenceDepth';
vi.mock('@/api/client', () => ({ authorized: vi.fn() }));
const api = vi.mocked(authorized);
function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  api.mockReset();
});
it('selects an owned repository on a guide', async () => {
  const id = '11111111-1111-4111-8111-111111111111',
    now = new Date().toISOString();
  api
    .mockResolvedValueOnce({
      limit: 3,
      repositories: [
        {
          id,
          owner: 'demo',
          name: 'shop',
          displayName: 'demo/shop',
          url: 'https://github.com/demo/shop',
          defaultBranch: 'main',
          commitSha: 'a'.repeat(40),
          status: 'READY',
          fileCount: 1,
          skippedCount: 0,
          bytesStored: 40,
          hasAiSummary: false,
          analyzedAt: now,
          createdAt: now,
        },
      ],
    })
    .mockResolvedValueOnce({ projectRepositoryId: id });
  mount(
    <GuideEvidence
      guide={
        {
          id: 'guide',
          technicalStack: ['Express'],
          projectTitle: 'Shop',
          isManual: false,
        } as InterviewProjectGuideDto
      }
    />,
  );
  await screen.findByRole('option', { name: 'demo/shop' });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: id } });
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/interview/projects/guide/repository', 'PATCH', {
      projectRepositoryId: id,
    }),
  );
  expect(screen.getByText('From your resume')).toBeVisible();
});
it('separates cited evidence from missing claims and suggestions', async () => {
  const proof = {
    name: 'shop',
    owner: 'demo',
    commitSha: 'a'.repeat(40),
    repositoryId: 'repo',
    evidence: { path: 'app.js', startLine: 3, endLine: 3, snippet: 'redis' },
  };
  api.mockResolvedValueOnce({
    repositories: 1,
    items: [
      { skill: 'redis', proofs: [proof], claims: ['Profile skills'], status: 'SUPPORTED' },
      { skill: 'docker', claims: ['CV'], proofs: [], status: 'UNSUPPORTED_CLAIM' },
      { skill: 'jwt', claims: [], proofs: [proof], status: 'UNCLAIMED_STRENGTH' },
    ],
  });
  mount(<EvidenceReports />);
  fireEvent.click(screen.getByText('Resume vs code'));
  expect(await screen.findByText('Not found in connected repositories')).toBeVisible();
  expect(screen.getByText('Supported')).toBeVisible();
  expect(screen.getByText(/confirm your own contribution/)).toBeVisible();
  expect(screen.getAllByText('app.js:3')).toHaveLength(2);
});
it('opens knowledge gaps on demand and labels the project suggestion', async () => {
  api.mockResolvedValueOnce({
    jobs: 2,
    gaps: [{ skill: 'docker', count: 2, actions: ['Read logs'], suggestion: 'Build a container' }],
    strengths: [],
  });
  mount(<EvidenceReports />);
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Knowledge gaps'));
  expect(await screen.findByText('Read logs')).toBeVisible();
  expect(screen.getByText(/Suggestion/)).toBeVisible();
});
it('shows the installation and authorization steps only for a configured app', () => {
  mount(
    <PrivateAccess
      github={{
        connected: false,
        needsReauth: false,
        installUrl: 'https://github.com/apps/demo/installations/new',
      }}
    />,
  );
  expect(screen.getByRole('link', { name: 'Install or manage GitHub App' })).toHaveAttribute(
    'href',
    'https://github.com/apps/demo/installations/new',
  );
  expect(screen.getByRole('button', { name: 'Connect private repositories' })).toBeEnabled();
  expect(api).not.toHaveBeenCalled();
});
it('hides private access without configuration', () => {
  mount(<PrivateAccess github={undefined} />);
  expect(screen.queryByText('Connect private repositories')).toBeNull();
  expect(api).not.toHaveBeenCalled();
});
