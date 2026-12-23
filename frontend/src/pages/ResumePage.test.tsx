import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, PRIVACY_FALLBACK_MESSAGE, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PrintResume } from '@/components/resumes/PrintResume';
import { ResumePage } from './ResumePage';
const id = '550e8400-e29b-41d4-a716-446655440000';
const createdAt = new Date().toISOString();
const version = {
  id,
  resumeId: id,
  versionNumber: 1,
  originalFileName: 'cv.pdf',
  mimeType: 'application/pdf',
  fileType: 'PDF',
  fileSizeBytes: 123,
  parseStatus: 'FAILED',
  parseError: 'OPENAI_API_KEY is not configured',
  aiModel: null,
  createdAt,
  updatedAt: createdAt,
};
const resume = {
  id,
  title: 'Engineering',
  targetRole: null,
  isDefault: true,
  activeVersionId: id,
  versionCount: 1,
  activeVersion: version,
  createdAt,
  updatedAt: createdAt,
};
const detail = {
  ...resume,
  versions: [{ ...version, extractedText: 'Resume text sample', parsedData: null }],
};
function mount(existing = false, studio?: (url: string) => unknown) {
  setSession({
    user: {
      id,
      fullName: 'Test',
      email: 'user@example.org',
      role: UserRole.USER,
      accountStatus: AccountStatus.ACTIVE,
      emailVerified: false,
    },
    accessToken: 'test-only',
  });
  const fetch = vi.fn(async (url: string, init: RequestInit) => ({
    status: 200,
    json: async () => ({
      success: true,
      data:
        studio?.(url) ??
        (url.endsWith('/limits')
          ? { maxMB: 5 }
          : url.endsWith('/resumes') && init.method === 'GET'
            ? existing
              ? [resume]
              : []
            : detail),
    }),
  }));
  vi.stubGlobal('fetch', fetch);
  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ResumePage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return fetch;
}
afterEach(() => {
  cleanup();
  setSession(null);
  queryClient.clear();
  vi.unstubAllGlobals();
});
it('renders an empty library, validates uploads and lets the browser set multipart boundaries', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const fetch = mount();
  await screen.findByText('No resumes yet');
  fireEvent.click(screen.getByText('Upload resume'));
  const files = screen.getByLabelText('Resume file');
  const choose = (file: File) => fireEvent.change(files, { target: { files: [file] } });
  choose(new File(['bad'], 'cv.txt', { type: 'text/plain' }));
  expect(screen.getByRole('alert')).toHaveTextContent('PDF or DOCX');
  choose(new File([new Uint8Array(6 * 1024 * 1024)], 'cv.pdf', { type: 'application/pdf' }));
  expect(screen.getByRole('alert')).toHaveTextContent('5 MB');
  choose(new File(['%PDF-'], 'cv.pdf', { type: 'application/pdf' }));
  fireEvent.change(screen.getByLabelText('Resume title'), { target: { value: 'Engineering' } });
  fireEvent.click(screen.getByText('Upload'));
  await waitFor(() =>
    expect(
      fetch.mock.calls.some(
        ([, init]) =>
          init.body instanceof FormData && !new Headers(init.headers).has('Content-Type'),
      ),
    ).toBe(true),
  );
  await screen.findByText('Personal details');
});
it('shows failed extraction and preserves unsaved edits across preview toggles', async () => {
  mount(true);
  fireEvent.click(await screen.findByText('Review'));
  await screen.findByText(/OPENAI_API_KEY/);
  fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Edited' } });
  fireEvent.click(screen.getByText('Extracted text'));
  expect(screen.getByText('Resume text sample')).toBeVisible();
  fireEvent.click(screen.getByText('Structured editor'));
  expect(screen.getByLabelText('Full name')).toHaveValue('Edited');
  expect(screen.getByText('Sync selected sections')).toBeDisabled();
});

const original = {
  id: '0',
  text: 'Resume text sample',
  section: 'Contact',
  provenance: { sourceType: 'RESUME', sourceId: id, quote: 'Resume text sample' },
};
const addition = {
  ...original,
  id: 'skill-1',
  section: 'Skills',
  text: 'Profile skill: React',
  provenance: { sourceType: 'PROFILE', sourceId: id, quote: 'React' },
};
const derived = {
  id,
  resumeVersionId: id,
  jobId: id,
  content: [original],
  label: 'Web CV',
  templateId: 'classic',
  atsScore: 80,
};
function fixture(url: string) {
  if (url.includes('/jobs?')) return { items: [{ id, title: 'Engineer', companyName: 'Example' }] };
  if (url.endsWith('/derived'))
    return { versions: [derived], limit: 3, used: 1, aiAvailable: false, cost: 1 };
  if (url.includes('/derived/')) return derived;
  if (url.endsWith('/analysis'))
    return {
      score: 70,
      subScores: { parseability: 100, structure: 90, impact: 30, keywords: null, hygiene: 60 },
      keywords: [],
      issues: [],
    };
  if (url.endsWith('/tailor'))
    return { lines: [original, addition], original: [original], aiUsed: false };
  if (url.includes('/compare?'))
    return {
      before: 70,
      after: 80,
      delta: 10,
      sections: [{ name: 'Skills', change: 'added', lines: [{ text: 'React', change: 'added' }] }],
    };
}
it('opens Intelligence, rejects a proposed insertion and compares saved versions', async () => {
  const fetch = mount(true, fixture);
  fireEvent.click(await screen.findByText('Review'));
  fireEvent.click(await screen.findByText('Intelligence'));
  await screen.findByText('70/100');
  await screen.findByText(/Engineer .* Example/);
  fireEvent.change(screen.getByLabelText('Target job'), { target: { value: id } });
  fireEvent.click(screen.getByText('Tailor for this job'));
  const toggle = await screen.findByLabelText('Accept change');
  fireEvent.click(toggle);
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText('Save reviewed version'));
  await waitFor(() =>
    expect(
      fetch.mock.calls.some(([url, init]) => url.endsWith('/derived') && init.method === 'POST'),
    ).toBe(true),
  );
  const req = fetch.mock.calls.find(
    ([url, init]) => url.endsWith('/derived') && init.method === 'POST',
  )!;
  expect(JSON.parse(String(req[1].body)).acceptedLines).toEqual([original]);
  fireEvent.change(screen.getByLabelText('Compare to'), { target: { value: 'derived:' + id } });
  expect(await screen.findByText(/ATS 70.*80/)).toHaveTextContent('+10');
});
it('renders the authenticated print preview and invokes browser printing', async () => {
  mount(true, fixture);
  cleanup();
  const print = vi.fn();
  vi.stubGlobal('print', print);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/resumes/print/' + id]}>
        <Routes>
          <Route path="/resumes/print/:id" element={<PrintResume />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('Export PDF'));
  expect(print).toHaveBeenCalledOnce();
  expect(document.querySelector('.cv-print')).toHaveTextContent('Resume text sample');
});

it('says when a CV was read with built-in rules to protect personal data', async () => {
  const local = { ...version, aiModel: 'DETERMINISTIC_FALLBACK', parseError: null };
  mount(true, (url) =>
    url.endsWith('/resumes/' + id)
      ? {
          ...detail,
          privacyReason: 'CONSENT_REQUIRED',
          versions: [{ ...local, extractedText: 'Resume text sample', parsedData: null }],
        }
      : undefined,
  );
  fireEvent.click(await screen.findByText('Review'));
  expect(await screen.findByRole('note')).toHaveTextContent(PRIVACY_FALLBACK_MESSAGE);
});
