import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';
import { useTheme, COLOR_PALETTES, type ThemePreference } from './ThemeProvider';

const OPTIONS: Array<{ value: ThemePreference; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, resolvedTheme, setTheme, palette, setPalette } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const ActiveIcon = resolvedTheme === 'dark' ? Moon : Sun;

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Theme: ${theme}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="h-9 gap-1.5 px-2.5"
      >
        <ActiveIcon className="h-4 w-4 text-primary" aria-hidden="true" />
        <span className="hidden text-xs font-medium capitalize sm:inline">{theme}</span>
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      </Button>

      {open && (
        <div
          role="menu"
          aria-label="Choose color theme"
          className="absolute right-0 z-50 mt-2 w-56 rounded-xl border border-border bg-card/95 p-1.5 text-card-foreground shadow-lg backdrop-blur-md"
        >
          {OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  setTheme(opt.value);
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors',
                  selected
                    ? 'bg-primary/15 text-primary'
                    : 'text-foreground hover:bg-accent hover:text-accent-foreground',
                )}
              >
                <span className="flex items-center gap-2">
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {opt.label}
                </span>
                {selected && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            );
          })}
          <div className="my-1.5 border-t border-border" role="separator" />
          <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Color palette
          </p>
          {COLOR_PALETTES.map((item) => {
            const selected = palette === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  setPalette(item.id);
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors',
                  selected
                    ? 'bg-primary/15 text-primary'
                    : 'text-foreground hover:bg-accent hover:text-accent-foreground',
                )}
              >
                <span className="flex items-center gap-2 truncate">
                  <span className="flex items-center -space-x-1" aria-hidden="true">
                    {item.swatches.map((hex) => (
                      <span
                        key={hex}
                        className="h-3 w-3 rounded-full border border-border/80"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                  <span className="truncate">{item.label}</span>
                </span>
                {selected && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
