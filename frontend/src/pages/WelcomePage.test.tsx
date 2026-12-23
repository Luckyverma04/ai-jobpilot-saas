import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, ExperienceLevel, MatchEngineMode, MatchRecommendation, RemotePreference, UserRole, resumeMime } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { OnboardingCard } from '@/components/OnboardingCard';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { UsageMeter } from '@/components/UsageMeter';
import { AppRouter } from '@/routes/AppRouter';
import BillingPage from './BillingPage';
import { WelcomePage } from './WelcomePage';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const RESUME_ID = '550e8400-e29b-41d4-a716-446655440011';
const VERSION_ID = '550e8400-e29b-41d4-a716-446655440012';
const JOB_ID = '550e8400-e29b-41d4-a716-446655440021';
const MATCH_ID = '550e8400-e29b-41d4-a716-446655440022';

function signIn() {
  setSession({
    accessToken: 'fixture',
    user: {
      id: USER_ID,
      fullName: 'Asha Rao',
      email: 'asha@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
  });
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function makeOnboardingDto(overrides: {
  step?: number;
  completedAt?: string | null;
  skippedAt?: string | null;
  needsOnboarding?: boolean;
}) {
  return {
    steps: ['profile', 'resume', 'preferences', 'firstMatch', 'savedSearch'].map((key) => ({
      key,
      done: false,
    })),
    completed: 0,
    total: 5,
    wizard: {
      step: overrides.step ?? 1,
      completedAt: overrides.completedAt ?? null,
      skippedAt: overrides.skippedAt ?? null,
      updatedAt: new Date().toISOString(),
      needsOnboarding: overrides.needsOnboarding ?? true,
    },
  };
}

const defaultPrefs = {
  jobTitles: [],
  locations: [],
  preferredCountries: [],
  remotePreference: RemotePreference.ANY,
  employmentTypes: [],
  experienceLevels: [],
  minMatchScore: 70,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  includedCompanies: [],
  excludedCompanies: [],
  includedKeywords: [],
  excludedKeywords: [],
  maxApplicationsPerDay: 10,
  searchSchedule: 'MANUAL',
  defaultResumeId: null,
  submissionMode: 'SEARCH_ONLY',
  automationState: 'STOPPED',
};

const sampleParsedDetail = {
  id: RESUME_ID,
  title: 'Asha CV',
  targetRole: 'Senior Backend Engineer',
  isDefault: true,
  activeVersionId: VERSION_ID,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  versionCount: 1,
  activeVersion: {
    id: VERSION_ID,
    resumeId: RESUME_ID,
    versionNumber: 1,
    originalFileName: 'asha.pdf',
    fileType: 'PDF',
    mimeType: resumeMime.PDF,
    fileSizeBytes: 1024,
    parseStatus: 'COMPLETED',
    parseError: null,
    aiModel: 'DETERMINISTIC_FALLBACK',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  versions: [
    {
      id: VERSION_ID,
      resumeId: RESUME_ID,
      versionNumber: 1,
      originalFileName: 'asha.pdf',
      fileType: 'PDF',
      mimeType: resumeMime.PDF,
      fileSizeBytes: 1024,
      parseStatus: 'COMPLETED',
      parseError: null,
      aiModel: 'DETERMINISTIC_FALLBACK',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      extractedText: 'Senior Backend Engineer in Bengaluru',
      parsedData: {
        userEdited: false,
        structuredData: {
          basics: { fullName: 'Asha Rao', location: 'Bengaluru' },
          skills: [{ name: 'TypeScript', yearsOfExperience: 6 }],
          experience: [
            {
              company: 'Acme',
              title: 'Senior Backend Engineer',
              bullets: ['Built distributed APIs'],
            },
          ],
          education: [],
          projects: [],
          certifications: [],
          totalYearsExperience: 6,
        },
      },
    },
  ],
};

function ok(data: unknown) {
  return { status: 200, json: async () => ({ success: true, data }) };
}

afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('WelcomePage and Phase 33A onboarding', () => {
  it('walks through the 3-step happy path with CV prefill, deterministic notice, and completes to /matches', async () => {
    signIn();
    let step = 1;
    let savedPrefsPayload: Record<string, unknown> | null = null;
    let hasResume = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/onboarding')) return ok(makeOnboardingDto({ step }));
        if (url.endsWith('/onboarding/step')) {
          step = JSON.parse(String(init?.body ?? '{}')).step;
          return ok(makeOnboardingDto({ step }));
        }
        if (url.endsWith('/onboarding/complete')) {
          return ok(makeOnboardingDto({ step: 3, completedAt: new Date().toISOString(), needsOnboarding: false }));
        }
        if (url.endsWith('/resumes/limits')) return ok({ maxMB: 4 });
        if (url.endsWith('/resumes') && (!init?.method || init.method === 'GET')) {
          return ok(hasResume ? [{ ...sampleParsedDetail, versions: undefined }] : []);
        }
        if (url.endsWith('/resumes') && init?.method === 'POST') {
          hasResume = true;
          return ok(sampleParsedDetail);
        }
        if (url.endsWith('/resumes/' + RESUME_ID)) return ok(sampleParsedDetail);
        if (url.endsWith('/job-preferences') && init?.method === 'PUT') {
          savedPrefsPayload = JSON.parse(String(init.body));
          return ok({ ...defaultPrefs, ...savedPrefsPayload });
        }
        if (url.endsWith('/job-preferences')) return ok(defaultPrefs);
        if (url.endsWith('/matches/score')) {
          return ok({
            evaluated: 12,
            computed: 12,
            reused: 0,
            aboveMinimum: 1,
            creditsUsed: 0,
            aiEvaluated: 0,
            guidance: null,
            privacyReason: 'CONSENT_REQUIRED',
          });
        }
        if (url.includes('/matches?')) {
          return ok({
            items: [
              {
                id: MATCH_ID,
                jobId: JOB_ID,
                userId: USER_ID,
                score: 88,
                skillMatchPct: 100,
                matchedSkills: ['TypeScript'],
                missingSkills: [],
                experienceMatch: true,
                locationMatch: true,
                salaryMatch: false,
                explanation: 'Matched TypeScript.',
                recommendation: MatchRecommendation.STRONG_MATCH,
                engineMode: MatchEngineMode.DETERMINISTIC_FALLBACK,
                computedAt: new Date().toISOString(),
                isSaved: false,
                job: {
                  id: JOB_ID,
                  externalId: 'ext-1',
                  title: 'Platform Engineer',
                  companyName: 'CloudScale',
                  companySlug: 'cloudscale',
                  companyWebsite: null,
                  location: 'Bengaluru',
                  salaryMin: null,
                  salaryMax: null,
                  salaryCurrency: null,
                  employmentType: null,
                  experienceLevel: null,
                  description: 'Build backend systems',
                  requirements: ['TypeScript'],
                  skills: ['TypeScript'],
                  postedAt: new Date().toISOString(),
                  jobUrl: 'https://example.org/jobs/1',
                  applyUrl: 'https://example.org/apply/1',
                  sourcePlatform: 'REMOTIVE',
                  atsIdentifier: null,
                  isExpired: false,
                  isSaved: false,
                },
              },
            ],
            total: 1,
            page: 1,
            limit: 5,
            minScore: 70,
          });
        }
        return ok({});
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/welcome']}>
          <Routes>
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="/matches" element={<p>Matches Destination</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('1. Upload your CV')).toBeVisible();
    const input = screen.getByLabelText('CV file');
    const file = new File(['%PDF-1.4 sample'], 'asha-cv.pdf', { type: resumeMime.PDF });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: /Upload & continue/ }));

    expect(await screen.findByText('2. Target roles & city')).toBeVisible();
    await waitFor(() => {
      expect(screen.getByLabelText(/Target roles/)).toHaveValue('Senior Backend Engineer');
      expect(screen.getByLabelText(/Preferred city/)).toHaveValue('Bengaluru');
      expect(screen.getByLabelText('Experience level')).toHaveValue(ExperienceLevel.SENIOR);
    });

    fireEvent.click(screen.getByRole('button', { name: /Save & find matches/ }));
    expect(await screen.findByText('3. Your first job matches')).toBeVisible();
    expect(await screen.findByText('Platform Engineer')).toBeVisible();
    expect(screen.getByText(/AI privacy settings/i)).toBeInTheDocument();
    expect(savedPrefsPayload).toMatchObject({
      jobTitles: ['Senior Backend Engineer'],
      locations: ['Bengaluru'],
      remotePreference: RemotePreference.REMOTE,
      experienceLevels: [ExperienceLevel.SENIOR],
    });

    fireEvent.click(screen.getByRole('button', { name: /View all matches/ }));
    expect(await screen.findByText('Matches Destination')).toBeVisible();
  });

  it('supports "I\'ll do this later" and "Skip for now"', async () => {
    signIn();
    let skipped = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/onboarding')) return ok(makeOnboardingDto({ step: 1 }));
        if (url.endsWith('/onboarding/step')) {
          return ok(makeOnboardingDto({ step: JSON.parse(String(init?.body ?? '{}')).step }));
        }
        if (url.endsWith('/onboarding/skip')) {
          skipped = true;
          return ok(makeOnboardingDto({ step: 1, skippedAt: new Date().toISOString(), needsOnboarding: false }));
        }
        if (url.endsWith('/resumes/limits')) return ok({ maxMB: 4 });
        if (url.endsWith('/resumes')) return ok([]);
        if (url.endsWith('/job-preferences')) return ok(defaultPrefs);
        return ok({});
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/welcome']}>
          <Routes>
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="/dashboard" element={<p>Dashboard Destination</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('1. Upload your CV');
    fireEvent.click(screen.getByRole('button', { name: /I’ll do this later/ }));
    expect(await screen.findByText('2. Target roles & city')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Skip for now/ }));
    expect(await screen.findByText('Dashboard Destination')).toBeVisible();
    expect(skipped).toBe(true);
  });

  it('resumes at saved step 2 and renders the helpful no-matches state on step 3', async () => {
    signIn();
    let step = 2;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/onboarding')) return ok(makeOnboardingDto({ step }));
        if (url.endsWith('/onboarding/step')) {
          step = JSON.parse(String(init?.body ?? '{}')).step;
          return ok(makeOnboardingDto({ step }));
        }
        if (url.endsWith('/resumes/limits')) return ok({ maxMB: 4 });
        if (url.endsWith('/resumes')) return ok([]);
        if (url.endsWith('/job-preferences')) return ok({ ...defaultPrefs, jobTitles: ['Go Developer'] });
        if (url.endsWith('/matches/score')) {
          return ok({
            evaluated: 0,
            computed: 0,
            reused: 0,
            aboveMinimum: 0,
            creditsUsed: 0,
            aiEvaluated: 0,
            guidance: null,
            privacyReason: null,
          });
        }
        if (url.includes('/matches?')) return ok({ items: [], total: 0, page: 1, limit: 5, minScore: 70 });
        return ok({});
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/welcome']}>
          <Routes>
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="/jobs" element={<p>Jobs Page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('2. Target roles & city')).toBeVisible();
    expect(screen.getByLabelText(/Target roles/)).toHaveValue('Go Developer');
    fireEvent.click(screen.getByRole('button', { name: /Save & find matches/ }));
    expect(await screen.findByText('No matches in your feed yet')).toBeVisible();
    expect(screen.getByRole('link', { name: /Browse & sync jobs/ })).toHaveAttribute('href', '/jobs');
  });

  it('routes new users to /welcome and existing users straight to /dashboard', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/onboarding')) return ok(makeOnboardingDto({ needsOnboarding: true }));
        return new Response('{}', { status: 503 });
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <ThemeProvider>
            <AppRouter />
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('1. Upload your CV', {}, { timeout: 5000 })).toBeVisible();
    cleanup();

    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/onboarding')) return ok(makeOnboardingDto({ needsOnboarding: false }));
        return new Response('{}', { status: 503 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <ThemeProvider>
            <AppRouter />
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('AI JobPilot Dashboard', {}, { timeout: 5000 })).toBeVisible();
  });

  it('links to /welcome from OnboardingCard and displays 15 trial credits countdown on Billing and UsageMeter', async () => {
    signIn();
    const trialCredits = {
      granted: 15,
      remaining: 15,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      daysLeft: 7,
    };
    const now = new Date().toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/onboarding')) return ok(makeOnboardingDto({ step: 2 }));
        if (url.endsWith('/billing/usage-meter')) {
          return ok({
            planCode: 'FREE',
            complimentary: false,
            status: 'ACTIVE',
            aiCreditsRemaining: 18,
            monthlyAllowance: 3,
            monthlyUsed: 0,
            bonusRemaining: 15,
            dailySearchesUsed: 0,
            maxSearchesPerDay: 3,
            dailyMatchRunsUsed: 0,
            maxMatchRunsPerDay: 3,
            maxJobsPerMatchRun: 30,
            resumesUsed: 0,
            maxResumes: 1,
            savedJobsUsed: 0,
            maxSavedJobs: 20,
            dailyApplicationsUsed: 0,
            maxApplicationsPerDay: 10,
            advancedAnalytics: false,
            scheduledMatching: false,
            dailyResetAt: now,
            currentPeriodEnd: now,
            resetTimezone: 'UTC',
            trialCredits,
          });
        }
        if (url.endsWith('/billing/overview')) {
          return ok({
            sandbox: false,
            providers: { stripeEnabled: false, razorpayEnabled: false },
            recentCreditEvents: [],
            subscription: { planCode: 'FREE', status: 'ACTIVE', currentPeriodEnd: now },
            usage: {
              dailyApplicationsUsed: 0,
              maxApplicationsPerDay: 10,
              aiCreditsRemaining: 18,
              monthlyUsed: 0,
              bonusRemaining: 15,
              monthlyAllowance: 3,
              dailyResetAt: now,
              trialCredits,
            },
            availablePlans: [
              {
                planCode: 'FREE',
                name: 'Free',
                tagline: 'Start',
                monthlyPriceUsd: 0,
                monthlyAiCredits: 3,
                maxDailyApplications: 10,
                features: [],
              },
            ],
          });
        }
        return ok([]);
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <OnboardingCard />
          <UsageMeter />
          <BillingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('link', { name: /Resume setup \(2 of 3\)/ })).toHaveAttribute(
      'href',
      '/welcome',
    );
    expect(await screen.findAllByText('15 trial credits · expires in 7 days')).toHaveLength(2);
  });
});
