import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { ReviewDraft } from '@/components/resumes/ReviewDraft';
import InterviewJobPrepPage from './InterviewJobPrepPage';
import { JobsPage } from './JobsPage';

const uid = '550e8400-e29b-41d4-a716-446655440000';
const jobId = '550e8400-e29b-41d4-a716-446655440010';

function signIn() {
  setSession({
    user: {
      id: uid,
      fullName: 'Priya Menon',
      email: 'priya@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test-token',
  });
}

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe('Phase 36B — Tailoring diff, scorecard & job interview pack UI', () => {
  it('renders side-by-side diff, live before/after ATS card, and privacy-first share scorecard', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/compare-draft')) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                before: 52,
                after: 84,
                delta: 32,
                beforeSubScores: {
                  parseability: 100,
                  structure: 70,
                  keywords: 40,
                  impact: 50,
                  hygiene: 80,
                },
                afterSubScores: {
                  parseability: 100,
                  structure: 90,
                  keywords: 90,
                  impact: 75,
                  hygiene: 90,
                },
                movedKeywords: [{ skill: 'Redis', priority: 'required', from: 'missing', to: 'present' }],
                reasons: ['Moved 1 job keyword (Redis) into evidenced resume content.'],
                jobTitle: 'Backend Engineer',
                companyName: 'Acme India',
                matchedSkillsTop3: ['Node.js', 'PostgreSQL', 'Redis'],
                sections: [
                  {
                    name: 'Experience',
                    change: 'changed',
                    lines: [{ text: 'Built Node.js + Redis workers', change: 'added' }],
                  },
                ],
              },
            }),
          };
        }
        return { status: 200, json: async () => ({ success: true, data: {} }) };
      }),
    );

    const orig = {
      id: 'l1',
      section: 'Experience',
      text: 'Built Node.js services',
      provenance: { sourceType: 'RESUME' as const, sourceId: uid, quote: 'Built Node.js services' },
    };
    const add = {
      id: 'l2',
      section: 'Skills',
      text: 'Profile skill: Redis',
      provenance: { sourceType: 'PROFILE' as const, sourceId: uid, quote: 'Redis' },
    };

    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <ReviewDraft
            draft={{ original: [orig], lines: [orig, add], aiUsed: false }}
            jobId={jobId}
            baseVersionId={uid}
            path={`/resumes/${uid}`}
            initialLabel="Backend Engineer"
            jobTitle="Backend Engineer"
            companyName="Acme India"
            onSaved={vi.fn()}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/ATS 52 → 84/)).toBeInTheDocument();
    expect(screen.getByText(/\+32 pts/)).toBeInTheDocument();
    expect(screen.getByText(/Redis: missing → present/i)).toBeInTheDocument();
    expect(screen.getByText('Why it went up')).toBeInTheDocument();
    expect(screen.getAllByText('Added').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Unchanged').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: /Share scorecard/i }));
    const toggle = await screen.findByLabelText(/Include my name on scorecard/i);
    expect(toggle).not.toBeChecked();
    expect(screen.queryByText(/Candidate: Priya Menon/)).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(screen.getByText(/Candidate: Priya Menon/)).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Download PNG/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy image/i })).toBeInTheDocument();
  });

  it('renders checklist, skill prompts, CV-mapped STAR prompts, and 7-day plan on InterviewJobPrepPage', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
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
                maxQuestions: 8,
                maxAnswerLength: 4000,
                maxSessionMinutes: 60,
              },
            }),
          };
        }
        if (url.includes(`/interview/jobs/${jobId}/company-prep`)) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                job: { companyName: 'FinStack Labs' },
                groundingNotice: 'Grounded in job posting & resume.',
                matchedEvidence: [],
                userNotes: [],
                missingEvidence: [],
                generalAdvice: [],
              },
            }),
          };
        }
        if (url.includes(`/interview/jobs/${jobId}`)) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                job: {
                  id: jobId,
                  title: 'Platform Engineer',
                  companyName: 'FinStack Labs',
                  location: 'Bengaluru, India',
                  sourcePlatform: 'LEVER',
                  jobUrl: 'https://example.org/j',
                  applyUrl: 'https://example.org/a',
                  experienceLabel: '2-4 yrs',
                  isExpired: false,
                  isPrivateImport: false,
                },
                selectedResume: { id: uid, title: 'Main CV', targetRole: 'Backend' },
                availableResumes: [
                  {
                    id: uid,
                    title: 'Main CV',
                    targetRole: 'Backend',
                    isDefault: true,
                    activeVersionId: uid,
                    updatedAt: new Date().toISOString(),
                  },
                ],
                matchSummary: {
                  score: 76,
                  skillMatchPct: 75,
                  recommendation: 'GOOD_MATCH',
                  matchedSkills: ['Node.js', 'PostgreSQL'],
                  missingSkills: ['Kafka'],
                  whyMatched: ['Strong Node.js evidence'],
                  scoreBreakdown: {
                    skills: 75,
                    role: 80,
                    experience: 80,
                    location: 100,
                    salary: null,
                    recency: 90,
                  },
                },
                logisticsNotes: [],
                jobRequirements: ['Scale Node.js workers'],
                strongEvidence: [],
                needsRevision: [],
                requiresClarification: [],
                missingEvidence: [],
                relevantProjects: [],
                likelyTechnicalTopics: ['Node.js', 'PostgreSQL'],
                recommendedPreparationOrder: ['Review Node.js trade-offs'],
                suggestedStudyResources: [],
                linkedQuestionSet: null,
                potentialQuestions: [],
                resumesAnalyzed: true,
                companyResearchChecklist: [
                  {
                    id: 'r1',
                    title: "Review FinStack Labs's core product & engineering model",
                    detail: 'Check public engineering priorities.',
                    source: 'COMPANY',
                  },
                ],
                skillQuestionPrompts: [
                  {
                    skill: 'PostgreSQL',
                    status: 'STRONG_EVIDENCE',
                    questions: ['Explain how you diagnosed slow PostgreSQL joins in production.'],
                  },
                ],
                starPrompts: [
                  {
                    id: 'star-1',
                    skillFocus: 'Node.js',
                    sourceLabel: 'Platform Engineer @ Startup',
                    cvBullet: 'Built Node.js queue workers processing 40k ledger events daily.',
                    situationTaskPrompt: 'Situation & Task: What problem triggered queue workers?',
                    actionPrompt: 'Action: Which Node.js design choices did you own?',
                    resultPrompt: 'Result: What measurable outcome did you verify?',
                  },
                ],
                sevenDayPlan: Array.from({ length: 7 }, (_, i) => ({
                  day: i + 1,
                  title: `Focus Day ${i + 1}`,
                  focusSkills: ['Node.js'],
                  tasks: [`Complete day ${i + 1} revision tasks.`],
                })),
              },
            }),
          };
        }
        return { status: 200, json: async () => ({ success: true, data: {} }) };
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/interview/jobs/${jobId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route path="/interview/jobs/:jobId" element={<InterviewJobPrepPage />} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Company & Role Research Checklist/i)).toBeInTheDocument();
    expect(screen.getByText(/Likely Questions per Required Skill/i)).toBeInTheDocument();
    expect(screen.getByText(/3 STAR Prompts Mapped to Your CV Bullets/i)).toBeInTheDocument();
    expect(screen.getByText(/Built Node\.js queue workers processing 40k ledger events daily/i)).toBeInTheDocument();
    expect(screen.getByText(/7-Day Interview Prep Plan/i)).toBeInTheDocument();
    expect(screen.getByText(/Day 7 · Focus Day 7/i)).toBeInTheDocument();
  });

  it('shows Prepare for this job CTA on JobsPage when prep is enabled', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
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
                maxQuestions: 8,
                maxAnswerLength: 4000,
                maxSessionMinutes: 60,
              },
            }),
          };
        }
        if (url.includes('/companies/watched')) {
          return { status: 200, json: async () => ({ success: true, data: { items: [], used: 0, limit: 10 } }) };
        }
        if (url.includes('/job-sources') || url.includes('/saved-searches')) {
          return { status: 200, json: async () => ({ success: true, data: [] }) };
        }
        if (url.includes('/jobs')) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                items: [
                  {
                    id: jobId,
                    externalId: 'j1',
                    title: 'Platform Engineer',
                    companyName: 'FinStack Labs',
                    companySlug: 'finstack',
                    companyKey: 'finstack',
                    companyWebsite: null,
                    location: 'Bengaluru, India',
                    salaryMin: null,
                    salaryMax: null,
                    salaryCurrency: 'INR',
                    employmentType: null,
                    experienceLevel: null,
                    description: 'Node.js backend',
                    skills: ['Node.js'],
                    requirements: [],
                    postedAt: null,
                    jobUrl: 'https://example.org/j',
                    applyUrl: 'https://example.org/a',
                    sourcePlatform: 'LEVER',
                    atsIdentifier: 'finstack',
                    isExpired: false,
                    isSaved: false,
                  },
                ],
                total: 1,
                page: 1,
                limit: 12,
              },
            }),
          };
        }
        return { status: 200, json: async () => ({ success: true, data: { searches: [], items: [] } }) };
      }),
    );

    render(
      <MemoryRouter initialEntries={['/jobs']}>
        <QueryClientProvider client={queryClient}>
          <JobsPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const prepLink = await screen.findByRole('link', { name: 'Prepare for this job' });
    expect(prepLink).toHaveAttribute('href', `/interview/jobs/${jobId}`);
    await waitFor(() => expect(prepLink).toBeVisible());
  });
});
