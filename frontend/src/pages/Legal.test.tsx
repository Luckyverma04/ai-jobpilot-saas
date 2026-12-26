import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AccountStatus, LEGAL, UserRole, type LegalDetails } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { DataExport } from '@/components/privacy/DataExport';
import { TermsBanner } from '@/components/privacy/TermsBanner';
import { AppRouter } from '@/routes/AppRouter';
import { AuthPage } from './AuthPage';
import { LEGAL_PAGES } from './legal';
import sitemap from '../../public/sitemap.xml?raw';

const user = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  fullName: 'Example',
  email: 'test@example.org',
  role: UserRole.USER,
  accountStatus: AccountStatus.ACTIVE,
  emailVerified: true,
};
const ok = (data: unknown) => Response.json({ success: true, data });
const fail = (status: number, code: string, message: string) =>
  Response.json({ success: false, error: { code, message } }, { status });
function mount(node: React.ReactNode, path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ThemeProvider>{node}</ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const DRAFT = 'This policy is a draft pending legal review.';
const pages = [
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms of Service'],
  ['/refunds', 'Refund Policy'],
  ['/contact', 'Contact'],
] as const;

it.each(pages)('shows %s to a signed-out visitor without any request', async (path, title) => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  mount(<AppRouter />, path);
  expect(
    await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 }),
  ).toBeVisible();
  expect(screen.getByText(DRAFT)).toBeVisible();
  expect(document.body).toHaveTextContent('Last updated ' + LEGAL.lastUpdated);
  expect(document.body).toHaveTextContent('Version ' + LEGAL.version);
  expect(document.body.textContent).not.toMatch(/\bnull\b|\bundefined\b|NaN|GST|\[|TODO/);
  expect(request).not.toHaveBeenCalled();
});

it('lists every legal page in the sitemap and links them from the landing page', async () => {
  for (const [path] of pages)
    expect(sitemap).toContain(`<loc>https://ai-jobpilot-saas.vercel.app${path}</loc>`);
  setSession(null);
  mount(<AppRouter />);
  await screen.findByText(/Find the fit/);
  for (const [path] of pages)
    expect(document.querySelector(`footer a[href="${path}"]`)).not.toBeNull();
});

it('leaves pending details out and shows them only once they are set', () => {
  const view = (path: keyof typeof LEGAL_PAGES, legal?: LegalDetails) => {
    const Page = LEGAL_PAGES[path];
    cleanup();
    mount(<Page legal={legal} />);
    return document.body.textContent!;
  };
  expect(view('/terms')).toContain(
    'Governing law and jurisdiction will be stated after legal review.',
  );
  expect(view('/terms')).toContain('Paid plans are not yet available.');
  expect(view('/refunds')).toContain('within 7 days of the first payment');
  expect(view('/privacy')).toContain('at least 18 years old');
  const privacy = document.body.textContent!;
  expect(privacy).toContain('only if the administrator switches it on');
  expect(privacy).toContain('without its query');
  expect(privacy).toContain(
    'CV text, form contents, cookies, headers, tokens and email addresses are removed first',
  );
  expect(privacy).not.toContain('Sentry is not in use');
  const set: LegalDetails = {
    ...LEGAL,
    jurisdiction: 'Sample City',
    gstRegistration: 'SAMPLE-NUMBER',
    reviewStatus: 'APPROVED',
  };
  const terms = view('/terms', set);
  expect(terms).toContain('Governing law and jurisdiction: Sample City.');
  expect(terms).toContain('GST registration: SAMPLE-NUMBER');
  expect(terms).not.toContain(DRAFT);
  expect(view('/contact', set)).toContain('GST registration: SAMPLE-NUMBER');
});

