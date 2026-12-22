import type { Config } from 'tailwindcss';

function cssVarColor(name: string) {
  return `color-mix(in srgb, var(${name}) calc(<alpha-value> * 100%), transparent)`;
}

const config: Config = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Segoe UI"', 'system-ui', 'sans-serif'],
        display: ['Georgia', 'Cambria', 'serif'],
      },
      colors: {
        border: cssVarColor('--border'),
        input: cssVarColor('--input'),
        ring: cssVarColor('--ring'),
        background: cssVarColor('--background'),
        foreground: cssVarColor('--foreground'),
        primary: {
          DEFAULT: cssVarColor('--primary'),
          foreground: cssVarColor('--primary-foreground'),
        },
        secondary: {
          DEFAULT: cssVarColor('--secondary'),
          foreground: cssVarColor('--secondary-foreground'),
        },
        destructive: {
          DEFAULT: cssVarColor('--destructive'),
          foreground: cssVarColor('--destructive-foreground'),
        },
        muted: {
          DEFAULT: cssVarColor('--muted'),
          foreground: cssVarColor('--muted-foreground'),
        },
        accent: {
          DEFAULT: cssVarColor('--accent'),
          foreground: cssVarColor('--accent-foreground'),
        },
        card: {
          DEFAULT: cssVarColor('--card'),
          foreground: cssVarColor('--card-foreground'),
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
    },
  },
  plugins: [],
};

export default config;
