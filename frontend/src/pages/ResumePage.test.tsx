import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { AccountStatus, UserRole } from '@jobpilot/shared';
import { queryClient, setSession } from '@/api/client';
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
function mount(existing = false) {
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
      data: url.endsWith('/limits')
        ? { maxMB: 5 }
        : url.endsWith('/resumes') && init.method === 'GET'
          ? existing
            ? [resume]
            : []
          : detail,
    }),
  }));
  vi.stubGlobal('fetch', fetch);
  render(
    <QueryClientProvider client={queryClient}>
      <ResumePage />
    </QueryClientProvider>,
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
