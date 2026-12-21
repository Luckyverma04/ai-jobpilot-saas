import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { setSession } from '@/api/client';
import { ConnectRepository } from '@/components/projects/ConnectRepository';
import RepositoryPage from './RepositoryPage';

const repoId = '770e8400-e29b-41d4-a716-446655440000';
const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const evidence = { path: 'src/app.js', startLine: 5, endLine: 6, snippet: "app.use(express.json());" };
const section = (title: string, factIds: string[]) => ({ title, summary: `${title} summary`, factIds });

const item = {
  id: repoId, owner: 'acme', name: 'shop', displayName: 'Acme/Shop', url: 'https://github.com/Acme/Shop',
  defaultBranch: 'main', commitSha: sha, status: 'READY', fileCount: 14, skippedCount: 2, bytesStored: 2000,
  hasAiSummary: false, analyzedAt: '2026-12-21T10:00:00.000Z', createdAt: '2026-12-21T10:00:00.000Z',
};
const detail = {
  ...item,
  aiSummary: null,
  analysis: {
    facts: [
      { id: 'stack:express', category: 'stack', label: 'Express', detail: 'Express is a declared dependency.', status: 'IMPLEMENTED', reason: null, evidence: [evidence] },
      { id: 'suggest:rate-limiting', category: 'middleware', label: 'Rate limiting', detail: 'Limit requests per client.', status: 'SUGGESTED', reason: 'No rate limiting package found.', evidence: [] },
      { id: 'assumed:rest-api', category: 'route', label: 'REST-style API', detail: 'Handlers suggest REST.', status: 'ASSUMED', reason: 'Conventions were not verified.', evidence: [] },
    ],
    views: {
      overview: section('Overview', ['stack:express']),
      requestLifecycle: [{ step: 1, title: 'Entry point', detail: 'Requests enter through Express.', factIds: ['stack:express'] }],
      dataModel: { models: [], relations: [] },
      auth: section('Authentication', []),
      cachingAndQueues: section('Caching and queues', []),
      docker: section('Docker', []),
      deployment: section('Deployment and CI', []),
      risks: [{ title: 'Rate limiting', detail: 'No rate limiting package found.', factId: 'suggest:rate-limiting' }],
    },
    questions: [
      { id: 'q:stack:express', question: 'Why did you choose Express?', difficulty: 'EASY', category: 'stack', kind: 'IMPLEMENTED', evidenceRefs: ['stack:express'], answerOutline: ['Express is a declared dependency.'] },
      { id: 'q:suggest:rate-limiting', question: 'How would you add Rate limiting? (Suggestion: not implemented in this repository)', difficulty: 'HARD', category: 'middleware', kind: 'SUGGESTION', evidenceRefs: ['suggest:rate-limiting'], answerOutline: ['Why: No rate limiting package found.'] },
    ],
    stats: { fileCount: 14, skippedCount: 2, bytesStored: 2000, skipped: { sensitive: 1 } },
  },
};

function signIn() {
  setSession({
    user: { id: '550e8400-e29b-41d4-a716-446655440000', fullName: 'Priya', email: 'p@example.org', role: UserRole.USER, accountStatus: AccountStatus.ACTIVE, emailVerified: true },
    accessToken: 'token',
  });
}
const reply = (status: number, body: unknown) => ({ status, json: async () => body });
const ok = (data: unknown, status = 200) => reply(status, { success: true, data });
const fail = (status: number, code: string) => reply(status, { success: false, error: { code, message: code } });

function mount(ui: React.ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  setSession(null);
  vi.unstubAllGlobals();
});

it('maps every connect error code to a friendly message and lists connected repositories', async () => {
  signIn();
  const codes = ['INVALID_REPOSITORY_URL', 'REPOSITORY_NOT_FOUND', 'GITHUB_RATE_LIMITED', 'REPOSITORY_TOO_LARGE', 'REPOSITORY_EXISTS', 'REPOSITORY_LIMIT', 'ANALYSIS_RATE_LIMITED', 'ANALYSIS_TIMEOUT'];
  let attempt = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return attempt < codes.length ? fail(400, codes[attempt++]!) : ok(detail, 201);
    return ok({ repositories: [item], limit: 3 });
  }));
  mount(<ConnectRepository />);
  expect(await screen.findByRole('link', { name: 'Acme/Shop' })).toHaveAttribute('href', `/interview/projects/repo/${repoId}`);
  expect(screen.getByText(/a1b2c3d/)).toBeInTheDocument();

  const input = screen.getByLabelText('Repository URL');
  const expected = [/public GitHub URL/, /not public/, /rate limiting requests/, /too large/, /already connected/, /repository limit/, /today.s analysis limit/, /took too long/];
  for (const pattern of expected) {
    fireEvent.change(input, { target: { value: 'https://github.com/acme/shop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect repository' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(pattern);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect repository' })).not.toBeDisabled());
  }
  fireEvent.click(screen.getByRole('button', { name: 'Connect repository' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Connected Acme/Shop.');
});

it('asks for confirmation before deleting a repository', async () => {
  signIn();
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'DELETE' ? ok({ deleted: true }) : ok({ repositories: [item], limit: 3 }));
  vi.stubGlobal('fetch', fetchMock);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  mount(<ConnectRepository />);
  const button = await screen.findByRole('button', { name: 'Delete Acme/Shop' });
  fireEvent.click(button);
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true));
  confirm.mockRestore();
});

function mountRepo(extra: (url: string, init?: RequestInit) => ReturnType<typeof ok> | undefined = () => undefined) {
  signIn();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    return extra(url, init) ?? (url.endsWith('/interview/features') ? ok({ prepEnabled: true, aiEnabled: true, ragEnabled: true, voiceEnabled: false, codingEnabled: false, maxQuestions: 5, maxAnswerLength: 4000, maxSessionMinutes: 30 }) : url.endsWith(repoId) ? ok(detail) : fail(404, 'NOT_FOUND'));
  }));
  return mount(
    <Routes><Route path="/interview/projects/repo/:id" element={<RepositoryPage />} /></Routes>,
    `/interview/projects/repo/${repoId}`,
  );
}

