import { it, vi, expect, afterEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from './theme/ThemeProvider';
import { CommandSearch } from './layout/CommandSearch';
import { getSearchablePages } from '@/config/nav';
import router from '../routes/AppRouter.tsx?raw';
import html from '../../index.html?raw';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});
it('keeps workspace destinations unique and respects feature flags and admin access', () => {
  const paths = getSearchablePages(true).map((i) => i.to);
  const routes = [...router.matchAll(/path="(.*?)"/g)]
    .map((m) => m[1])
    .filter(
      (s) =>
        s &&
        !s.includes(':') &&
        ![
          '/',
          '*',
          '/matching',
          '/login',
          '/signup',
          '/forgot-password',
          '/verify-email',
          '/reset-password',
        ].includes(s),
    );
  for (const m of router.matchAll(/\[([^\]]+)\]\.map\(\(section\)/g))
    for (const x of m[1]!.matchAll(/'([^']+)'/g)) routes.push('/interview/' + x[1]);
  expect(paths.sort()).toEqual(routes.sort());
  expect(
    getSearchablePages(false, { prepEnabled: false }).some(
      (i) => i.to.startsWith('/admin') || i.to.startsWith('/interview'),
    ),
  ).toBe(false);
  expect(
    getSearchablePages(true, { ragEnabled: false, codingEnabled: false }).some((i) =>
      /coding|system-design|library/.test(i.to),
    ),
  ).toBe(false);
  expect(router).toMatch(/user\?\.isAdmin === true && <Route path="\/admin"/);
  expect(router).toMatch(/user\?\.isAdmin === true && \(\s*<Route path="\/admin\/ingestion"/);
});
it('applies the prepaint script when storage is blocked, tracks system changes and cleans up', () => {
  let change: (e: { matches: boolean }) => void = () => {};
  const remove = vi.fn();
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: (_: string, fn: typeof change) => {
      change = fn;
    },
    removeEventListener: remove,
  }));
  const script = html.split('<script>')[1]!.split('</script>')[0]!;
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  document.head.append(meta);
  const scheme = document.createElement('meta');
  scheme.name = 'color-scheme';
  document.head.append(scheme);
  localStorage.setItem('jobpilot-theme', 'invalid');
  new Function(script)();
  expect(document.documentElement).toHaveClass('dark');
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw Error('blocked');
  });
  document.documentElement.classList.remove('dark');
  new Function(script)();
  expect(document.documentElement).toHaveClass('dark');
  const view = render(<ThemeProvider>content</ThemeProvider>);
  act(() => change({ matches: false }));
  expect(document.documentElement).not.toHaveClass('dark');
  expect(scheme.content).toBe('light');
  expect(meta.content).toBe('#f5f7ff');
  view.unmount();
  expect(remove).toHaveBeenCalledWith('change', change);
  meta.remove();
  scheme.remove();
});
it('guards slash in editors and supports keyboard fuzzy search and restore', () => {
  render(
    <MemoryRouter>
      <CommandSearch isAdmin={false} />
      <input />
      <textarea />
      <select />
      <div contentEditable data-testid="edit" />
    </MemoryRouter>,
  );
  for (const el of document.querySelectorAll('input,textarea,select,[contenteditable]'))
    fireEvent.keyDown(el, { key: '/' });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(window, { key: '/' });
  const input = screen.getByRole('combobox', { name: 'Filter pages' });
  fireEvent.change(input, { target: { value: 'mtchs' } });
  expect(screen.getByRole('option', { name: /Matches/i })).toBeInTheDocument();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.getByRole('button', { name: 'Search pages' })).toHaveFocus();
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  expect(screen.getByRole('dialog')).toBeVisible();
});
