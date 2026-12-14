import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { MatchesPage } from './MatchesPage';
import { MemoryRouter } from 'react-router-dom';
const id = '550e8400-e29b-41d4-a716-446655440000';
const listing = {
  id,
  externalId: '1',
  title: 'Test Engineer',
  companyName: 'Fixture',
  companySlug: 'fixture',
  companyWebsite: null,
  location: 'Remote',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  employmentType: null,
  experienceLevel: null,
  description: 'Test description',
  skills: [],
  requirements: [],
  postedAt: null,
  jobUrl: 'https://example.org/role',
  applyUrl: 'https://example.org/role/apply',
  sourcePlatform: 'GREENHOUSE',
  atsIdentifier: 'test',
  isExpired: false,
  isSaved: false,
};
function mount() {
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

  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const mock = vi.fn(async (url: string) => {
    let data: unknown;
    if (url.endsWith('/summary'))
      data = {
        totalMatched: 0,
        strongMatchCount: 0,
        goodMatchCount: 0,
        averageScore: 0,
        lastComputedAt: null,
        preferredMinimum: 65,
        availableJobs: 1,
        hasCandidateEvidence: true,
        aiEnabled: false,
        creditsRemaining: 25,
      };
    else if (url.endsWith('/resumes')) data = [];
    else if (url.endsWith('/score')) {
      await pending;
      data = {
        computed: 1,
        evaluated: 1,
        aboveMinimum: 1,
        reused: 0,
        creditsUsed: 0,
        aiEvaluated: 0,
        guidance: null,
      };
    } else
      data = {
        page: 1,
        limit: 12,
        total: 1,
        minScore: 65,
        items: [
          {
            id,
            userId: id,
            jobId: id,
            score: 75,
            skillMatchPct: 50,
            matchedSkills: ['SQL'],
            missingSkills: ['Java'],
            locationMatch: true,
            salaryMatch: false,
            experienceMatch: false,
            explanation: 'Salary: unknown.',
            recommendation: 'GOOD_MATCH',
            engineMode: 'DETERMINISTIC_FALLBACK',
            computedAt: new Date().toISOString(),
            isSaved: false,
            job: listing,
          },
        ],
      };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <MatchesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { mock, finish };
}
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('shows skill gaps and passes selected filters', async () => {
  const { mock } = mount();
  await screen.findByText('Test Engineer');
  expect(screen.getByText('75%')).toBeInTheDocument();
  expect(screen.getByText('Java')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Saved only'));
  fireEvent.change(screen.getByRole('slider'), { target: { value: '40' } });
  await waitFor(() =>
    expect(
      mock.mock.calls.some(
        ([url]) => url.includes('minScore=40') && url.includes('savedOnly=true'),
      ),
    ).toBe(true),
  );
});
it('disables repeated scoring while running', async () => {
  const { finish } = mount();
  await waitFor(() => expect(screen.getByText('Run matches')).toBeEnabled());
  fireEvent.click(screen.getByText('Run matches'));
  expect(await screen.findByText('Scoring jobs…')).toBeDisabled();
  finish();
  await screen.findByText(/1 calculated/);
});
it('keeps matching enabled at 0 jobs and pre-fills target role from resume title', async () => {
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
  const now = new Date().toISOString();
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    let data: unknown;
    if (url.endsWith('/summary'))
      data = {
        totalMatched: 0,
        strongMatchCount: 0,
        goodMatchCount: 0,
        averageScore: 0,
        lastComputedAt: null,
        preferredMinimum: 65,
        availableJobs: 0,
        hasCandidateEvidence: true,
        aiEnabled: false,
        creditsRemaining: 25,
      };
    else if (url.endsWith('/resumes'))
      data = [
        {
          id,
          title: 'Full Stack developer',
          targetRole: null,
          isDefault: true,
          activeVersionId: null,
          createdAt: now,
          updatedAt: now,
          versionCount: 1,
          activeVersion: null,
        },
      ];
    else if (url.endsWith('/quick-search')) {
      expect(JSON.parse(String(init?.body))).toMatchObject({
        role: 'Full Stack developer',
        autoMatch: true,
      });
      data = {
        syncedSources: 1,
        discoveredCount: 2,
        matchedJobsCount: 2,
        topJobs: [listing],
        matchedIds: [id],
        syncWarnings: [],
      };
    } else
      data = { page: 1, limit: 12, total: 0, minScore: 65, items: [] };
    return { status: 200, json: async () => ({ success: true, data }) };
  });
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <MatchesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const roleInput = await screen.findByLabelText('Target role or keyword');
  await waitFor(() => expect(roleInput).toHaveValue('Full Stack developer'));
  await waitFor(() => expect(screen.getByText('Run matches')).toBeEnabled());
  const quickBtn = screen.getByRole('button', { name: 'Find & Match Jobs' });
  expect(quickBtn).toBeEnabled();
  fireEvent.click(quickBtn);
  expect(await screen.findByText(/2 matching jobs found · 2 matched/)).toBeInTheDocument();
});
