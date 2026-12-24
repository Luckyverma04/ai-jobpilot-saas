import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { AppShell } from '@/components/layout/AppShell';
import { AuthPage } from '@/pages/AuthPage';
import { MatchesPage } from '@/pages/MatchesPage';
import Public from '@/pages/Public';
import { WelcomePage } from '@/pages/WelcomePage';
import LegalRoute from '@/pages/legal';
import { axeViolations } from '@/test/axe';

function ok(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify({ success: true, data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function signIn() {
  setSession({
    user: {
      id: '550e8400-e29b-41d4-a716-446655440000',
      fullName: 'Ada Lovelace',
      email: 'ada@example.org',
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
      isAdmin: true,
    },
    accessToken: 'test-token',
  });
}

function makeListing(id: string, title: string, companyName: string) {
  return {
    id,
    externalId: id,
    title,
    companyName,
    companySlug: companyName.toLowerCase().replace(/\s+/g, '-'),
    companyWebsite: 'https://example.org',
    location: 'Bengaluru, India',
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    employmentType: null,
    experienceLevel: null,
    description: 'TypeScript and React role.',
    skills: ['TypeScript', 'React'],
    requirements: ['TypeScript'],
    postedAt: new Date().toISOString(),
    jobUrl: 'https://example.org/role',
    applyUrl: 'https://example.org/role/apply',
    sourcePlatform: 'GREENHOUSE',
    atsIdentifier: 'fixture',
    isExpired: false,
    isSaved: false,
  };
}

describe('Phase 33C jsdom WCAG A/AA checks', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    setSession(null);
    vi.unstubAllGlobals();
  });

  it.each(['landing', 'help', 'demo'] as const)(
    'Public page "%s" passes axe',
    async (page) => {
      const { container } = render(
        <QueryClientProvider client={makeClient()}>
          <MemoryRouter initialEntries={[page === 'landing' ? '/' : `/${page}`]}>
            <Public page={page} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(await axeViolations(container)).toEqual([]);
    },
    15_000,
  );

  it.each(['login', 'signup'] as const)(
    'AuthPage "%s" passes axe',
    async (mode) => {
      const { container } = render(
        <QueryClientProvider client={makeClient()}>
          <MemoryRouter initialEntries={[`/${mode}`]}>
            <AuthPage mode={mode} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(await axeViolations(container)).toEqual([]);
    },
    15_000,
  );

  it('Legal /privacy page passes axe', async () => {
    const { container } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/privacy']}>
          <LegalRoute path="/privacy" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await axeViolations(container)).toEqual([]);
  }, 15_000);

  it('AppShell passes axe with sidebar expanded and mobile drawer open', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/health')) {
          return ok({
            status: 'ok',
            service: 'AI JobPilot API',
            version: '0.1.0',
            environment: 'test',
            uptimeSeconds: 10,
            timestamp: new Date().toISOString(),
            checks: {
              api: { status: 'up', message: 'ok' },
              database: { status: 'up', message: 'ok' },
            },
          });
        }
        if (url.includes('/notifications')) return ok({ items: [], total: 0, unreadCount: 0 });
        if (url.includes('/billing/usage-meter')) {
          return ok({
            planCode: 'FREE',
            aiCreditsRemaining: 15,
            aiCreditsTotal: 15,
            trialCredits: null,
          });
        }
        if (url.includes('/jobs/workflow')) {
          return ok({ hasResume: true, jobCount: 0, matchCount: 0, draftCount: 0 });
        }
        if (url.includes('/interview/features')) {
          return ok({
            prepEnabled: true,
            aiEnabled: false,
            ragEnabled: true,
            voiceEnabled: false,
            codingEnabled: true,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        }
        if (url.includes('/onboarding')) {
          return ok({
            steps: [
              { key: 'profile', done: true },
              { key: 'resume', done: true },
              { key: 'preferences', done: true },
              { key: 'firstMatch', done: true },
              { key: 'savedSearch', done: true },
            ],
            completed: 5,
            total: 5,
            wizard: {
              step: 3,
              completedAt: new Date().toISOString(),
              skippedAt: null,
              updatedAt: new Date().toISOString(),
              needsOnboarding: false,
            },
          });
        }
        return ok({});
      }),
    );

    const { container } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <AppShell>
            <div>
              <h1>Dashboard overview</h1>
            </div>
          </AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open navigation' })).toBeInTheDocument());
    expect(await axeViolations(container)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Mobile navigation' })).toBeInTheDocument(),
    );
    expect(await axeViolations(container)).toEqual([]);
  }, 15_000);

  it('MatchesPage with 2 cards passes axe', async () => {
    signIn();
    const jobA = '550e8400-e29b-41d4-a716-446655440101';
    const jobB = '550e8400-e29b-41d4-a716-446655440102';
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/interview/features')) {
          return ok({
            prepEnabled: true,
            aiEnabled: false,
            ragEnabled: true,
            voiceEnabled: false,
            codingEnabled: true,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        }
        if (url.endsWith('/summary')) {
          return ok({
            totalMatched: 2,
            strongMatchCount: 1,
            goodMatchCount: 1,
            averageScore: 80,
            lastComputedAt: new Date().toISOString(),
            preferredMinimum: 65,
            availableJobs: 2,
            hasCandidateEvidence: true,
            aiEnabled: false,
            creditsRemaining: 15,
          });
        }
        if (url.endsWith('/resumes')) return ok([]);
        if (url.includes('/matches')) {
          return ok({
            page: 1,
            limit: 12,
            total: 2,
            minScore: 65,
            items: [
              {
                id: '550e8400-e29b-41d4-a716-446655440201',
                userId: '550e8400-e29b-41d4-a716-446655440000',
                jobId: jobA,
                score: 88,
                skillMatchPct: 90,
                matchedSkills: ['TypeScript'],
                missingSkills: [],
                locationMatch: true,
                salaryMatch: true,
                experienceMatch: true,
                explanation: 'Strong match.',
                recommendation: 'STRONG_MATCH',
                engineMode: 'DETERMINISTIC_FALLBACK',
                computedAt: new Date().toISOString(),
                isSaved: false,
                job: makeListing(jobA, 'Frontend Engineer', 'Acme One'),
              },
              {
                id: '550e8400-e29b-41d4-a716-446655440202',
                userId: '550e8400-e29b-41d4-a716-446655440000',
                jobId: jobB,
                score: 74,
                skillMatchPct: 70,
                matchedSkills: ['React'],
                missingSkills: ['GraphQL'],
                locationMatch: true,
                salaryMatch: false,
                experienceMatch: true,
                explanation: 'Good match.',
                recommendation: 'GOOD_MATCH',
                engineMode: 'DETERMINISTIC_FALLBACK',
                computedAt: new Date().toISOString(),
                isSaved: true,
                job: makeListing(jobB, 'UI Developer', 'Acme Two'),
              },
            ],
          });
        }
        return ok({});
      }),
    );

    const { container } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/matches']}>
          <main>
            <MatchesPage />
          </main>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('Frontend Engineer')).toBeInTheDocument());
    expect(await axeViolations(container)).toEqual([]);
  }, 15_000);

  it('WelcomePage step 1 passes axe', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/onboarding')) {
          return ok({
            steps: [
              { key: 'profile', done: false },
              { key: 'resume', done: false },
              { key: 'preferences', done: false },
              { key: 'firstMatch', done: false },
              { key: 'savedSearch', done: false },
            ],
            completed: 0,
            total: 5,
            wizard: {
              step: 1,
              completedAt: null,
              skippedAt: null,
              updatedAt: null,
              needsOnboarding: true,
            },
          });
        }
        if (url.includes('/resumes/limits')) return ok({ maxMB: 5 });
        if (url.includes('/resumes')) return ok([]);
        if (url.includes('/job-preferences')) {
          return ok({
            targetRoles: [],
            preferredLocations: [],
            remotePreference: 'ANY',
            minSalary: null,
            experienceLevel: null,
            automationMode: 'REVIEW_BEFORE_SUBMIT',
          });
        }
        return ok({});
      }),
    );

    const { container } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/welcome']}>
          <main>
            <WelcomePage />
          </main>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('1. Upload your CV')).toBeInTheDocument());
    expect(await axeViolations(container)).toEqual([]);
  }, 15_000);

  it('Interview Studio drawer passes axe', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/interview/features')) {
          return ok({
            prepEnabled: true,
            aiEnabled: false,
            ragEnabled: true,
            voiceEnabled: false,
            codingEnabled: true,
            maxQuestions: 5,
            maxAnswerLength: 4000,
            maxSessionMinutes: 30,
          });
        }
        if (url.endsWith('/interview/roadmap/remind')) return ok({ sent: false });
        return ok({});
      }),
    );

    const { container } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/interview']}>
          <main>
            <Routes>
              <Route path="/interview" element={<InterviewSubNav />} />
            </Routes>
          </main>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const btn = await screen.findByRole('button', { name: 'Open Interview Prep menu' });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByText('Interview Prep Studio')).toBeInTheDocument());
    expect(await axeViolations(container)).toEqual([]);
  }, 15_000);
});
