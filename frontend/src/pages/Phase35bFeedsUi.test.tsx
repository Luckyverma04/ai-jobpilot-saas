import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatchesPage } from './MatchesPage';
import { JobsPage } from './JobsPage';

const requests: string[] = [];

vi.mock('@/api/client', () => ({
  useSession: () => ({
    id: 'user-35b',
    email: 'user35b@example.org',
    emailVerified: true,
    fullName: 'Phase 35B User',
    role: 'USER',
  }),
  authorized: vi.fn(async (path: string) => {
    requests.push(path);
    if (path === '/resumes') return [];
    if (path === '/job-sources') return [];
    if (path === '/jobs/companies/watched') return { items: [], used: 0, limit: 10 };
    if (path === '/matches/summary') {
      return {
        totalMatched: 1,
        strongMatchCount: 1,
        goodMatchCount: 0,
        averageScore: 92,
        lastComputedAt: new Date().toISOString(),
        availableJobs: 1,
        preferredMinimum: 70,
        hasCandidateEvidence: true,
        aiEnabled: false,
        creditsRemaining: 5,
      };
    }
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000 - 3_600_000).toISOString();
    const jobItem = {
      id: '00000000-0000-4000-8000-000000000101',
      externalId: 'ext-101',
      title: 'Backend Platform Engineer',
      companyName: 'Acme Labs',
      companySlug: 'acme-labs',
      companyWebsite: null,
      location: 'Bengaluru, India',
      employmentType: 'FULL_TIME',
      experienceLevel: 'MID',
      experienceLabel: '2-4 yrs',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: 'INR',
      salaryNormalized: null,
      noticePeriodDays: null,
      fresherFriendly: null,
      campusDrive: null,
      skills: ['TypeScript'],
      requirements: [],
      description: 'TypeScript API role',
      sourcePlatform: 'GREENHOUSE',
      atsIdentifier: 'acme',
      jobUrl: 'https://example.org/jobs/101',
      applyUrl: 'https://example.org/apply/101',
      postedAt: twoDaysAgo,
      applicationDeadline: null,
      deadlineSource: null,
      freshness: 'NEW',
      riskLevel: null,
      riskReasons: [],
      eligibility: [],
      eligibilityNote: null,
      whyRecommended: [],
      companyKey: 'acme labs',
      isExpired: false,
      isSaved: false,
    };
    if (path.startsWith('/jobs')) {
      return { items: [jobItem], total: 1, page: 1, limit: 12 };
    }
    if (path.startsWith('/matches?')) {
      return {
        items: [
          {
            id: '00000000-0000-4000-8000-000000000201',
            jobId: jobItem.id,
            userId: '00000000-0000-4000-8000-000000000001',
            score: 92,
            skillMatchPct: 90,
            matchedSkills: ['TypeScript'],
            missingSkills: [],
            experienceMatch: true,
            locationMatch: true,
            salaryMatch: true,
            explanation: 'Strong match',
            recommendation: 'STRONG_MATCH',
            engineMode: 'DETERMINISTIC_FALLBACK',
            computedAt: new Date().toISOString(),
            isSaved: false,
            job: jobItem,
          },
        ],
        total: 1,
        page: 1,
        limit: 6,
        minScore: 0,
      };
    }
    return {};
  }),
}));

vi.mock('@/components/interview/useInterview', () => ({
  useInterviewFeatures: () => ({ data: { prepEnabled: false } }),
}));

vi.mock('@/components/Workspace', () => ({
  track: vi.fn(),
  useOptions: () => ({ options: { priority: false } }),
}));

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Phase 35B UI: freshness labels & postedWithinDays filter', () => {
  afterEach(() => {
    requests.length = 0;
  });

  it('shows relative freshness labels on JobsPage cards', async () => {
    wrap(<JobsPage />);
    expect(await screen.findByText('Backend Platform Engineer')).toBeInTheDocument();
    expect(screen.getByText('2 days ago')).toBeInTheDocument();
  });

  it('shows relative freshness labels and filters MatchesPage by postedWithinDays', async () => {
    wrap(<MatchesPage />);
    expect(await screen.findByText('Backend Platform Engineer')).toBeInTheDocument();
    expect(screen.getByText('2 days ago')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Search & filters/i }));
    const select = await screen.findByLabelText('Posted within');
    fireEvent.change(select, { target: { value: '7' } });

    await waitFor(() => {
      expect(requests.some((r) => r.startsWith('/matches?') && r.includes('postedWithinDays=7'))).toBe(true);
    });
  });
});
