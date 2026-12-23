import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, PRIVACY_FALLBACK_MESSAGE, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { AppShell } from '@/components/layout/AppShell';
import InterviewPage from './InterviewPage';
import InterviewQuestionsPage from './InterviewQuestionsPage';
import InterviewJobPrepPage from './InterviewJobPrepPage';
import InterviewLibraryPage from './InterviewLibraryPage';
import InterviewProjectsPage from './InterviewProjectsPage';
import InterviewMockPage from './InterviewMockPage';
import { MatchesPage } from './MatchesPage';

const userId = '550e8400-e29b-41d4-a716-446655440000';
const resumeId = '660e8400-e29b-41d4-a716-446655440000';

function renderWithClient(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

function signIn(verified = true) {
  setSession({
    user: {
      id: userId,
      fullName: 'Priya Nair',
      email: 'priya@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: verified,
    },
    accessToken: 'token',
  });
}

afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
});

it('hides Interview Prep navigation when feature flag is disabled and reveals it when enabled', async () => {
  signIn(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: false,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'ok',
            checks: { api: { status: 'up' }, database: { status: 'up' } },
          },
        }),
      };
    }),
  );

  renderWithClient(
    <AppShell>
      <div>Workspace</div>
    </AppShell>,
  );
  expect(screen.getByText('Workspace')).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Interview Prep' })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();

  cleanup();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'ok',
            checks: { api: { status: 'up' }, database: { status: 'up' } },
          },
        }),
      };
    }),
  );

  renderWithClient(
    <AppShell>
      <div>Workspace Enabled</div>
    </AppShell>,
  );
  expect(await screen.findByRole('button', { name: 'Interview Prep' })).toBeInTheDocument();
});

