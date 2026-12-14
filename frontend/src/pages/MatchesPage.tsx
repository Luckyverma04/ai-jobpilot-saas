import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, RefreshCw } from 'lucide-react';
import {
  MatchPageSchema,
  JobMatchSchema,
  MatchSummarySchema,
  MatchRunSchema,
  MatchRecommendation,
  ResumeSchema,
  type JobMatchDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Apply, JobInfo } from './JobsPage';
import { display } from './SourcesPanel';

function Breakdown({ match: m }: { match: JobMatchDto }) {
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={m.score >= 80 ? 'success' : 'secondary'}>{display(m.recommendation)}</Badge>
        <span className="text-xs text-muted-foreground">
          {m.engineMode === 'AI_STRUCTURED' ? 'AI reviewed' : 'Rule based'}
        </span>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {[m.matchedSkills, m.missingSkills].map((skills, i) => (
          <div key={i}>
            <h3 className="mb-2 font-medium">
              {i ? 'Missing skills' : 'Matched skills'}{' '}
              {i === 0 &&
                skills.length + m.missingSkills.length > 0 &&
                ' · ' + m.skillMatchPct + '%'}
            </h3>
            <div className="flex flex-wrap gap-1">
              {skills.length ? (
                skills.map((s) => (
                  <span
                    key={s}
                    className={
                      'rounded-md px-2 py-1 text-xs ' +
                      (i ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-900')
                    }
                  >
                    {s}
                  </span>
                ))
              ) : (
                <span className="text-muted-foreground">None identified</span>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {(['experience', 'location', 'salary'] as const).map((k) => {
          const aligned = m[(k + 'Match') as 'experienceMatch' | 'locationMatch' | 'salaryMatch'];
          return (
            <Badge variant={aligned ? 'success' : 'outline'} key={k}>
              {display(k)} ·{' '}
              {aligned
                ? 'Aligned'
                : m.explanation.toLowerCase().includes(k + ': unknown')
                  ? 'Unknown'
                  : 'Not aligned'}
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
  if (!data) return <p>{isError ? 'Could not load details.' : 'Loading details…'}</p>;
  return (
    <section className="space-y-3 border-t pt-4 text-sm">
      <h3 className="font-semibold">Job description</h3>
      <p className="whitespace-pre-line leading-6">{data.job.description}</p>
      {data.job.requirements.length > 0 && (
        <>
          <h3 className="font-semibold">Requirements</h3>
          <ul className="list-inside list-disc">
            {data.job.requirements.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </>
      )}
      <p>Scored {new Date(data.computedAt).toLocaleString()}</p>
    </section>
  );
}
const initial = {
  search: '',
  recommendation: '',
  sort: 'SCORE_DESC',
  remoteOnly: false,
  savedOnly: false,
};
export function MatchesPage() {
  const user = useSession(),
    client = useQueryClient();
  const key = ['matches', user?.id];
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(initial);
  const [threshold, setThreshold] = useState<number>();
  const [resume, setResume] = useState('');
  const [open, setOpen] = useState('');
  function update(p: Partial<typeof initial>) {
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
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const run = useMutation({
    mutationFn: async (force: boolean) =>
      MatchRunSchema.parse(
        await authorized('/matches/score', 'POST', {
          minScore: min,
          forceRecalculate: force,
          ...(resume ? { resumeId: resume } : {}),
        }),
      ),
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
  return (
    <main className="space-y-6">
      <header className="space-y-4">
        <h1 className="text-3xl font-bold tracking-tight">Job Matches &amp; Skill Gap</h1>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ['Matched jobs', s?.totalMatched],
            ['Strong matches', s?.strongMatchCount],
            ['Good matches', s?.goodMatchCount],
            ['Average score', s?.totalMatched ? s.averageScore + '%' : undefined],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border bg-card p-4 shadow-sm">
              <p className="text-sm text-muted-foreground">{label}</p>
              <strong className="text-2xl">{value ?? '—'}</strong>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Resume"
            className="field max-w-xs"
            value={resume}
            onChange={(e) => setResume(e.target.value)}
          >
            <option value="">Profile + default resume</option>
            {resumes.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
          <Button disabled={!s?.availableJobs || run.isPending} onClick={() => run.mutate(false)}>
            <RefreshCw size={16} className={run.isPending ? 'animate-spin' : ''} />
            {run.isPending ? 'Scoring jobs…' : s?.totalMatched ? 'Refresh matches' : 'Run matches'}
          </Button>
          {!!s?.totalMatched && (
            <Button variant="outline" disabled={run.isPending} onClick={() => run.mutate(true)}>
              Force recalculation
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          Checks up to 10 recent jobs. Refresh reuses unchanged scores.{' '}
          {s?.aiEnabled
            ? 'OpenAI costs one credit per verified review. Other providers use no JobPilot credits. ' +
              s.creditsRemaining +
              ' credits left.'
            : 'Rule-based scoring uses no credits.'}
        </p>
        {run.data && (
          <p role="status">
            {run.data.computed} calculated · {run.data.reused} reused · {run.data.aboveMinimum} at
            or above the selected minimum · {run.data.creditsUsed} credits used. {run.data.guidance}
          </p>
        )}
      </header>
      {(summary.isError || feed.isError || action.isError || run.isError || resumes.isError) && (
        <p role="alert">Could not complete the request. Please try again.</p>
      )}
      {s && !s.hasCandidateEvidence && (
        <p className="rounded-xl bg-amber-50 p-4 text-amber-900">
          Improve accuracy by adding skills to your{' '}
          <Link className="underline" to="/profile">
            profile
          </Link>{' '}
          or{' '}
          <Link className="underline" to="/resumes">
            uploading a resume
          </Link>
          .
        </p>
      )}
      {s?.availableJobs === 0 ? (
        <p>
          No active jobs yet.{' '}
          <Link className="underline" to="/jobs">
            Sync a source in Job Discovery
          </Link>
          .
        </p>
      ) : (
        <>
          <section
            aria-label="Match filters"
            className="grid gap-4 rounded-xl border bg-card p-4 text-sm sm:grid-cols-2 lg:grid-cols-3"
          >
            <input
              className="field"
              type="search"
              aria-label="Search matches"
              placeholder="Search jobs or companies"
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
              <option value="SCORE_DESC">Highest score</option>
              <option value="NEWEST">Newest first</option>
              <option value="SALARY_DESC">Highest salary</option>
            </select>
            <label>
              Minimum score · {min}%
              <input
                className="block w-full"
                type="range"
                value={min}
                min="0"
                max="100"
                onChange={(e) => {
                  setThreshold(Number(e.target.value));
                  setPage(1);
                }}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={filters.remoteOnly}
                onChange={(e) => update({ remoteOnly: e.target.checked })}
              />{' '}
              Remote only
            </label>
            <label>
              <input
                type="checkbox"
                checked={filters.savedOnly}
                onChange={(e) => update({ savedOnly: e.target.checked })}
              />{' '}
              Saved only
            </label>
          </section>
          {(summary.isLoading || feed.isLoading) && <p role="status">Loading matches…</p>}
          {data && !data.items.length && (
            <p>
              {s?.totalMatched
                ? 'No results. Lower the minimum score or clear filters.'
                : 'Run matches to compare your profile with recent jobs.'}
            </p>
          )}
          {data?.items.map((m) => (
            <article
              key={m.id}
              className="space-y-5 rounded-xl border bg-card p-5 shadow-sm [overflow-wrap:anywhere]"
            >
              <div className="flex justify-between gap-3">
                <JobInfo job={m.job} />
                <strong className="self-start rounded-xl bg-primary px-3 py-2 text-xl text-primary-foreground">
                  {m.score}%
                </strong>
              </div>
              <Breakdown match={m} />
              <div className="flex flex-wrap gap-2">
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
                  onClick={() => action.mutate({ m, remove: false })}
                >
                  <Bookmark size={14} />
                  {m.isSaved ? 'Unsave' : 'Save'}
                </Button>
                <Button asChild variant="outline" size="sm">
                  <a href={'/applications?job=' + m.jobId}>Prepare Application</a>
                </Button>
                <Apply job={m.job} />
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={action.isPending}
                  onClick={() => action.mutate({ m, remove: true })}
                >
                  Remove match
                </Button>
              </div>
              {open === m.jobId && <Detail id={open} />}
            </article>
          ))}
          {data && (page > 1 || data.total > data.limit) && (
            <div className="flex items-center justify-center gap-4">
              <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              Page {page}
              <Button disabled={page * data.limit >= data.total} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </main>
  );
}
