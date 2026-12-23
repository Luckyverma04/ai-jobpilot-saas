import {
  configure,
  getConfig,
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeAll, afterAll, it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, PRIVACY_FALLBACK_MESSAGE, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { MatchesPage } from './MatchesPage';
import { MemoryRouter } from 'react-router-dom';
// Bounded polling for real query transitions under concurrent CI builds. No fixed sleeps.
const previousTimeout = getConfig().asyncUtilTimeout;
beforeAll(() => configure({ asyncUtilTimeout: 3500 }));
afterAll(() => configure({ asyncUtilTimeout: previousTimeout }));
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
function mount(
  many = false,
  privacyReason?: string,
  { expired = false, prep = false } = {},
) {
  setSession({
    user: {
      id,
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: prep,
    },
    accessToken: 'test',
  });

  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const mock = vi.fn(async (url: string) => {
    let data: unknown;
    if (prep && url.endsWith('/interview/features'))
      data = {
        prepEnabled: true,
        aiEnabled: false,
        ragEnabled: false,
        voiceEnabled: false,
        codingEnabled: false,
        maxQuestions: 10,
        maxAnswerLength: 4000,
        maxSessionMinutes: 60,
      };
    else if (url.endsWith('/summary'))
      data = {
        totalMatched: many ? 45 : 0,
        strongMatchCount: many ? 2 : 0,
        goodMatchCount: many ? 7 : 0,
        averageScore: 0,
        lastComputedAt: null,
        preferredMinimum: 65,
        availableJobs: 1,
        hasCandidateEvidence: true,
        aiEnabled: false,
        creditsRemaining: 25,
        ...(privacyReason ? { privacyReason } : {}),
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
            job: { ...listing, isExpired: expired },
          },
        ],
      };
    if (many && url.includes('/matches?')) {
      const params = new URL(url, 'http://localhost').searchParams;
      const page = Number(params.get('page')),
        limit = Number(params.get('limit'));
      const rec = params.get('recommendation');
      const total = rec === 'GOOD_MATCH' ? 7 : rec === 'STRONG_MATCH' ? 2 : 45;
      const [sample] = (data as { items: Record<string, unknown>[] }).items;
      data = {
        page,
        limit,
        minScore: 0,
        total,
        items: Array.from({ length: Math.min(limit, total - (page - 1) * limit) }, (_, index) => {
          const key = id.slice(0, -2) + String((page - 1) * limit + index).padStart(2, '0');
          return {
            ...sample,
            id: key,
            jobId: key,
            recommendation: rec ?? 'PARTIAL_MATCH',
            job: { ...listing, id: key },
          };
        }),
      };
    }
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
  fireEvent.click(screen.getByText('View details & skill gaps'));
  expect(screen.getAllByText('Java').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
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
  const status = await screen.findByText(/Matching your resume to available jobs/);
  expect(status.querySelectorAll('.match-bubbles i')).toHaveLength(4);
  finish();
  await screen.findByText(/1 calculated/);
  expect(status).not.toBeInTheDocument();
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
    } else data = { page: 1, limit: 12, total: 0, minScore: 65, items: [] };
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
  fireEvent.click(await screen.findByRole('button', { name: /Search & filters/ }));
  const roleInput = await screen.findByLabelText('Target role or keyword');
  await waitFor(() => expect(roleInput).toHaveValue('Full Stack developer'));
  await waitFor(() => expect(screen.getByText('Run matches')).toBeEnabled());
  fireEvent.click(screen.getByText('Done'));
  const quickBtn = screen.getByRole('button', { name: 'Find & Match Jobs' });
  expect(quickBtn).toBeEnabled();
  fireEvent.click(quickBtn);
  expect(await screen.findByText(/2 matching jobs found · 2 matched/)).toBeInTheDocument();
});