it('shows resume empty-state CTA, validates inputs, creates a profile once, and recovers on error', async () => {
  signIn(true);
  let createdCount = 0;
  let shouldFailCreate = false;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles:
                createdCount > 0
                  ? [
                      {
                        id: '770e8400-e29b-41d4-a716-446655440000',
                        resumeId: null,
                        resumeVersionId: null,
                        targetRole: 'Full Stack Developer',
                        preferredLanguage: 'HINGLISH',
                        preferredDifficulty: 'INTERMEDIATE',
                        experienceLevel: 'MID',
                        analysisVersion: 1,
                        structuredProfile: null,
                        createdAt: new Date().toISOString(),
                        updatedAt: new Date().toISOString(),
                      },
                    ]
                  : [],
              resumes: [],
              recentQuestionSets: [],
              recentSessions: [],
              stats: {
                profileCount: createdCount,
                questionSetCount: 0,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (url.endsWith('/interview/profile') && init?.method === 'POST') {
        if (shouldFailCreate) {
          return {
            status: 409,
            json: async () => ({
              success: false,
              error: {
                code: 'DUPLICATE_PROFILE',
                message: 'Duplicate profile exists',
              },
            }),
          };
        }
        createdCount += 1;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: {
              id: '770e8400-e29b-41d4-a716-446655440000',
              resumeId: null,
              resumeVersionId: null,
              targetRole: 'Full Stack Developer',
              preferredLanguage: 'HINGLISH',
              preferredDifficulty: 'INTERMEDIATE',
              experienceLevel: 'MID',
              analysisVersion: 1,
              structuredProfile: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewPage />);
  expect(await screen.findByText('No resumes uploaded yet')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Upload resume' })).toHaveAttribute('href', '/resumes');

  // Client validation prevents short role submission
  fireEvent.click(screen.getByRole('button', { name: 'Create profile' }));
  expect(await screen.findByText(/between 2 and 120 characters/i)).toBeInTheDocument();

  // Fill fields and trigger error then recover
  fireEvent.change(screen.getByLabelText('Target role'), {
    target: { value: 'Full Stack Developer' },
  });
  fireEvent.change(screen.getByLabelText('Interview language'), {
    target: { value: 'HINGLISH' },
  });
  fireEvent.change(screen.getByLabelText('Experience level'), {
    target: { value: 'MID' },
  });

  shouldFailCreate = true;
  fireEvent.click(screen.getByRole('button', { name: 'Create profile' }));
  expect(await screen.findByText('Duplicate profile exists')).toBeInTheDocument();

  shouldFailCreate = false;
  fireEvent.click(screen.getByRole('button', { name: 'Create profile' }));
  expect(await screen.findByText('Full Stack Developer')).toBeInTheDocument();
});

it('allows selecting a resume and shows error recovery when dashboard fails to load', async () => {
  signIn(true);
  let failDash = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        if (failDash) {
          return {
            status: 500,
            json: async () => ({
              success: false,
              error: { code: 'ERR', message: 'Boom' },
            }),
          };
        }
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [],
              resumes: [
                {
                  id: resumeId,
                  title: 'Node Resume',
                  targetRole: 'Backend Engineer',
                  isDefault: true,
                  activeVersionId: '880e8400-e29b-41d4-a716-446655440000',
                  updatedAt: new Date().toISOString(),
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              stats: {
                profileCount: 0,
                questionSetCount: 0,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewPage />);
  expect(await screen.findByText('Interview workspace unavailable')).toBeInTheDocument();
  failDash = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('option', { name: 'Node Resume (Default)' })).toBeInTheDocument();
});

it('runs resume intelligence analysis, displays learning vs demonstrated skills, and saves user corrections separately', async () => {
  signIn(true);
  const profileId = '990e8400-e29b-41d4-a716-446655440000';
  let analyzed = false;
  let correctionsSaved: Record<string, unknown> | null = null;

  const sampleIntel = {
    parserVersion: 'intel-v1',
    normalizationVersion: 'norm-v1',
    analysisMode: 'DETERMINISTIC_REUSE',
    analyzedAt: new Date().toISOString(),
    targetRoles: ['Backend Engineer'],
    professionalSummary: 'Original extracted backend summary.',
    categorizedSkills: {
      languages: ['TypeScript'],
      frameworks: ['Node.js'],
      databases: ['Redis'],
      cloudPlatforms: [],
      tools: ['Kubernetes'],
      other: [],
    },
    technologyEvidence: [
      {
        name: 'Redis',
        canonicalKey: 'redis',
        category: 'DATABASE',
        evidenceType: 'PROJECT',
        evidence: 'Referenced in project "RateGuard": Distributed rate limiting',
        proficiency: 'DEMONSTRATED',
        confidence: 0.85,
        source: 'RESUME',
        isLearningOnly: false,
      },
      {
        name: 'Kubernetes',
        canonicalKey: 'kubernetes',
        category: 'TOOL',
        evidenceType: 'SELF_REPORTED',
        evidence: 'Listed as learning/beginner: currently learning Kubernetes',
        proficiency: 'LEARNING',
        confidence: 0.65,
        source: 'RESUME',
        isLearningOnly: true,
      },
    ],
    education: [
      {
        institution: 'NITK',
        degree: 'B.Tech',
        fieldOfStudy: 'CS',
        period: '2019 – 2023',
      },
    ],
    certifications: [],
    employmentHistory: [
      {
        company: 'Acme',
        title: 'Backend Engineer',
        period: '2024 – Present',
        durationMonths: 12,
        isInternship: false,
        bullets: ['Built APIs'],
      },
    ],
    internships: [],
    relevantExperienceMonths: 12,
    achievements: ['Cut API p95 by 35%'],
    projects: [
      {
        id: 'proj-1-rateguard',
        title: 'RateGuard',
        purpose: 'Distributed rate limiting gateway.',
        technicalStack: ['Redis', 'Node.js'],
        candidateContribution: 'Designed Redis Lua limiter.',
        architectureEvidence: ['Caching / asynchronous queue processing'],
        technicalChallenges: [],
        statedOutcomes: [],
        possibleInterviewTopics: ['Redis caching, key TTL & fallback when unavailable'],
        missingImplementationDetails: [
          'Missing quantified performance, latency, or user impact metrics',
        ],
        evidenceSource: 'RESUME',
      },
    ],
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [
                {
                  id: profileId,
                  resumeId,
                  resumeVersionId: null,
                  targetRole: 'Backend Engineer',
                  preferredLanguage: 'ENGLISH',
                  preferredDifficulty: 'INTERMEDIATE',
                  experienceLevel: 'MID',
                  analysisVersion: 1,
                  structuredProfile: {
                    resumeTitle: 'Backend Resume',
                    resumeVersionNumber: 1,
                    hasParsedResume: true,
                    skillCount: 2,
                    highlightedSkills: ['Redis', 'Kubernetes'],
                  },
                  intelligence: analyzed ? sampleIntel : null,
                  userCorrections: correctionsSaved,
                  lastAnalyzedAt: analyzed ? new Date().toISOString() : null,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
              resumes: [
                {
                  id: resumeId,
                  title: 'Backend Resume',
                  targetRole: 'Backend Engineer',
                  isDefault: true,
                  activeVersionId: null,
                  updatedAt: new Date().toISOString(),
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              stats: {
                profileCount: 1,
                questionSetCount: 0,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (url.endsWith('/interview/profile/analyze') && init?.method === 'POST') {
        analyzed = true;
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              cached: false,
              profile: {
                id: profileId,
                resumeId,
                resumeVersionId: null,
                targetRole: 'Backend Engineer',
                preferredLanguage: 'ENGLISH',
                preferredDifficulty: 'INTERMEDIATE',
                experienceLevel: 'MID',
                analysisVersion: 1,
                structuredProfile: null,
                intelligence: sampleIntel,
                userCorrections: null,
                lastAnalyzedAt: new Date().toISOString(),
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            },
          }),
        };
      }
      if (url.endsWith(`/interview/profile/${profileId}/corrections`) && init?.method === 'PATCH') {
        correctionsSaved = {
          ...(JSON.parse(String(init.body)) as Record<string, unknown>),
          updatedAt: new Date().toISOString(),
        };
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              id: profileId,
              resumeId,
              resumeVersionId: null,
              targetRole: 'Backend Engineer',
              preferredLanguage: 'ENGLISH',
              preferredDifficulty: 'INTERMEDIATE',
              experienceLevel: 'MID',
              analysisVersion: 1,
              structuredProfile: null,
              intelligence: sampleIntel,
              userCorrections: correctionsSaved,
              lastAnalyzedAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewPage />);
  fireEvent.click(await screen.findByRole('button', { name: /Analyze resume intelligence/i }));

  expect(await screen.findByText('Fresh analysis completed')).toBeInTheDocument();
  expect(screen.getByText('RateGuard')).toBeInTheDocument();
  expect(screen.getByText('LEARNING')).toBeInTheDocument();
  expect(screen.getByText('DEMONSTRATED')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Review & correct/i }));
  fireEvent.change(screen.getByDisplayValue('Original extracted backend summary.'), {
    target: { value: 'Candidate revised summary focusing on Redis.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save corrections' }));

  expect(await screen.findByText('User corrections active')).toBeInTheDocument();
  expect(screen.getByText('Candidate revised summary focusing on Redis.')).toBeInTheDocument();
});

it('supports InterviewQuestionsPage filtering, reveal guidance, bookmark/practiced toggles, resume grouping, and regeneration', async () => {
  signIn(true);
  const profileId = '770e8400-e29b-41d4-a716-446655440000';
  const questionId = '880e8400-e29b-41d4-a716-446655440001';
  const questionSetId = '990e8400-e29b-41d4-a716-446655440001';

  let bookmarked = false;
  let practiced = false;
  let generatedCount = 0;
  let questionsListCalls: string[] = [];

  const baseQuestion = () => ({
    id: questionId,
    questionSetId,
    resumeId,
    resumeTitle: 'Backend Engineer Resume',
    questionText: 'How does Redis prevent duplicate background job execution in RateGuard?',
    category: 'PROJECT',
    questionGroup: 'PROJECT_IMPLEMENTATION',
    topic: 'Redis',
    difficulty: 'INTERMEDIATE',
    expectedConcepts: ['Idempotency key', 'Atomic SET NX'],
    followUpQuestions: ['What happens if Redis restarts mid-job?'],
    evidenceReferences: [{ sourceType: 'RESUME_PROJECT', label: 'RateGuard' }],
    answerGuidance: ['Reference atomic lock acquisition and idempotent database writes.'],
    estimatedAnswerSeconds: 120,
    questionOrder: 1,
    isBookmarked: bookmarked,
    practicedAt: practiced ? new Date().toISOString() : null,
    practiceCount: practiced ? 1 : 0,
    createdAt: new Date().toISOString(),
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [
                {
                  id: profileId,
                  resumeId,
                  resumeTitle: 'Backend Engineer Resume',
                  resumeVersionId: null,
                  targetRole: 'Backend Engineer',
                  preferredLanguage: 'ENGLISH',
                  preferredDifficulty: 'INTERMEDIATE',
                  experienceLevel: 'MID',
                  analysisVersion: 1,
                  structuredProfile: null,
                  intelligence: {
                    analysisVersion: 1,
                    targetRoles: ['Backend Engineer'],
                    professionalSummary: 'Built Redis rate limiters.',
                    relevantExperienceMonths: 24,
                    skills: [],
                    education: [],
                    certifications: [],
                    projects: [
                      {
                        id: 'proj-1',
                        title: 'RateGuard',
                        purpose: 'Distributed API rate limiter',
                        technicalStack: ['Node.js', 'Redis'],
                        contribution: 'Implemented Redis Lua limiter',
                        architectureEvidence: ['Atomic Lua scripts'],
                        challenges: ['Clock drift'],
                        outcomes: ['Sub-5ms checks'],
                        interviewTopics: ['Redis'],
                        missingDetails: [],
                      },
                    ],
                    internships: [],
                    employmentHistory: [],
                    achievements: [],
                  },
                  userCorrections: null,
                  lastAnalyzedAt: new Date().toISOString(),
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
              resumes: [
                {
                  id: resumeId,
                  title: 'Backend Engineer Resume',
                  targetRole: 'Backend Engineer',
                  isDefault: true,
                  activeVersionId: null,
                  updatedAt: new Date().toISOString(),
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              counts: {
                profileCount: 1,
                questionSetCount: 1,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (url.includes('/interview/questions?') || url.endsWith('/interview/questions')) {
        questionsListCalls.push(url);
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: [baseQuestion()],
              topics: ['Redis'],
              resumes: [{ id: resumeId, title: 'Backend Engineer Resume' }],
              page: 1,
              limit: 20,
              total: 1,
              hasMore: false,
            },
          }),
        };
      }
      if (url.endsWith(`/interview/questions/${questionId}`) && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          isBookmarked?: boolean;
          practiced?: boolean;
        };
        if (typeof body.isBookmarked === 'boolean') bookmarked = body.isBookmarked;
        if (typeof body.practiced === 'boolean') practiced = body.practiced;
        return {
          status: 200,
          json: async () => ({ success: true, data: baseQuestion() }),
        };
      }
      if (url.endsWith('/interview/questions/generate') && init?.method === 'POST') {
        generatedCount += 1;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: {
              questionSet: {
                id: questionSetId,
                interviewProfileId: profileId,
                jobId: null,
                resumeId,
                resumeVersionId: null,
                focusGroup: 'PROJECT_IMPLEMENTATION',
                projectId: 'proj-1',
                title: 'RateGuard Deep Questions',
                category: 'PROJECT',
                difficulty: 'INTERMEDIATE',
                generationMode: 'DETERMINISTIC',
                schemaVersion: 1,
                questionCount: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              questions: [baseQuestion()],
              cached: false,
              aiPersonalized: false,
              creditCharged: 0,
              fallbackReason: null,
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewQuestionsPage />);

  expect(
    await screen.findByText(
      'How does Redis prevent duplicate background job execution in RateGuard?',
    ),
  ).toBeInTheDocument();

  // Reveal & hide answer guidance
  fireEvent.click(screen.getByRole('button', { name: /Show answer guidance/i }));
  expect(
    screen.getByText('Reference atomic lock acquisition and idempotent database writes.'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Hide answer guidance/i }));
  expect(
    screen.queryByText('Reference atomic lock acquisition and idempotent database writes.'),
  ).not.toBeInTheDocument();

  // Toggle bookmark & mark as practiced
  fireEvent.click(screen.getByRole('button', { name: /Bookmark question/i }));
  expect(await screen.findByRole('button', { name: /Remove bookmark/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Mark as practiced/i }));
  expect(await screen.findByText('Practiced (1)')).toBeInTheDocument();

  // Group by resume view
  fireEvent.click(await screen.findByRole('button', { name: 'Search and filter questions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Group by resume' }));
  expect(screen.getByText(/Resume group: Backend Engineer Resume \(1\)/i)).toBeInTheDocument();

  // Filter unanswered + search updates query URL
  fireEvent.change(screen.getByLabelText('Search questions'), {
    target: { value: 'Redis' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Practice unanswered' }));
  await waitFor(() => {
    expect(
      questionsListCalls.some(
        (u) => u.includes('search=Redis') && u.includes('unansweredOnly=true'),
      ),
    ).toBe(true);
  });

  // Regenerate another permitted set
  fireEvent.click(screen.getByRole('button', { name: /Generate another permitted set/i }));
  expect(
    await screen.findByText(/Generated 1 grounded questions \(0 credits used\)\./i),
  ).toBeInTheDocument();
  expect(generatedCount).toBe(1);
});

it('renders job skill-gap preparation report, generates targeted questions, supports manual JD form, and shows Prepare for Interview on matches', async () => {
  signIn(true);
  const jobId = '440e8400-e29b-41d4-a716-446655440000';
  const qSetId = '990e8400-e29b-41d4-a716-446655440010';
  const qId = '880e8400-e29b-41d4-a716-446655440010';
  let hasGeneratedSet = false;
  let manualSubmitted = false;

  const buildReport = () => ({
    job: {
      id: jobId,
      title: 'Backend Engineer',
      companyName: 'Razorpay',
      location: 'Bengaluru, India',
      sourcePlatform: 'GREENHOUSE',
      jobUrl: 'https://example.org/jobs/razorpay',
      applyUrl: 'https://example.org/jobs/razorpay/apply',
      experienceLabel: '2-4 years',
      isExpired: false,
      isPrivateImport: false,
    },
    selectedResume: {
      id: resumeId,
      title: 'Backend Resume',
      targetRole: 'Backend Engineer',
    },
    availableResumes: [
      {
        id: resumeId,
        title: 'Backend Resume',
        targetRole: 'Backend Engineer',
        isDefault: true,
        activeVersionId: null,
        updatedAt: new Date().toISOString(),
      },
    ],
    matchSummary: {
      score: 78,
      skillMatchPct: 75,
      recommendation: 'GOOD_MATCH',
      matchedSkills: ['Node.js', 'PostgreSQL', 'Redis'],
      missingSkills: ['Kafka'],
      whyMatched: ['Matched 3 of 4 skills (75%): Node.js, PostgreSQL, Redis'],
      scoreBreakdown: {
        skills: 75,
        role: 100,
        experience: 100,
        location: 100,
        salary: null,
        recency: 90,
      },
    },
    logisticsNotes: [
      {
        dimension: 'LOCATION',
        status: 'ALIGNED',
        summary: 'Location & work mode (Bengaluru, India) align with your preferences.',
      },
      {
        dimension: 'SALARY',
        status: 'UNKNOWN',
        summary: 'Compensation range not listed on this posting.',
      },
      {
        dimension: 'EXPERIENCE',
        status: 'ALIGNED',
        summary: 'Job mentions 2-4 years; background alignment verified.',
      },
    ],
    jobRequirements: ['Build reliable Node.js and PostgreSQL APIs'],
    strongEvidence: [
      {
        name: 'Node.js',
        canonicalKey: 'node.js',
        evidence: 'Built payment APIs using Node.js.',
        status: 'STRONG_EVIDENCE',
        note: 'Strong evidence on resume.',
      },
    ],
    needsRevision: [
      {
        name: 'Redis',
        canonicalKey: 'redis',
        evidence: 'Listed as learning-stage knowledge.',
        status: 'NEEDS_REVISION',
        note: 'Revise fundamentals before interviewing.',
      },
    ],
    requiresClarification: [],
    missingEvidence: [
      {
        name: 'Kafka',
        canonicalKey: 'kafka',
        evidence: 'No direct evidence found in the selected resume.',
        status: 'MISSING_EVIDENCE',
        note: 'Not evidenced yet.',
      },
    ],
    relevantProjects: [
      {
        id: 'proj-1',
        title: 'RateGuard',
        purpose: 'Distributed API limiter',
        matchedTechnologies: ['Node.js', 'Redis'],
        relevantTopics: ['Rate limiting'],
        talkingPoints: ['Used atomic Redis scripts'],
      },
    ],
    likelyTechnicalTopics: [
      'Node.js',
      'Redis (revision)',
      'Kafka (fundamentals & conceptual comparison)',
    ],
    recommendedPreparationOrder: [
      'Lock in strengths: Node.js',
      'Revise Redis',
      'Review Kafka fundamentals',
    ],
    suggestedStudyResources: [
      {
        topic: 'Kafka',
        priority: 'MEDIUM',
        reason: 'Missing evidence on resume.',
        focusPoints: ['Partitions and idempotent consumers'],
      },
    ],
    linkedQuestionSet: hasGeneratedSet
      ? {
          id: qSetId,
          interviewProfileId: null,
          jobId,
          resumeId,
          resumeVersionId: null,
          focusGroup: 'TECHNICAL_FUNDAMENTALS',
          projectId: null,
          title: 'Backend Engineer · Prep Set',
          category: 'JOB_SPECIFIC',
          difficulty: 'INTERMEDIATE',
          generationMode: 'DETERMINISTIC',
          schemaVersion: 1,
          questionCount: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
      : null,
    potentialQuestions: hasGeneratedSet
      ? [
          {
            id: qId,
            questionSetId: qSetId,
            resumeId,
            resumeTitle: 'Backend Resume',
            questionText: 'How would Kafka compare to queues you implemented with Redis?',
            category: 'JOB_SPECIFIC',
            questionGroup: 'TECHNICAL_FUNDAMENTALS',
            topic: 'Kafka (Gap prep)',
            difficulty: 'BEGINNER',
            expectedConcepts: ['Log compaction', 'Consumer groups'],
            followUpQuestions: [],
            evidenceReferences: [
              {
                sourceType: 'JOB_REQUIREMENT',
                label: 'Kafka required for Backend Engineer',
              },
            ],
            answerGuidance: [
              'Connect Redis list/stream experience conceptually to Kafka consumer offsets.',
            ],
            estimatedAnswerSeconds: 90,
            questionOrder: 1,
            isBookmarked: false,
            practicedAt: null,
            practiceCount: 0,
            createdAt: new Date().toISOString(),
          },
        ]
      : [],
    resumesAnalyzed: true,
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [],
              resumes: [
                {
                  id: resumeId,
                  title: 'Backend Resume',
                  targetRole: 'Backend Engineer',
                  isDefault: true,
                  activeVersionId: null,
                  updatedAt: new Date().toISOString(),
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              stats: {
                profileCount: 0,
                questionSetCount: 0,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (url.includes(`/interview/jobs/${jobId}/prep`) && init?.method === 'POST') {
        hasGeneratedSet = true;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: {
              report: buildReport(),
              cached: false,
              aiPersonalized: false,
              creditCharged: 0,
              fallbackReason: null,
            },
          }),
        };
      }
      if (url.includes(`/interview/jobs/${jobId}/prep`)) {
        return {
          status: 200,
          json: async () => ({ success: true, data: buildReport() }),
        };
      }
      if (url.endsWith('/interview/jobs/manual') && init?.method === 'POST') {
        manualSubmitted = true;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: { jobId, report: buildReport() },
          }),
        };
      }
      if (url.endsWith('/matches/summary')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              totalMatched: 1,
              strongMatchCount: 1,
              goodMatchCount: 0,
              averageScore: 78,
              lastComputedAt: new Date().toISOString(),
              preferredMinimum: 65,
              availableJobs: 1,
              hasCandidateEvidence: true,
              aiEnabled: false,
              creditsRemaining: 3,
            },
          }),
        };
      }
      if (url.endsWith('/resumes')) {
        return { status: 200, json: async () => ({ success: true, data: [] }) };
      }
      if (url.includes('/matches?')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              minScore: 65,
              items: [
                {
                  id: '330e8400-e29b-41d4-a716-446655440000',
                  jobId,
                  userId,
                  score: 78,
                  skillMatchPct: 75,
                  matchedSkills: ['Node.js', 'PostgreSQL', 'Redis'],
                  missingSkills: ['Kafka'],
                  experienceMatch: true,
                  locationMatch: true,
                  salaryMatch: false,
                  explanation: 'Matched 3 skills.',
                  recommendation: 'GOOD_MATCH',
                  engineMode: 'DETERMINISTIC_FALLBACK',
                  computedAt: new Date().toISOString(),
                  isSaved: false,
                  job: {
                    id: jobId,
                    externalId: '1',
                    title: 'Backend Engineer',
                    companyName: 'Razorpay',
                    companySlug: 'razorpay',
                    companyWebsite: null,
                    location: 'Bengaluru, India',
                    salaryMin: null,
                    salaryMax: null,
                    salaryCurrency: null,
                    employmentType: null,
                    experienceLevel: null,
                    description: 'Node.js role',
                    skills: ['Node.js', 'Kafka'],
                    requirements: [],
                    postedAt: null,
                    jobUrl: 'https://example.org/jobs/razorpay',
                    applyUrl: 'https://example.org/jobs/razorpay/apply',
                    sourcePlatform: 'GREENHOUSE',
                    atsIdentifier: 'razorpay',
                    isExpired: false,
                    isSaved: false,
                  },
                },
              ],
              total: 1,
              page: 1,
              limit: 6,
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  // 1. Job Prep detail report & question generation
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[`/interview/jobs/${jobId}`]}>
      <QueryClientProvider client={qc}>
        <Routes>
          <Route path="/interview/jobs/:jobId" element={<InterviewJobPrepPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  expect(await screen.findByText('Razorpay')).toBeInTheDocument();
  expect(screen.getByText('78%')).toBeInTheDocument();
  expect(screen.getByText('RateGuard')).toBeInTheDocument();
  expect(screen.getByText('Strong evidence')).toBeInTheDocument();
  expect(screen.getByText('Missing evidence')).toBeInTheDocument();
  expect(screen.getByText(/Separate from Technical Competency/i)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Generate targeted questions/i }));
  expect(
    await screen.findByText('How would Kafka compare to queues you implemented with Redis?'),
  ).toBeInTheDocument();

  cleanup();

  // 2. Manual JD submission on /interview/jobs -> routes to /interview/jobs/:jobId
  const qc2 = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <MemoryRouter initialEntries={['/interview/jobs']}>
      <QueryClientProvider client={qc2}>
        <Routes>
          <Route path="/interview/jobs" element={<InterviewJobPrepPage />} />
          <Route path="/interview/jobs/:jobId" element={<InterviewJobPrepPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  fireEvent.change(await screen.findByLabelText('Job title'), {
    target: { value: 'Platform Backend Engineer' },
  });
  fireEvent.change(screen.getByLabelText('Company'), {
    target: { value: 'Razorpay' },
  });
  fireEvent.change(screen.getByLabelText('Job description'), {
    target: {
      value: 'Build resilient APIs with Node.js, PostgreSQL, Redis, and Kafka pipelines.',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: /Analyze JD & prepare/i }));
  await waitFor(() => expect(manualSubmitted).toBe(true));
  expect(await screen.findByText('78%')).toBeInTheDocument();

  cleanup();

  // 3. MatchesPage shows Prepare for Interview button when prepEnabled=true
  renderWithClient(<MatchesPage />);
  const prepLink = await screen.findByRole('link', {
    name: 'Prepare for Interview',
  });
  expect(prepLink).toHaveAttribute('href', `/interview/jobs/${jobId}`);
});

it('supports InterviewLibraryPage note creation, RAG citation search, empty-search state, and save/reindex/delete', async () => {
  signIn(true);
  const docId = '220e8400-e29b-41d4-a716-446655440001';
  const chunkId = '220e8400-e29b-41d4-a716-446655440002';
  let isSaved = false;
  let version = 1;
  let deleted = false;
  let docsCount = 0;

  const docObj = () => ({
    id: docId,
    isOwner: true,
    visibility: 'PRIVATE',
    sourceType: 'NOTES',
    title: 'Redis Distributed Locks Notes',
    topic: 'Redis',
    originalFileName: null,
    videoId: 'vid-redis-01',
    contentVersion: version,
    chunkCount: 2,
    embeddingModel: null,
    embeddingDim: null,
    isSaved,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: true,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (
        url.endsWith('/interview/library/documents') &&
        (!init?.method || init.method === 'GET')
      ) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              documents: docsCount > 0 && !deleted ? [docObj()] : [],
              topics: docsCount > 0 && !deleted ? ['Redis'] : [],
              maxFileSizeMb: 4,
              retrievalMode: 'keyword',
              ragEnabled: true,
            },
          }),
        };
      }
      if (url.endsWith('/interview/library/documents') && init?.method === 'POST') {
        docsCount = 1;
        deleted = false;
        return {
          status: 201,
          json: async () => ({ success: true, data: docObj() }),
        };
      }
      if (url.endsWith('/interview/library/search') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { query: string };
        if (body.query.includes('unknown-topic')) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                query: body.query,
                retrievalMode: 'keyword',
                items: [],
                found: false,
                message: 'No indexed source matched your query.',
              },
            }),
          };
        }
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              query: body.query,
              retrievalMode: 'keyword',
              found: true,
              message: 'Found 1 relevant excerpt with verified source citations.',
              items: [
                {
                  documentId: docId,
                  chunkId,
                  title: 'Redis Distributed Locks Notes',
                  topic: 'Redis',
                  sourceType: 'TRANSCRIPT',
                  visibility: 'PRIVATE',
                  pageNumber: null,
                  videoId: 'vid-redis-01',
                  startSeconds: 65,
                  endSeconds: 95,
                  sectionTitle: null,
                  embeddingModel: null,
                  embeddingDim: null,
                  contentVersion: version,
                  locationLabel: '01:05 - 01:35',
                  score: 0.92,
                  excerpt: 'Use monotonic fencing tokens alongside SET NX EX leases.',
                },
              ],
            },
          }),
        };
      }
      if (url.endsWith(`/interview/library/documents/${docId}/save`)) {
        isSaved = init?.method === 'POST';
        return {
          status: 200,
          json: async () => ({ success: true, data: docObj() }),
        };
      }
      if (url.endsWith(`/interview/library/documents/${docId}/reindex`)) {
        version += 1;
        return {
          status: 200,
          json: async () => ({ success: true, data: docObj() }),
        };
      }
      if (url.endsWith(`/interview/library/documents/${docId}`) && init?.method === 'DELETE') {
        deleted = true;
        return {
          status: 200,
          json: async () => ({ success: true, data: { deletedId: docId } }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewLibraryPage />);
  expect(await screen.findByText(/Learning Library & RAG Retrieval/i)).toBeInTheDocument();

  // Add private study note
  fireEvent.click(await screen.findByRole('button', { name: 'Add notes or upload documents' }));
  fireEvent.change(screen.getByLabelText('Note title'), {
    target: { value: 'Redis Distributed Locks Notes' },
  });
  fireEvent.change(screen.getByLabelText('Study note content'), {
    target: {
      value: 'Use monotonic fencing tokens alongside SET NX EX leases.',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: /Index study note/i }));
  expect(await screen.findByText(/Indexed "Redis Distributed Locks Notes"/i)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Search library and citations' }));
  // Search matching citation -> shows timestamp & score
  fireEvent.change(screen.getByLabelText('Search knowledge library'), {
    target: { value: 'fencing tokens' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Search sources/i }));
  expect(await screen.findByText('01:05 - 01:35')).toBeInTheDocument();
  expect(screen.getByText(/Video: vid-redis-01/i)).toBeInTheDocument();
  expect(screen.getByText(/Relevance 92%/i)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  // Save, Reindex, and Delete document
  fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
  expect(await screen.findByRole('button', { name: /^Saved$/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Reindex/i }));
  expect(await screen.findByText(/v2/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Search library and citations' }));
  // Search unmatched term shows explicit empty notice
  fireEvent.change(screen.getByLabelText('Search knowledge library'), {
    target: { value: 'unknown-topic' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Search sources/i }));
  expect(await screen.findByText(/No indexed source matched "unknown-topic"/i)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Delete/i }));
  expect(await screen.findByText(/No learning documents indexed yet/i)).toBeInTheDocument();
});

it('supports InterviewProjectsPage 15-section deep dive, Hinglish/Technical switching, manual entry, and deletion', async () => {
  signIn(true);
  const profileId = '770e8400-e29b-41d4-a716-446655440000';
  const guideId = '110e8400-e29b-41d4-a716-446655440009';
  let hasGuide = false;

  const sectionKeys = [
    'PROJECT_INTRODUCTION',
    'PROBLEM_STATEMENT',
    'PROPOSED_SOLUTION',
    'CANDIDATE_CONTRIBUTION',
    'ARCHITECTURE',
    'TECHNOLOGY_CHOICES',
    'DATABASE_DESIGN',
    'API_DESIGN',
    'AUTHENTICATION',
    'SECURITY',
    'PERFORMANCE',
    'DEPLOYMENT',
    'TECHNICAL_CHALLENGES',
    'SCALABILITY',
    'FUTURE_IMPROVEMENTS',
  ] as const;

  const sampleGuide = {
    id: guideId,
    interviewProfileId: profileId,
    projectKey: 'extracted:proj-1',
    projectTitle: 'VaultLedger',
    isManual: false,
    repositoryUrl: null,
    technicalStack: ['Node.js', 'PostgreSQL', 'Redis'],
    generationMode: 'DETERMINISTIC',
    sections: sectionKeys.map((key, idx) => ({
      key,
      title: `${idx + 1}. ${key.replace(/_/g, ' ')}`,
      isFutureProposal: key === 'FUTURE_IMPROVEMENTS',
      groundedInSource: key !== 'FUTURE_IMPROVEMENTS',
      content:
        key === 'FUTURE_IMPROVEMENTS'
          ? 'Proposed future observability enhancements only.'
          : `Grounded explanation for ${key}.`,
      bulletPoints: ['Fact point 1'],
    })),
    explainScripts: [
      {
        style: 'SIMPLE_ENGLISH',
        intro30Seconds: 'Simple 30s intro of VaultLedger.',
        intro60Seconds: 'Simple 60s intro of VaultLedger.',
        explanation2Minutes: 'Simple 2m explanation.',
        detailedArchitecture: 'Simple architecture walkthrough.',
      },
      {
        style: 'TECHNICAL_ENGLISH',
        intro30Seconds: 'Technical 30s intro.',
        intro60Seconds: 'Technical 60s intro.',
        explanation2Minutes: 'Technical 2m explanation.',
        detailedArchitecture: 'Technical architecture walkthrough.',
      },
      {
        style: 'HINGLISH',
        intro30Seconds: 'Maine VaultLedger project banaya hai.',
        intro60Seconds: 'Hinglish 60s intro: VaultLedger mein PostgreSQL aur Redis use hua.',
        explanation2Minutes: 'Hinglish 2m detail.',
        detailedArchitecture: 'Hinglish architecture breakdown.',
      },
    ],
    defenseQuestions: [
      {
        angle: 'TRADEOFFS',
        question: 'Why combine Redis idempotency keys with PostgreSQL locks?',
        whyAsked: 'Checks distributed consistency reasoning.',
        answerApproach: ['Explain defense-in-depth between cache lease and DB constraint.'],
        followUps: ['What happens during a Redis restart?'],
      },
    ],
    frequentlyAskedQuestions: [
      {
        question: 'Describe your role in VaultLedger.',
        suggestedStructure: 'Problem -> Personal work -> Result.',
      },
    ],
    futureImprovementsNote: 'Future improvements are proposed ideas only—never completed work.',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/projects') && (!init?.method || init.method === 'GET')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              extractedProjects: [
                {
                  profileId,
                  resumeTitle: 'Backend Resume',
                  project: {
                    id: 'proj-1',
                    title: 'VaultLedger',
                    purpose: 'Atomic wallet transfers',
                    technicalStack: ['Node.js', 'PostgreSQL', 'Redis'],
                    candidateContribution: 'Implemented transfer locks',
                    architectureEvidence: ['Outbox transactions'],
                    technicalChallenges: ['Concurrent debits'],
                    statedOutcomes: ['Zero duplicate transfers in CI'],
                    possibleInterviewTopics: ['Transactions'],
                    missingImplementationDetails: [],
                    evidenceSource: 'RESUME',
                  },
                },
              ],
              guides: hasGuide ? [sampleGuide] : [],
            },
          }),
        };
      }
      if (url.endsWith('/interview/projects') && init?.method === 'POST') {
        hasGuide = true;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: {
              guide: sampleGuide,
              cached: false,
              aiPersonalized: false,
              creditCharged: 0,
              fallbackReason: null,
            },
          }),
        };
      }
      if (url.endsWith(`/interview/projects/${guideId}`) && init?.method === 'DELETE') {
        hasGuide = false;
        return {
          status: 200,
          json: async () => ({ success: true, data: { deletedId: guideId } }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewProjectsPage />);

  expect(await screen.findByText(/Project Deep Dive & Explain My Project/i)).toBeInTheDocument();
  expect(await screen.findByRole('option', { name: /VaultLedger/i })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Generate deep dive/i }));

  expect(await screen.findByText('Simple 60s intro of VaultLedger.')).toBeInTheDocument();
  expect(screen.getByText('Proposed — Not Built')).toBeInTheDocument();

  // Switch Explain style to Hinglish & format to 30s Intro
  fireEvent.click(screen.getByRole('button', { name: 'Hinglish' }));
  expect(
    screen.getByText('Hinglish 60s intro: VaultLedger mein PostgreSQL aur Redis use hua.'),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '30s Intro' }));
  expect(screen.getByText('Maine VaultLedger project banaya hai.')).toBeInTheDocument();

  // Delete saved guide cleanly
  fireEvent.click(screen.getByRole('button', { name: 'Delete VaultLedger' }));
  expect(await screen.findByText(/No project deep-dive guides saved yet/i)).toBeInTheDocument();
});