it('requires an unticked terms box at signup and keeps AI consent optional', async () => {
  const request = vi.fn().mockResolvedValue(fail(409, 'EXISTS', 'Already registered'));
  vi.stubGlobal('fetch', request);
  mount(<AuthPage mode="signup" />, '/signup');
  const terms = screen.getByRole('checkbox', { name: /I agree to the Terms and Privacy Policy/ });
  const ai = screen.getByRole('checkbox', { name: /allow approved AI providers/ });
  expect(terms).not.toBeChecked();
  expect(ai).not.toBeChecked();
  expect(terms.closest('label')).toHaveTextContent('at least 18 years old');
  fireEvent.input(screen.getByLabelText('Full name'), { target: { value: 'Example' } });
  fireEvent.input(screen.getByLabelText('Email'), { target: { value: 'test@example.org' } });
  fireEvent.input(screen.getByLabelText(/^Password/), {
    target: { value: 'test-only-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  expect(await screen.findByText('Accept the Terms and Privacy Policy to continue')).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(terms);
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(JSON.parse(request.mock.calls[0]![1].body)).toMatchObject({
    acceptedTerms: true,
    termsVersion: LEGAL.version,
    aiConsent: false,
  });
});

it('reminds an account that has not accepted, and stops once it has', async () => {
  const request = vi.fn(async (url: string) =>
    ok(url.endsWith('/auth/me') ? { ...user, termsAccepted: false } : { termsAccepted: true }),
  );
  vi.stubGlobal('fetch', request);
  setSession({ accessToken: 'fixture', user });
  mount(<TermsBanner />);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and accept' }));
  await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/auth/me',
    '/api/v1/profile/accept-terms',
  ]);
});

it.each([true, undefined])('shows no reminder when accepted is %s', async (termsAccepted) => {
  const request = vi.fn(async () => ok({ ...user, termsAccepted }));
  vi.stubGlobal('fetch', request);
  setSession({ accessToken: 'fixture', user });
  const view = mount(<TermsBanner />);
  await waitFor(() => expect(request).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 20));
  expect(view.container).toBeEmptyDOMElement();
});

it('asks for the password before downloading, without silently refreshing the session', async () => {
  const calls: string[] = [];
  let signedInAgain = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('/auth/login')) {
        signedInAgain = true;
        return ok({ user, accessToken: 'fresh' });
      }
      return signedInAgain
        ? new Response('{}', { status: 200 })
        : fail(401, 'REAUTH_REQUIRED', 'Enter your password again to continue.');
    }),
  );
  URL.createObjectURL = vi.fn(() => 'blob:export');
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  setSession({ accessToken: 'old', user });
  mount(<DataExport />);
  fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
  const password = await screen.findByLabelText('Password');
  expect(calls).toEqual(['/api/v1/profile/export']);
  fireEvent.change(password, { target: { value: 'test-only-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
  expect(await screen.findByText('Your download has started.')).toBeVisible();
  expect(calls).toEqual(['/api/v1/profile/export', '/api/v1/auth/login', '/api/v1/profile/export']);
  expect(click).toHaveBeenCalledTimes(1);
});

/** A finished download, as the server ends it. Rows may use the same words as the trailer. */
function exported(warnings: string[]) {
  const note = { title: '"warnings":["not this one"]', warnings: ['nor this one'] };
  return new Response(
    JSON.stringify({
      data: { Notification: [note], WorkspaceActivity: ['x'.repeat(100_000)], Last: [note] },
      unavailable: [],
      warnings,
    }),
    { status: 200 },
  );
}
async function downloadWith(warnings: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => exported(warnings)),
  );
  URL.createObjectURL = vi.fn(() => 'blob:export');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  setSession({ accessToken: 'fixture', user });
  mount(<DataExport />);
  fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
}

it('says what a partial download is missing', async () => {
  const warnings = [
    'Your download is missing: SavedJob.',
    '2 resume files are not linked; download them from Resumes.',
  ];
  await downloadWith(warnings);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('it is not complete');
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(warnings);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('shows the normal success state for a complete download', async () => {
  await downloadWith([]);
  expect(await screen.findByRole('status')).toHaveTextContent('Your download has started.');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('gives each legal page its own canonical address and restores the home one after', () => {
  const link = document.createElement('link');
  link.rel = 'canonical';
  link.href = 'https://ai-jobpilot-saas.vercel.app/';
  document.head.append(link);
  try {
    for (const path of Object.keys(LEGAL_PAGES) as (keyof typeof LEGAL_PAGES)[]) {
      const Page = LEGAL_PAGES[path];
      cleanup();
      mount(<Page />, path);
      expect(link.href).toBe('https://ai-jobpilot-saas.vercel.app' + path);
    }
    cleanup();
    expect(link.href).toBe('https://ai-jobpilot-saas.vercel.app/');
  } finally {
    link.remove();
  }
});
