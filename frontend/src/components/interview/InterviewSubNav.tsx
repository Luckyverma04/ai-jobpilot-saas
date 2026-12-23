import { Fragment, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, useLocation, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import {
  BarChart3,
  BookOpen,
  Bookmark,
  BriefcaseBusiness,
  Building2,
  CalendarCheck2,
  Code2,
  FolderGit2,
  GraduationCap,
  HelpCircle,
  History,
  Keyboard,
  Menu,
  MessageSquare,
  Network,
  Pin,
  Play,
  Search,
  Sparkles,
} from 'lucide-react';
import { authorized, useSession } from '@/api/client';
import { Sheet } from '@/components/ResultTools';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { INTERVIEW_SECTIONS, interviewSectionOf } from '@/config/nav';
import { cn } from '@/utils/cn';
import { useInterviewDashboard, useInterviewFeatures } from './useInterview';

const DrawerAnalyticsSchema = z.object({
  active: z.string().nullable().optional(),
  topics: z.array(z.object({ name: z.string(), score: z.number() })).optional(),
  learning: z
    .object({
      total: z.number(),
      done: z.number(),
      next: z.object({ topic: z.string(), date: z.string() }).nullable(),
    })
    .optional(),
});

interface ModuleItem {
  to: string;
  label: string;
  group: (typeof INTERVIEW_SECTIONS)[number]['label'];
  description: string;
  icon: typeof GraduationCap;
  end?: boolean;
}

/** Heading a module sits under: the same section as in the main menu. */
function sectionLabel(path: string) {
  return INTERVIEW_SECTIONS.find((s) => s.id === interviewSectionOf(path))?.label ?? 'Prepare';
}

function useModules(key: string | null, visit?: string) {
  const [stored, set] = useState<{ key: string; items: string[] }>();
  useEffect(() => {
    if (!key) {
      set(undefined);
      return;
    }
    let items: string[] = [];
    try {
      items = z.array(z.string()).parse(JSON.parse(localStorage.getItem(key) ?? '[]'));
    } catch {
      /* Storage is optional. */
    }
    if (visit) {
      items = [visit, ...items.filter((i) => i !== visit)].slice(0, 4);
      try {
        localStorage.setItem(key, JSON.stringify(items));
      } catch {
        /* Session only. */
      }
    }
    set({ key, items });
  }, [key, visit]);
  const items = key && stored?.key === key ? stored.items : [];
  return {
    items,
    toggle: (path: string) => {
      if (!key) return;
      const next = items.includes(path) ? items.filter((i) => i !== path) : [path, ...items];
      set({ key, items: next });
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Session only. */
      }
    },
  };
}
export function InterviewSubNav({
  sidebarClose,
  resetFilters,
  hasFilters,
}: {
  sidebarClose?: () => void;
  resetFilters?: () => void;
  hasFilters?: boolean;
} = {}) {
  const { data: features } = useInterviewFeatures();
  const user = useSession();
  const sheetId = useId();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const current = pathname.split('/').slice(0, 3).join('/');
  const recent = useModules(
    user?.id ? 'studio-recent:' + user.id : null,
    sidebarClose ? undefined : current,
  );
  const pins = useModules(user?.id ? 'studio-pins:' + user.id : null);
  const qc = useQueryClient();
  const [localOpen, setLocalOpen] = useState(false);
  const drawerOpen = !!sidebarClose || localOpen;
  function setDrawerOpen(open: boolean) {
    if (!open && sidebarClose) sidebarClose();
    else setLocalOpen(open);
  }
  const [moduleQuery, setModuleQuery] = useState('');
  useEffect(() => {
    setLocalOpen(false);
    setModuleQuery('');
  }, [user?.id]);
  const canLoad = !!(user?.emailVerified && features?.prepEnabled);

  // Check due study tasks at most once per hour per browser & user, and never fail the page on 429.
  const remindKey = user?.id ? 'study-reminder:' + user.id : null;
  let remindFresh = false;
  try {
    remindFresh =
      !!remindKey && Date.now() - Number(localStorage.getItem(remindKey) ?? 0) < 3_600_000;
  } catch {
    remindFresh = false;
  }
  useQuery({
    queryKey: ['study-reminder', user?.id],
    enabled: canLoad && !sidebarClose && !!remindKey && !remindFresh,
    retry: false,
    staleTime: 3_600_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      try {
        localStorage.setItem(remindKey!, String(Date.now()));
      } catch {
        // Ignore storage write errors in restricted contexts.
      }
      try {
        const result = await authorized('/interview/roadmap/remind', 'POST', {});
        if (result && typeof result === 'object' && 'sent' in result && result.sent) {
          void qc.invalidateQueries({ queryKey: ['notifications', user?.id] });
        }
        return true;
      } catch {
        return false;
      }
    },
  });

  // Lazily load resume/weak-topic shortcuts only while the drawer is open.
  const analytics = useQuery({
    queryKey: ['interview', 'drawer-analytics', user?.id],
    enabled: drawerOpen && canLoad,
    retry: false,
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const res = await authorized('/interview/analytics', 'GET', undefined, signal);
      return DrawerAnalyticsSchema.parse(res);
    },
  });
  const dashboard = useInterviewDashboard(drawerOpen && canLoad);

  useEffect(() => {
    if (sidebarClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.repeat ||
        e.isComposing ||
        e.defaultPrevented ||
        (!drawerOpen && document.querySelector('dialog[open]'))
      )
        return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setModuleQuery('');
        setLocalOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, sidebarClose]);

  useEffect(()=>{if(!sidebarClose)document.querySelector('[aria-label="Interview Preparation sections"] [aria-current=page]')?.scrollIntoView?.({block:"nearest",inline:"nearest"})},[pathname,sidebarClose,features]);const showCoding=features?.codingEnabled!==false;
  const showRag = features?.ragEnabled!==false;

  // Listed in section order: Prepare, Practice, Progress.
  const sharedTabs: ModuleItem[] = [
    {
      to: '/interview',
      label: 'Overview',
      description: 'Profiles, resume intelligence & readiness overview',
      icon: GraduationCap,
      end: true,
    },
    {
      to: '/interview/projects',
      label: 'Projects',
      description: '15-section project deep dives & 3-language defense scripts',
      icon: FolderGit2,
    },
    {
      to: '/interview/companies',
      label: 'Companies',
      description: 'Company-style technical, HR & managerial rounds',
      icon: Building2,
    },
    ...(showRag
      ? [
          {
            to: '/interview/library',
            label: 'Library',
            description: 'Private & shared indexed RAG notes and citations',
            icon: BookOpen,
          },
        ]
      : []),
    {
      to: '/interview/questions',
      label: 'Questions',
      description: 'Personalized role & resume question bank',
      icon: HelpCircle,
    },
    {
      to: '/interview/mock',
      label: 'Mock',
      description: 'Adaptive turn-by-turn mock sessions & answer grading',
      icon: MessageSquare,
    },
    ...(showCoding
      ? [
          {
            to: '/interview/coding',
            label: 'Coding',
            description: 'DSA, SQL & backend coding practice with review',
            icon: Code2,
          },
          {
            to: '/interview/system-design',
            label: 'System Design',
            description: 'Scalability, caching & architecture design scenarios',
            icon: Network,
          },
        ]
      : []),
    {
      to: '/interview/roadmap',
      label: 'Roadmap',
      description: '3 to 30-day adaptive learning roadmap & tasks',
      icon: CalendarCheck2,
    },
    {
      to: '/interview/analytics',
      label: 'Analytics',
      description: 'Readiness dimensions, weak topics & quota meter',
      icon: BarChart3,
    },
    {
      to: '/interview/history',
      label: 'History',
      description: 'Past mock sessions & coding attempts',
      icon: History,
    },
  ].map((item) => ({ ...item, group: sectionLabel(item.to) }));

  const allModules: ModuleItem[] = sharedTabs.map((item) =>
    item.to === '/interview/mock'
      ? { ...item, label: 'Mock Interview' }
      : item.to === '/interview/roadmap'
        ? { ...item, label: 'Study Plan' }
        : item.to === '/interview/library'
          ? { ...item, label: 'Learning Library' }
          : item,
  );
  allModules.splice(1, 0, {
    to: '/interview/jobs',
    label: 'Job Prep',
    group: sectionLabel('/interview/jobs'),
    description: 'Job skill-gap analysis & targeted preparation',
    icon: BriefcaseBusiness,
  });

  const quick = (paths: string[]) => paths.flatMap((to) => allModules.filter((m) => m.to === to));
  const progress = analytics.data?.learning;
  const needle = moduleQuery.trim().toLowerCase();
  const filteredModules = needle
    ? allModules.filter(
        (m) =>
          m.label.toLowerCase().includes(needle) ||
          m.description.toLowerCase().includes(needle) ||
          m.group.toLowerCase().includes(needle),
      )
    : allModules;

  const weakTopic = analytics.data?.topics?.find((t) => t.score < 60) ?? null;
  const activeSessionId =
    analytics.data?.active ??
    dashboard.data?.recentSessions?.find((s) => s.status === 'IN_PROGRESS' || s.status === 'PAUSED')
      ?.id ??
    null;
  const studyNext = analytics.data?.learning?.next ?? null;

  const moduleRow = (mod: ModuleItem, showGroup: boolean) => {
    const Icon = mod.icon;
    return (
      <div key={mod.to} className="flex items-center gap-1">
        <NavLink
          to={mod.to}
          end={mod.end}
          onClick={() => {
            setModuleQuery('');
            setDrawerOpen(false);
          }}
          className={({ isActive }) =>
            cn(
              'flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border p-3 transition-colors',
              isActive
                ? 'border-primary/40 bg-primary/10 text-foreground'
                : 'border-border bg-card hover:border-primary/30 hover:bg-muted/50',
            )
          }
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Icon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold text-foreground">
                {mod.label}
              </p>
              <p className="break-words text-xs text-muted-foreground">
                {mod.description}
              </p>
            </div>
          </div>
          {showGroup && (
            <Badge variant="outline" className="hidden shrink-0 text-[10px] sm:inline-flex">
              {mod.group}
            </Badge>
          )}
        </NavLink>
        <button
          type="button"
          aria-label={'Pin ' + mod.label}
          aria-pressed={pins.items.includes(mod.to)}
          className="rounded-lg border border-border p-3 text-primary aria-pressed:bg-primary/15"
          onClick={() => pins.toggle(mod.to)}
        >
          <Pin
            size={16}
            fill={pins.items.includes(mod.to) ? 'currentColor' : 'none'}
          />
        </button>
      </div>
    );
  };

  return (
    <>
      {!sidebarClose && (
        <nav
          aria-label="Interview Preparation sections"
          className="flex min-w-0 items-center justify-between gap-2 rounded-2xl border border-border bg-card p-2 shadow-sm"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-0.5">
            {sharedTabs.map((tab, index) => {
              const Icon = tab.icon;
              return (
                <Fragment key={tab.to}>
                  {index > 0 && tab.group !== sharedTabs[index - 1]!.group && (
                    <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />
                  )}
                  <NavLink
                    to={tab.to}
                    end={tab.end}
                    className={({ isActive }) =>
                      cn(
                        'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors sm:text-sm',
                        isActive
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                      )
                    }
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{tab.label}</span>
                  </NavLink>
                </Fragment>
              );
            })}
          </div>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-expanded={drawerOpen}
            aria-controls={drawerOpen ? sheetId : undefined}
            aria-haspopup="dialog"
            aria-keyshortcuts="Alt+i"
            aria-label="Open Interview Prep menu"
            title="Open Interview Prep menu (Alt+I)"
            onClick={() => setDrawerOpen(true)}
            className="shrink-0 gap-1.5"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
            <span>Prep menu</span>
          </Button>
        </nav>
      )}

      {drawerOpen && (
        <Sheet
          id={sheetId}
          title="Interview Prep Studio"
          close={() => {
            setDrawerOpen(false);
            setModuleQuery('');
          }}
        >
          <div className="space-y-5">
            <Link
              className="font-semibold text-primary underline"
              to="/interview"
              onClick={() => setDrawerOpen(false)}
            >
              Open in full view
            </Link>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary/10 px-3 py-2 text-xs text-foreground">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Keyboard className="h-3.5 w-3.5 text-primary" />
                Shortcut: <kbd className="rounded border border-border bg-card px-1.5 py-0.5">Alt+I</kbd> toggle
                · <kbd className="rounded border border-border bg-card px-1.5 py-0.5">Esc</kbd> close
              </span>
              <Badge variant="outline" className="bg-card text-primary">
                {allModules.length} modules
              </Badge>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                data-initial-focus=""
                aria-label="Filter Interview Prep modules"
                placeholder="Search modules…"
                value={moduleQuery}
                onChange={(e) => setModuleQuery(e.target.value)}
                className="field pl-9"
              />
            </div>
            {(moduleQuery || params.has('topic') || params.has('bookmarked') || hasFilters) && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => {
                  setModuleQuery('');
                  resetFilters?.();
                  const next = new URLSearchParams(params);
                  next.delete('topic');
                  next.delete('bookmarked');
                  setParams(next, { replace: true });
                }}
              >
                Reset filters
              </Button>
            )}
            {!needle && (
              <>
                {(
                  [
                    ['Pinned', quick(pins.items)],
                    ['Recent', quick(recent.items.filter((i) => i !== current)).slice(0, 3)],
                  ] as const
                ).map(
                  ([label, items]) =>
                    items.length > 0 && (
                      <section
                        key={label}
                        aria-label={label}
                        className="flex flex-wrap items-center gap-2 text-xs"
                      >
                        <strong>{label}</strong>
                        {items.map((m) => (
                          <Link
                            key={m.to}
                            to={m.to}
                            onClick={() => setDrawerOpen(false)}
                            className="rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-primary"
                          >
                            {m.label}
                          </Link>
                        ))}
                      </section>
                    ),
                )}
                {(analytics.isFetching || dashboard.isFetching) && (
                  <p role="status" className="drawer-progress">
                    Checking topics and practice sessions…
                  </p>
                )}
                {(analytics.isError || dashboard.isError) && (
                  <div role="alert">
                    Some shortcuts are unavailable.{' '}
                    <Button
                      size="sm"
                      disabled={analytics.isFetching || dashboard.isFetching}
                      onClick={() => {
                        if (analytics.isError) void analytics.refetch();
                        if (dashboard.isError) void dashboard.refetch();
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                )}
                {progress && progress.total > 0 && (
                  <div className="text-sm font-medium text-foreground">
                    {progress.done === progress.total ? 'Study plan complete' : 'Study plan'} ·{' '}
                    {progress.done} of {progress.total} tasks complete
                    <progress
                      className="block w-full accent-emerald-600"
                      aria-label="Study progress"
                      max={progress.total}
                      value={progress.done}
                    />
                  </div>
                )}
                {/* Helpful shortcuts: Starred questions, Weak topic, Recent session & Study plan resume */}
                <section aria-label="Quick interview shortcuts" className="space-y-2.5">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Quick shortcuts
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Link
                      to="/interview/questions?bookmarked=1"
                      onClick={() => {
                        setModuleQuery('');
                        setDrawerOpen(false);
                      }}
                      className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs transition hover:border-amber-500/50"
                    >
                      <Bookmark className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div className="min-w-0">
                        <strong className="block text-foreground">Starred questions</strong>
                        <span className="text-muted-foreground">Review bookmarked prompts</span>
                      </div>
                    </Link>

                    <Link
                      to={
                        weakTopic
                          ? `/interview/questions?topic=${encodeURIComponent(weakTopic.name)}`
                          : '/interview/analytics'
                      }
                      onClick={() => {
                        setModuleQuery('');
                        setDrawerOpen(false);
                      }}
                      className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs transition hover:border-destructive/50"
                    >
                      <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                      <div className="min-w-0">
                        <strong className="block text-foreground">
                          {weakTopic ? `Weak topic · ${weakTopic.name}` : 'Topic readiness'}
                        </strong>
                        <span className="text-muted-foreground">
                          {weakTopic
                            ? `Current score ${weakTopic.score}% · drill now`
                            : 'Inspect topic readiness'}
                        </span>
                      </div>
                    </Link>

                    <Link
                      to={
                        activeSessionId ? `/interview/mock/${activeSessionId}` : '/interview/mock'
                      }
                      onClick={() => {
                        setModuleQuery('');
                        setDrawerOpen(false);
                      }}
                      className="flex items-start gap-2.5 rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs transition hover:border-primary/50"
                    >
                      <Play className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <div className="min-w-0">
                        <strong className="block text-foreground">
                          {activeSessionId ? 'Resume active mock' : 'Start mock session'}
                        </strong>
                        <span className="text-muted-foreground">
                          {activeSessionId
                            ? 'Continue paused/in-progress turn'
                            : 'Launch role-targeted interview'}
                        </span>
                      </div>
                    </Link>

                    <Link
                      to="/interview/roadmap"
                      onClick={() => {
                        setModuleQuery('');
                        setDrawerOpen(false);
                      }}
                      className="flex items-start gap-2.5 rounded-xl border border-teal-500/30 bg-teal-500/10 p-3 text-xs transition hover:border-teal-500/50"
                    >
                      <CalendarCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
                      <div className="min-w-0">
                        <strong className="block text-foreground">Continue study plan</strong>
                        <span className="block truncate text-muted-foreground">
                          {studyNext
                            ? `Next: ${studyNext.topic} (${studyNext.date})`
                            : 'Open personalized schedule'}
                        </span>
                      </div>
                    </Link>
                  </div>
                </section>
              </>
            )}{' '}
            {/* All 12 Quick-Jump Modules */}
            <section aria-label="All Interview Prep modules" className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                All modules ({filteredModules.length})
              </p>
              {filteredModules.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  No Interview Prep modules match &ldquo;{moduleQuery}&rdquo;.
                </p>
              ) : needle ? (
                <div className="space-y-1.5">{filteredModules.map((mod) => moduleRow(mod, true))}</div>
              ) : (
                INTERVIEW_SECTIONS.map(({ id, label }) => (
                  <section key={id} aria-label={label + ' modules'} className="space-y-1.5">
                    <h3 className="pt-1 text-xs font-semibold text-foreground">{label}</h3>
                    {allModules
                      .filter((m) => m.group === label)
                      .map((mod) => moduleRow(mod, false))}
                  </section>
                ))
              )}
            </section>
          </div>
        </Sheet>
      )}
    </>
  );
}
