import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession, queryClient } from '@/api/client';
import { ResumePage } from './ResumePage';

afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('refuses an oversize resume before uploading, with the server wording', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  setSession({
    user: {
      id: '550e8400-e29b-41d4-a716-446655440000',
      fullName: 'User',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test',
  });
  const mock = vi.fn(async (url: string, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: url.endsWith('/limits') ? { maxMB: 4 } : [] }),
  }));
  vi.stubGlobal('fetch', mock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ResumePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const open = await screen.findByText('Upload resume');
  await waitFor(() => expect(open.closest('button')).toBeEnabled());
  fireEvent.click(open);
  fireEvent.change(screen.getByLabelText('Resume file'), {
    target: {
      files: [
        new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'cv.pdf', { type: 'application/pdf' }),
      ],
    },
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Upload one PDF or DOCX up to 4 MB');
  fireEvent.click(screen.getByText('Upload'));
  expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});
