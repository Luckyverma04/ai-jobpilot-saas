import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { AiPrivacySettings } from './AiPrivacySettings';
import { PersonalDataApproval } from './PersonalDataApproval';

const id = '550e8400-e29b-41d4-a716-446655440000';
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('lets the user grant and withdraw consent, and says when nothing is approved', async () => {
  setSession({
    user: {
      id,
      fullName: 'Test',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: true,
    },
    accessToken: 'test-only',
  });
  let consented = false;
  const sent: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { consent: boolean };
        sent.push(body);
        consented = body.consent;
      }
      return {
        status: 200,
        json: async () => ({
          success: true,
          data: {
            consented,
            consentVersion: consented ? '2026-12-v1' : null,
            currentVersion: '2026-12-v1',
            personalAiAvailable: false,
          },
        }),
      };
    }),
  );
  render(
    <MemoryRouter initialEntries={['/settings#ai-privacy']}>
      <QueryClientProvider client={queryClient}>
        <AiPrivacySettings />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(screen.getByText('AI and your personal data')).toBeInTheDocument();
  expect(
    await screen.findByText(/No AI provider is currently approved for personal data/),
  ).toBeInTheDocument();
  const toggle = screen.getByRole('switch');
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByRole('switch')).toBeChecked());
  await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled());
  fireEvent.click(screen.getByRole('switch'));
  await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
  expect(sent).toEqual([{ consent: true }, { consent: false }]);
});

it('cannot approve a vendor that may never receive personal data', () => {
  const onChange = vi.fn();
  render(
    <PersonalDataApproval
      name="OpenRouter"
      allowed={false}
      approved={false}
      termsRef={null}
      busy={false}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole('switch')).toBeDisabled();
  expect(screen.getByText(/can never receive personal data/)).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('requires a terms reference and a confirmation before approving', () => {
  const onChange = vi.fn();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  render(
    <PersonalDataApproval
      name="Groq"
      allowed
      approved={false}
      termsRef={null}
      busy={false}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole('switch')).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' terms-123 ' } });
  fireEvent.click(screen.getByRole('switch'));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('switch'));
  expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('exclude training'));
  expect(onChange).toHaveBeenCalledWith({
    personalDataApproved: true,
    personalDataTermsRef: 'terms-123',
  });
});
