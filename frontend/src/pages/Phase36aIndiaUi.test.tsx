import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { JobsPage } from './JobsPage';
import { MatchesPage } from './MatchesPage';
import { PreferencesPage } from './PreferencesPage';

const id = '550e8400-e29b-41d4-a716-446655440000';
const id2 = '550e8400-e29b-41d4-a716-446655440001';

const jobA = {
  id,
  externalId: '1',
  title: 'Backend Engineer',
  companyName: 'BharatPay',
  companySlug: 'bharatpay',
  companyKey: 'bharatpay',
  companyWebsite: null,
  location: 'Bengaluru, India',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: 'INR',
  employmentType: null,
  experienceLevel: null,
  description: 'Build payment APIs.',
  skills: ['Node.js'],
  requirements: [],
  postedAt: null,
  jobUrl: 'https://example.org/role-1',
  applyUrl: 'https://example.org/role-1/apply',
  sourcePlatform: 'GREENHOUSE',
  atsIdentifier: 'bharatpay',
  isExpired: false,
  isSaved: false,
  salaryNormalized: {
    minInrYearly: 600_000,
    maxInrYearly: 800_000,
    approx: true,
    label: '₹6–8 LPA',
  },
  noticePeriodDays: 0,
  fresherFriendly: true,
  campusDrive: true,
};

const jobB = {
  ...jobA,
  id: id2,
  externalId: '2',
  title: 'Platform Engineer',
  salaryNormalized: {
    minInrYearly: 1_200_000,
    maxInrYearly: 1_800_000,
    approx: true,
    label: '₹12–18 LPA',
  },
  noticePeriodDays: 30,
  fresherFriendly: null,
  campusDrive: null,
};

function LocationProbe() {
  const { search } = useLocation();
  return <output data-testid="url-search">{search}</output>;
}

