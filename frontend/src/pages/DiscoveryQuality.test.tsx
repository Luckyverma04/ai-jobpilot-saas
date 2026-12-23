import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, afterEach, beforeEach, describe } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { JobsPage } from './JobsPage';
import { DiscoverySettings } from '@/components/discovery/DiscoverySettings';
import { JobReportsPanel } from '@/components/discovery/JobReportsPanel';

const id = '550e8400-e29b-41d4-a716-446655440000';
const listing = {
  id,
  externalId: '1',
  title: 'Quality Engineer',
  companyName: 'Fixture Co',
  companySlug: 'fixture-co',
  companyKey: 'fixture co',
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
  freshness: 'NEW',
  riskLevel: 'MEDIUM',
  riskReasons: ['Asks for a fee, deposit or payment'],
  salaryNormalized: { minInrYearly: 1200000, maxInrYearly: 1800000, approx: true, label: '₹12–18 LPA' },
  eligibility: ['fresher', 'batch:2026', 'remote-us-only'],
  eligibilityNote: 'Remote, but limited to US residents. It may not be open from India.',
  whyRecommended: ['react', 'Bengaluru'],
  alsoListedOn: [{ sourcePlatform: 'ADZUNA_IN', jobUrl: 'https://agg.example/1' }],
};
type Handler = (url: string, init: RequestInit) => unknown;
function stub(handler: Handler) {
  const mock = vi.fn(async (url: string, init: RequestInit = {}) => ({
    status: 200,
    json: async () => ({ success: true, data: handler(url, init) }),
  }));
  vi.stubGlobal('fetch', mock);
  return mock;
}
const calls = (mock: ReturnType<typeof stub>, method: string, part: string) =>
  mock.mock.calls
    .map(([url, init]) => [url, init ?? {}] as [string, RequestInit])
    .filter(([url, init]) => (init.method ?? 'GET') === method && url.includes(part));
const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
const watchList = (keys: string[] = []) => ({
  items: keys.map((companyKey) => ({ companyKey, displayName: 'Fixture Co', createdAt: new Date().toISOString() })),
  used: keys.length,
  limit: 10,
});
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

