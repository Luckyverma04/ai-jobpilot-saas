import { useEffect, useId, useState } from 'react';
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
  group: 'Core' | 'Practice' | 'Insights' | 'Library';
  description: string;
  icon: typeof GraduationCap;
  end?: boolean;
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

  // A visit checks due tasks once, without a timer or a background worker.
  useQuery({
    queryKey: ['study-reminder', user?.id],
    enabled: canLoad && !sidebarClose,
    retry: false,
    staleTime: 3_600_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const result = await authorized('/interview/roadmap/remind', 'POST', {});
      if (result && typeof result === 'object' && 'sent' in result && result.sent)
        void qc.invalidateQueries({ queryKey: ['notifications', user?.id] });
      return true;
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

  const primaryTabs: ModuleItem[] = [
    {
      to: '/interview',
      label: 'Overview',
      group: 'Core',
      description: 'Profiles, resume intelligence & readiness overview',
      icon: GraduationCap,
      end: true,
    },
    {
      to: '/interview/questions',
      label: 'Questions',
      group: 'Practice',
      description: 'Personalized role & resume question bank',
      icon: HelpCircle,
    },
    {
      to: '/interview/mock',
      label: 'Mock Interview',
      group: 'Practice',
      description: 'Adaptive turn-by-turn mock sessions & answer grading',
      icon: MessageSquare,
    },
    {
      to: '/interview/roadmap',
      label: 'Study Plan',
      group: 'Core',
      description: '3 to 30-day adaptive learning roadmap & tasks',
      icon: CalendarCheck2,
    },
  ];

  const allModules: ModuleItem[] = [
    ...primaryTabs,
    {
      to: '/interview/projects',
      label: 'Projects',
      group: 'Core',
      description: '15-section project deep dives & 3-language defense scripts',
      icon: FolderGit2,
    },
    {
      to: '/interview/jobs',
      label: 'Job Prep',
      group: 'Core',
      description: 'Job skill-gap analysis & targeted preparation',
      icon: BriefcaseBusiness,
    },
    {
      to: '/interview/companies',
      label: 'Companies',
      group: 'Practice',
      description: 'Company-style technical, HR & managerial rounds',
      icon: Building2,
    },
    {
      to: '/interview/analytics',
      label: 'Progress',
      group: 'Insights',
      description: 'Readiness dimensions, weak topics & quota meter',
      icon: BarChart3,
    },
    {
      to: '/interview/history',
      label: 'History',
      group: 'Insights',
      description: 'Past mock sessions & coding attempts',
      icon: History,
    },
    ...(features?.codingEnabled
      ? [
          {
            to: '/interview/coding',
            label: 'Coding',
            group: 'Practice' as const,
            description: 'DSA, SQL & backend coding practice with review',
            icon: Code2,
          },
          {
            to: '/interview/system-design',
            label: 'System Design',
            group: 'Practice' as const,
            description: 'Scalability, caching & architecture design scenarios',
            icon: Network,
          },
        ]
      : []),
    ...(features?.ragEnabled
      ? [
          {
            to: '/interview/library',
            label: 'Learning Library',
            group: 'Library' as const,
            description: 'Private & shared indexed RAG notes and citations',
            icon: BookOpen,
          },
        ]
      : []),
  ];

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

  return (
    <>
      {!sidebarClose && (
        <nav
          aria-label="Interview Preparation sections"
          className="studio-links flex items-center justify-between gap-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
            {primaryTabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <NavLink
                  key={tab.to}
                  to={tab.to}
                  end={tab.end}
                  className={({ isActive }) =>
                    cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:text-sm',
                      isActive
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                    )
                  }
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </NavLink>
              );
            })}
          </div>

          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={drawerOpen}
            aria-controls={drawerOpen ? sheetId : undefined}
            aria-haspopup="dialog"
            aria-keyshortcuts="Alt+i"
            aria-label="Open Interview Prep menu"
            onClick={() => setDrawerOpen(true)}
            className="shrink-0 gap-1.5 border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100"
          >
            <Menu className="h-4 w-4" />
            <span>All modules</span>
            <kbd className="hidden rounded border border-indigo-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 sm:inline">
              Alt+I
            </kbd>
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
              className="font-semibold text-indigo-700 underline"
              to="/interview"
              onClick={() => setDrawerOpen(false)}
            >
              Open in full view
            </Link>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-900">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Keyboard className="h-3.5 w-3.5 text-indigo-600" />
                Shortcut: <kbd className="rounded border bg-white px-1.5 py-0.5">Alt+I</kbd> toggle
                · <kbd className="rounded border bg-white px-1.5 py-0.5">Esc</kbd> close
              </span>
              <Badge variant="outline" className="bg-white text-indigo-700">
                {allModules.length} modules
              </Badge>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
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
                            className="rounded-lg border bg-indigo-50 px-3 py-2 text-indigo-900"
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
                  <div className="text-sm font-medium text-indigo-900">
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
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Quick shortcuts
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Link
                      to="/interview/questions?bookmarked=1"
                      onClick={() => {
                        setModuleQuery('');
                        setDrawerOpen(false);
                      }}
                      className="flex items-start gap-2.5 rounded-xl border border-amber-200/80 bg-amber-50/50 p-3 text-xs transition hover:border-amber-300 hover:bg-amber-50"
                    >
                      <Bookmark className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                      <div className="min-w-0">
                        <strong className="block text-slate-900">Starred questions</strong>
                        <span className="text-slate-600">Review bookmarked prompts</span>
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
                      className="flex items-start gap-2.5 rounded-xl border border-rose-200/80 bg-rose-50/40 p-3 text-xs transition hover:border-rose-300 hover:bg-rose-50"
                    >
                      <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                      <div className="min-w-0">
                        <strong className="block text-slate-900">
                          {weakTopic ? `Weak topic · ${weakTopic.name}` : 'Topic readiness'}
                        </strong>
                        <span className="text-slate-600">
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
                      className="flex items-start gap-2.5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-3 text-xs transition hover:border-indigo-300 hover:bg-indigo-50"
                    >
                      <Play className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                      <div className="min-w-0">
                        <strong className="block text-slate-900">
                          {activeSessionId ? 'Resume active mock' : 'Start mock session'}
                        </strong>
                        <span className="text-slate-600">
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
                      className="flex items-start gap-2.5 rounded-xl border border-teal-200/80 bg-teal-50/50 p-3 text-xs transition hover:border-teal-300 hover:bg-teal-50"
                    >
                      <CalendarCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" />
                      <div className="min-w-0">
                        <strong className="block text-slate-900">Continue study plan</strong>
                        <span className="truncate block text-slate-600">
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
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                All modules ({filteredModules.length})
              </p>
              {filteredModules.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                  No Interview Prep modules match &ldquo;{moduleQuery}&rdquo;.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {filteredModules.map((mod) => {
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
                                ? 'border-indigo-300 bg-indigo-50/90 text-indigo-950'
                                : 'border-slate-200/80 bg-white hover:border-indigo-200 hover:bg-slate-50',
                            )
                          }
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
                              <Icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <p className="break-words text-sm font-semibold text-slate-900">
                                {mod.label}
                              </p>
                              <p className="break-words text-xs text-slate-500">
                                {mod.description}
                              </p>
                            </div>
                          </div>
                          <Badge
                            variant="outline"
                            className="hidden shrink-0 text-[10px] sm:inline-flex"
                          >
                            {mod.group}
                          </Badge>
                        </NavLink>
                        <button
                          type="button"
                          aria-label={'Pin ' + mod.label}
                          aria-pressed={pins.items.includes(mod.to)}
                          className="rounded-lg border p-3 text-indigo-700 aria-pressed:bg-indigo-100"
                          onClick={() => pins.toggle(mod.to)}
                        >
                          <Pin
                            size={16}
                            fill={pins.items.includes(mod.to) ? 'currentColor' : 'none'}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </Sheet>
      )}
    </>
  );
}
