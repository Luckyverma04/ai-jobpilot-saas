import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  BriefcaseBusiness,
  Database,
  ExternalLink,
  MapPin,
  Search,
  X,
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
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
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
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">
          {job.sourcePlatform === 'REMOTIVE' ? (
            <a href={job.jobUrl} target="_blank" rel="noopener noreferrer" className="underline">
              Via Remotive
            </a>
          ) : (
            display(job.sourcePlatform)
          )}
        </Badge>
        {job.postedAt && (
          <time className="text-xs text-muted-foreground" dateTime={job.postedAt}>
            {new Date(job.postedAt).toLocaleDateString()}
          </time>
        )}
      </div>
      <h2 className="break-words text-lg font-semibold tracking-tight">{job.title}</h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {job.companyName && (
          <span className="break-words font-medium text-foreground">{job.companyName}</span>
        )}
        {job.location && (
          <span className="flex min-w-0 items-center gap-1">
            <MapPin className="shrink-0" size={14} />
            {job.location}
          </span>
        )}
        {job.employmentType && <span>{display(job.employmentType)}</span>}
        {job.experienceLevel && <span>{display(job.experienceLevel)}</span>}
        {compensation(job) && (
          <span className="font-medium text-emerald-800">{compensation(job)}</span>
        )}
      </div>
    </div>
  );
}
function Details({ id, close }: { id: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const user = useSession();
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  const query = useQuery({
    queryKey: ['jobs', user?.id, 'detail', id],
    queryFn: async ({ signal }) =>
      JobListingSchema.parse(await authorized('/jobs/' + id, 'GET', undefined, signal)),
  });
  const job = query.data;
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label="Job details"
      className="m-auto max-h-[88vh] w-[94vw] max-w-2xl rounded-2xl bg-white p-0 text-foreground shadow-xl backdrop:bg-slate-950/40"
    >
      <div className="sticky top-0 flex items-center justify-between border-b bg-white px-5 py-3">
        <span className="font-medium">Job details</span>
        <Button aria-label="Close details" size="icon" variant="ghost" onClick={close}>
          <X size={18} />
        </Button>
      </div>
      <div className="space-y-5 break-words p-5">
        {query.isPending && <Skeleton className="h-40" />}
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
            <div className="flex items-center gap-4">
              <Apply job={job} />
              <a
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-primary underline"
                href={job.jobUrl}
              >
                Original posting
              </a>
            </div>
            {job.skills.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {job.skills.map((s, i) => (
                  <Badge key={i} variant="secondary">
                    {s}
                  </Badge>
                ))}
              </div>
            )}
            {job.requirements.length > 0 && (
              <section>
                <h3 className="mb-2 font-semibold">Requirements</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {job.requirements.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
            <section>
              <h3 className="mb-2 font-semibold">Description</h3>
              <p className="whitespace-pre-wrap text-sm leading-6">
                {job.description || 'See the original posting for details.'}
              </p>
            </section>
          </>
        )}
      </div>
    </dialog>
  );
}
const choices = {
  employmentType: ['Employment type', Object.values(EmploymentType)],
  experienceLevel: ['Experience level', Object.values(ExperienceLevel)],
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
  const [sourcesTab, setSourcesTab] = useState(false);
  const [filters, setFilters] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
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
      await client.invalidateQueries({ queryKey: ['matches', user?.id] });
      await client.invalidateQueries({ queryKey: ['jobs', user?.id] });
    },
  });
  function search() {
    const params = new URLSearchParams();
    new FormData(form.current!).forEach((value, key) => {
      if (typeof value === 'string' && value.trim() && !(key === 'sort' && value === 'NEWEST'))
        params.set(key, value.trim());
    });
    setPage(1);
    setFilters(params.toString());
  }
  const emptySources = sources.data?.every((s) => !s.lastSyncedAt);
  const data = jobs.data;
  const pages = data ? Math.ceil(data.total / data.limit) : 0;
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Job discovery</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Browse public postings and keep a private shortlist.
        </p>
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
          Sources & health
        </Button>
      </nav>
      {sourcesTab &&
        (sources.isError ? (
          <p role="alert">
            Could not load sources. <Button onClick={() => void sources.refetch()}>Retry</Button>
          </p>
        ) : sources.data ? (
          <SourcesPanel sources={sources.data} />
        ) : (
          <Skeleton className="h-48" />
        ))}
      <div hidden={sourcesTab} className="space-y-4">
        <form
          ref={form}
          className="space-y-4 rounded-xl border bg-white p-4 shadow-sm"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <div className="grid items-end gap-3 md:grid-cols-[2fr_1fr_auto]">
            <label className="text-sm font-medium">
              Search jobs
              <input
                name="q"
                maxLength={160}
                className="field"
                placeholder="Title, company or keyword"
              />
            </label>
            <label className="text-sm font-medium">
              Location
              <input
                name="location"
                maxLength={160}
                className="field"
                placeholder="City or country"
              />
            </label>
            <Button type="submit">
              <Search size={16} />
              Search
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(choices).map(([name, [label, values]]) => (
              <label key={name} className="min-w-0 text-sm font-medium">
                {label}
                <select className="field" name={name} onChange={search}>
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
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-4 border-t pt-3">
            {Object.entries(flags).map(([name, label]) => (
              <label key={name} className="flex items-center gap-2 text-sm">
                <input
                  className="accent-blue-600"
                  type="checkbox"
                  name={name}
                  value="true"
                  onChange={search}
                />
                {label}
              </label>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-primary sm:ml-auto"
              onClick={() => {
                form.current?.reset();
                setFilters('');
                setPage(1);
              }}
            >
              Clear filters
            </Button>
          </div>
        </form>
        {jobs.isFetching && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading jobs…
          </p>
        )}
        {jobs.isError && (
          <p role="alert">
            Could not load jobs. <Button onClick={() => void jobs.refetch()}>Retry</Button>
          </p>
        )}
        {save.error && (
          <p role="alert" className="text-red-700">
            {save.error.message}
          </p>
        )}
        {data && data.total === 0 && (
          <div className="space-y-3 rounded-xl border border-dashed bg-white px-5 py-12 text-center">
            <BriefcaseBusiness size={32} className="mx-auto text-primary" />
            <h2 className="font-semibold">
              {emptySources ? 'No boards synced yet' : 'No jobs found'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {emptySources
                ? 'Add and sync a public Greenhouse, Lever or Ashby board, or a JSON feed.'
                : 'Try different filters or check your source health.'}
            </p>
            <Button variant="outline" onClick={() => setSourcesTab(true)}>
              Manage sources
            </Button>
          </div>
        )}
        {data && data.total > 0 && (
          <p className="text-sm text-muted-foreground">
            {data.total} {data.total === 1 ? 'job' : 'jobs'} · Page {page} of {pages}
          </p>
        )}
        {data?.items.map((job) => (
          <article key={job.id} className="space-y-4 rounded-xl border bg-white p-5 shadow-sm">
            <JobInfo job={job} />
            <p className="line-clamp-2 break-words text-sm text-muted-foreground">
              {job.description}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setSelected(job.id)}>
                View details
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={job.isSaved}
                disabled={save.isPending}
                onClick={() => save.mutate(job)}
              >
                <Bookmark className={job.isSaved ? 'fill-current text-primary' : ''} size={15} />
                {job.isSaved ? 'Saved' : 'Save'}
              </Button>
              <div className="sm:ml-auto">
                {!job.isExpired && (
                  <Button asChild variant="outline" size="sm">
                    <a href={'/applications?job=' + job.id}>Prepare Application</a>
                  </Button>
                )}{' '}
                <Apply job={job} />
              </div>
            </div>
          </article>
        ))}
        {(pages > 1 || page > 1) && (
          <div className="flex items-center justify-between">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
        {selected && <Details id={selected} close={() => setSelected(undefined)} />}
      </div>
    </div>
  );
}
