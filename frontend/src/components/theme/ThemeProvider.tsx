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
export type ColorPalette = 'indigo' | 'burgundy' | 'emerald' | 'amber';

export const COLOR_PALETTES: Array<{
  id: ColorPalette;
  label: string;
  description: string;
  swatches: [string, string, string];
  bgs: { light: string; dark: string };
}> = [
  {
    id: 'indigo',
    label: 'Flight Deck',
    description: 'Pilot blue, aurora violet and cool chart paper',
    swatches: ['#2e46e6', '#7b5cf6', '#f5f7ff'],
    bgs: { light: '#f5f7ff', dark: '#080e22' },
  },
  {
    id: 'burgundy',
    label: 'Burgundy & Champagne',
    description: 'Deep wine, warm linen & stone (#590907 · #E8D2B5 · #A5A79B)',
    swatches: ['#590907', '#E8D2B5', '#A5A79B'],
    bgs: { light: '#f6eee2', dark: '#140606' },
  },
  {
    id: 'emerald',
    label: 'Forest & Stone',
    description: 'Deep botanical spruce, sage & limestone',
    swatches: ['#1B4332', '#95D5B2', '#A5A79B'],
    bgs: { light: '#f2f7f4', dark: '#06130e' },
  },
  {
    id: 'amber',
    label: 'Obsidian & Gold',
    description: 'Warm espresso terracotta & burnished champagne',
    swatches: ['#9A3412', '#E8D2B5', '#D97706'],
    bgs: { light: '#faf3eb', dark: '#120d08' },
  },
];

export const THEME_STORAGE_KEY = 'jobpilot-theme';
export const PALETTE_STORAGE_KEY = 'jobpilot-palette';

interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (next: ThemePreference) => void;
  palette: ColorPalette;
  setPalette: (next: ColorPalette) => void;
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

function readStoredPalette(key: string = PALETTE_STORAGE_KEY): ColorPalette {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'indigo' || raw === 'burgundy' || raw === 'emerald' || raw === 'amber') {
      return raw;
    }
  } catch {
    /* Storage may be unavailable in restricted contexts. */
  }
  return 'indigo';
}

export function applyThemeClass(resolved: ResolvedTheme, palette: ColorPalette = 'indigo') {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  if (palette === 'indigo') {
    root.removeAttribute('data-palette');
  } else {
    root.setAttribute('data-palette', palette);
  }
  root.style.colorScheme = resolved;
  const meta = COLOR_PALETTES.find((item) => item.id === palette) ?? COLOR_PALETTES[0]!;
  const bg = resolved === 'dark' ? meta.bgs.dark : meta.bgs.light;
  root.style.backgroundColor = bg;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', resolved);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const user = useSession();
  const key = user ? THEME_STORAGE_KEY + ':' + user.id : THEME_STORAGE_KEY;
  const paletteKey = user ? PALETTE_STORAGE_KEY + ':' + user.id : PALETTE_STORAGE_KEY;
  const [theme, setThemeState] = useState<ThemePreference>(() => readStoredTheme());
  const [palette, setPaletteState] = useState<ColorPalette>(() => readStoredPalette());
  const previous = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (user === undefined) return;
    const switching = previous.current !== undefined && previous.current !== key;
    previous.current = key;
    let next = readStoredTheme(key);
    let nextPalette = readStoredPalette(paletteKey);
    try {
      if (!localStorage.getItem(key) && !switching) next = readStoredTheme();
      if (!localStorage.getItem(paletteKey) && !switching) nextPalette = readStoredPalette();
      if (switching && !user) {
        next = 'system';
        nextPalette = 'indigo';
      }
      localStorage.setItem(THEME_STORAGE_KEY, next);
      localStorage.setItem(key, next);
      localStorage.setItem(PALETTE_STORAGE_KEY, nextPalette);
      localStorage.setItem(paletteKey, nextPalette);
    } catch {}
    setThemeState(next);
    setPaletteState(nextPalette);
  }, [key, paletteKey, user]);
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
    applyThemeClass(resolvedTheme, palette);
  }, [resolvedTheme, palette]);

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
  const setPalette = useCallback(
    (next: ColorPalette) => {
      setPaletteState(next);
      try {
        localStorage.setItem(PALETTE_STORAGE_KEY, next);
        localStorage.setItem(paletteKey, next);
      } catch {
        /* Ignore storage quota/privacy mode errors. */
      }
    },
    [paletteKey],
  );
  const value = useMemo(
    () => ({ theme, resolvedTheme, setTheme, palette, setPalette }),
    [theme, resolvedTheme, setTheme, palette, setPalette],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    const resolved: ResolvedTheme =
      typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
        ? 'dark'
        : 'light';
    const currentPalette =
      typeof document !== 'undefined'
        ? ((document.documentElement.getAttribute('data-palette') as ColorPalette | null) ?? 'indigo')
        : 'indigo';
    return {
      theme: 'system',
      resolvedTheme: resolved,
      palette: currentPalette,
      setTheme: (next) => {
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          /* Ignore */
        }
        applyThemeClass(
          next === 'dark' || (next === 'system' && getSystemDark()) ? 'dark' : 'light',
          currentPalette,
        );
      },
      setPalette: (next) => {
        try {
          localStorage.setItem(PALETTE_STORAGE_KEY, next);
        } catch {
          /* Ignore */
        }
        applyThemeClass(resolved, next);
      },
    };
  }
  return ctx;
}