describe('job cards', () => {
  function mountJobs(follow: string[] = []) {
    let followed = follow;
    const mock = stub((url, init) => {
      if (url.includes('/companies/watched')) return watchList(followed);
      if (url.includes('/companies/') && url.endsWith('/watch')) {
        followed = init.method === 'POST' ? ['fixture co'] : [];
        return {};
      }
      if (url.endsWith('/report')) return { jobId: id, reported: true, reason: 'SCAM' };
      if (url.endsWith('/job-sources') || url.endsWith('/saved-searches')) return [];
      if (url.endsWith('/jobs/' + id)) return listing;
      return { items: [listing], total: 1, page: 1, limit: 12 };
    });
    wrap(<JobsPage />);
    return mock;
  }
  it('shows freshness, risk warning, approximate pay, eligibility and why recommended', async () => {
    mountJobs();
    await screen.findByText('Quality Engineer');
    expect(screen.getByText('New')).toBeInTheDocument();
    const warning = screen.getByRole('note', { name: 'Caution' });
    expect(within(warning).getByText('Asks for a fee, deposit or payment')).toBeInTheDocument();
    expect(screen.getByText('₹12–18 LPA (approx.)')).toBeInTheDocument();
    const chips = screen.getByRole('list', { name: 'Eligibility' });
    expect(within(chips).getByText('Fresher')).toBeInTheDocument();
    expect(within(chips).getByText('2026 batch')).toBeInTheDocument();
    expect(within(chips).getByText('US-only remote')).toBeInTheDocument();
    expect(screen.getByText(/may not be open from India/)).toBeInTheDocument();
    expect(screen.getByText(/Why recommended:/).parentElement).toHaveTextContent('react · Bengaluru');
  });
  it('lists other sources in the job details', async () => {
    mountJobs();
    fireEvent.click(await screen.findByRole('button', { name: 'View details' }));
    const section = await screen.findByRole('region', { name: 'Also listed on' });
    expect(within(section).getByRole('link', { name: 'Adzuna India' })).toHaveAttribute('href', 'https://agg.example/1');
  });
  it('follows and unfollows the company from its name', async () => {
    const mock = mountJobs();
    const follow = await screen.findByRole('button', { name: 'Follow Fixture Co' });
    expect(follow).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(follow);
    await waitFor(() => expect(calls(mock, 'POST', '/companies/fixture%20co/watch')).toHaveLength(1));
    expect(JSON.parse(String(calls(mock, 'POST', '/watch')[0]![1].body))).toEqual({ displayName: 'Fixture Co' });
    const unfollow = await screen.findByRole('button', { name: 'Unfollow Fixture Co' });
    expect(unfollow).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(unfollow);
    await waitFor(() => expect(calls(mock, 'DELETE', '/companies/fixture%20co/watch')).toHaveLength(1));
  });
  it('reports a job with a reason and note', async () => {
    const mock = mountJobs();
    fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
    const dialog = screen.getByRole('dialog', { name: 'Report this job' });
    fireEvent.click(within(dialog).getByLabelText('Duplicate listing'));
    fireEvent.change(within(dialog).getByLabelText(/Note/), { target: { value: 'Seen twice' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(calls(mock, 'POST', '/jobs/' + id + '/report')).toHaveLength(1));
    expect(JSON.parse(String(calls(mock, 'POST', '/report')[0]![1].body))).toEqual({
      reason: 'DUPLICATE',
      note: 'Seen twice',
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Report this job' })).toBeNull());
  });
  it('sends the new discovery filters', async () => {
    const mock = mountJobs();
    await screen.findByText('Quality Engineer');
    fireEvent.click(screen.getByRole('button', { name: /Search & filters/ }));
    fireEvent.change(screen.getByLabelText('Posted within'), { target: { value: '7' } });
    fireEvent.click(screen.getByLabelText('Fresher'));
    fireEvent.change(screen.getByLabelText('Graduation batch'), {
      target: { value: String(new Date().getFullYear() + 1) },
    });
    fireEvent.click(screen.getByLabelText('Followed companies only'));
    fireEvent.click(screen.getByLabelText('Show risky postings'));
    const year = new Date().getFullYear() + 1;
    await waitFor(() => {
      const url = decodeURIComponent(String(mock.mock.calls.at(-1)![0]));
      expect(url).toContain('postedWithinDays=7');
      expect(url).toContain('eligibility=fresher,batch:' + year);
      expect(url).toContain('watchedOnly=true');
      expect(url).toContain('includeRisky=true');
    });
    fireEvent.click(screen.getByLabelText('Show risky postings'));
    await waitFor(() => expect(decodeURIComponent(String(mock.mock.calls.at(-1)![0]))).not.toContain('includeRisky'));
  });
});

describe('settings', () => {
  it('lists followed companies, unfollows them and resets recommendations', async () => {
    let followed = ['fixture co'];
    let learned = true;
    const mock = stub((url, init) => {
      if (url.endsWith('/notifications/preferences')) return { digestEmail: true, followUpEmail: true };
      if (url.endsWith('/hidden-companies')) return [];
      if (url.includes('/companies/watched')) return watchList(followed);
      if (url.includes('/companies/') && init.method === 'DELETE') {
        followed = [];
        return { removed: true };
      }
      if (url.endsWith('/discovery-profile')) {
        if (init.method === 'DELETE') {
          learned = false;
          return { reset: true };
        }
        return learned
          ? { liked: [{ tag: 'skill:react', label: 'react', weight: 2 }], disliked: [], updatedAt: new Date().toISOString() }
          : { liked: [], disliked: [], updatedAt: null };
      }
      return {};
    });
    wrap(<DiscoverySettings />);
    expect(await screen.findByText('Fixture Co')).toBeInTheDocument();
    expect(screen.getByText('1 of 10')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unfollow Fixture Co' }));
    await waitFor(() => expect(calls(mock, 'DELETE', '/companies/fixture%20co/watch')).toHaveLength(1));
    await screen.findByText(/No followed companies/);
    fireEvent.click(screen.getByRole('button', { name: 'Reset recommendations' }));
    await waitFor(() => expect(calls(mock, 'DELETE', '/jobs/discovery-profile')).toHaveLength(1));
    await screen.findByText('Recommendations reset.');
  });
});

describe('admin report queue', () => {
  const report = {
    id: '11111111-1111-4111-8111-111111111111',
    jobId: id,
    jobTitle: 'Suspicious Engineer',
    companyName: 'Fast Jobs',
    sourcePlatform: 'ADZUNA_IN',
    jobUrl: 'https://example.org/s',
    riskLevel: 'MEDIUM',
    reason: 'SCAM',
    note: 'Asked for money',
    status: 'OPEN',
    reporterCount: 2,
    createdAt: new Date().toISOString(),
  };
  it('lists open reports and confirms or dismisses them', async () => {
    let items = [report];
    const mock = stub((url, init) => {
      if (init.method === 'PATCH') {
        items = [];
        return { id: report.id, status: 'CONFIRMED' };
      }
      return { items, total: items.length, page: 1, limit: 10 };
    });
    wrap(<JobReportsPanel />);
    expect(await screen.findByText('Suspicious Engineer')).toBeInTheDocument();
    expect(screen.getByText('2 reports on this job')).toBeInTheDocument();
    expect(screen.getByText(/Asked for money/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm report for Suspicious Engineer' }));
    await waitFor(() => expect(calls(mock, 'PATCH', '/admin/job-reports/' + report.id)).toHaveLength(1));
    expect(JSON.parse(String(calls(mock, 'PATCH', '/admin/job-reports')[0]![1].body))).toEqual({ action: 'CONFIRM' });
    await screen.findByText('No open reports.');
  });
  it('shows an error with retry when the queue cannot load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 403,
        json: async () => ({ success: false, error: { code: 'ADMIN_ONLY', message: 'Administrator access required' } }),
      })),
    );
    wrap(<JobReportsPanel />);
    expect(await screen.findByText(/Could not load job reports/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
