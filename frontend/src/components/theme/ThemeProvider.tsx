import { useSession } from '@/api/client';
import {
  createContext,
  useContext,
  useRef,
  useCallback,
  useLayoutEffect,
  useMemo,
  useEffect,
  useState,
  type ReactNode,
} from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'jobpilot-theme';

interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (next: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return Boolean(window.matchMedia('(prefers-color-scheme: dark)')?.matches);
}

function readStoredTheme(key: string = THEME_STORAGE_KEY): ThemePreference {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    /* Storage may be unavailable in restricted contexts. */
  }
  return 'system';
}

export function applyThemeClass(resolved: ResolvedTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  const bg = resolved === 'dark' ? '#070b1a' : '#f5f7ff';
  root.style.backgroundColor = bg;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', resolved);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const user = useSession();
  const key = user ? THEME_STORAGE_KEY + ':' + user.id : THEME_STORAGE_KEY;
  const [theme, setThemeState] = useState<ThemePreference>(() => readStoredTheme());
  const previous = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (user === undefined) return;
    const switching = previous.current !== undefined && previous.current !== key;
    previous.current = key;
    let next = readStoredTheme(key);
    try {
      if (!localStorage.getItem(key) && !switching) next = readStoredTheme();
      if (switching && !user) next = 'system';
      localStorage.setItem(THEME_STORAGE_KEY, next);
      localStorage.setItem(key, next);
    } catch {}
    setThemeState(next);
  }, [key, user]);
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDark);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (!mq) return;
    setSystemDark(Boolean(mq.matches));
    const onChange = (e: MediaQueryListEvent) => setSystemDark(Boolean(e.matches));
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const resolvedTheme: ResolvedTheme =
    theme === 'dark' || (theme === 'system' && systemDark) ? 'dark' : 'light';

  useLayoutEffect(() => {
    applyThemeClass(resolvedTheme);
  }, [resolvedTheme]);

  const setTheme = useCallback(
    (next: ThemePreference) => {
      setThemeState(next);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
        localStorage.setItem(key, next);
      } catch {
        /* Ignore storage quota/privacy mode errors. */
      }
    },
    [key],
  );
  const value = useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      theme: 'system',
      resolvedTheme:
        typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
          ? 'dark'
          : 'light',
      setTheme: (next) => {
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          /* Ignore */
        }
        applyThemeClass(
          next === 'dark' || (next === 'system' && getSystemDark()) ? 'dark' : 'light',
        );
      },
    };
  }
  return ctx;
}
