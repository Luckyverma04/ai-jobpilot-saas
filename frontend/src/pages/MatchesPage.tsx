import { ToolDrawer } from '@/components/ToolDrawer';
import { Distribution } from '@/components/WorkspaceTools';
import { Results, Pick, Sheet } from '@/components/ResultTools';
import './MatchesPage.css';
import { track, useOptions } from '@/components/Workspace';
import { QuickFilters } from '@/components/QuickFilters';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  CheckCircle2,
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
import { Apply } from './JobsPage';
import { display } from './SourcesPanel';

const tones = {
  STRONG_MATCH: 'from-emerald-600 to-teal-800 text-white shadow-emerald-200/60',
  GOOD_MATCH: 'from-indigo-600 to-blue-700 text-white shadow-blue-200/60',
  PARTIAL_MATCH: 'from-amber-100 to-orange-100 text-amber-900',
  LOW_MATCH: 'from-rose-100 to-pink-50 text-rose-900',
};

function MatchBadge({ level }: { level: MatchRecommendation }) {
  return (
    <Badge className={'bg-gradient-to-r border-transparent shadow-sm ' + tones[level]}>
      {display(level)}
    </Badge>
  );
}

function MatchProgress({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="flex items-center gap-3 rounded-xl border border-indigo-100 bg-gradient-to-r from-blue-50 via-violet-50 to-fuchsia-50 px-4 py-3 text-sm font-semibold text-indigo-950"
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
    <span className="text-xs text-slate-600">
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
      <p className="truncate text-sm text-slate-600">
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
                'rounded px-2 py-0.5 text-xs ' +
                (gap ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-900')
              }
            >
              {gap && <span className="sr-only">Missing </span>}
              {name}
            </span>
          ))}
          {chips.length > 4 && (
            <button
              className="text-xs font-semibold text-indigo-700"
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
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3.5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-indigo-900">
            Why this matched
          </h3>
          <ul className="space-y-1.5 text-sm text-slate-700">
            {m.whyMatched.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {breakdownItems.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {breakdownItems.map(([label, val]) => (
            <div key={String(label)} className="rounded-lg border bg-slate-50/80 px-2.5 py-2">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{label}</span>
                <strong className="tabular-nums text-slate-900">{val}%</strong>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200">
                <div
                  className={`h-full rounded-full ${
                    Number(val) >= 75
                      ? 'bg-emerald-500'
                      : Number(val) >= 50
                        ? 'bg-indigo-500'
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
          <div key={i} className="rounded-xl border bg-slate-50/50 p-3">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-700">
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
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-900')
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
    <section className="space-y-3 border-t pt-4 text-sm">
      {prepEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2">
          <span className="text-xs text-indigo-900">
            Turn matched & missing skills into a tailored interview prep plan.
          </span>
          <Button asChild size="sm" variant="outline">
            <a href={prepHref}>Prepare for Interview</a>
          </Button>
        </div>
      )}
      <h3 className="font-semibold text-slate-900">Job description</h3>
      <p className="whitespace-pre-line leading-6 text-slate-700">{data.job.description}</p>
      {data.job.requirements.length > 0 && (
        <>
          <h3 className="font-semibold text-slate-900">Requirements</h3>
          <ul className="list-inside list-disc space-y-1 text-slate-700">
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
  role: '',
  indiaOnly: false,
  experienceBand: '',
  remoteOnly: false,
  savedOnly: false,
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
    <section className="space-y-3 rounded-2xl border border-teal-200 bg-gradient-to-r from-teal-50 via-white to-indigo-50 p-4 text-sm">
      <h2 className="text-lg font-bold text-teal-950">Career coach</h2>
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
        <label className="min-w-0 flex-1">
          What should we work on?
          <select
            className="field"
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
      <p className="text-xs text-slate-600">
        Uses your profile, selected resume and recent match evidence. A configured AI provider may
        receive a short skills and job summary. A successful OpenAI recommendation uses one credit.
      </p>
      {result.isError && <p role="alert">{result.error.message}</p>}
      {plan && (
        <div aria-live="polite" className="space-y-2 rounded-xl border bg-white p-4">
          <p className="text-xs font-medium text-teal-800">
            {plan.mode === 'guided' ? 'AI-guided plan' : plan.reason}
          </p>
          <h3 className="font-bold">{plan.title}</h3>
          <p>{plan.summary}</p>
          <ol className="list-decimal space-y-1 pl-5">
            {plan.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {plan.jobId ? (
            <>
              <Button variant="outline" aria-expanded={show} onClick={() => setShow(!show)}>
                {show ? 'Hide match' : 'Review this match'}
              </Button>
              {show && <Detail id={plan.jobId} />}
            </>
          ) : (
            <Link className="font-medium text-indigo-700 underline" to={plan.path}>
              Continue to {plan.path.slice(1)}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
export function MatchesPage() {
  const user = useSession(),
    client = useQueryClient();
  const { data: interviewFeatures } = useInterviewFeatures();
  const prepEnabled = Boolean(user?.emailVerified && interviewFeatures?.prepEnabled);
  const key = ['matches', user?.id];
  const [page, setPage] = useState(1);
  const { options } = useOptions();
  const [filters, setFilters] = useState(() => ({
    ...initial,
    sort: options.priority ? 'RELEVANCE' : 'SCORE_DESC',
  }));
  const [min, setThreshold] = useState(0);
  const [resume, setResume] = useState('');
  const [role, setRole] = useState('');
  const [roleTouched, setRoleTouched] = useState(false);
  const [open, setOpen] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);

  function update(p: Partial<typeof initial>) {
    track('filter');
    setOpen('');
    setFilters({ ...filters, ...p });
    setPage(1);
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
    setThreshold(0);
    update({ ...initial, sort: filters.sort, recommendation });
  }
  const params = new URLSearchParams({
    page: String(page),
    limit: '6',
    minScore: String(min),
  });
  for (const [k, v] of Object.entries(filters))
    if (String(v).trim()) params.set(k, String(v).trim());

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
    [
      'Matched jobs',
      s?.totalMatched,
      'border-violet-200 from-violet-50 via-white to-violet-50 text-violet-800 ring-violet-500',
      '',
    ],
    [
      'Strong matches',
      s?.strongMatchCount,
      'border-emerald-200 from-emerald-50 via-white to-emerald-50 text-emerald-800 ring-emerald-500',
      'STRONG_MATCH',
    ],
    [
      'Good matches',
      s?.goodMatchCount,
      'border-blue-200 from-blue-50 via-white to-blue-50 text-blue-800 ring-blue-500',
      'GOOD_MATCH',
    ],
    [
      'Average score',
      s?.totalMatched ? s.averageScore + '%' : undefined,
      'border-sky-200 from-sky-50 via-white to-sky-50 text-sky-800 ring-sky-500',
      null,
    ],
  ] as const;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">
              Job Matches{' '}
              <span className="bg-gradient-to-r from-indigo-700 via-violet-700 to-fuchsia-700 bg-clip-text text-transparent">
                &amp; Skill Gap
              </span>
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Compare your resume and preferences against up to 500 active catalog jobs.
            </p>
          </div>
          {s && (
            <Badge variant="secondary" className="px-3 py-1 text-xs">
              <Target size={12} /> {s.availableJobs.toLocaleString()} catalog jobs available
            </Badge>
          )}
        </div>

        {summary.isLoading ? (
          <LoadingCards kind="stats" label="Loading match summary…" />
        ) : (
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
              {statCards.map(([label, value, tone, group]) => {
                const active = group === filters.recommendation;
                const style =
                  'rounded-2xl border bg-gradient-to-br p-4 text-left shadow-sm transition-shadow ' +
                  tone;
                const content = (
                  <>
                    <span className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                      {label}
                    </span>
                    <strong className="mt-1 block text-3xl font-bold tracking-tight tabular-nums">
                      {value ?? '–'}
                    </strong>
                  </>
                );
                return group === null ? (
                  <div key={label} className={style}>
                    {content}
                  </div>
                ) : (
                  <button
                    type="button"
                    key={label}
                    aria-pressed={active}
                    onClick={() => showGroup(group)}
                    className={
                      style +
                      (active ? ' ring-2 ring-offset-2 shadow-md' : ' hover:shadow-md hover:ring-1')
                    }
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          </ToolDrawer>
        )}

        <section className="space-y-3 rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/60 via-white to-violet-50/50 p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              className="bg-gradient-to-r from-blue-700 via-indigo-600 to-violet-700 text-white shadow-md shadow-indigo-200/60 hover:shadow-lg"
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
              variant="outline"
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
                variant="outline"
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
          <p className="text-xs text-muted-foreground">
            Evaluates up to 500 active jobs. Refresh reuses unchanged scores.{' '}
            {s?.aiEnabled
              ? 'OpenAI costs one credit per verified review. Other providers use no JobPilot credits. ' +
                s.creditsRemaining +
                ' credits left.'
              : 'Rule-based scoring uses no credits.'}
          </p>
        </section>

        {progress && <MatchProgress message={progress} />}
        {quick.data && (
          <p
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-2.5 text-sm font-medium text-emerald-900"
          >
            {quick.data.discoveredCount} matching jobs found · {quick.data.matchedJobsCount} matched
            {quick.data.syncedSources > 0
              ? ' · ' + quick.data.syncedSources + ' boards synced'
              : ''}
            . {quick.data.syncWarnings[0] ?? ''}
          </p>
        )}
        {run.data && (
          <p
            role="status"
            className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-sm font-medium text-indigo-950"
          >
            {run.data.computed} calculated · {run.data.reused} reused · {run.data.aboveMinimum} at
            or above the selected minimum · {run.data.creditsUsed} credits used. {run.data.guidance}
          </p>
        )}
      </header>
      <ToolDrawer title="Career coach" label={<>Career coach</>}>
        <Coach key={resume} resume={resume} />
      </ToolDrawer>

      {(summary.isError ||
        feed.isError ||
        action.isError ||
        run.isError ||
        quick.isError ||
        resumes.isError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          <span>
            {run.error?.message ||
              quick.error?.message ||
              action.error?.message ||
              'Could not complete the request. Please try again.'}
          </span>
          <Link to="/billing" className="font-semibold text-indigo-700 underline">
            View usage &amp; upgrade
          </Link>
        </div>
      )}

      {s && !s.hasCandidateEvidence && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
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

      <section
        aria-label="Match filters"
        className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-sm"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-600">
          <SlidersHorizontal size={14} className="text-indigo-600" />
          Results
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={filtersOpen}
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen(true)}
            >
              Search & filters{' '}
              {[
                filters.savedOnly,
                filters.search,
                min,
                filters.role,
                filters.indiaOnly,
                filters.experienceBand,
                filters.remoteOnly,
                filters.recommendation,
                filters.sort !== (options.priority ? 'RELEVANCE' : 'SCORE_DESC'),
              ].filter(Boolean).length || ''}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => showGroup('')}>
              Clear filters
            </Button>
          </div>
        </div>
      </section>

      {filtersOpen && (
        <Sheet title="Search & filter matches" close={() => setFiltersOpen(false)}>
          <Button
            type="button"
            variant="outline"
            loading={feed.isFetching}
            disabled={feed.isFetching}
            onClick={() => void feed.refetch()}
          >
            Refresh results
          </Button>
          <div className="space-y-4 text-sm">
            <select
              aria-label="Resume"
              className="field max-w-xs"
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
            <input
              aria-label="Target role or keyword"
              className="field max-w-xs"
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
            <div className="grid gap-3">
              <input
                className="field"
                type="search"
                aria-label="Search matches"
                placeholder="Search jobs, companies or locations"
                value={filters.search}
                maxLength={160}
                onChange={(e) => update({ search: e.target.value })}
              />
              <label className="font-medium text-slate-700">
                Minimum score · <span className="text-indigo-700">{min}%</span>
                <input
                  className="mt-2 block w-full accent-indigo-600"
                  type="range"
                  value={min}
                  min="0"
                  max="100"
                  onChange={(e) => {
                    track('filter');
                    setThreshold(Number(e.target.value));
                    setPage(1);
                  }}
                />
              </label>
              <label className="flex cursor-pointer items-center gap-2 self-end pb-1 font-medium text-slate-700">
                <input
                  type="checkbox"
                  className="accent-indigo-600"
                  checked={filters.savedOnly}
                  onChange={(e) => update({ savedOnly: e.target.checked })}
                />
                Saved only
              </label>
            </div>
            <QuickFilters values={filters} change={update} />
            <label className="block font-medium text-slate-800">
              Recommendation
              <select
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
            </label>
            <label className="block font-medium text-slate-800">
              Sort matches
              <select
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
            </label>
            <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-700">
              <input
                type="checkbox"
                className="accent-indigo-600"
                checked={filters.remoteOnly}
                onChange={(e) => update({ remoteOnly: e.target.checked })}
              />
              Remote only
            </label>
            <div className="flex justify-between gap-2 border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  showGroup('');
                  setFiltersOpen(false);
                }}
              >
                Clear filters
              </Button>
              <Button type="button" size="sm" onClick={() => setFiltersOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        </Sheet>
      )}

      {s?.availableJobs === 0 ? (
        <div className="rounded-2xl border border-dashed border-indigo-200 bg-white p-10 text-center text-sm text-muted-foreground">
          No active jobs yet. Click <strong>Find &amp; Match Jobs</strong> above or{' '}
          <Link className="font-medium text-indigo-600 underline" to="/jobs">
            Sync a source in Job Discovery
          </Link>
          .
        </div>
      ) : (
        <>
          {feed.isLoading ? (
            <LoadingCards kind="matches" label={busy ?? 'Loading matches…'} />
          ) : (
            !progress && busy && <Loader label={busy} />
          )}

          {!progress && !busy && data && !data.items.length && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-muted-foreground">
              {s?.totalMatched
                ? 'No results match your current threshold. Lower the minimum score or clear filters.'
                : 'Run matches to compare your profile with active jobs.'}
            </div>
          )}

          {data && data.total > 0 && (
            <p aria-live="polite" className="text-sm font-medium text-slate-600">
              Showing {(page - 1) * data.limit + 1}–{Math.min(page * data.limit, data.total)} of{' '}
              {data.total}
            </p>
          )}
          <div className="space-y-3">
            <Results
              key={JSON.stringify(data?.items.map((x) => x.id))}
              name="matches"
              columns={['Title', 'Company', 'Location', 'Match (%)']}
              rows={(data?.items ?? []).map((m) => ({
                id: m.id,
                values: [m.job.title, m.job.companyName, m.job.location, m.score],
              }))}
            >
              {data?.items.map((m) => (
                <article
                  key={m.id}
                  className="space-y-2 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:border-indigo-300 hover:shadow-lg hover:shadow-indigo-100/60 focus-within:border-indigo-300 [overflow-wrap:anywhere]"
                >
                  <Pick id={m.id} label={m.job.title} />
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h2 className="font-semibold text-slate-900">{m.job.title}</h2>
                      <p className="text-sm text-slate-600">
                        {[m.job.companyName, m.job.location].filter(Boolean).join(' · ')}
                        {m.job.sourcePlatform === 'REMOTIVE' && (
                          <a
                            className="ml-2 underline"
                            href={m.job.jobUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Via Remotive
                          </a>
                        )}
                      </p>
                    </div>
                    <strong
                      className={`shrink-0 self-start bg-gradient-to-br shadow-sm rounded-xl px-3 py-1 text-lg font-bold tabular-nums ${tones[m.recommendation]}`}
                    >
                      {m.score}%
                    </strong>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <MatchBadge level={m.recommendation} />
                    <span className="text-xs">
                      {m.matchedSkills.length} matched · {m.missingSkills.length} skill gaps
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-expanded={open === m.jobId}
                      onClick={() => setOpen(open === m.jobId ? '' : m.jobId)}
                    >
                      {open === m.jobId ? 'Hide details' : 'View details & skill gaps'}
                    </Button>
                    <Button
                      variant="outline"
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
                        className={m.isSaved ? 'fill-current text-indigo-600' : ''}
                      />
                      {m.isSaved ? 'Unsave' : 'Save'}
                    </Button>
                    <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                      {prepEnabled && (
                        <Button asChild variant="outline" size="sm">
                          <a
                            href={
                              '/interview/jobs/' +
                              m.jobId +
                              (activeResume
                                ? '?resumeId=' + encodeURIComponent(activeResume.id)
                                : '')
                            }
                          >
                            Prepare for Interview
                          </a>
                        </Button>
                      )}
                      <Button asChild variant="outline" size="sm">
                        <a href={'/applications?job=' + m.jobId}>Prepare Application</a>
                      </Button>
                      <Apply job={m.job} />
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-slate-500 hover:text-rose-700"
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
            </Results>
          </div>

          {data && (page > 1 || data.total > data.limit) && (
            <nav
              aria-label="Match pages"
              className="flex flex-wrap items-center justify-center gap-1.5"
            >
              <Button
                size="sm"
                variant="outline"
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
                      variant={page === n ? 'default' : 'outline'}
                      onClick={() => setPage(n)}
                    >
                      {n}
                    </Button>
                  </span>
                ))}
              <Button
                size="sm"
                variant="outline"
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
