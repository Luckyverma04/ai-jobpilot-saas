import { EmptyState } from '@/components/ui/States';
import { DeterministicNotice } from '@/components/privacy/DeterministicNotice';
import { UpgradeUnlockPrompt } from '@/components/billing/UpgradeUnlockPrompt';
import { ToolDrawer } from '@/components/ToolDrawer';
import { Distribution } from '@/components/WorkspaceTools';
import { Results, Pick, Sheet } from '@/components/ResultTools';
import './MatchesPage.css';
import { track, useOptions } from '@/components/Workspace';
import { QuickFilters } from '@/components/QuickFilters';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useInRouterContext, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  CheckCircle2,
  Compass,
  FileText,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import {
  MatchPageSchema,
  JobMatchSchema,
  MatchSummarySchema,
  MatchRunSchema,
  MatchRecommendation,
  QuickSearchResultSchema,
  ResumeSchema,
  type JobMatchDto,
} from '@jobpilot/shared';
import { CoachResponse } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader, LoadingCards } from '@/components/ui/Loader';
import { Field, FieldGroup, PageHeader, Section, StatCard } from '@/components/ui/PagePrimitives';
import { Apply } from './JobsPage';
import { JobFeedback } from '@/components/discovery/JobFeedback';
import { JobReport } from '@/components/discovery/JobReport';
import { SourceBadge } from '@/components/discovery/SourceBadge';
import {
  AlsoListedOn,
  EligibilityChips,
  FreshnessBadge,
  IndiaSignals,
  PostedAgo,
  RiskNotice,
  SalaryApprox,
  WhyRecommended,
} from '@/components/discovery/JobSignals';
import { IndiaFilterFields } from '@/components/discovery/IndiaFilterFields';
import { DeadlineBadge } from '@/components/discovery/deadline';
import { display } from './SourcesPanel';

const tones: Record<MatchRecommendation, string> = {
  STRONG_MATCH: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  GOOD_MATCH: 'border-primary/30 bg-primary/15 text-primary',
  PARTIAL_MATCH: 'border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300',
  LOW_MATCH: 'border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-300',
};

const ringColors: Record<MatchRecommendation, string> = {
  STRONG_MATCH: '#10b981',
  GOOD_MATCH: 'var(--primary)',
  PARTIAL_MATCH: '#f59e0b',
  LOW_MATCH: '#f43f5e',
};

function ScoreRing({ score, level }: { score: number; level: MatchRecommendation }) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const r = 20;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  return (
    <div
      className="relative flex h-14 w-14 shrink-0 items-center justify-center"
      role="img"
      aria-label={`Match score ${clamped}%`}
    >
      <svg className="h-14 w-14 -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r={r} fill="none" stroke="var(--border)" strokeWidth="4.5" />
        <circle
          cx="24"
          cy="24"
          r={r}
          fill="none"
          stroke={ringColors[level]}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
        />
      </svg>
      <strong className="absolute text-xs font-bold tabular-nums text-foreground">
        {clamped}%
      </strong>
    </div>
  );
}

function MatchBadge({ level }: { level: MatchRecommendation }) {
  return <Badge className={tones[level]}>{display(level)}</Badge>;
}

function MatchProgress({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="flex items-center gap-3 rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 text-sm font-semibold text-foreground"
    >
      <span aria-hidden="true" className="match-bubbles">
        <i />
        <i />
        <i />
        <i />
      </span>
      {message}
    </div>
  );
}

