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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader, LoadingCards } from '@/components/ui/Loader';
import { Apply, JobInfo } from './JobsPage';
import { display } from './SourcesPanel';

function scoreBadgeStyle(score: number) {
  if (score >= 80) return 'bg-gradient-to-br from-emerald-700 to-teal-800 text-white shadow-sm';
  if (score >= 65) return 'bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm';
  if (score >= 45) return 'bg-amber-100 text-amber-900 border border-amber-300';
  return 'bg-rose-50 text-rose-800 border border-rose-200';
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
        <Badge
          variant={
            m.recommendation === 'STRONG_MATCH'
              ? 'success'
              : m.recommendation === 'GOOD_MATCH'
                ? 'secondary'
                : m.recommendation === 'PARTIAL_MATCH'
                  ? 'warning'
                  : 'outline'
          }
        >
          {display(m.recommendation)}
        </Badge>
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
        {(['experience', 'location', 'salary'] as const).map((k) => {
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

function Detail({ id }: { id: string }) {
  const user = useSession();
  const { data, isError } = useQuery({
    queryKey: ['matches', user?.id, 'detail', id],
    queryFn: async ({ signal }) =>
      JobMatchSchema.parse(await authorized('/matches/' + id, 'GET', undefined, signal)),
  });
  if (!data)
    return (
      <p className="text-sm text-muted-foreground">
        {isError ? 'Could not load details.' : <Loader label="Loading details…" />}
      </p>
    );
  return (
    <section className="space-y-3 border-t pt-4 text-sm">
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
        await authorized('/coach', 'POST', { topic, ...(resume ? { resumeId: resume } : {}) }),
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
  const key = ['matches', user?.id];
  const [page, setPage] = useState(1);
  const { options } = useOptions();
  const [filters, setFilters] = useState(() => ({
    ...initial,
    indiaOnly: options.india,
    sort: options.priority ? 'RELEVANCE' : 'SCORE_DESC',
  }));
  const [threshold, setThreshold] = useState<number>();
  const [resume, setResume] = useState('');
  const [role, setRole] = useState('');
  const [roleTouched, setRoleTouched] = useState(false);
  const [open, setOpen] = useState('');

  function update(p: Partial<typeof initial>) {
    track('filter');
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
    if (!roleTouched && defaultRole && role !== defaultRole) setRole(defaultRole);
  }, [defaultRole, role, roleTouched]);

  const s = summary.data;
  const min = threshold ?? s?.preferredMinimum ?? 0;
  const params = new URLSearchParams({ page: String(page), minScore: String(min) });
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
      setPage(1);
      setOpen('');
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
      setPage(1);
      setOpen('');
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
  const statCards = [
    ['Matched jobs', s?.totalMatched, 'border-t-indigo-500'],
    ['Strong matches', s?.strongMatchCount, 'border-t-emerald-500'],
    ['Good matches', s?.goodMatchCount, 'border-t-violet-500'],
    ['Average score', s?.totalMatched ? s.averageScore + '%' : undefined, 'border-t-sky-500'],
  ] as const;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">
              Job Matches &amp; Skill Gap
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
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {statCards.map(([label, value, tone]) => (
              <div
                key={label}
                className={`rounded-2xl border border-t-4 bg-card p-4 shadow-sm ${tone}`}
              >
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {label}
                </p>
                <strong className="mt-1 block text-2xl font-bold tabular-nums text-slate-900">
                  {value ?? '—'}
                </strong>
              </div>
            ))}
          </div>
        )}

        <section className="space-y-3 rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/60 via-white to-violet-50/50 p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Resume"
              className="field max-w-xs"
              value={resume}
              onChange={(e) => {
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
                setRoleTouched(true);
                setRole(e.target.value);
              }}
            />
            <Button
              className="bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm hover:from-indigo-500 hover:to-violet-500"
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
      <Coach key={resume} resume={resume} />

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
          <section
            aria-label="Match filters"
            className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-sm"
          >
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-600">
              <SlidersHorizontal size={14} className="text-indigo-600" />
              Filter &amp; sort matches
            </div>
            <QuickFilters values={filters} change={update} />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <input
                className="field"
                type="search"
                aria-label="Search matches"
                placeholder="Search jobs, companies or locations"
                value={filters.search}
                maxLength={160}
                onChange={(e) => update({ search: e.target.value })}
              />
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
              <select
                className="field"
                aria-label="Sort matches"
                value={filters.sort}
                onChange={(e) => update({ sort: e.target.value })}
              >
                <option value="RELEVANCE">Best role & location</option>
                <option value="SCORE_DESC">Highest score</option>
                <option value="NEWEST">Newest first</option>
                <option value="SALARY_DESC">Highest salary</option>
              </select>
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
                  checked={filters.remoteOnly}
                  onChange={(e) => update({ remoteOnly: e.target.checked })}
                />
                Remote only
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
          </section>

          {feed.isLoading && <LoadingCards kind="matches" label="Loading matches…" />}

          {data && !data.items.length && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-muted-foreground">
              {s?.totalMatched
                ? 'No results match your current threshold. Lower the minimum score or clear filters.'
                : 'Run matches to compare your profile with active jobs.'}
            </div>
          )}

          <div className="space-y-4">
            {data?.items.map((m) => (
              <article
                key={m.id}
                className="space-y-5 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm transition hover:border-indigo-200 hover:shadow-md [overflow-wrap:anywhere]"
              >
                <div className="flex items-start justify-between gap-4">
                  <JobInfo job={m.job} />
                  <strong
                    className={`shrink-0 self-start rounded-2xl px-3.5 py-2 text-xl font-bold tabular-nums ${scoreBadgeStyle(m.score)}`}
                  >
                    {m.score}%
                  </strong>
                </div>
                <Breakdown match={m} />
                <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={open === m.jobId}
                    onClick={() => setOpen(open === m.jobId ? '' : m.jobId)}
                  >
                    {open === m.jobId ? 'Hide details' : 'View details'}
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
                {open === m.jobId && <Detail id={open} />}
              </article>
            ))}
          </div>

          {data && (page > 1 || data.total > data.limit) && (
            <div className="flex items-center justify-center gap-4 pt-2">
              <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">Page {page}</span>
              <Button
                variant="outline"
                disabled={page * data.limit >= data.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
