import { VoicePractice } from '@/components/interview/VoicePractice';
import PreparationPage from './PreparationPage';
import { expect, it, vi, afterEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
const flags = { prepEnabled: true, codingEnabled: true, maxAnswerLength: 4000 };
const api = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({
  authorized: api,
  useSession: () => ({ id: 'viewer', emailVerified: true }),
}));
vi.mock('@/components/interview/useInterview', () => ({
  useInterviewFeatures: () => ({ data: flags }),
  useInterviewDashboard: () => ({ data: { profiles: [{ id: 'abc', targetRole: 'Backend' }] } }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  flags.codingEnabled = true;
  api.mockReset();
});
function show(section: string) {
  api.mockImplementation(async (url: string) =>
    url.endsWith('roadmap')
      ? { plan: null, jobs: [] }
      : url.includes('remind')
        ? { sent: false }
        : [],
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/interview/' + section]}>
        <PreparationPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
it('links a custom company and role to mock setup and labels simulated practice', () => {
  show('companies');
  fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'Custom' } });
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme & Co' } });
  expect(screen.getByText(/Generated practice/)).toBeTruthy();
  expect(screen.getByText(/Start a mock/).getAttribute('href')).toContain('company=Acme+%26+Co');
});
it('allows choosing a custom study date', async () => {
  show('roadmap');
  fireEvent.change(await screen.findByLabelText(/Study period/), { target: { value: 'custom' } });
  expect(screen.getByLabelText(/next 90 days/)).toBeTruthy();
});
it('blocks direct practice navigation with coding off', () => {
  flags.codingEnabled = false;
  show('coding');
  expect(screen.getByText(/tool is unavailable/)).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it('adds an interactive architecture path to the written answer', async () => {
  show('system-design');
  fireEvent.click(screen.getByText('Gateway'));
  fireEvent.click(screen.getByText('Cache'));
  fireEvent.click(screen.getByText('Add path to answer'));
  expect(screen.getByDisplayValue('Client → Gateway → Cache')).toBeTruthy();
  await screen.findByText('No saved attempts yet.');
});
it('retains typed input fallback without speech support', () => {
  render(<VoicePractice question="Why?" language="ENGLISH" remaining={100} append={vi.fn()} />);
  expect(screen.getByText(/recognition is unavailable/)).toBeTruthy();
});
it('requires an explicit start and transcript review, then releases the microphone', async () => {
  const append = vi.fn(),
    start = vi.fn(),
    abort = vi.fn();
  const device = {
    start,
    abort,
    stop() {
      this.onend();
    },
    onend: vi.fn(),
    onresult: vi.fn(),
  };
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      constructor() {
        return device;
      }
    },
  );
  const { unmount } = render(
    <VoicePractice question="Why?" language="ENGLISH" remaining={10} append={append} />,
  );
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Start microphone'));
  expect(start).toHaveBeenCalledOnce();
  act(() =>
    device.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Hi' } }] }),
  );
  await waitFor(() => expect(screen.getByDisplayValue('Hi')).toBeTruthy());
  expect(append).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Stop microphone'));
  fireEvent.change(screen.getByLabelText('Speech transcript'), { target: { value: 'Edited' } });
  fireEvent.click(screen.getByText('Add to answer'));
  expect(append).toHaveBeenCalledWith('Edited');
  fireEvent.click(screen.getByText('Start microphone'));
  unmount();
  expect(abort).toHaveBeenCalledOnce();
});
it('allows retry or typing after microphone denial', () => {
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      onerror?: () => void;
      start() {
        this.onerror?.();
      }
    },
  );
  render(<VoicePractice question="Why?" language="ENGLISH" remaining={100} append={vi.fn()} />);
  fireEvent.click(screen.getByText('Start microphone'));
  expect(screen.getByRole('alert').textContent).toContain('microphone permissions');
  expect(screen.getByText('Start microphone')).toBeTruthy();
});
it('reads only on request and honors playback speed and stop', () => {
  const synth = { speak: vi.fn(), cancel: vi.fn() };
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    },
  );
  render(<VoicePractice question="Why?" language="HINDI" remaining={100} append={vi.fn()} />);
  expect(synth.speak).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Speed/), { target: { value: '1.25' } });
  fireEvent.click(screen.getByText('Read or repeat question'));
  expect(synth.speak).toHaveBeenCalledWith(
    expect.objectContaining({ text: 'Why?', lang: 'hi-IN', rate: 1.25 }),
  );
  synth.cancel.mockClear();
  fireEvent.click(screen.getByText('Stop playback'));
  expect(synth.cancel).toHaveBeenCalledOnce();
});
