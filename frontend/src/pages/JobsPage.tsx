import { Results, Pick, Sheet } from '@/components/ResultTools';
import { track, useOptions } from '@/components/Workspace';
import { QuickFilters } from '@/components/QuickFilters';
import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  BriefcaseBusiness,
  Building2,
  Database,
  ExternalLink,
  MapPin,
  Search,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  DiscoveryPlatform,
  EmploymentType,
  ExperienceLevel,
  JobListingSchema,
  JobPageSchema,
  JobSourceSchema,
  JobSortOption,
  type JobListingDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Loader, LoadingCards } from '@/components/ui/Loader';
import { ImportJobs } from './ImportJobs';
import { SourcesPanel, display } from './SourcesPanel';

function compensation(job: JobListingDto) {
  const { salaryMin: min, salaryMax: max, salaryCurrency: currency } = job;
  if (min === null && max === null) return null;
  const range =
    min === null
      ? 'Up to ' + max?.toLocaleString()
      : max === null
        ? 'From ' + min.toLocaleString()
        : min.toLocaleString() + ' – ' + max.toLocaleString();
  const interval = job.description.match(/Pay interval: ([^\n]+)/)?.[1];
  return [currency, range, interval].filter(Boolean).join(' ');
}

export function Apply({ job }: { job: JobListingDto }) {
  return job.isExpired ? (
    <Badge variant="secondary">Expired</Badge>
  ) : (
    <Button size="sm" asChild>
      <a href={job.applyUrl} rel="noopener noreferrer" target="_blank">
        Direct apply <ExternalLink size={14} />
      </a>
    </Button>
  );
}

export function JobInfo({ job }: { job: JobListingDto }) {
  const loc = job.location ?? '';
  const mode = /\bhybrid\b/i.test(loc)
    ? 'Hybrid'
    : /\b(on[- ]?site|in[- ]office|non[- ]remote|not remote|no remote)\b/i.test(loc)
      ? 'Onsite'
      : /\bremote\b/i.test(loc)
        ? 'Remote'
        : null;
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge className="source-pill" data-source={job.sourcePlatform} variant="secondary">
          {job.sourcePlatform === 'REMOTIVE' ? (
            <a href={job.jobUrl} target="_blank" rel="noopener noreferrer" className="underline">
              Via Remotive
            </a>
          ) : (
            display(job.sourcePlatform)
          )}
        </Badge>
        {mode && (
          <Badge className="mode-pill" data-mode={mode}>
            {mode}
          </Badge>
        )}
        {job.employmentType && <Badge variant="info">{display(job.employmentType)}</Badge>}
        <Badge variant="violet" className="border-violet-200 bg-violet-50 text-violet-900">
          Experience ·{' '}
          {job.experienceLabel ||
            (job.experienceLevel ? display(job.experienceLevel) : 'Not listed')}
        </Badge>
        {job.postedAt && (
          <time className="text-xs text-muted-foreground" dateTime={job.postedAt}>
            {new Date(job.postedAt).toLocaleDateString()}
          </time>
        )}
      </div>
      <h2 className="break-words text-lg font-semibold tracking-tight text-slate-900">
        {job.title}
      </h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
        {job.companyName && (
          <span className="inline-flex items-center gap-1.5 break-words font-medium text-slate-800">
            <Building2 className="h-3.5 w-3.5 text-indigo-500" />
            {job.companyName}
          </span>
        )}
        {job.location && (
          <span className="flex min-w-0 items-center gap-1">
            <MapPin className="shrink-0 text-slate-400" size={14} />
            {job.location}
          </span>
        )}
        {compensation(job) && (
          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
            {compensation(job)}
          </span>
        )}
      </div>
    </div>
  );
}