it('configures and runs an interactive mock interview with follow-up prompt, pause/resume, and end summary', async () => {
  signIn(true);
  const profileId = '770e8400-e29b-41d4-a716-446655440000';
  const sessionId = '880e8400-e29b-41d4-a716-446655440000';
  const qSetId = '990e8400-e29b-41d4-a716-446655440000';
  const q1Id = 'aa0e8400-e29b-41d4-a716-446655440001';
  const turn1Id = 'bb0e8400-e29b-41d4-a716-446655440001';
  const turn2Id = 'bb0e8400-e29b-41d4-a716-446655440002';
  const now = new Date().toISOString();

  let currentSession = {
    id: sessionId,
    questionSetId: qSetId,
    interviewProfileId: profileId,
    resumeId,
    jobId: null,
    status: 'IN_PROGRESS',
    interviewType: 'MIXED',
    language: 'ENGLISH',
    difficulty: 'INTERMEDIATE',
    targetRole: 'Backend Developer',
    companyName: 'Razorpay',
    targetQuestionCount: 3,
    durationMinutes: 20,
    currentQuestionPosition: 0,
    sessionVersion: 1,
    turnCount: 1,
    summaryFeedback: null as string | null,
    startedAt: now,
    completedAt: null as string | null,
    createdAt: now,
    updatedAt: now,
    turns: [
      {
        id: turn1Id,
        interviewSessionId: sessionId,
        questionId: q1Id,
        turnNumber: 1,
        turnKind: 'PRIMARY',
        questionText: 'How did you use Redis in your backend project?',
        topic: 'Redis',
        expectedConcepts: ['Caching', 'Failure handling'],
        candidateAnswer: null as string | null,
        isSkipped: false,
        feedbackSummary: null as string | null,
        submittedAt: null as string | null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeTurn: {
      id: turn1Id,
      interviewSessionId: sessionId,
      questionId: q1Id,
      turnNumber: 1,
      turnKind: 'PRIMARY',
      questionText: 'How did you use Redis in your backend project?',
      topic: 'Redis',
      expectedConcepts: ['Caching', 'Failure handling'],
      candidateAnswer: null as string | null,
      isSkipped: false,
      feedbackSummary: null as string | null,
      submittedAt: null as string | null,
      createdAt: now,
      updatedAt: now,
    } as Record<string, unknown> | null,
  };

  let created = false;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [],
              resumes: [
                {
                  id: resumeId,
                  title: 'Priya Backend Resume',
                  parseStatus: 'PARSED',
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              stats: {
                profileCount: 0,
                questionSetCount: 0,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (url.includes('/interview/sessions?')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: created ? [currentSession] : [],
              page: 1,
              limit: 20,
              total: created ? 1 : 0,
              hasMore: false,
            },
          }),
        };
      }
      if (url.endsWith('/interview/sessions') && init?.method === 'POST') {
        created = true;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: {
              session: currentSession,
              aiPersonalized: false,
              creditCharged: 0,
              fallbackReason: null,
            },
          }),
        };
      }
      if (
        url.endsWith(`/interview/sessions/${sessionId}`) &&
        (!init?.method || init.method === 'GET')
      ) {
        return {
          status: 200,
          json: async () => ({ success: true, data: currentSession }),
        };
      }
      if (url.endsWith(`/interview/sessions/${sessionId}/answer`) && init?.method === 'POST') {
        const submittedTurn = {
          ...currentSession.turns[0]!,
          candidateAnswer: 'Used Redis for cache.',
          feedbackSummary: 'Your answer is quite brief — let us probe Redis failure handling.',
          submittedAt: now,
        };
        const followUpTurn = {
          id: turn2Id,
          interviewSessionId: sessionId,
          questionId: q1Id,
          turnNumber: 2,
          turnKind: 'FOLLOW_UP',
          questionText: 'What happens in your application if Redis becomes unavailable?',
          topic: 'Redis',
          expectedConcepts: ['Failure handling'],
          candidateAnswer: null,
          isSkipped: false,
          feedbackSummary: null,
          submittedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        currentSession = {
          ...currentSession,
          sessionVersion: 2,
          turnCount: 2,
          turns: [submittedTurn, followUpTurn],
          activeTurn: followUpTurn,
        };
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              session: currentSession,
              submittedTurn,
              followUpTriggered: true,
              idempotentReplay: false,
              completed: false,
            },
          }),
        };
      }
      if (url.endsWith(`/interview/sessions/${sessionId}/pause`) && init?.method === 'POST') {
        currentSession = {
          ...currentSession,
          status: 'PAUSED',
          sessionVersion: 3,
        };
        return {
          status: 200,
          json: async () => ({ success: true, data: currentSession }),
        };
      }
      if (url.endsWith(`/interview/sessions/${sessionId}/resume`) && init?.method === 'POST') {
        currentSession = {
          ...currentSession,
          status: 'IN_PROGRESS',
          sessionVersion: 4,
        };
        return {
          status: 200,
          json: async () => ({ success: true, data: currentSession }),
        };
      }
      if (url.endsWith(`/interview/sessions/${sessionId}/end`) && init?.method === 'POST') {
        currentSession = {
          ...currentSession,
          status: 'ABANDONED',
          sessionVersion: 5,
          activeTurn: null,
          completedAt: now,
          summaryFeedback: 'Practiced 1 response (0 skipped) across 1 topic(s).',
        };
        return {
          status: 200,
          json: async () => ({ success: true, data: currentSession }),
        };
      }
      return {
        status: 404,
        json: async () => ({ success: false, message: 'Unexpected route' }),
      };
    }),
  );

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <MemoryRouter initialEntries={['/interview/mock']}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/interview/mock" element={<InterviewMockPage />} />
          <Route path="/interview/mock/:sessionId" element={<InterviewMockPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  expect(await screen.findByText('Configure Mock Session')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Target Role'), {
    target: { value: 'Backend Developer' },
  });
  fireEvent.change(screen.getByLabelText('Company (optional)'), {
    target: { value: 'Razorpay' },
  });

  fireEvent.click(screen.getByRole('button', { name: 'Start Mock Interview' }));
  expect(
    await screen.findByRole('heading', {
      name: 'How did you use Redis in your backend project?',
    }),
  ).toBeInTheDocument();

  // Brief answer triggers follow-up question
  fireEvent.change(screen.getByLabelText(/Your answer/i), {
    target: { value: 'Used Redis for cache.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));

  expect(
    await screen.findByRole('heading', {
      name: 'What happens in your application if Redis becomes unavailable?',
    }),
  ).toBeInTheDocument();
  expect(screen.getByText('Adaptive Follow-up')).toBeInTheDocument();

  // Pause -> Resume -> End Interview
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(await screen.findByText('Mock interview paused')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
  expect(await screen.findByRole('button', { name: 'End Interview' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'End Interview' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm End' }));
  expect(
    await screen.findByText(/Practiced 1 response \(0 skipped\) across 1 topic\(s\)\./),
  ).toBeInTheDocument();
});

it('evaluates mock interview answers, supports Retry Answer, and compares previous attempts', async () => {
  signIn(true);
  const profileId = '770e8400-e29b-41d4-a716-446655440010';
  const sessionId = '880e8400-e29b-41d4-a716-446655440010';
  const turn1Id = 'bb0e8400-e29b-41d4-a716-446655440010';
  const eval1Id = 'cc0e8400-e29b-41d4-a716-446655440011';
  const eval2Id = 'cc0e8400-e29b-41d4-a716-446655440012';
  const now = new Date().toISOString();

  const attempt1 = {
    id: eval1Id,
    interviewSessionId: sessionId,
    interviewTurnId: turn1Id,
    questionId: null,
    attemptNumber: 1,
    questionText: 'Why did you use Redis alongside PostgreSQL?',
    answerSnapshot: 'Redis is fast cache.',
    rubricType: 'TECHNICAL',
    evaluationMode: 'LIMITED_DETERMINISTIC',
    score: 52,
    dimensionScores: [
      {
        dimension: 'Technical correctness',
        weightPct: 35,
        score: 55,
        rationale: 'Identified caching role accurately.',
      },
      {
        dimension: 'Concept coverage',
        weightPct: 25,
        score: 48,
        rationale: 'Covered 1 of 2 expected concepts.',
      },
    ],
    strengths: ['Addressed key concepts: Caching.'],
    missingConcepts: ['Failure handling'],
    incorrectClaims: [],
    suggestedImprovements: ['Explain PostgreSQL fallback when Redis misses or restarts.'],
    deductionReasons: ['Missed expected depth on: Failure handling.'],
    improvedAnswer:
      'Direct Summary: Explain volatile cache reads vs durable relational writes.\nTrade-offs & Failure Handling: Explicitly address Failure handling.',
    followUpQuestions: ['What happens if Redis restarts?'],
    recommendedResources: [
      {
        title: 'User Redis Study Guide',
        topic: 'Redis',
        sourceType: 'KNOWLEDGE_LIBRARY',
        documentId: 'dd0e8400-e29b-41d4-a716-446655440001',
        pageNumber: 3,
        timestampLabel: null,
        note: 'Indexed section: Failover Patterns',
      },
    ],
    isUncertain: true,
    uncertaintyNote: 'Limited deterministic feedback without external AI semantic grading.',
    creditCharged: 0,
    previousAttemptScore: null,
    scoreDelta: null,
    createdAt: now,
  };

  const attempt2 = {
    ...attempt1,
    id: eval2Id,
    attemptNumber: 2,
    answerSnapshot:
      'Redis handles TTL-bounded ephemeral lookups while PostgreSQL stores transactional writes and serves as durable fallback during eviction or restarts.',
    score: 78,
    dimensionScores: [
      {
        dimension: 'Technical correctness',
        weightPct: 35,
        score: 80,
        rationale: 'Strong trade-off and durability distinction.',
      },
      {
        dimension: 'Concept coverage',
        weightPct: 25,
        score: 76,
        rationale: 'Covered 2 of 2 expected concepts.',
      },
    ],
    missingConcepts: [],
    deductionReasons: [],
    previousAttemptScore: 52,
    scoreDelta: 26,
  };

  let sessionState: Record<string, unknown> = {
    id: sessionId,
    questionSetId: null,
    interviewProfileId: profileId,
    resumeId,
    jobId: null,
    status: 'COMPLETED',
    interviewType: 'TECHNICAL',
    language: 'ENGLISH',
    difficulty: 'INTERMEDIATE',
    targetRole: 'Backend Engineer',
    companyName: null,
    targetQuestionCount: 1,
    durationMinutes: 20,
    currentQuestionPosition: 1,
    sessionVersion: 2,
    turnCount: 1,
    summaryFeedback: 'Mock interview completed.',
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
    activeTurn: null,
    turns: [
      {
        id: turn1Id,
        interviewSessionId: sessionId,
        questionId: null,
        turnNumber: 1,
        turnKind: 'PRIMARY',
        questionText: 'Why did you use Redis alongside PostgreSQL?',
        topic: 'Redis',
        expectedConcepts: ['Caching', 'Failure handling'],
        candidateAnswer: 'Redis is fast cache.',
        isSkipped: false,
        feedbackSummary: 'Submitted.',
        latestEvaluation: null,
        evaluationAttempts: [],
        submittedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [],
              resumes: [
                {
                  id: resumeId,
                  title: 'Priya Backend Resume',
                  parseStatus: 'PARSED',
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              stats: {
                profileCount: 0,
                questionSetCount: 0,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (
        url.endsWith(`/interview/sessions/${sessionId}`) &&
        (!init?.method || init.method === 'GET')
      ) {
        return {
          status: 200,
          json: async () => ({ success: true, data: sessionState }),
        };
      }
      if (
        url.endsWith(`/interview/sessions/${sessionId}/turns/${turn1Id}/evaluate`) &&
        init?.method === 'POST'
      ) {
        const parsed = init.body ? (JSON.parse(String(init.body)) as { answer?: string }) : {};
        const isRetry = Boolean(parsed.answer);
        const evalPayload = isRetry ? attempt2 : attempt1;
        sessionState = {
          ...sessionState,
          turns: [
            {
              ...(sessionState.turns as Array<Record<string, unknown>>)[0]!,
              candidateAnswer: isRetry ? attempt2.answerSnapshot : attempt1.answerSnapshot,
              latestEvaluation: evalPayload,
              evaluationAttempts: isRetry ? [attempt1, attempt2] : [attempt1],
            },
          ],
        };
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              evaluation: evalPayload,
              previousEvaluation: isRetry ? attempt1 : null,
              session: sessionState,
              idempotentReplay: false,
              aiAssisted: false,
              creditCharged: 0,
              fallbackReason: null,
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({ success: false, message: 'Unexpected route' }),
      };
    }),
  );

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <MemoryRouter initialEntries={[`/interview/mock/${sessionId}`]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/interview/mock/:sessionId" element={<InterviewMockPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  // Trigger Attempt #1 deterministic evaluation
  fireEvent.click(await screen.findByRole('button', { name: 'Transcript and progress' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Evaluate Answer' }));
  expect(await screen.findByText('Score 52/100')).toBeInTheDocument();
  expect(screen.getByText('Limited Deterministic Feedback')).toBeInTheDocument();
  expect(screen.getByText('User Redis Study Guide')).toBeInTheDocument();

  // Retry answer for Attempt #2 and inspect previous comparison
  fireEvent.click(screen.getByRole('button', { name: 'Retry Answer' }));
  fireEvent.change(screen.getByLabelText(/Improved response attempt/i), {
    target: {
      value:
        'Redis handles TTL-bounded ephemeral lookups while PostgreSQL stores transactional writes and serves as durable fallback during eviction or restarts.',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit Retry for Evaluation' }));

  expect(await screen.findByText('Score 78/100')).toBeInTheDocument();
  expect(screen.getByText('+26 pts vs prev')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Compare Previous Attempt' }));
  expect(
    await screen.findByText(
      /Previous Attempt Comparison \(Attempt #1: 52\/100 vs Attempt #2: 78\/100\)/,
    ),
  ).toBeInTheDocument();
});

it('hides Workflow bar on /interview routes and opens Interview Prep in a dialog outside the sidebar', async () => {
  signIn(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: true,
              voiceEnabled: false,
              codingEnabled: true,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/jobs/workflow')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              resume: true,
              profile: true,
              jobs: true,
              matched: true,
              draft: false,
              review: false,
            },
          }),
        };
      }
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'ok',
            checks: { api: { status: 'up' }, database: { status: 'up' } },
          },
        }),
      };
    }),
  );

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <MemoryRouter initialEntries={['/interview']}>
      <QueryClientProvider client={client}>
        <AppShell>
          <div>Interview Body</div>
        </AppShell>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  expect(await screen.findByRole('button', { name: 'Interview Prep' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Job search progress' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Interview Prep' }));
  expect(screen.queryByLabelText('Interview Prep menu')).toBeNull();
  const subMenu = await screen.findByRole('dialog', {
    name: 'Interview Prep Studio',
  });
  expect(subMenu.closest('aside')).toBeNull();
  expect(subMenu).toHaveTextContent('Open in full view');
  expect(subMenu).toBeInTheDocument();
  expect(subMenu).toHaveTextContent('Mock Interview');
  expect(subMenu).toHaveTextContent('Study Plan');
  expect(subMenu).toHaveTextContent('Learning Library');
  expect(subMenu).toHaveTextContent('Coding');
});

it('explains with a settings link when questions fall back to protect personal data', async () => {
  signIn(true);
  const profileId = '770e8400-e29b-41d4-a716-446655440000';
  const questionId = '880e8400-e29b-41d4-a716-446655440001';
  const questionSetId = '990e8400-e29b-41d4-a716-446655440001';

  let bookmarked = false;
  let practiced = false;
  let generatedCount = 0;
  let questionsListCalls: string[] = [];

  const baseQuestion = () => ({
    id: questionId,
    questionSetId,
    resumeId,
    resumeTitle: 'Backend Engineer Resume',
    questionText: 'How does Redis prevent duplicate background job execution in RateGuard?',
    category: 'PROJECT',
    questionGroup: 'PROJECT_IMPLEMENTATION',
    topic: 'Redis',
    difficulty: 'INTERMEDIATE',
    expectedConcepts: ['Idempotency key', 'Atomic SET NX'],
    followUpQuestions: ['What happens if Redis restarts mid-job?'],
    evidenceReferences: [{ sourceType: 'RESUME_PROJECT', label: 'RateGuard' }],
    answerGuidance: ['Reference atomic lock acquisition and idempotent database writes.'],
    estimatedAnswerSeconds: 120,
    questionOrder: 1,
    isBookmarked: bookmarked,
    practicedAt: practiced ? new Date().toISOString() : null,
    practiceCount: practiced ? 1 : 0,
    createdAt: new Date().toISOString(),
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/interview/features')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              prepEnabled: true,
              aiEnabled: false,
              ragEnabled: false,
              voiceEnabled: false,
              codingEnabled: false,
              maxQuestions: 5,
              maxAnswerLength: 4000,
              maxSessionMinutes: 30,
            },
          }),
        };
      }
      if (url.endsWith('/interview/dashboard')) {
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              features: {
                prepEnabled: true,
                aiEnabled: false,
                ragEnabled: false,
                voiceEnabled: false,
                codingEnabled: false,
                maxQuestions: 5,
                maxAnswerLength: 4000,
                maxSessionMinutes: 30,
              },
              profiles: [
                {
                  id: profileId,
                  resumeId,
                  resumeTitle: 'Backend Engineer Resume',
                  resumeVersionId: null,
                  targetRole: 'Backend Engineer',
                  preferredLanguage: 'ENGLISH',
                  preferredDifficulty: 'INTERMEDIATE',
                  experienceLevel: 'MID',
                  analysisVersion: 1,
                  structuredProfile: null,
                  intelligence: {
                    analysisVersion: 1,
                    targetRoles: ['Backend Engineer'],
                    professionalSummary: 'Built Redis rate limiters.',
                    relevantExperienceMonths: 24,
                    skills: [],
                    education: [],
                    certifications: [],
                    projects: [
                      {
                        id: 'proj-1',
                        title: 'RateGuard',
                        purpose: 'Distributed API rate limiter',
                        technicalStack: ['Node.js', 'Redis'],
                        contribution: 'Implemented Redis Lua limiter',
                        architectureEvidence: ['Atomic Lua scripts'],
                        challenges: ['Clock drift'],
                        outcomes: ['Sub-5ms checks'],
                        interviewTopics: ['Redis'],
                        missingDetails: [],
                      },
                    ],
                    internships: [],
                    employmentHistory: [],
                    achievements: [],
                  },
                  userCorrections: null,
                  lastAnalyzedAt: new Date().toISOString(),
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
              resumes: [
                {
                  id: resumeId,
                  title: 'Backend Engineer Resume',
                  targetRole: 'Backend Engineer',
                  isDefault: true,
                  activeVersionId: null,
                  updatedAt: new Date().toISOString(),
                },
              ],
              recentQuestionSets: [],
              recentSessions: [],
              counts: {
                profileCount: 1,
                questionSetCount: 1,
                sessionCount: 0,
                completedSessionCount: 0,
              },
            },
          }),
        };
      }
      if (url.includes('/interview/questions?') || url.endsWith('/interview/questions')) {
        questionsListCalls.push(url);
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: [baseQuestion()],
              topics: ['Redis'],
              resumes: [{ id: resumeId, title: 'Backend Engineer Resume' }],
              page: 1,
              limit: 20,
              total: 1,
              hasMore: false,
            },
          }),
        };
      }
      if (url.endsWith(`/interview/questions/${questionId}`) && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          isBookmarked?: boolean;
          practiced?: boolean;
        };
        if (typeof body.isBookmarked === 'boolean') bookmarked = body.isBookmarked;
        if (typeof body.practiced === 'boolean') practiced = body.practiced;
        return {
          status: 200,
          json: async () => ({ success: true, data: baseQuestion() }),
        };
      }
      if (url.endsWith('/interview/questions/generate') && init?.method === 'POST') {
        generatedCount += 1;
        return {
          status: 201,
          json: async () => ({
            success: true,
            data: {
              questionSet: {
                id: questionSetId,
                interviewProfileId: profileId,
                jobId: null,
                resumeId,
                resumeVersionId: null,
                focusGroup: 'PROJECT_IMPLEMENTATION',
                projectId: 'proj-1',
                title: 'RateGuard Deep Questions',
                category: 'PROJECT',
                difficulty: 'INTERMEDIATE',
                generationMode: 'DETERMINISTIC',
                schemaVersion: 1,
                questionCount: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              questions: [baseQuestion()],
              cached: false,
              aiPersonalized: false,
              creditCharged: 0,
              fallbackReason: PRIVACY_FALLBACK_MESSAGE,
              privacyReason: 'CONSENT_REQUIRED',
            },
          }),
        };
      }
      return {
        status: 404,
        json: async () => ({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Missing' },
        }),
      };
    }),
  );

  renderWithClient(<InterviewQuestionsPage />);
  await screen.findByText('How does Redis prevent duplicate background job execution in RateGuard?');
  fireEvent.click(screen.getByRole('button', { name: 'Generate questions' }));
  const note = await screen.findByRole('note');
  expect(note).toHaveTextContent(PRIVACY_FALLBACK_MESSAGE);
  expect(screen.getByRole('link', { name: 'AI privacy settings' })).toHaveAttribute(
    'href',
    '/settings#ai-privacy',
  );
  expect(generatedCount).toBe(1);
});
