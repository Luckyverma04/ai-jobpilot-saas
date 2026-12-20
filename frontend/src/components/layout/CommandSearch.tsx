import { useModal } from './useModal';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getSearchablePages, type FeatureFlagsLike } from '@/config/nav';
import { cn } from '@/utils/cn';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target.isContentEditable ||
    target.closest('[contenteditable]:not([contenteditable="false"])')
  )
    return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function CommandSearch({
  isAdmin,
  interviewFeatures,
}: {
  isAdmin: boolean;
  interviewFeatures?: FeatureFlagsLike;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const dialog = useModal(open);
  useEffect(() => {
    if (open)
      document.getElementById('page-option-' + activeIndex)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open, query]);
  const pages = useMemo(
    () => getSearchablePages(isAdmin, interviewFeatures),
    [isAdmin, interviewFeatures],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return pages;
    return pages.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.groupLabel.toLowerCase().includes(q) ||
        p.keywords.some((kw) => kw.toLowerCase().includes(q)) ||
        [p.label, ...p.keywords].some((term) => {
          let i = 0;
          for (const ch of term.toLowerCase()) if (ch === q[i]) i++;
          return i === q.length;
        }),
    );
  }, [pages, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.repeat ||
        e.defaultPrevented ||
        (!open && document.querySelector('dialog[open]'))
      )
        return;
      const isCtrlK =
        (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k';
      const isSlash =
        e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target);

      if (isCtrlK || isSlash) {
        e.preventDefault();
        setQuery('');
        setOpen(true);
        return;
      }
      if (open && e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  function openRoute(to: string) {
    setOpen(false);
    setQuery('');
    navigate(to);
  }

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        aria-label="Search pages"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
        className="h-9 gap-2 px-2.5 text-muted-foreground hover:text-foreground sm:px-3"
      >
        <Search className="h-4 w-4 text-primary" aria-hidden="true" />
        <span className="hidden text-xs sm:inline">Search pages…</span>
        <kbd className="hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground md:inline">
          Ctrl+K
        </kbd>
      </Button>
      {open && (
        <dialog
          ref={dialog}
          aria-label="Quick page navigation"
          onCancel={() => setOpen(false)}
          className="command-modal fixed inset-0 m-0 flex h-dvh max-h-none w-screen max-w-none items-start justify-center bg-transparent p-4 pt-[12vh] text-foreground"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-card/95 text-card-foreground shadow-2xl backdrop-blur-xl">
            <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                role="combobox"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-controls="page-options"
                aria-activedescendant={filtered.length ? 'page-option-' + activeIndex : undefined}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveIndex((prev) =>
                      filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0,
                    );
                  } else if (e.key === 'Enter' && filtered[activeIndex]) {
                    e.preventDefault();
                    openRoute(filtered[activeIndex].to);
                  }
                }}
                placeholder="Jump to a page or feature (e.g. matches, interview, billing)…"
                aria-label="Filter pages"
                className="min-w-0 h-9 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close search"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className="h-8 w-8"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div
              className="max-h-80 overflow-y-auto p-2"
              id="page-options"
              role="listbox"
              aria-label="Matching pages"
            >
              {filtered.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  No pages match "{query}".
                </p>
              ) : (
                filtered.map((item, idx) => {
                  const Icon = item.icon;
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={item.to}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      id={'page-option-' + idx}
                      aria-selected={selected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => openRoute(item.to)}
                      className={cn(
                        'flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors',
                        selected
                          ? 'bg-primary/15 text-foreground'
                          : 'text-foreground hover:bg-accent/70',
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-border bg-muted/60 text-primary">
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{item.label}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.groupLabel}
                          </span>
                        </span>
                      </span>
                      <ArrowRight
                        className={cn(
                          'h-4 w-4 shrink-0 text-muted-foreground transition-opacity',
                          selected ? 'opacity-100 text-primary' : 'opacity-40',
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </dialog>
      )}{' '}
    </>
  );
}
