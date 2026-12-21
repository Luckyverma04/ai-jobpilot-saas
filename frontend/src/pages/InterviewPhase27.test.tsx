import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { VoicePractice, analyzeVoiceTranscriptMetrics } from '@/components/interview/VoicePractice';
import {
  DueReviewsCard,
  InterviewEventsCard,
  WeeklyRevisionScheduleCard,
} from '@/components/interview/InterviewPrepWorkspacePanels';

const userId = '550e8400-e29b-41d4-a716-446655440000';
const reviewId = '770e8400-e29b-41d4-a716-446655440001';
const eventId = '880e8400-e29b-41d4-a716-446655440002';

function renderWithClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
});

describe('Phase 27 Frontend Components', () => {
  it('computes WPM, filler words, and pauses locally and renders unsupported fallback cleanly', () => {
    const metrics = analyzeVoiceTranscriptMetrics(
      'Um we basically used Redis caching and like database fallback for stability',
      30,
      2,
    );
    expect(metrics.wordCount).toBe(12);
    expect(metrics.wpm).toBe(24);
    expect(metrics.fillerCount).toBe(3);
    expect(metrics.longPauses).toBe(2);

    render(
      <VoicePractice
        question="Explain Redis caching."
        language="ENGLISH"
        remaining={1000}
        append={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/Speech recognition is unavailable in this browser/i),
    ).toBeInTheDocument();
  });

  it('renders DueReviewsCard, InterviewEventsCard tomorrow checklist, and WeeklyRevisionScheduleCard', async () => {
    setSession({
      user: {
        id: userId,
        fullName: 'Priya Nair',
        email: 'priya@example.org',
        role: UserRole.USER,
        accountStatus: AccountStatus.ACTIVE,
        emailVerified: true,
      },
      accessToken: 'token',
    });

    const gradeCalls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/interview/reviews/due')) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                dueCount: 1,
                totalCount: 1,
                items: [
                  {
                    id: reviewId,
                    questionId: null,
                    conceptKey: 'c:redis',
                    promptText: 'Explain Redis eviction policies.',
                    topic: 'Redis',
                    expectedConcepts: ['LRU', 'TTL'],
                    ease: 2.5,
                    intervalDays: 1,
                    repetitions: 0,
                    lapses: 1,
                    lastScore: 45,
                    dueAt: new Date().toISOString(),
                    lastReviewedAt: null,
                    isDue: true,
                  },
                ],
              },
            }),
          };
        }
        if (url.includes(`/interview/reviews/${reviewId}/grade`) && init?.method === 'POST') {
          gradeCalls.push(url);
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                nextDueInDays: 6,
                item: {
                  id: reviewId,
                  questionId: null,
                  conceptKey: 'c:redis',
                  promptText: 'Explain Redis eviction policies.',
                  topic: 'Redis',
                  expectedConcepts: ['LRU', 'TTL'],
                  ease: 2.6,
                  intervalDays: 6,
                  repetitions: 2,
                  lapses: 1,
                  lastScore: 80,
                  dueAt: new Date(Date.now() + 6 * 86400000).toISOString(),
                  lastReviewedAt: new Date().toISOString(),
                  isDue: false,
                },
              },
            }),
          };
        }
        if (url.endsWith('/interview/events')) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                events: [
                  {
                    id: eventId,
                    applicationId: null,
                    jobId: null,
                    companyName: 'Razorpay',
                    role: 'Backend Engineer',
                    scheduledAt: new Date(Date.now() + 12 * 3600000).toISOString(),
                    type: 'TECHNICAL',
                    notes: 'Focus on idempotency',
                    daysUntil: 1,
                    isTomorrowChecklist: true,
                    source: 'EVENT',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                  },
                ],
              },
            }),
          };
        }
        if (url.endsWith(`/interview/events/${eventId}/plan`)) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                event: {
                  id: eventId,
                  applicationId: null,
                  jobId: null,
                  companyName: 'Razorpay',
                  role: 'Backend Engineer',
                  scheduledAt: new Date(Date.now() + 12 * 3600000).toISOString(),
                  type: 'TECHNICAL',
                  notes: 'Focus on idempotency',
                  daysUntil: 1,
                  isTomorrowChecklist: true,
                  source: 'EVENT',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
                compressedMode: true,
                checklist: ['Run one focused technical mock round for Backend Engineer @ Razorpay.'],
                days: [
                  {
                    dayNumber: 1,
                    date: '2026-12-22',
                    label: 'Interview Tomorrow — Final Checklist',
                    focus: 'High-yield checklist without cramming',
                    tasks: [
                      {
                        kind: 'MOCK_SESSION',
                        title: 'Final timed mock round (Backend Engineer)',
                        detail: 'Practice 90s responses.',
                        route: '/interview/mock',
                      },
                    ],
                  },
                ],
              },
            }),
          };
        }
        if (url.endsWith('/interview/revision-schedule')) {
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                dueNowCount: 1,
                weakestTopics: ['Redis'],
                upcomingEventsCount: 1,
                days: Array.from({ length: 7 }, (_, i) => ({
                  date: `2026-12-2${i + 1}`,
                  dueReviewsCount: i === 0 ? 1 : 0,
                  weakTopics: ['Redis'],
                  events: [],
                  recommendedActions: [
                    { kind: 'WEAK_TOPIC', title: 'Drill weak topic: Redis', route: '/interview/questions' },
                  ],
                })),
              },
            }),
          };
        }
        return { status: 200, json: async () => ({ success: true, data: {} }) };
      }),
    );

    renderWithClient(
      <div>
        <DueReviewsCard enabled={true} />
        <InterviewEventsCard enabled={true} />
        <WeeklyRevisionScheduleCard enabled={true} />
      </div>,
    );

    expect(await screen.findByText('Explain Redis eviction policies.')).toBeInTheDocument();
    expect(await screen.findByText('Interview Tomorrow — Final Checklist')).toBeInTheDocument();
    expect(await screen.findByText('7-Day Personalized Revision Schedule')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Good (80)' }));
    await waitFor(() => expect(gradeCalls).toHaveLength(1));
  });
});