it('paginates the entire feed and resets the page and restrictive filters on group selection', async () => {
  const { mock } = mount(true);
  await screen.findByText('Showing 1–6 of 45');
  expect(screen.getAllByRole('article')).toHaveLength(6);
  fireEvent.click(screen.getByText('Next'));
  await screen.findByText('Showing 7–12 of 45');
  fireEvent.click(screen.getByText(/Recommendations ·/));
  fireEvent.click(screen.getByText('Strong matches'));
  await screen.findByText('Showing 1–2 of 2');
  expect(screen.getByRole('button', { name: /Strong matches/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getAllByRole('article')).toHaveLength(2);
  fireEvent.click(screen.getByText('Good matches'));
  await screen.findByText('Showing 1–6 of 7');
  fireEvent.click(screen.getByText('Next'));
  await screen.findByText('Showing 7–7 of 7');
  fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
  fireEvent.click(screen.getByLabelText('Saved only'));
  fireEvent.click(screen.getByText('Done'));
  fireEvent.click(screen.getByText('Matched jobs'));
  await screen.findByText('Showing 1–6 of 45');
  fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
  expect(screen.getByLabelText('Saved only')).not.toBeChecked();
  fireEvent.click(screen.getByText('Done'));
  expect(
    mock.mock.calls.some(([url]) => url.includes('minScore=0') && url.includes('limit=6')),
  ).toBe(true);
  fireEvent.click(screen.getByText('8'));
  await screen.findByText('Showing 43–45 of 45');
  fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
  fireEvent.change(screen.getByLabelText('Target role or keyword'), {
    target: { value: 'Developer' },
  });
  await screen.findByText('Showing 1–6 of 45');
});
it('keeps apply destinations and save/remove requests on collapsed cards', async () => {
  const { mock } = mount();
  await screen.findByText('Test Engineer');
  expect(screen.queryByText('Missing skills')).toBeNull();
  expect(screen.getByText('Direct apply')).toHaveAttribute('href', listing.applyUrl);
  expect(screen.getByText('Prepare Application')).toHaveAttribute(
    'href',
    '/applications?job=' + id,
  );
  fireEvent.click(screen.getByText('View details & skill gaps'));
  expect(screen.getByText('Missing skills')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() =>
    expect(mock).toHaveBeenCalledWith(
      expect.stringContaining('/jobs/' + id + '/save'),
      expect.objectContaining({ method: 'POST' }),
    ),
  );
  await waitFor(() => expect(screen.getByText('Remove match')).toBeEnabled());
  fireEvent.click(screen.getByText('Remove match'));
  await waitFor(() =>
    expect(mock).toHaveBeenCalledWith(
      expect.stringContaining('/matches/' + id),
      expect.objectContaining({ method: 'DELETE' }),
    ),
  );
});

it('clears the animated status after a failed job search', async () => {
  const { mock } = mount();
  let finishSearch!: () => void;
  await screen.findByText('Test Engineer');
  const gate = new Promise<void>((resolve) => {
    finishSearch = resolve;
  });

  mock.mockImplementationOnce(async () => {
    await gate;
    throw new Error('Search unavailable');
  });
  fireEvent.click(screen.getByText('Find & Match Jobs'));
  const status = await screen.findByText(/Searching jobs & matching your resume/);
  expect(status).toHaveAttribute('role', 'status');
  finishSearch();
  await screen.findByRole('alert');
  expect(status).not.toBeInTheDocument();
  expect(screen.getByText('Find & Match Jobs')).toBeEnabled();
});

it.each([
  ['Refresh matches', /Refreshing matches against/],
  ['Force recalculation', /Recalculating your match scores/],
] as const)('shows progress during %s', async (label, message) => {
  const { finish } = mount(true);
  await screen.findByText('Showing 1–6 of 45');
  fireEvent.click(screen.getByText(label));
  const status = await screen.findByText(message);
  finish();
  await screen.findByText(/1 calculated/);
  expect(status).not.toBeInTheDocument();
});

it('says when matching uses built-in rules to protect personal data', async () => {
  mount(false, 'NO_APPROVED_PROVIDER');
  expect(await screen.findByRole('note')).toHaveTextContent(PRIVACY_FALLBACK_MESSAGE);
  expect(screen.getByRole('link', { name: 'AI privacy settings' })).toHaveAttribute(
    'href',
    '/settings#ai-privacy',
  );
});

it('shows the job source and groups the next steps for each match', async () => {
  mount();
  await screen.findByText('Test Engineer');
  expect(screen.getByText('Via Greenhouse')).toBeInTheDocument();
  const steps = within(screen.getByRole('group', { name: 'Next steps for Test Engineer' }));
  expect(steps.getByRole('link', { name: 'Tailor CV' })).toHaveAttribute(
    'href',
    '/resumes?job=' + id,
  );
  expect(steps.getByText('Prepare Application')).toBeInTheDocument();
  expect(steps.getByText('Direct apply')).toBeInTheDocument();
  // Interview Prep is off for this unverified account.
  expect(screen.queryByText('Prepare for Interview')).toBeNull();
});

it.each([
  [false, 1],
  [true, 0],
])('offers Tailor and Prepare only while the job is open (expired: %s)', async (expired, count) => {
  mount(false, undefined, { expired, prep: true });
  await screen.findByText('Test Engineer');
  const steps = within(screen.getByRole('group', { name: 'Next steps for Test Engineer' }));
  await waitFor(() =>
    expect(steps.queryAllByRole('link', { name: 'Prepare for Interview' })).toHaveLength(count),
  );
  expect(steps.queryAllByRole('link', { name: 'Tailor CV' })).toHaveLength(count);
});
