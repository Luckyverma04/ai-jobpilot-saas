import { cn } from '@/utils/cn';
import { useTheme, type ColorPalette } from '@/components/theme/ThemeProvider';

export type BackgroundVariant = 'app' | 'interview' | 'automation';

const ORB_PALETTES: Record<BackgroundVariant, [string, string, string]> = {
  app: ['bg-[#6366f1]', 'bg-[#8b5cf6]', 'bg-[#22d3ee]'],
  interview: ['bg-[#8b5cf6]', 'bg-[#d946ef]', 'bg-[#38bdf8]'],
  automation: ['bg-[#14b8a6]', 'bg-[#10b981]', 'bg-[#6366f1]'],
};

const PALETTE_OVERRIDES: Partial<Record<ColorPalette, [string, string, string]>> = {
  burgundy: ['bg-[#590907]', 'bg-[#E8D2B5]', 'bg-[#A5A79B]'],
  emerald: ['bg-[#1B4332]', 'bg-[#52B788]', 'bg-[#A5A79B]'],
  amber: ['bg-[#9A3412]', 'bg-[#E8D2B5]', 'bg-[#D97706]'],
};

const GRAIN_DATA_URI =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160' viewBox='0 0 160 160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)' opacity='1'/%3E%3C/svg%3E\")";

// Static compile-time manifest; optional .webp files placed in public/bg/ stay zero-error if absent.
const OPTIONAL_BG_ASSETS = import.meta.glob('../../../public/bg/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

function resolveOptionalBg(variant: BackgroundVariant, mode: 'light' | 'dark'): string | null {
  const suffix = `/${variant}-${mode}.webp`;
  const match = Object.entries(OPTIONAL_BG_ASSETS).find(([key]) => key.endsWith(suffix));
  return match ? match[1] : null;
}

export function PageBackground({ variant }: { variant: BackgroundVariant }) {
  const { palette } = useTheme();
  const [orb1, orb2, orb3] = PALETTE_OVERRIDES[palette] ?? ORB_PALETTES[variant];
  const lightAsset = resolveOptionalBg(variant, 'light');
  const darkAsset = resolveOptionalBg(variant, 'dark');

  return (
    <div
      aria-hidden="true"
      data-bg-variant={variant}
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-background transition-colors duration-200"
    >
      {/* Layer 2: Floating CSS mesh orbs */}
      <div
        className={cn(
          'page-bg-orb page-bg-orb-1 absolute -left-24 -top-24 h-[34rem] w-[34rem] rounded-full blur-3xl',
          'opacity-40 dark:opacity-30',
          orb1,
        )}
      />
      <div
        className={cn(
          'page-bg-orb page-bg-orb-2 absolute right-[-8rem] top-[12%] h-[32rem] w-[32rem] rounded-full blur-3xl',
          'opacity-35 dark:opacity-25',
          orb2,
        )}
      />
      <div
        className={cn(
          'page-bg-orb page-bg-orb-3 absolute bottom-[-10rem] left-[28%] h-[30rem] w-[30rem] rounded-full blur-3xl',
          'opacity-40 dark:opacity-30',
          orb3,
        )}
      />

      {/* Layer 3: Subtle procedural grain overlay */}
      <div
        className="absolute inset-0 opacity-[0.045] mix-blend-overlay"
        style={{ backgroundImage: GRAIN_DATA_URI }}
      />

      {/* Optional image layer when generated .webp assets exist under public/bg/ */}
      {lightAsset && (
        <div
          className="absolute inset-0 bg-cover bg-center opacity-50 mix-blend-multiply dark:hidden"
          style={{ backgroundImage: `url(${lightAsset})` }}
        />
      )}
      {darkAsset && (
        <div
          className="absolute inset-0 hidden bg-cover bg-center opacity-50 mix-blend-soft-light dark:block"
          style={{ backgroundImage: `url(${darkAsset})` }}
        />
      )}

      {/* Layer 4: Soft vignette keeping central UI cards calm */}
      <div
        className="absolute inset-0 dark:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 50% 45%, transparent 45%, rgba(226, 232, 248, 0.55) 100%)',
        }}
      />
      <div
        className="absolute inset-0 hidden dark:block"
        style={{
          background:
            'radial-gradient(ellipse at 50% 45%, transparent 42%, rgba(4, 7, 18, 0.68) 100%)',
        }}
      />
    </div>
  );
}