function Details({
  id,
  close,
  prepEnabled,
}: {
  id: string;
  close: () => void;
  prepEnabled: boolean;
}) {
  const user = useSession();
  const query = useQuery({
    queryKey: ['jobs', user?.id, 'detail', id],
    queryFn: async ({ signal }) =>
      JobListingSchema.parse(await authorized('/jobs/' + id, 'GET', undefined, signal)),
  });
  const job = query.data;
  return (
    <Sheet title="Job details" close={close}>
      <div className="space-y-5 break-words">
        {query.isPending && <Loader label="Loading job details…" />}
        {query.isError && (
          <p role="alert">
            Details unavailable.{' '}
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </p>
        )}
        {job && (
          <>
            <JobInfo job={job} />
            <div className="flex flex-wrap items-center gap-3">
              <Apply job={job} />
              {prepEnabled && !job.isExpired && (
                <Button size="sm" variant="outline" asChild>
                  <a href={'/interview/jobs/' + job.id}>Prepare for Interview</a>
                </Button>
              )}
              <a
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm font-medium text-indigo-600 underline hover:text-indigo-700"
                href={job.jobUrl}
              >
                Original posting
              </a>
            </div>
            {job.skills.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {job.skills.map((s, i) => (
                  <Badge key={i} variant="secondary">
                    {s}
                  </Badge>
                ))}
              </div>
            )}
            {job.requirements.length > 0 && (
              <section>
                <h3 className="mb-2 font-semibold text-slate-900">Requirements</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {job.requirements.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
            <section>
              <h3 className="mb-2 font-semibold text-slate-900">Description</h3>
              <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">
                {job.description || 'See the original posting for details.'}
              </p>
            </section>
          </>
        )}
      </div>
    </Sheet>
  );
}

const choices = {
  employmentType: ['Employment type', Object.values(EmploymentType)],
  experienceLevel: ['Source seniority level', Object.values(ExperienceLevel)],
  sourcePlatform: ['Source platform', [...DiscoveryPlatform.options, 'MANUAL_IMPORT']],
  sort: ['Sort by', Object.values(JobSortOption)],
} as const;
const flags = {
  remoteOnly: 'Remote only',
  savedOnly: 'Saved only',
  useMyPreferences: 'Match my preferences',
  includeExpired: 'Include expired',
};

export function JobsPage() {
  const user = useSession();
  const client = useQueryClient();
  const { data: interviewFeatures } = useInterviewFeatures();
  const prepEnabled = Boolean(user?.emailVerified && interviewFeatures?.prepEnabled);
  const [sourcesTab, setSourcesTab] = useState(false);
  const { options } = useOptions();
  const [filters, setFilters] = useState(() =>
    [options.india ? 'indiaOnly=true' : '', options.priority ? '' : 'sort=NEWEST']
      .filter(Boolean)
      .join('&'),
  );
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string>();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const defaultExtra = {
    employmentType: '',
    experienceLevel: '',
    sourcePlatform: '',
    sort: options.priority ? 'RELEVANCE' : 'NEWEST',
    savedOnly: false,
    includeExpired: false,
  };
  const [extra, setExtra] = useState(defaultExtra);
  const form = useRef<HTMLFormElement>(null);

  const extraFilterCount =
    Number(Boolean(extra.employmentType)) +
    Number(Boolean(extra.experienceLevel)) +
    Number(Boolean(extra.sourcePlatform)) +
    Number(extra.sort !== (options.priority ? 'RELEVANCE' : 'NEWEST')) +
    Number(extra.savedOnly) +
    Number(extra.includeExpired);

  const sources = useQuery({
    queryKey: ['job-sources', user?.id],
    queryFn: async ({ signal }) =>
      JobSourceSchema.array().parse(await authorized('/job-sources', 'GET', undefined, signal)),
  });
  const jobs = useQuery({
    queryKey: ['jobs', user?.id, filters, page],
    enabled: !sourcesTab,
    staleTime: 0,
    queryFn: async ({ signal }) =>
      JobPageSchema.parse(
        await authorized('/jobs?page=' + page + '&limit=12&' + filters, 'GET', undefined, signal),
      ),
  });
  const save = useMutation({
    mutationFn: async (job: JobListingDto) =>
      authorized('/jobs/' + job.id + '/save', job.isSaved ? 'DELETE' : 'POST'),
    onSuccess: async () => {
      if (jobs.data?.items.length === 1 && page > 1 && filters.includes('savedOnly=true'))
        setPage(page - 1);
      await client.invalidateQueries({ queryKey: ['dashboard', user?.id] });
      await client.invalidateQueries({ queryKey: ['matches', user?.id] });
      await client.invalidateQueries({ queryKey: ['jobs', user?.id] });
    },
  });

  function search(event?: unknown, nextExtra = extra) {
    if (event) track('filter');
    const params = new URLSearchParams();
    new FormData(form.current!).forEach((value, key) => {
      if (typeof value === 'string' && value.trim() && !(key === 'sort' && value === 'RELEVANCE'))
        params.set(key, value.trim());
    });
    (['employmentType', 'experienceLevel', 'sourcePlatform'] as const).forEach((key) => {
      const value = nextExtra[key];
      if (value) params.set(key, value);
      else params.delete(key);
    });
    if (nextExtra.sort && nextExtra.sort !== 'RELEVANCE') params.set('sort', nextExtra.sort);
    else params.delete('sort');
    if (nextExtra.savedOnly) params.set('savedOnly', 'true');
    else params.delete('savedOnly');
    if (nextExtra.includeExpired) params.set('includeExpired', 'true');
    else params.delete('includeExpired');
    setPage(1);
    setFilters(params.toString());
  }

  function updateExtra(patch: Partial<typeof defaultExtra>) {
    const next = { ...extra, ...patch };
    setExtra(next);
    search('filter', next);
  }

  const emptySources = sources.data?.every((s) => !s.lastSyncedAt);
  const data = jobs.data;
  const pages = data ? Math.ceil(data.total / data.limit) : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Job discovery</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Browse public postings across global and India tech boards and keep a private shortlist.
          </p>
        </div>
        {data && (
          <Badge variant="secondary" className="px-3 py-1 text-xs">
            <Sparkles size={12} /> {data.total.toLocaleString()} active listings
          </Badge>
        )}
      </header>

      <ImportJobs />

      <nav aria-label="Discovery views" className="flex flex-wrap gap-2 border-b pb-3">
        <Button
          variant={!sourcesTab ? 'default' : 'outline'}
          size="sm"
          aria-pressed={!sourcesTab}
          onClick={() => setSourcesTab(false)}
        >
          <BriefcaseBusiness size={15} />
          Job feed
        </Button>
        <Button
          variant={sourcesTab ? 'default' : 'outline'}
          size="sm"
          aria-pressed={sourcesTab}
          onClick={() => setSourcesTab(true)}
        >
          <Database size={15} />
          Sources &amp; health
        </Button>
      </nav>

      {sourcesTab &&
        (sources.isError ? (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
          >
            Could not load sources. <Button onClick={() => void sources.refetch()}>Retry</Button>
          </p>
        ) : sources.data ? (
          <SourcesPanel sources={sources.data} />
        ) : (
          <LoadingCards kind="sources" label="Loading sources…" />
        ))}

      <div hidden={sourcesTab} className="space-y-4">
        <form
          ref={form}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
          onSubmit={(e) => {
            e.preventDefault();
            track('search');
            search();
          }}
        >
          <QuickFilters initialIndia={options.india} change={search} />
          <div className="grid items-end gap-3 md:grid-cols-[2fr_1fr_auto]">
            <label className="text-sm font-medium text-slate-800">
              Search jobs
              <input
                name="q"
                maxLength={160}
                className="field"
                placeholder="Title, company, skill or keyword"
              />
            </label>
            <label className="text-sm font-medium text-slate-800">
              Location
              <input
                name="location"
                maxLength={160}
                className="field"
                placeholder="Bengaluru, Remote, India…"
              />
            </label>
            <Button type="submit" loading={jobs.isFetching}>
              <Search size={16} />
              Search
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-4 border-t pt-3">
            {(['remoteOnly', 'useMyPreferences'] as const).map((name) => (
              <label
                key={name}
                className="flex cursor-pointer items-center gap-2 text-sm text-slate-700"
              >
                <input
                  className="accent-indigo-600"
                  type="checkbox"
                  name={name}
                  value="true"
                  onChange={() => search('filter')}
                />
                {flags[name]}
              </label>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="sm:ml-auto"
              aria-haspopup="dialog"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(true)}
            >
              <SlidersHorizontal size={14} />
              More filters{extraFilterCount ? ` (${extraFilterCount})` : ''}
            </Button>
            {extraFilterCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-indigo-600 hover:bg-indigo-50"
                onClick={() => {
                  track('filter');
                  form.current?.reset();
                  const resetExtra = {
                    ...defaultExtra,
                    sort: options.priority ? 'RELEVANCE' : 'NEWEST',
                  };
                  setExtra(resetExtra);
                  search(undefined, resetExtra);
                  setPage(1);
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        </form>
        {filtersOpen && (
          <Sheet title="Filter & sort jobs" close={() => setFiltersOpen(false)}>
            <div className="space-y-4 text-sm">
              {Object.entries(choices).map(([name, [label, values]]) => {
                const keyName = name as keyof typeof choices;
                return (
                  <label key={name} className="block min-w-0 font-medium text-slate-800">
                    {label}
                    <select
                      className="field"
                      value={extra[keyName]}
                      onChange={(e) => updateExtra({ [keyName]: e.target.value })}
                    >
                      {name !== 'sort' && <option value="">All</option>}
                      {values.map((v) => (
                        <option value={v} key={v}>
                          {v === 'SALARY_HIGH'
                            ? 'Highest salary'
                            : v === 'TITLE_ASC'
                              ? 'Title A–Z'
                              : display(v)}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
              <div className="space-y-2 border-t pt-3">
                {(['savedOnly', 'includeExpired'] as const).map((name) => (
                  <label
                    key={name}
                    className="flex cursor-pointer items-center gap-2 text-slate-700"
                  >
                    <input
                      className="accent-indigo-600"
                      type="checkbox"
                      checked={extra[name]}
                      onChange={(e) => updateExtra({ [name]: e.target.checked })}
                    />
                    {flags[name]}
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap justify-between gap-2 border-t pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    track('filter');
                    form.current?.reset();
                    const resetExtra = {
                      ...defaultExtra,
                      sort: options.priority ? 'RELEVANCE' : 'NEWEST',
                    };
                    setExtra(resetExtra);
                    search(undefined, resetExtra);
                    setPage(1);
                    setFiltersOpen(false);
                  }}
                >
                  Reset all filters
                </Button>
                <Button type="button" size="sm" onClick={() => setFiltersOpen(false)}>
                  Done
                </Button>
              </div>
            </div>
          </Sheet>
        )}

        {jobs.isLoading ? (
          <LoadingCards kind="jobs" label="Loading jobs…" />
        ) : (
          jobs.isFetching && <Loader label="Refreshing jobs…" />
        )}
        {jobs.isError && (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
          >
            Could not load jobs. <Button onClick={() => void jobs.refetch()}>Retry</Button>
          </p>
        )}
        {save.error && (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
          >
            {save.error.message}
          </p>
        )}

        {data && data.total === 0 && (
          <div className="space-y-3 rounded-2xl border border-dashed border-indigo-200 bg-gradient-to-b from-indigo-50/40 to-white px-5 py-12 text-center">
            <BriefcaseBusiness size={34} className="mx-auto text-indigo-600" />
            <h2 className="text-lg font-semibold text-slate-900">
              {emptySources ? 'No boards synced yet' : 'No jobs found'}
            </h2>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">
              {emptySources
                ? 'Add and sync a public Greenhouse, Lever, Ashby, SmartRecruiters or Workable board, or a JSON feed.'
                : 'Try different filters, clear location restrictions, or check your source health.'}
            </p>
            <Button variant="outline" onClick={() => setSourcesTab(true)}>
              Manage sources
            </Button>
          </div>
        )}

        {data && data.total > 0 && (
          <p className="text-sm font-medium text-slate-600">
            {data.total} {data.total === 1 ? 'job' : 'jobs'} · Page {page} of {pages}
          </p>
        )}

        <div className="space-y-3.5">
          <Results
            key={JSON.stringify(data?.items.map((x) => x.id))}
            name="jobs"
            columns={['Title', 'Company', 'Location']}
            rows={(data?.items ?? []).map((job) => ({
              id: job.id,
              values: [job.title, job.companyName, job.location],
            }))}
          >
            {data?.items.map((job) => (
              <article
                key={job.id}
                className="space-y-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm transition hover:border-indigo-200 hover:shadow-md"
              >
                <Pick id={job.id} label={job.title} />
                <JobInfo job={job} />
                {!options.compact && (
                  <p className="line-clamp-2 break-words text-sm leading-relaxed text-muted-foreground">
                    {job.description}
                  </p>
                )}
                {job.skills.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {job.skills.slice(0, 6).map((skill, idx) => (
                      <span
                        key={idx}
                        className="skill-chip rounded-md border px-2 py-0.5 text-xs font-medium"
                      >
                        {skill}
                      </span>
                    ))}
                    {job.skills.length > 6 && (
                      <span className="px-1 py-0.5 text-xs text-muted-foreground">
                        +{job.skills.length - 6} more
                      </span>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-haspopup="dialog"
                    aria-expanded={selected === job.id}
                    onClick={() => setSelected(job.id)}
                  >
                    View details
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-pressed={job.isSaved}
                    loading={save.isPending && save.variables?.id === job.id}
                    disabled={save.isPending}
                    onClick={() => save.mutate(job)}
                  >
                    <Bookmark
                      className={job.isSaved ? 'fill-current text-indigo-600' : ''}
                      size={15}
                    />
                    {job.isSaved ? 'Saved' : 'Save'}
                  </Button>
                  <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                    {prepEnabled && !job.isExpired && (
                      <Button asChild variant="outline" size="sm">
                        <a href={'/interview/jobs/' + job.id}>Prepare for Interview</a>
                      </Button>
                    )}
                    {!job.isExpired && (
                      <Button asChild variant="outline" size="sm">
                        <a href={'/applications?job=' + job.id}>Prepare Application</a>
                      </Button>
                    )}
                    <Apply job={job} />
                  </div>
                </div>
              </article>
            ))}
          </Results>
        </div>

        {(pages > 1 || page > 1) && (
          <div className="flex items-center justify-between pt-2">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span className="text-sm text-muted-foreground">
              Page {page} of {pages || 1}
            </span>
            <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
        {selected && (
          <Details id={selected} close={() => setSelected(undefined)} prepEnabled={prepEnabled} />
        )}
      </div>
    </div>
  );
}