it('shows status chips and GitHub evidence links across tabs', async () => {
  mountRepo();
  expect(await screen.findByRole('heading', { name: 'Acme/Shop' })).toBeInTheDocument();
  const panel = screen.getByRole('tabpanel');
  expect(within(panel).getAllByText('Implemented').length).toBeGreaterThan(0);
  expect(within(panel).getAllByText('Suggestion').length).toBeGreaterThan(0);
  const link = within(panel).getByRole('link', { name: 'src/app.js:5-6' });
  expect(link).toHaveAttribute('href', `https://github.com/acme/shop/blob/${sha}/src/app.js#L5-L6`);

  fireEvent.click(screen.getByRole('tab', { name: 'Evidence' }));
  expect(within(screen.getByRole('tabpanel')).getAllByText('Assumption')).toHaveLength(1);
  expect(within(screen.getByRole('tabpanel')).getByText('Why: Conventions were not verified.')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('tab', { name: 'Questions' }));
  const questions = within(screen.getByRole('tabpanel'));
  expect(questions.getByText('Why did you choose Express?')).toBeInTheDocument();
  expect(questions.getAllByText('Answer outline')).toHaveLength(2);
  expect(questions.getAllByText('Suggestion').length).toBeGreaterThan(0);

  fireEvent.click(screen.getByRole('tab', { name: 'Architecture' }));
  expect(within(screen.getByRole('tabpanel')).getByText('1. Entry point')).toBeInTheDocument();
});

it('shows grounded answers with citations and the NOT_FOUND message', async () => {
  const answers = [
    { status: 'GROUNDED', answer: 'From your repository. Express: declared.', citations: [evidence], factIds: ['stack:express'] },
    { status: 'NOT_FOUND', answer: "I couldn't find this in your repository.", citations: [], factIds: [] },
  ];
  mountRepo((url, init) => (url.endsWith('/ask') && init?.method === 'POST' ? ok(answers.shift()) : undefined));
  fireEvent.click(await screen.findByRole('tab', { name: 'Ask' }));
  const input = screen.getByLabelText('Ask about this repository');
  fireEvent.change(input, { target: { value: 'Which framework is used?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText(/From your repository/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'src/app.js:5-6' })).toHaveAttribute('href', expect.stringContaining('#L5-L6'));

  fireEvent.change(input, { target: { value: 'What about kubernetes?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText("I couldn't find this in your repository.")).toBeInTheDocument();
  expect(screen.queryByText(/From your repository/)).not.toBeInTheDocument();
});

it('generates an AI write-up and falls back gracefully', async () => {
  const replies = [
    { mode: 'DETERMINISTIC', cached: false, creditsCharged: 0, sections: [{ title: 'Overview', body: 'Plain overview.', factIds: ['stack:express'] }] },
    { mode: 'AI', cached: false, creditsCharged: 1, sections: [{ title: 'Stack', body: 'An Express service.', factIds: ['stack:express'] }] },
  ];
  mountRepo((url, init) => (url.endsWith('/ai-summary') && init?.method === 'POST' ? ok(replies.shift()) : undefined));
  const button = await screen.findByRole('button', { name: /Generate AI write-up/ });
  fireEvent.click(button);
  expect(await screen.findByText(/AI was unavailable/)).toBeInTheDocument();
  expect(screen.getByText('Plain overview.')).toBeInTheDocument();
  fireEvent.click(button);
  expect(await screen.findByText(/AI write-up generated \(1 credit used\)/)).toBeInTheDocument();
  expect(screen.getByText('An Express service.')).toBeInTheDocument();
});
