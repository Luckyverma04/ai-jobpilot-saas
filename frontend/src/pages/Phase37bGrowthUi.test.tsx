import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { ConsentAnalytics, ANALYTICS_CONSENT_KEY } from '@/components/analytics/ConsentAnalytics';
import { CampusPage } from './CampusPage';
import { ReferralsPage } from './ReferralsPage';

const uid = '550e8400-e29b-41d4-a716-446655440000';

function signIn() {
  setSession({
    user: {
      id: uid,
      fullName: 'Ananya Rao',
      email: 'ananya@example.org',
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
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Phase 37B — Consent Analytics, ReferralsPage & CampusPage UI', () => {
  it('never fires analytics beacons until user clicks Accept, and respects Decline', async () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/jobs?q=secret']}>
        <ConsentAnalytics />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('complementary', { name: 'Analytics consent' })).toBeInTheDocument();
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(sendBeacon).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('accepted');

    cleanup();
    sendBeacon.mockClear();
    localStorage.clear();

    render(
      <MemoryRouter initialEntries={['/login']}>
        <ConsentAnalytics />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('declined');
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it('renders ReferralsPage reusing ReferralCard data', async () => {
    signIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        json: async () => ({
          success: true,
          data: {
            code: 'JP7A9B2C',
            referralLink: 'https://ai-jobpilot-saas.vercel.app/signup?ref=JP7A9B2C',
            bonusCreditsPerReferral: 20,
            monthlyRewardCap: 10,
            rewardsThisMonth: 1,
            totalReferred: 2,
            pendingCount: 1,
            rewardedCount: 1,
            reversedCount: 0,
            blockedCount: 0,
            totalCreditsEarned: 20,
            appliedByUser: null,
            recentReferrals: [],
          },
        }),
      })),
    );

    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <ReferralsPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('JP7A9B2C')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy invite link/i })).toBeInTheDocument();
  });

  it('renders CampusPage consent flow, <5 privacy threshold, >=5 aggregate totals, and revoke', async () => {
    signIn();
    let stage: 'none' | 'under5' | 'ready' = 'none';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/cohorts/join') && init?.method === 'POST') {
          stage = 'under5';
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                cohort: { id: uid, code: 'IITB-2027', name: 'CSE 2027', institution: 'IIT Bombay' },
                joinedAt: new Date().toISOString(),
                consentGivenAt: new Date().toISOString(),
                memberCount: 3,
                privacyThreshold: 5,
                meetsThreshold: false,
                totals: null,
                totalsRounded: true,
              },
            }),
          };
        }
        if (url.includes('/cohorts/me') && init?.method === 'DELETE') {
          stage = 'none';
          return { status: 200, json: async () => ({ success: true, data: { removed: true } }) };
        }
        return {
          status: 200,
          json: async () => ({
            success: true,
            data:
              stage === 'none'
                ? null
                : stage === 'under5'
                  ? {
                      cohort: {
                        id: uid,
                        code: 'IITB-2027',
                        name: 'CSE 2027',
                        institution: 'IIT Bombay',
                      },
                      joinedAt: new Date().toISOString(),
                      consentGivenAt: new Date().toISOString(),
                      memberCount: 3,
                      privacyThreshold: 5,
                      meetsThreshold: false,
                      totals: null,
                      totalsRounded: true,
                    }
                  : {
                      cohort: {
                        id: uid,
                        code: 'IITB-2027',
                        name: 'CSE 2027',
                        institution: 'IIT Bombay',
                      },
                      joinedAt: new Date().toISOString(),
                      consentGivenAt: new Date().toISOString(),
                      memberCount: 5,
                      privacyThreshold: 5,
                      meetsThreshold: true,
                      totals: {
                        totalResumesUploaded: 10,
                        totalApplicationsSubmitted: 20,
                        totalInterviewSessions: 0,
                      },
                      totalsRounded: true,
                    },
          }),
        };
      }),
    );

    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CampusPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const codeInput = await screen.findByLabelText(/Campus invite code/i);
    const consentBox = screen.getByRole('checkbox');
    const joinBtn = screen.getByRole('button', { name: 'Join cohort' });
    expect(joinBtn).toBeDisabled();

    fireEvent.change(codeInput, { target: { value: 'IITB-2027' } });
    fireEvent.click(consentBox);
    expect(joinBtn).toBeEnabled();
    fireEvent.click(joinBtn);

    expect(await screen.findByText(/Privacy guard active \(3\/5 members\)/i)).toBeInTheDocument();

    // Simulate group reaching >= 5 members on refetch
    stage = 'ready';
    await queryClient.invalidateQueries({ queryKey: ['cohorts'] });
    expect(await screen.findByText('Cohort resumes uploaded')).toBeInTheDocument();
    expect(screen.getByText('10+')).toBeInTheDocument();
    expect(screen.getByText('20+')).toBeInTheDocument();
    expect(screen.getByText('Under 10')).toBeInTheDocument();
    expect(screen.getByText('5+ members')).toBeInTheDocument();
    expect(screen.getByText(/rounded down to protect individuals/i)).toBeInTheDocument();

    // Leave & revoke returns to consent form
    fireEvent.click(screen.getByRole('button', { name: /Leave cohort & revoke consent/i }));
    expect(await screen.findByLabelText(/Campus invite code/i)).toBeInTheDocument();
  });
});