beforeEach(() => {
  localStorage.clear();
  setSession({
    user: {
      id,
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test',
  });
});

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Phase 36A India chips, filters, URL sync & preferences UI', () => {
  it('renders India chips on JobsPage, hydrates from URL and syncs new filter selections to URL & API', async () => {
    const mock = vi.fn(async (url: string) => {
      if (url.includes('/companies/watched')) return { items: [], used: 0, limit: 10 };
      if (url.includes('/job-sources') || url.includes('/saved-searches')) return [];
      if (url.includes('/interview/features'))
        return {
          prepEnabled: false,
          aiEnabled: false,
          ragEnabled: false,
          voiceEnabled: false,
          codingEnabled: false,
          maxQuestions: 10,
          maxAnswerLength: 4000,
          maxSessionMinutes: 60,
        };
      return { items: [jobA, jobB], total: 2, page: 1, limit: 12 };
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      status: 200,
      json: async () => ({ success: true, data: await mock(url) }),
    })));

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/jobs?ctcMinLpa=6&fresherOnly=true']}>
          <LocationProbe />
          <JobsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findAllByText('BharatPay');
    const articles = screen.getAllByRole('article');
    expect(within(articles[0]!).getByText('₹6–8 LPA (approx.)')).toBeInTheDocument();
    expect(within(articles[0]!).getByText('Immediate joiner')).toBeInTheDocument();
    expect(within(articles[1]!).getByText('Notice ≤ 30 days')).toBeInTheDocument();
    expect(within(articles[0]!).getByText('Fresher-friendly')).toBeInTheDocument();
    expect(within(articles[0]!).getByText('Campus drive')).toBeInTheDocument();

    // Initial request respects URL filters
    expect(
      mock.mock.calls.some(([url]) => url.includes('/jobs?') && url.includes('ctcMinLpa=6') && url.includes('fresherOnly=true')),
    ).toBe(true);

    // Open filter sheet and update notice + hideUnknown
    fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
    expect(screen.getByLabelText('Min CTC (LPA)')).toHaveValue(6);
    expect(screen.getByLabelText('Fresher-friendly only')).toBeChecked();

    fireEvent.change(screen.getByLabelText('Max notice period'), { target: { value: '30' } });
    fireEvent.click(screen.getByLabelText(/Hide unknown/));

    await waitFor(() => {
      expect(screen.getByTestId('url-search').textContent).toContain('noticeMaxDays=30');
      expect(screen.getByTestId('url-search').textContent).toContain('hideUnknown=true');
    });
  });

  it('renders India chips and URL-synced India filters on MatchesPage', async () => {
    const mock = vi.fn(async (url: string) => {
      if (url.endsWith('/summary'))
        return {
          totalMatched: 1,
          strongMatchCount: 1,
          goodMatchCount: 0,
          averageScore: 88,
          lastComputedAt: null,
          preferredMinimum: 70,
          availableJobs: 2,
          hasCandidateEvidence: true,
          aiEnabled: false,
          creditsRemaining: 10,
        };
      if (url.endsWith('/resumes') || url.endsWith('/companies/watched')) {
        return url.endsWith('/resumes') ? [] : { items: [], used: 0, limit: 10 };
      }
      return {
        items: [
          {
            id,
            userId: id,
            jobId: id,
            score: 88,
            skillMatchPct: 90,
            matchedSkills: ['Node.js'],
            missingSkills: [],
            experienceMatch: true,
            locationMatch: true,
            salaryMatch: true,
            explanation: 'Aligned',
            recommendation: 'STRONG_MATCH',
            engineMode: 'DETERMINISTIC_FALLBACK',
            computedAt: new Date().toISOString(),
            isSaved: false,
            job: jobA,
          },
        ],
        total: 1,
        page: 1,
        limit: 6,
        minScore: 0,
      };
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      status: 200,
      json: async () => ({ success: true, data: await mock(url) }),
    })));

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/matches']}>
          <LocationProbe />
          <MatchesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('Backend Engineer');
    expect(screen.getByText('Immediate joiner')).toBeInTheDocument();
    expect(screen.getByText('Fresher-friendly')).toBeInTheDocument();
    expect(screen.getByText('Campus drive')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
    fireEvent.change(screen.getByLabelText('Min CTC (LPA)'), { target: { value: '8' } });
    fireEvent.click(screen.getByLabelText('Fresher-friendly only'));

    await waitFor(() => {
      expect(screen.getByTestId('url-search').textContent).toContain('ctcMinLpa=8');
      expect(screen.getByTestId('url-search').textContent).toContain('fresherOnly=true');
    });
  });

  it('saves minCtcLpa, noticePeriodDays and fresherOnly on PreferencesPage', async () => {
    const initialPref = {
      jobTitles: [],
      preferredCountries: [],
      locations: [],
      employmentTypes: [],
      experienceLevels: [],
      remotePreference: 'ANY',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      minCtcLpa: null,
      noticePeriodDays: null,
      fresherOnly: false,
      defaultResumeId: null,
      minMatchScore: 70,
      maxApplicationsPerDay: 10,
      searchSchedule: 'MANUAL',
      submissionMode: 'SEARCH_ONLY',
      automationState: 'STOPPED',
      includedCompanies: [],
      excludedCompanies: [],
      includedKeywords: [],
      excludedKeywords: [],
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const data = url.endsWith('/resumes')
        ? []
        : { ...initialPref, ...JSON.parse(String(init?.body ?? '{}')) };
      return { status: 200, json: async () => ({ success: true, data }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PreferencesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByLabelText('Minimum CTC (LPA)');
    fireEvent.change(screen.getByLabelText('Minimum CTC (LPA)'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Maximum notice period (days)'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByLabelText('Fresher-friendly roles only'));
    fireEvent.click(screen.getByText('Save preferences'));

    await screen.findByText('Preferences saved');
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({
      minCtcLpa: 8,
      noticePeriodDays: 30,
      fresherOnly: true,
    });
  });
});