function Experience({ match: m }: { match: JobMatchDto }) {
  const duration = m.explanation.match(/Work history: ([^.]+)\./)?.[1];
  const requirement =
    m.job.experienceLabel || (m.job.experienceLevel && display(m.job.experienceLevel));
  const verdict = m.experienceMatch
    ? 'Aligned'
    : m.scoreBreakdown?.experience != null
      ? 'Not aligned'
      : null;
  return (
    <span className="text-xs text-muted-foreground">
      {[
        'Experience',
        duration,
        requirement ? 'Job: ' + requirement : 'Requirement not listed',
        verdict,
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
}

function Highlights({ match: m }: { match: JobMatchDto }) {
  const [expanded, setExpanded] = useState(false);
  const chips = [
    ...m.matchedSkills.map((name) => ({ name, gap: false })),
    ...m.missingSkills.map((name) => ({ name, gap: true })),
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <MatchBadge level={m.recommendation} />
        <Experience match={m} />
      </div>
      <p className="truncate text-sm text-muted-foreground">
        {chips.length
          ? m.matchedSkills.length +
            ' of ' +
            chips.length +
            ' skills matched' +
            (m.missingSkills.length ? ' · Missing ' + m.missingSkills.slice(0, 3).join(', ') : '')
          : m.whyMatched?.[0] || 'No skills listed'}
      </p>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.slice(0, expanded ? chips.length : 4).map(({ name, gap }) => (
            <span
              key={String(gap) + name}
              className={
                'rounded-md border px-2 py-0.5 text-xs font-medium ' +
                (gap
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300')
              }
            >
              {gap && <span className="sr-only">Missing </span>}
              {name}
            </span>
          ))}
          {chips.length > 4 && (
            <button
              className="text-xs font-semibold text-primary hover:underline"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? 'Show less' : '+' + (chips.length - 4) + ' more'}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function Breakdown({ match: m }: { match: JobMatchDto }) {
  const breakdownItems = m.scoreBreakdown
    ? [
        ['Skills', m.scoreBreakdown.skills],
        ['Role', m.scoreBreakdown.role],
        ['Experience', m.scoreBreakdown.experience],
        ['Location', m.scoreBreakdown.location],
        ['Recency', m.scoreBreakdown.recency],
        ['Salary', m.scoreBreakdown.salary],
      ].filter(([, val]) => val !== null && val !== undefined)
    : [];

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <MatchBadge level={m.recommendation} />
        <Badge variant={m.engineMode === 'AI_STRUCTURED' ? 'violet' : 'outline'}>
          {m.engineMode === 'AI_STRUCTURED' ? 'AI reviewed' : 'Rule based'}
        </Badge>
      </div>

      {m.whyMatched && m.whyMatched.length > 0 && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-3.5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-primary">
            Why this matched
          </h3>
          <ul className="space-y-1.5 text-sm text-foreground">
            {m.whyMatched.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <CheckCircle2
                  size={15}
                  className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {breakdownItems.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {breakdownItems.map(([label, val]) => (
            <div
              key={String(label)}
              className="rounded-lg border border-border bg-muted/40 px-2.5 py-2"
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{label}</span>
                <strong className="tabular-nums text-foreground">{val}%</strong>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full rounded-full ${
                    Number(val) >= 75
                      ? 'bg-emerald-500'
                      : Number(val) >= 50
                        ? 'bg-primary'
                        : 'bg-amber-500'
                  }`}
                  style={{ width: `${Math.max(4, Number(val))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {[m.matchedSkills, m.missingSkills].map((skills, i) => (
          <div key={i} className="rounded-xl border border-border bg-muted/35 p-3">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {i ? 'Missing skills' : 'Matched skills'}{' '}
              {i === 0 &&
                skills.length + m.missingSkills.length > 0 &&
                ' · ' + m.skillMatchPct + '%'}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {skills.length ? (
                skills.map((s) => (
                  <span
                    key={s}
                    className={
                      'rounded-md border px-2 py-0.5 text-xs font-medium ' +
                      (i
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300')
                    }
                  >
                    {s}
                  </span>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">None identified</span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <Experience match={m} />
        {(['location', 'salary'] as const).map((k) => {
          const aligned = m[(k + 'Match') as 'experienceMatch' | 'locationMatch' | 'salaryMatch'];
          const unknown = m.explanation.toLowerCase().includes(k + ': unknown');
          return (
            <Badge variant={aligned ? 'success' : unknown ? 'outline' : 'warning'} key={k}>
              {display(k)} · {aligned ? 'Aligned' : unknown ? 'Unknown' : 'Not aligned'}
            </Badge>
          );
        })}
      </div>
      <p className="leading-relaxed text-muted-foreground">{m.explanation}</p>
    </div>
  );
}

function Detail({
  id,
  prepEnabled = false,
  resumeId,
}: {
  id: string;
  prepEnabled?: boolean;
  resumeId?: string;
}) {
  const user = useSession();
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: ['matches', user?.id, 'detail', id],
    queryFn: async ({ signal }) =>
      JobMatchSchema.parse(await authorized('/matches/' + id, 'GET', undefined, signal)),
  });
  if (!data)
    return (
      <p className="text-sm text-muted-foreground">
        {isError ? (
          <span role="alert">
            Could not load details.{' '}
            <Button disabled={isFetching} onClick={() => void refetch()}>
              Retry
            </Button>
          </span>
        ) : (
          <Loader label="Loading details…" />
        )}
      </p>
    );
  const prepHref =
    '/interview/jobs/' + data.jobId + (resumeId ? '?resumeId=' + encodeURIComponent(resumeId) : '');
  return (
    <section className="space-y-3 border-t border-border pt-4 text-sm">
      {prepEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2">
          <span className="text-xs text-foreground">
            Turn matched & missing skills into a tailored interview prep plan.
          </span>
          <Button asChild size="sm" variant="secondary">
            <Link to={prepHref}>Prepare for Interview</Link>
          </Button>
        </div>
      )}
      <AlsoListedOn job={data.job} />
      <h3 className="font-semibold text-foreground">Job description</h3>
      <p className="whitespace-pre-line leading-6 text-muted-foreground">{data.job.description}</p>
      {data.job.requirements.length > 0 && (
        <>
          <h3 className="font-semibold text-foreground">Requirements</h3>
          <ul className="list-inside list-disc space-y-1 text-muted-foreground">
            {data.job.requirements.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Scored {new Date(data.computedAt).toLocaleString()}
      </p>
    </section>
  );
}

const initial = {
  search: '',
  recommendation: '',
  sort: 'RELEVANCE',
  postedWithinDays: '',
  role: '',
  indiaOnly: false,
  experienceBand: '',
  remoteOnly: false,
  savedOnly: false,
  ctcMinLpa: '',
  ctcMaxLpa: '',
  noticeMaxDays: '',
  fresherOnly: false,
  hideUnknown: false,
};

function Coach({ resume }: { resume: string }) {
  const cache = useQueryClient();
  const [topic, setTopic] = useState('prioritize'),
    [show, setShow] = useState(false);
  const result = useMutation({
    onSuccess: (plan) => {
      if (plan.mode === 'guided') {
        void cache.invalidateQueries({ queryKey: ['billing'] });
        void cache.invalidateQueries({
          queryKey: ['matches'],
          predicate: (q) => q.queryKey.includes('summary'),
        });
      }
    },
    mutationFn: async () => {
      track('assistant');
      return CoachResponse.parse(
        await authorized('/coach', 'POST', {
          topic,
          ...(resume ? { resumeId: resume } : {}),
        }),
      );
    },
  });
  const plan = result.data;
  return (
    <section className="space-y-3 rounded-2xl border border-primary/25 bg-primary/5 p-4 text-sm">
      <h2 className="text-lg font-bold text-foreground">Career coach</h2>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!result.isPending) {
            setShow(false);
            result.mutate();
          }
        }}
      >
        <label className="min-w-0 flex-1 text-foreground">
          What should we work on?
          <select
            className="field mt-1.5"
            value={topic}
            disabled={result.isPending}
            onChange={(e) => {
              result.reset();
              setTopic(e.target.value);
            }}
          >
            <option value="prioritize">Which match should I review first?</option>
            <option value="skills">Which skills should I work on?</option>
            <option value="prepare">How should I prepare for an interview?</option>
          </select>
        </label>
        <Button loading={result.isPending}>
          {result.isPending ? 'Reviewing matches…' : 'Get my plan'}
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">
        Uses your profile, selected resume and recent match evidence. A configured AI provider may
        receive a short skills and job summary. A successful OpenAI recommendation uses one credit.
      </p>
      {result.isError && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {result.error.message}
        </p>
      )}
      {plan && (
        <div
          aria-live="polite"
          className="space-y-2 rounded-xl border border-border bg-card p-4 text-foreground"
        >
          <p className="text-xs font-medium text-primary">
            {plan.mode === 'guided' ? (
              'AI-guided plan'
            ) : plan.privacyReason ? (
              <DeterministicNotice when />
            ) : (
              plan.reason
            )}
          </p>
          <h3 className="font-bold">{plan.title}</h3>
          <p className="text-muted-foreground">{plan.summary}</p>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            {plan.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {plan.jobId ? (
            <>
              <Button variant="secondary" aria-expanded={show} onClick={() => setShow(!show)}>
                {show ? 'Hide match' : 'Review this match'}
              </Button>
              {show && <Detail id={plan.jobId} />}
            </>
          ) : (
            <Link className="font-medium text-primary underline" to={plan.path}>
              Continue to {plan.path.slice(1)}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

function readInitialMatchSearch(raw: string, defaultSort: string) {
  const url = new URLSearchParams(raw);
  const initialMin = Number(url.get('minScore'));
  return {
    filters: {
      ...initial,
      search: url.get('search') ?? '',
      recommendation: url.get('recommendation') ?? '',
      sort: url.get('sort') ?? defaultSort,
      postedWithinDays: url.get('postedWithinDays') ?? '',
      role: url.get('role') ?? '',
      indiaOnly: url.get('indiaOnly') === 'true',
      experienceBand: url.get('experienceBand') ?? '',
      remoteOnly: url.get('remoteOnly') === 'true',
      savedOnly: url.get('savedOnly') === 'true',
      ctcMinLpa: url.get('ctcMinLpa') ?? '',
      ctcMaxLpa: url.get('ctcMaxLpa') ?? '',
      noticeMaxDays: url.get('noticeMaxDays') ?? '',
      fresherOnly: url.get('fresherOnly') === 'true',
      hideUnknown: url.get('hideUnknown') === 'true',
    },
    min: Number.isFinite(initialMin) && initialMin >= 0 && initialMin <= 100 ? initialMin : 0,
  };
}

export function MatchesPage() {
  return useInRouterContext() ? <MatchesPageWithRouter /> : <MatchesPageStandalone />;
}

function MatchesPageWithRouter() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialRef = useRef(searchParams.toString());
  const syncUrl = useCallback(
    (next: URLSearchParams) => {
      setSearchParams(next, { replace: true });
    },
    [setSearchParams],
  );
  return <MatchesPageContent initialSearch={initialRef.current} syncUrl={syncUrl} />;
}

function MatchesPageStandalone() {
  const initialRef = useRef(typeof window !== 'undefined' ? window.location.search.slice(1) : '');
  const syncUrl = useCallback((next: URLSearchParams) => {
    if (typeof window === 'undefined') return;
    try {
      const q = next.toString();
      window.history.replaceState(null, '', q ? '?' + q : window.location.pathname);
    } catch {
      /* ignore history restriction in test sandboxes */
    }
  }, []);
  return <MatchesPageContent initialSearch={initialRef.current} syncUrl={syncUrl} />;
}

function MatchesPageContent({
  initialSearch,
  syncUrl,
}: {
  initialSearch: string;
  syncUrl: (params: URLSearchParams) => void;
}) {
  const user = useSession(),
    client = useQueryClient();
  const { data: interviewFeatures } = useInterviewFeatures();
  const prepEnabled = Boolean(user?.emailVerified && interviewFeatures?.prepEnabled);
  const key = ['matches', user?.id];
  const [page, setPage] = useState(1);
  const { options } = useOptions();
  const defaultSort = options.priority ? 'RELEVANCE' : 'SCORE_DESC';
  const boot = readInitialMatchSearch(initialSearch, defaultSort);
  const [filters, setFilters] = useState(() => boot.filters);
  const [min, setThreshold] = useState(() => boot.min);
  const [resume, setResume] = useState('');
  const [role, setRole] = useState('');
  const [roleTouched, setRoleTouched] = useState(false);
  const [open, setOpen] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);

  function pushUrl(nextFilters: typeof initial, nextMin: number) {
    const nextUrl = new URLSearchParams();
    if (nextMin > 0) nextUrl.set('minScore', String(nextMin));
    for (const [k, v] of Object.entries(nextFilters)) {
      if (v === true) nextUrl.set(k, 'true');
      else if (typeof v === 'string' && v.trim() && !(k === 'sort' && v === defaultSort))
        nextUrl.set(k, v.trim());
    }
    syncUrl(nextUrl);
  }

  function update(p: Partial<typeof initial>) {
    track('filter');
    setOpen('');
    const next = { ...filters, ...p };
    setFilters(next);
    setPage(1);
    pushUrl(next, min);
  }

  const summary = useQuery({
    queryKey: [...key, 'summary'],
    queryFn: async ({ signal }) =>
      MatchSummarySchema.parse(await authorized('/matches/summary', 'GET', undefined, signal)),
  });
  const resumes = useQuery({
    queryKey: [...key, 'resumes'],
    queryFn: async ({ signal }) =>
      ResumeSchema.array().parse(await authorized('/resumes', 'GET', undefined, signal)),
  });
  const activeResume =
    resumes.data?.find((r) => r.id === resume) ??
    resumes.data?.find((r) => r.isDefault) ??
    resumes.data?.[0];
  const defaultRole = (activeResume?.targetRole || activeResume?.title || '')
    .replace(/\.(pdf|docx)$/i, '')
    .trim();

  useEffect(() => {
    if (!roleTouched && role !== defaultRole) {
      setRole(defaultRole);
      setPage(1);
    }
  }, [defaultRole, role, roleTouched]);

  const s = summary.data;
  function showGroup(recommendation: string) {
    const next = { ...initial, sort: filters.sort, recommendation };
    setThreshold(0);
    setFilters(next);
    setOpen('');
    setPage(1);
    pushUrl(next, 0);
  }
  const params = new URLSearchParams({
    page: String(page),
    limit: '6',
    minScore: String(min),
  });
  for (const [k, v] of Object.entries(filters)) {
    if (v === true) params.set(k, 'true');
    else if (typeof v === 'string' && v.trim()) params.set(k, v.trim());
  }

  const feed = useQuery({
    queryKey: [...key, params.toString()],
    enabled: !!s,
    queryFn: async ({ signal }) =>
      MatchPageSchema.parse(await authorized('/matches?' + params, 'GET', undefined, signal)),
  });

  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ['jobs', user?.id] }),
      client.invalidateQueries({ queryKey: ['job-sources', user?.id] }),
      client.invalidateQueries({ queryKey: ['workflow'] }),
    ]);
  };

  const quick = useMutation({
    onMutate: () => {
      track('search');
      track('match');
    },
    mutationFn: async () =>
      QuickSearchResultSchema.parse(
        await authorized('/jobs/quick-search', 'POST', {
          role: role.trim() || defaultRole || 'Software Engineer',
          autoMatch: true,
          ...(resume ? { resumeId: resume } : {}),
        }),
      ),
    onSuccess: async () => {
      showGroup('');
      await refresh();
    },
  });

  const run = useMutation({
    mutationFn: async (force: boolean) => {
      track('match');
      return MatchRunSchema.parse(
        await authorized('/matches/score', 'POST', {
          minScore: min,
          forceRecalculate: force,
          limit: 500,
          ...(resume ? { resumeId: resume } : {}),
          ...(role.trim() ? { roleQuery: role.trim() } : {}),
        }),
      );
    },
    onSuccess: async () => {
      showGroup('');
      await refresh();
    },
  });

  const action = useMutation({
    mutationFn: async ({ m, remove }: { m: JobMatchDto; remove: boolean }) =>
      remove
        ? authorized('/matches/' + m.jobId, 'DELETE')
        : authorized('/jobs/' + m.jobId + '/save', m.isSaved ? 'DELETE' : 'POST'),
    onSuccess: async () => {
      await Promise.all([refresh(), client.invalidateQueries({ queryKey: ['jobs', user?.id] })]);
    },
  });

  const data = feed.data;
  useEffect(() => {
    if (data && !data.items.length && page > 1)
      setPage(Math.max(1, Math.ceil(data.total / data.limit)));
  }, [data, page]);
  useEffect(() => {
    if (resume && resumes.data && !resumes.data.some((r) => r.id === resume)) setResume('');
  }, [resume, resumes.data]);

  const gapSummary = useMemo(() => {
    const missingMap = new Map<string, number>();
    const matchedMap = new Map<string, number>();
    for (const item of data?.items ?? []) {
      for (const skill of item.missingSkills) {
        missingMap.set(skill, (missingMap.get(skill) ?? 0) + 1);
      }
      for (const skill of item.matchedSkills) {
        matchedMap.set(skill, (matchedMap.get(skill) ?? 0) + 1);
      }
    }
    return {
      missing: [...missingMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
      matched: [...matchedMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    };
  }, [data?.items]);

  const pages = data ? Math.ceil(data.total / data.limit) : 0;
  const progress = quick.isPending
    ? 'Searching jobs & matching your resume…'
    : run.isPending
      ? run.variables
        ? 'Recalculating your match scores…'
        : s?.totalMatched
          ? 'Refreshing matches against your resume…'
          : 'Matching your resume to available jobs…'
      : null;
  const busy = feed.isFetching
    ? 'Loading matches…'
    : summary.isFetching
      ? 'Updating counts…'
      : null;
  const statCards = [
    ['Matched jobs', s?.totalMatched, ''],
    ['Strong matches', s?.strongMatchCount, 'STRONG_MATCH'],
    ['Good matches', s?.goodMatchCount, 'GOOD_MATCH'],
    ['Average score', s?.totalMatched ? s.averageScore + '%' : undefined, null],
  ] as const;

  if (summary.isLoading)
    return (
      <div className="space-y-6">
        <h1 className="sr-only">Job Matches &amp; Skill Gap</h1>
        <LoadingCards kind="matches" label="Loading match summary…" />
      </div>
    );
  const activeFilterCount = [
    filters.savedOnly,
    filters.search,
    min,
    filters.role,
    filters.indiaOnly,
    filters.experienceBand,
    filters.remoteOnly,
    filters.recommendation,
    filters.ctcMinLpa,
    filters.ctcMaxLpa,
    filters.noticeMaxDays !== '',
    filters.fresherOnly,
    filters.hideUnknown,
    filters.postedWithinDays,
    filters.sort !== (options.priority ? 'RELEVANCE' : 'SCORE_DESC'),
  ].filter(Boolean).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Job Matches"
        accent="& Skill Gap"
        subtitle="Compare your resume and preferences against up to 500 active catalog jobs."
        icon={Target}
        badge={
          s ? (
            <Badge className="bg-primary/10 text-primary">
              <Target size={12} /> {s.availableJobs.toLocaleString()} catalog jobs available
            </Badge>
          ) : undefined
        }
        actions={
          <>
            <ToolDrawer
              title="Recommendations"
              label={<>Recommendations · {s?.totalMatched ?? 0} matches</>}
            >
              {s && (
                <Distribution
                  label="Recommendation distribution"
                  rows={[
                    ['Strong', s.strongMatchCount],
                    ['Good', s.goodMatchCount],
                    ['Other', Math.max(0, s.totalMatched - s.strongMatchCount - s.goodMatchCount)],
                  ]}
                />
              )}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {statCards.map(([label, value, group]) => {
                  const active = group === filters.recommendation;
                  return (
                    <StatCard
                      key={label}
                      label={label}
                      value={value ?? '–'}
                      active={group !== null && active}
                      onClick={group !== null ? () => showGroup(group) : undefined}
                    />
                  );
                })}
              </div>
            </ToolDrawer>
            <ToolDrawer title="Career coach" label={<>Career coach</>}>
              <Coach key={resume} resume={resume} />
            </ToolDrawer>
          </>
        }
      />

      <Section
        title="Run & refresh matching"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ai"
              disabled={summary.isLoading || resumes.isLoading || run.isPending || quick.isPending}
              loading={quick.isPending}
              onClick={() => {
                run.reset();
                quick.mutate();
              }}
            >
              <Sparkles size={16} />
              {quick.isPending ? 'Finding & matching…' : 'Find & Match Jobs'}
            </Button>
            <Button
              variant="secondary"
              disabled={summary.isLoading || resumes.isLoading || run.isPending || quick.isPending}
              loading={run.isPending && !run.variables}
              onClick={() => {
                quick.reset();
                if (s?.availableJobs === 0) quick.mutate();
                else run.mutate(false);
              }}
            >
              {(!run.isPending || run.variables) && <RefreshCw size={16} />}
              {run.isPending && !run.variables
                ? 'Scoring jobs…'
                : s?.totalMatched
                  ? 'Refresh matches'
                  : 'Run matches'}
            </Button>
            {!!s?.totalMatched && (
              <Button
                variant="secondary"
                disabled={
                  summary.isLoading || resumes.isLoading || run.isPending || quick.isPending
                }
                loading={run.isPending && run.variables}
                onClick={() => {
                  quick.reset();
                  run.mutate(true);
                }}
              >
                Force recalculation
              </Button>
            )}
          </div>
        }
      >
        <p className="text-xs text-muted-foreground">
          Evaluates up to 500 active jobs. Refresh reuses unchanged scores.{' '}
          {s?.aiEnabled
            ? 'OpenAI costs one credit per verified review. Other providers use no JobPilot credits. ' +
              s.creditsRemaining +
              ' credits left.'
            : 'Rule-based scoring uses no credits.'}
        </p>
        <DeterministicNotice when={s?.privacyReason ?? run.data?.privacyReason} />
      </Section>

      {progress && <MatchProgress message={progress} />}
      {quick.data && (
        <p
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-700 dark:text-emerald-300"
        >
          {quick.data.discoveredCount} matching jobs found · {quick.data.matchedJobsCount} matched
          {quick.data.syncedSources > 0
            ? ' · ' + quick.data.syncedSources + ' boards synced'
            : ''}. {quick.data.syncWarnings[0] ?? ''}
        </p>
      )}
      {run.data && (
        <p
          role="status"
          className="rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-sm font-medium text-foreground"
        >
          {run.data.computed} calculated · {run.data.reused} reused · {run.data.aboveMinimum} at or
          above the selected minimum · {run.data.creditsUsed} credits used. {run.data.guidance}
        </p>
      )}

      {(summary.isError ||
        feed.isError ||
        action.isError ||
        run.isError ||
        quick.isError ||
        resumes.isError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
        >
          <span>
            {run.error?.message ||
              quick.error?.message ||
              action.error?.message ||
              'Could not complete the request. Please try again.'}
          </span>
          <Link to="/billing" className="font-semibold text-primary underline">
            View usage &amp; upgrade
          </Link>
          {(summary.isError || feed.isError || resumes.isError) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={summary.isFetching || feed.isFetching || resumes.isFetching}
              onClick={() => {
                for (const failed of [summary, feed, resumes])
                  if (failed.isError) void failed.refetch();
              }}
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {(quick.error || run.error || action.error) && (
        <UpgradeUnlockPrompt
          limitKey={quick.error ? 'quick_search' : run.error ? 'match_run' : 'saved_jobs'}
          error={quick.error ?? run.error ?? action.error}
        />
      )}

      {s && !s.hasCandidateEvidence && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-300">
          Improve accuracy by adding skills to your{' '}
          <Link className="font-semibold underline" to="/profile">
            profile
          </Link>{' '}
          or{' '}
          <Link className="font-semibold underline" to="/resumes">
            uploading a resume
          </Link>
          .
        </p>
      )}

      <Section
        aria-label="Match filters"
        title={
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-primary" />
            Filters &amp; threshold
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-expanded={filtersOpen}
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen(true)}
            >
              Search & filters {activeFilterCount || ''}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => showGroup('')}>
              Clear filters
            </Button>
          </div>
        }
      >
        <FieldGroup cols={3}>
          <Field
            label={
              <>
                Minimum score · <span className="text-primary">{min}%</span>
              </>
            }
            htmlFor="match-min-score"
          >
            <div className="flex h-10 items-center rounded-lg border border-input bg-background px-3">
              <input
                id="match-min-score"
                className="w-full accent-primary"
                type="range"
                value={min}
                min="0"
                max="100"
                onChange={(e) => {
                  const val = Number(e.target.value);
                  track('filter');
                  setThreshold(val);
                  setPage(1);
                  pushUrl(filters, val);
                }}
              />
            </div>
          </Field>

          <Field label="Sort matches" htmlFor="match-sort-select">
            <select
              id="match-sort-select"
              className="field"
              aria-label="Sort matches"
              value={filters.sort}
              onChange={(e) => update({ sort: e.target.value })}
            >
              <option value="RELEVANCE">Best role &amp; location</option>
              <option value="SCORE_DESC">Highest score</option>
              <option value="NEWEST">Newest first</option>
              <option value="SALARY_DESC">Highest salary</option>
            </select>
          </Field>

          <Field label="Result toggles">
            <div className="flex h-10 flex-wrap items-center gap-4 rounded-lg border border-input bg-background px-3 text-sm">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={filters.remoteOnly}
                  onChange={(e) => update({ remoteOnly: e.target.checked })}
                />
                Remote only
              </label>
              <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={filters.savedOnly}
                  onChange={(e) => update({ savedOnly: e.target.checked })}
                />
                Saved only
              </label>
            </div>
          </Field>
        </FieldGroup>
      </Section>

      {filtersOpen && (
        <Sheet title="Search & filter matches" close={() => setFiltersOpen(false)}>
          <Button
            type="button"
            variant="secondary"
            loading={feed.isFetching}
            disabled={feed.isFetching}
            onClick={() => void feed.refetch()}
          >
            Refresh results
          </Button>
          <div className="space-y-4 text-sm">
            <Field label="Resume" htmlFor="sheet-resume-select">
              <select
                id="sheet-resume-select"
                aria-label="Resume"
                className="field"
                value={resume}
                onChange={(e) => {
                  setPage(1);
                  setResume(e.target.value);
                  setRoleTouched(false);
                }}
              >
                <option value="">Profile + default resume</option>
                {resumes.isLoading && <option disabled>Loading resumes…</option>}
                {resumes.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Target role or keyword" htmlFor="sheet-role-input">
              <input
                id="sheet-role-input"
                aria-label="Target role or keyword"
                className="field"
                type="text"
                placeholder="Target role (e.g., Full Stack developer)"
                maxLength={160}
                value={role}
                onChange={(e) => {
                  setPage(1);
                  setRoleTouched(true);
                  setRole(e.target.value);
                }}
              />
            </Field>
            <Field label="Search matches" htmlFor="sheet-search-input">
              <input
                id="sheet-search-input"
                className="field"
                type="search"
                aria-label="Search matches"
                placeholder="Search jobs, companies or locations"
                value={filters.search}
                maxLength={160}
                onChange={(e) => update({ search: e.target.value })}
              />
            </Field>
            <QuickFilters values={filters} change={update} />
            <IndiaFilterFields idPrefix="matches" values={filters} onChange={update} />
            <Field label="Posted within" htmlFor="sheet-posted-select">
              <select
                id="sheet-posted-select"
                className="field"
                aria-label="Posted within"
                value={filters.postedWithinDays}
                onChange={(e) => update({ postedWithinDays: e.target.value })}
              >
                <option value="">Any time</option>
                <option value="1">Last 24 hours</option>
                <option value="3">Last 3 days</option>
                <option value="7">Last 7 days</option>
                <option value="14">Last 14 days</option>
                <option value="30">Last 30 days</option>
              </select>
            </Field>
            <Field label="Recommendation" htmlFor="sheet-recommendation-select">
              <select
                id="sheet-recommendation-select"
                className="field"
                aria-label="Recommendation"
                value={filters.recommendation}
                onChange={(e) => update({ recommendation: e.target.value })}
              >
                <option value="">All recommendations</option>
                {Object.values(MatchRecommendation).map((r) => (
                  <option key={r} value={r}>
                    {display(r)}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button type="button" size="sm" onClick={() => setFiltersOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        </Sheet>
      )}

      {s?.availableJobs === 0 ? (
        <Section>
          <EmptyState
            title={
              <>
                No active jobs yet. Click <strong>Find &amp; Match Jobs</strong> above or{' '}
                <Link className="font-medium text-primary underline" to="/jobs">
                  Sync a source in Job Discovery
                </Link>
                .
              </>
            }
          />
        </Section>
      ) : (
        <>
          {feed.isLoading ? (
            <LoadingCards kind="matches" label={busy ?? 'Loading matches…'} />
          ) : (
            !progress && busy && <Loader label={busy} />
          )}

          {!progress && !busy && data && !data.items.length && (
            <Section>
              <EmptyState
                title={
                  s?.totalMatched
                    ? 'No results match your current threshold. Lower the minimum score or clear filters.'
                    : 'Run matches to compare your profile with active jobs.'
                }
                action={
                  <Button
                    variant="outline"
                    onClick={() => (s?.totalMatched ? showGroup('') : setFiltersOpen(true))}
                  >
                    {s?.totalMatched ? 'Reset match filters' : 'Choose a target role'}
                  </Button>
                }
              />
            </Section>
          )}

          {data && data.total > 0 && (
            <p aria-live="polite" className="text-sm font-medium text-muted-foreground">
              Showing {(page - 1) * data.limit + 1}–{Math.min(page * data.limit, data.total)} of{' '}
              {data.total}
            </p>
          )}

          <Results
            key={JSON.stringify(data?.items.map((x) => x.id))}
            name="matches"
            columns={['Title', 'Company', 'Location', 'Match (%)']}
            rows={(data?.items ?? []).map((m) => ({
              id: m.id,
              values: [m.job.title, m.job.companyName, m.job.location, m.score],
            }))}
          >
            <div className="grid gap-4 md:grid-cols-2">
              {data?.items.map((m) => (
                <article
                  key={m.id}
                  className="fd-surface fd-lift flex flex-col justify-between space-y-3 p-5 pl-12 focus-within:border-primary/40 [overflow-wrap:anywhere]"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <Pick id={m.id} label={m.job.title} />
                        <div className="min-w-0">
                          <h2
                            title={m.job.title}
                            className="truncate text-base font-semibold text-foreground"
                          >
                            {m.job.title}
                          </h2>
                          <p
                            title={m.job.companyName ?? undefined}
                            className="truncate text-sm text-muted-foreground"
                          >
                            {[m.job.companyName, m.job.location].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                      </div>
                      <ScoreRing score={m.score} level={m.recommendation} />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <SourceBadge job={m.job} />
                      <MatchBadge level={m.recommendation} />
                      <span className="text-xs text-muted-foreground">
                        {m.matchedSkills.length} matched · {m.missingSkills.length} skill gaps
                      </span>
                      {!m.job.isExpired && (
                        <DeadlineBadge
                          deadline={m.job.applicationDeadline}
                          source={m.job.deadlineSource}
                        />
                      )}
                      {!m.job.isExpired && <FreshnessBadge freshness={m.job.freshness} />}
                      <PostedAgo postedAt={m.job.postedAt} />
                      <IndiaSignals job={m.job} />
                      <SalaryApprox job={m.job} />
                    </div>
                    <RiskNotice job={m.job} />
                    <EligibilityChips job={m.job} />
                    <WhyRecommended job={m.job} />

                    {(m.matchedSkills.length > 0 || m.missingSkills.length > 0) && (
                      <div className="flex flex-wrap gap-1.5">
                        {m.matchedSkills.slice(0, 4).map((skill) => (
                          <span
                            key={'match-' + skill}
                            className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                          >
                            {skill}
                          </span>
                        ))}
                        {m.missingSkills.slice(0, 4).map((skill) => (
                          <span
                            key={'miss-' + skill}
                            className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 border-t border-border pt-3">
                    <div
                      role="group"
                      aria-label={'Next steps for ' + m.job.title}
                      className="flex flex-wrap items-center gap-2"
                    >
                      {!m.job.isExpired && (
                        <Button asChild variant="secondary" size="sm">
                          <Link to={'/resumes?job=' + m.jobId}>
                            <FileText size={14} />
                            Tailor CV
                          </Link>
                        </Button>
                      )}
                      {prepEnabled && !m.job.isExpired && (
                        <Button asChild variant="secondary" size="sm">
                          <Link
                            to={
                              '/interview/jobs/' +
                              m.jobId +
                              (activeResume
                                ? '?resumeId=' + encodeURIComponent(activeResume.id)
                                : '')
                            }
                          >
                            Prepare for Interview
                          </Link>
                        </Button>
                      )}
                      <Button asChild variant="secondary" size="sm">
                        <Link to={'/applications?job=' + m.jobId}>Prepare Application</Link>
                      </Button>
                      <Apply job={m.job} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-expanded={open === m.jobId}
                        onClick={() => setOpen(open === m.jobId ? '' : m.jobId)}
                      >
                        {open === m.jobId ? 'Hide details' : 'View details & skill gaps'}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={action.isPending}
                        loading={
                          action.isPending &&
                          action.variables.m.jobId === m.jobId &&
                          action.variables.remove === false
                        }
                        onClick={() => action.mutate({ m, remove: false })}
                      >
                        <Bookmark
                          size={14}
                          className={m.isSaved ? 'fill-current text-primary' : ''}
                        />
                        {m.isSaved ? 'Unsave' : 'Save'}
                      </Button>
                      <JobFeedback
                        jobId={m.jobId}
                        company={m.job.companyName}
                        feedback={m.job.feedback}
                      />
                      <JobReport jobId={m.jobId} />
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:text-destructive"
                        disabled={action.isPending}
                        loading={
                          action.isPending &&
                          action.variables.m.jobId === m.jobId &&
                          action.variables.remove === true
                        }
                        onClick={() => action.mutate({ m, remove: true })}
                      >
                        <Trash2 size={14} />
                        Remove match
                      </Button>
                    </div>
                  </div>
                  {open === m.jobId && (
                    <Sheet title="Match details" close={() => setOpen('')}>
                      <Highlights match={m} />
                      <Breakdown match={m} />
                      <Detail id={open} prepEnabled={prepEnabled} resumeId={activeResume?.id} />
                    </Sheet>
                  )}
                </article>
              ))}
            </div>
          </Results>

          {data && (page > 1 || data.total > data.limit) && (
            <nav
              aria-label="Match pages"
              className="flex flex-wrap items-center justify-center gap-1.5"
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </Button>
              {Array.from(new Set([1, page - 1, page, page + 1, pages]))
                .filter((n) => n >= 1 && n <= pages)
                .map((n, i, list) => (
                  <span key={n}>
                    {i > 0 && n - list[i - 1]! > 1 && ' … '}
                    <Button
                      size="sm"
                      aria-current={page === n ? 'page' : undefined}
                      variant={page === n ? 'default' : 'secondary'}
                      onClick={() => setPage(n)}
                    >
                      {n}
                    </Button>
                  </span>
                ))}
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </nav>
          )}

          {(gapSummary.missing.length > 0 || gapSummary.matched.length > 0) && (
            <Section
              title="Skill gap summary"
              description="Aggregated across the matches currently shown on this page."
              actions={
                prepEnabled ? (
                  <Button asChild size="sm" variant="secondary">
                    <Link to="/interview">
                      <Compass size={14} /> Open Interview Copilot
                    </Link>
                  </Button>
                ) : undefined
              }
            >
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-border bg-muted/35 p-4">
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                    Top matched strengths
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {gapSummary.matched.length ? (
                      gapSummary.matched.map(([skill, count]) => (
                        <span
                          key={skill}
                          className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                        >
                          {skill} · {count}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-muted-foreground">No matched skills yet.</span>
                    )}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-muted/35 p-4">
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    Most frequent skill gaps
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {gapSummary.missing.length ? (
                      gapSummary.missing.map(([skill, count]) => (
                        <span
                          key={skill}
                          className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-800 dark:text-amber-300"
                        >
                          {skill} · {count}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        No missing skills on this page.
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
