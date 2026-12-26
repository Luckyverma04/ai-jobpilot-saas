import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import main from '../main.tsx?raw';

afterEach(() => {
  cleanup();
  vi.resetModules();
  vi.restoreAllMocks();
});

it('does nothing when no DSN started monitoring', async () => {
  const { reportError } = await import('./report');
  const request = vi.spyOn(globalThis, 'fetch');
  expect(() => reportError(new Error('unused'))).not.toThrow();
  await Promise.resolve();
  expect(request).not.toHaveBeenCalled();
});

it('loads the Sentry chunk only behind the DSN check', () => {
  expect(main).toMatch(
    /if \(import\.meta\.env\.VITE_SENTRY_DSN\) \{\s*startMonitoring\(async \(\) =>\s*\(await import\('\.\/monitoring\/sentry'\)\)/,
  );
  expect(main).not.toMatch(/from '\.\/monitoring\/sentry'|@sentry/);
});

it('never lets reporting fail its caller', async () => {
  const { reportError, startMonitoring } = await import('./report');
  startMonitoring(async () => () => {
    throw new Error('transport broke');
  });
  expect(() => reportError(new Error('one'))).not.toThrow();
  startMonitoring(() => Promise.reject(new Error('chunk failed')));
  expect(() => reportError(new Error('two'))).not.toThrow();
  startMonitoring(() => {
    throw new Error('load threw');
  });
  expect(() => reportError(new Error('three'))).not.toThrow();
  await new Promise((done) => setTimeout(done, 10));
});

it('reports what the error boundary catches', async () => {
  const { startMonitoring } = await import('./report');
  const { ErrorBoundary } = await import('@/components/ErrorBoundary');
  const report = vi.fn();
  startMonitoring(async () => report);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = new Error('render failed');
  function Broken(): never {
    throw failure;
  }
  // jsdom prints an error thrown during a render on its own console, which the spy above cannot
  // reach. Marking the window event as handled stops that, and records that it was this error.
  const thrown: unknown[] = [];
  const handled = (event: ErrorEvent) => {
    thrown.push(event.error);
    event.preventDefault();
  };
  window.addEventListener('error', handled);
  try {
    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    );
  } finally {
    window.removeEventListener('error', handled);
  }
  expect(screen.getByRole('alert')).toBeVisible();
  expect(thrown).toContain(failure);
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(failure));
});

it('sends only scrubbed technical details, through a mocked transport', async () => {
  const sent: unknown[] = [];
  const { startSentry } = await import('./sentry');
  window.history.pushState({}, '', '/jobs/550e8400-e29b-41d4-a716-446655440000?token=abc123secret');
  const report = startSentry('https://public@monitoring.invalid/1', () => ({
    send: async (envelope) => {
      sent.push(envelope);
      return {};
    },
    flush: async () => true,
  }));
  report(new TypeError('Failed for asha@example.org on +91 98765 43210\nResume: built payment systems'));
  await vi.waitFor(() => expect(sent.length).toBe(1));
  const body = JSON.stringify(sent);
  expect(body).toContain('TypeError');
  expect(body).toContain('/jobs/:id');
  for (const secret of ['asha@', '98765', 'payment systems', 'abc123secret', 'token=', '550e8400-e29b'])
    expect(body).not.toContain(secret);
  expect(body).not.toMatch(/"(user|breadcrumbs|contexts|extra|headers|cookies)"/);
});
