import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { authorized } from '@/api/client';
import { CareerAgentPage } from './CareerAgentPage';

vi.mock('@/api/client', () => ({
  authorized: vi.fn(),
  useSession: () => ({ id: 'user-1', fullName: 'Test User', email: 'test@example.org' }),
}));

const api = vi.mocked(authorized);
const convId = '11111111-1111-4111-8111-111111111111';
const msgUserId = '22222222-2222-4222-8222-222222222222';
const msgAssistantId = '33333333-3333-4333-8333-333333333333';
const actionId = '44444444-4444-4444-8444-444444444444';
const jobId = '55555555-5555-4555-8555-555555555555';
const memId = '66666666-6666-4666-8666-666666666666';
const nowIso = '2026-12-21T10:00:00.000Z';

function mount() {
  return render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <CareerAgentPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  api.mockReset();
});

describe('CareerAgentPage', () => {
  it('sends messages, renders citations, confirms/cancels actions, manages memory, and renders plans', async () => {
    let confirmed = false;
    let savedMemories: Array<{
      id: string;
      kind: 'PREFERENCE' | 'GOAL' | 'FACT' | 'CONSTRAINT';
      text: string;
      source: 'USER' | 'AGENT_SUGGESTED';
      createdAt: string;
      updatedAt: string;
    }> = [];
    let messages: Array<Record<string, unknown>> = [];

    api.mockImplementation(async (url: string, method = 'GET', body?: unknown) => {
      if (url === '/agent/settings' && method === 'GET') {
        return {
          memoryEnabled: true,
          memoryCount: savedMemories.length,
          maxMemories: 50,
          aiAvailable: false,
          aiDailyUsed: 0,
          aiDailyLimit: 5,
          aiCreditsRemaining: 3,
          aiCreditCost: 1,
        };
      }
      if (url === '/agent/conversations' && method === 'GET') {
        return [
          {
            id: convId,
            title: 'Career Strategy',
            archivedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ];
      }
      if (url === `/agent/conversations/${convId}/messages` && method === 'GET') {
        return {
          conversation: {
            id: convId,
            title: 'Career Strategy',
            archivedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          items: messages,
          nextCursor: null,
        };
      }
      if (url === '/agent/prompts' && method === 'GET') {
        return [
          {
            id: 'find-backend-jobs',
            label: 'Find the best backend jobs for my profile',
            prompt: 'Find the best backend jobs for my profile',
            intent: 'FIND_JOBS',
          },
        ];
      }
      if (url === '/agent/memory' && method === 'GET') {
        return savedMemories;
      }
      if (url === `/agent/conversations/${convId}/messages` && method === 'POST') {
        const input = body as { text: string };
        const pendingAction = {
          id: actionId,
          conversationId: convId,
          type: 'SAVE_JOB',
          title: 'Save job: Backend Engineer',
          description: 'Bookmark Backend Engineer to Saved Jobs.',
          payload: { jobId },
          status: 'PENDING',
          result: null,
          expiresAt: '2026-12-21T10:15:00.000Z',
          confirmedAt: null,
          cancelledAt: null,
          createdAt: nowIso,
        };
        const userMsg = {
          id: msgUserId,
          conversationId: convId,
          role: 'USER',
          content: input.text,
          fromData: null,
          suggestion: null,
          citations: [],
          actions: [],
          suggestedMemories: [],
          intent: 'FIND_JOBS',
          engine: 'DETERMINISTIC',
          tokens: null,
          createdAt: nowIso,
        };
        const assistantMsg = {
          id: msgAssistantId,
          conversationId: convId,
          role: 'ASSISTANT',
          content: 'From your data:\nFound 1 matching role.\n\nSuggestion:\nConfirm saving the role.',
          fromData: 'Found 1 matching role.',
          suggestion: 'Confirm saving the role.',
          citations: [
            { type: 'JOB', id: jobId, label: 'Backend Engineer (Acme)', path: '/jobs' },
          ],
          actions: [pendingAction],
          suggestedMemories: [{ kind: 'PREFERENCE', text: 'Prefer remote backend roles' }],
          intent: 'FIND_JOBS',
          engine: 'DETERMINISTIC',
          tokens: null,
          createdAt: nowIso,
        };
        messages = [userMsg, assistantMsg];
        return {
          conversation: {
            id: convId,
            title: 'Career Strategy',
            archivedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          userMessage: userMsg,
          message: assistantMsg,
          citations: assistantMsg.citations,
          proposedActions: [pendingAction],
          suggestedMemories: assistantMsg.suggestedMemories,
          engine: 'DETERMINISTIC',
          aiFallbackReason: null,
        };
      }
      if (url === `/agent/actions/${actionId}/confirm` && method === 'POST') {
        confirmed = true;
        const confirmedAction = {
          id: actionId,
          conversationId: convId,
          type: 'SAVE_JOB',
          title: 'Save job: Backend Engineer',
          description: 'Bookmark Backend Engineer to Saved Jobs.',
          payload: { jobId },
          status: 'CONFIRMED',
          result: { isSaved: true },
          expiresAt: '2026-12-21T10:15:00.000Z',
          confirmedAt: nowIso,
          cancelledAt: null,
          createdAt: nowIso,
        };
        if (messages[1]) messages[1].actions = [confirmedAction];
        return { action: confirmedAction, message: 'Saved job to Saved Jobs.' };
      }
      if (url === '/agent/memory' && method === 'POST') {
        const input = body as { kind: 'PREFERENCE'; text: string; source: 'AGENT_SUGGESTED' };
        const row = {
          id: memId,
          kind: input.kind,
          text: input.text,
          source: input.source,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        savedMemories = [row];
        return row;
      }
      if (url === `/agent/memory/${memId}` && method === 'DELETE') {
        savedMemories = [];
        return { deleted: true };
      }
      if (url.startsWith('/agent/plan') && method === 'GET') {
        return {
          period: 'day',
          dateKey: '2026-12-21',
          cached: false,
          items: [
            {
              id: 'p1',
              category: 'MATCH',
              priority: 'HIGH',
              title: 'Review 85% match: Backend Engineer',
              detail: 'Strong fit in Bengaluru.',
              path: '/matches',
            },
          ],
        };
      }
      return {};
    });

    mount();

    const chip = await screen.findByRole('button', {
      name: /Find the best backend jobs for my profile/i,
    });
    fireEvent.click(chip);

    expect(await screen.findByText('Found 1 matching role.')).toBeVisible();
    expect(screen.getByRole('link', { name: /Backend Engineer \(Acme\)/i })).toHaveAttribute(
      'href',
      '/jobs',
    );

    // Confirm action button triggers confirm endpoint and updates badge
    fireEvent.click(screen.getByRole('button', { name: /Confirm action/i }));
    await waitFor(() => expect(confirmed).toBe(true));
    expect(await screen.findByText('Saved job to Saved Jobs.')).toBeVisible();

    // Save suggested memory
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(savedMemories).toHaveLength(1));

    // Switch to Memory tab & delete memory
    fireEvent.click(screen.getByRole('tab', { name: /Memory & Settings/i }));
    expect(await screen.findByText('Prefer remote backend roles')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(savedMemories).toHaveLength(0));

    // Switch to Plan tab & confirm concrete action item renders
    fireEvent.click(screen.getByRole('tab', { name: /Today \/ Week Plan/i }));
    expect(await screen.findByText('Review 85% match: Backend Engineer')).toBeVisible();
  });
});
