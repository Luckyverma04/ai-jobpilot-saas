import { EmptyState } from '@/components/ui/States';
import { Results, Pick, Sheet } from '@/components/ResultTools';
import { track, useOptions } from '@/components/Workspace';
import { QuickFilters } from '@/components/QuickFilters';
import { useCallback, useRef, useState } from 'react';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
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
  type SavedSearchQuery,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Loader, LoadingCards } from '@/components/ui/Loader';
import { ImportJobs } from './ImportJobs';
import { SourcesPanel, display } from './SourcesPanel';
import { PageHeader, Section } from '@/components/ui/PagePrimitives';
import { DeadlineBadge } from '@/components/discovery/deadline';
import { JobFeedback } from '@/components/discovery/JobFeedback';
import { JobReport } from '@/components/discovery/JobReport';
import { SourceBadge } from '@/components/discovery/SourceBadge';
import {
  AlsoListedOn,
  EligibilityChips,
  FollowButton,
  FreshnessBadge,
  IndiaSignals,
  RiskNotice,
  SalaryApprox,
  WhyRecommended,
} from '@/components/discovery/JobSignals';
import { IndiaFilterFields } from '@/components/discovery/IndiaFilterFields';
import { SavedSearches } from '@/components/discovery/SavedSearches';
import { UpgradeUnlockPrompt } from '@/components/billing/UpgradeUnlockPrompt';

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
        <SourceBadge job={job} />
        {mode && (
          <Badge className="mode-pill" data-mode={mode}>
            {mode}
          </Badge>
        )}
        {job.employmentType && <Badge variant="info">{display(job.employmentType)}</Badge>}
        <Badge variant="violet">
          Experience ·{' '}
          {job.experienceLabel ||
            (job.experienceLevel ? display(job.experienceLevel) : 'Not listed')}
        </Badge>
        {!job.isExpired && (
          <DeadlineBadge deadline={job.applicationDeadline} source={job.deadlineSource} />
        )}
        {!job.isExpired && <FreshnessBadge freshness={job.freshness} />}
        <IndiaSignals job={job} />
        {job.postedAt && (
          <time className="text-xs text-muted-foreground" dateTime={job.postedAt}>
            {new Date(job.postedAt).toLocaleDateString()}
          </time>
        )}
      </div>
      <h2 className="break-words text-lg font-semibold tracking-tight text-foreground">
        {job.title}
      </h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
        {job.companyName && (
          <span className="inline-flex items-center gap-1.5 break-words font-medium text-foreground">
            <Building2 className="h-3.5 w-3.5 text-primary" />
            {job.companyName}
          </span>
        )}
        {job.companyName && job.companyKey && (
          <FollowButton companyKey={job.companyKey} name={job.companyName} />
        )}
        {job.location && (
          <span className="flex min-w-0 items-center gap-1">
            <MapPin className="shrink-0 text-muted-foreground" size={14} />
            {job.location}
          </span>
        )}
        {compensation(job) && (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            {compensation(job)}
          </span>
        )}
        <SalaryApprox job={job} />
      </div>
      <RiskNotice job={job} />
      <EligibilityChips job={job} />
      <WhyRecommended job={job} />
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
              {!job.isExpired && (
                <Button asChild variant="outline" size="sm">
                  <a href={'/resumes?job=' + job.id}>Tailor for this job</a>
                </Button>
              )}
              {prepEnabled && !job.isExpired && (
                <Button size="sm" variant="outline" asChild>
                  <a href={'/interview/jobs/' + job.id}>Prepare for this job</a>
                </Button>
              )}
              <a
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm font-medium text-primary underline hover:opacity-80"
                href={job.jobUrl}
              >
                Original posting
              </a>
            </div>
            <AlsoListedOn job={job} />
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
                <h3 className="mb-2 font-semibold text-foreground">Requirements</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  {job.requirements.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
            <section>
              <h3 className="mb-2 font-semibold text-foreground">Description</h3>
              <p className="whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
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
  watchedOnly: 'Followed companies only',
  includeRisky: 'Show risky postings',
};
const postedOptions = [
  ['', 'Any time'],
  ['1', 'Last 24 hours'],
  ['3', 'Last 3 days'],
  ['7', 'Last 7 days'],
  ['14', 'Last 14 days'],
  ['30', 'Last 30 days'],
] as const;
const eligibilityFlags = [
  ['fresher', 'Fresher'],
  ['internship', 'Internship'],
] as const;
const batchYears = () => {
  const year = new Date().getFullYear();
  return [year - 1, year, year + 1, year + 2].map(String);
};

function readInitialJobSearch(raw: string, options: { india: boolean; priority: boolean }) {
  const url = new URLSearchParams(raw);
  const hasAny = Array.from(url.keys()).length > 0;
  const initialExtra = {
    employmentType: url.get('employmentType') ?? '',
    experienceLevel: url.get('experienceLevel') ?? '',
    sourcePlatform: url.get('sourcePlatform') ?? '',
    sort: url.get('sort') ?? (options.priority ? 'RELEVANCE' : 'NEWEST'),
    savedOnly: url.get('savedOnly') === 'true',
    includeExpired: url.get('includeExpired') === 'true',
    postedWithinDays: url.get('postedWithinDays') ?? '',
    watchedOnly: url.get('watchedOnly') === 'true',
    includeRisky: url.get('includeRisky') === 'true',
    eligibility: (url.get('eligibility') ?? '').split(',').filter(Boolean),
    ctcMinLpa: url.get('ctcMinLpa') ?? '',
    ctcMaxLpa: url.get('ctcMaxLpa') ?? '',
    noticeMaxDays: url.get('noticeMaxDays') ?? '',
    fresherOnly: url.get('fresherOnly') === 'true',
    hideUnknown: url.get('hideUnknown') === 'true',
  };
  const initialFilters = hasAny
    ? raw.replace(/^\?/, '')
    : [options.india ? 'indiaOnly=true' : '', options.priority ? '' : 'sort=NEWEST']
        .filter(Boolean)
        .join('&');
  return {
    url,
    hasAny,
    initialExtra,
    initialFilters,
    initialIndia: hasAny ? url.get('indiaOnly') === 'true' : options.india,
  };
}

export function JobsPage() {
  return useInRouterContext() ? <JobsPageWithRouter /> : <JobsPageStandalone />;
}

function JobsPageWithRouter() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialRef = useRef(searchParams.toString());
  const syncUrl = useCallback(
    (nextQuery: string) => {
      setSearchParams(new URLSearchParams(nextQuery), { replace: true });
    },
    [setSearchParams],
  );
  return <JobsPageContent initialSearch={initialRef.current} syncUrl={syncUrl} />;
}

function JobsPageStandalone() {
  const initialRef = useRef(typeof window !== 'undefined' ? window.location.search.slice(1) : '');
  const syncUrl = useCallback((nextQuery: string) => {
    if (typeof window === 'undefined') return;
    try {
      const target = nextQuery ? '?' + nextQuery : window.location.pathname;
      window.history.replaceState(null, '', target);
    } catch {
      /* ignore history restriction in test sandboxes */
    }
  }, []);
  return <JobsPageContent initialSearch={initialRef.current} syncUrl={syncUrl} />;
}

function JobsPageContent({
  initialSearch,
  syncUrl,
}: {
  initialSearch: string;
  syncUrl: (query: string) => void;
}) {
  const user = useSession();
  const client = useQueryClient();
  const { data: interviewFeatures } = useInterviewFeatures();
  const prepEnabled = Boolean(user?.emailVerified && interviewFeatures?.prepEnabled);
  const [sourcesTab, setSourcesTab] = useState(false);
  const { options } = useOptions();
  const boot = readInitialJobSearch(initialSearch, options);
  const [filters, setFilters] = useState(() => boot.initialFilters);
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
    postedWithinDays: '',
    watchedOnly: false,
    includeRisky: false,
    eligibility: [] as string[],
    ctcMinLpa: '',
    ctcMaxLpa: '',
    noticeMaxDays: '',
    fresherOnly: false,
    hideUnknown: false,
  };
  const [extra, setExtra] = useState(() => boot.initialExtra);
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
    if (nextExtra.postedWithinDays) params.set('postedWithinDays', nextExtra.postedWithinDays);
    for (const name of ['watchedOnly', 'includeRisky'] as const)
      if (nextExtra[name]) params.set(name, 'true');
    if (nextExtra.eligibility.length) params.set('eligibility', nextExtra.eligibility.join(','));
    if (nextExtra.ctcMinLpa.trim()) params.set('ctcMinLpa', nextExtra.ctcMinLpa.trim());
    if (nextExtra.ctcMaxLpa.trim()) params.set('ctcMaxLpa', nextExtra.ctcMaxLpa.trim());
    if (nextExtra.noticeMaxDays !== '') params.set('noticeMaxDays', nextExtra.noticeMaxDays);
    if (nextExtra.fresherOnly) params.set('fresherOnly', 'true');
    if (nextExtra.hideUnknown) params.set('hideUnknown', 'true');
    const serialized = params.toString();
    setPage(1);
    setFilters(serialized);
    syncUrl(serialized);
  }

  // Load a saved search into the filter form and run it.
  function applySaved(query: SavedSearchQuery) {
    const fields = form.current?.elements;
    form.current?.reset();
    const set = (name: string, value: string | boolean | undefined) => {
      const el = fields?.namedItem(name);
      if (el instanceof HTMLInputElement) {
        if (el.type === 'checkbox') el.checked = value === true;
        else el.value = typeof value === 'string' ? value : '';
      } else if (el instanceof HTMLSelectElement) el.value = typeof value === 'string' ? value : '';
    };
    for (const name of ['q', 'location', 'role', 'experienceBand'] as const) set(name, query[name]);
    for (const name of ['remoteOnly', 'useMyPreferences', 'indiaOnly'] as const)
      set(name, query[name] === true);
    const next = {
      employmentType: query.employmentType ?? '',
      experienceLevel: query.experienceLevel ?? '',
      sourcePlatform: query.sourcePlatform ?? '',
      sort: query.sort,
      savedOnly: query.savedOnly,
      includeExpired: query.includeExpired,
      postedWithinDays: query.postedWithinDays ? String(query.postedWithinDays) : '',
      watchedOnly: query.watchedOnly === true,
      includeRisky: query.includeRisky === true,
      eligibility: query.eligibility ?? [],
      ctcMinLpa: query.ctcMinLpa != null ? String(query.ctcMinLpa) : '',
      ctcMaxLpa: query.ctcMaxLpa != null ? String(query.ctcMaxLpa) : '',
      noticeMaxDays: query.noticeMaxDays != null ? String(query.noticeMaxDays) : '',
      fresherOnly: query.fresherOnly === true,
      hideUnknown: query.hideUnknown === true,
    };
    setExtra(next);
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query))
      if (
        value !== undefined &&
        value !== false &&
        value !== '' &&
        !(name === 'sort' && value === 'RELEVANCE')
      )
        params.set(name, String(value));
    const serialized = params.toString();
    track('filter');
    setPage(1);
    setFilters(serialized);
    syncUrl(serialized);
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
    <div className="space-y-6">
      <PageHeader
        title="Job"
        accent="discovery"
        subtitle="Browse public postings across global and India tech boards and keep a private shortlist."
        icon={BriefcaseBusiness}
        badge={
          data ? (
            <Badge className="bg-primary/10 text-primary">
              <Sparkles size={12} /> {data.total.toLocaleString()} active listings
            </Badge>
          ) : undefined
        }
      />

      <nav
        aria-label="Discovery views"
        className="flex flex-wrap gap-2 border-b border-border pb-3"
      >
        <Button
          variant={!sourcesTab ? 'default' : 'secondary'}
          size="sm"
          aria-pressed={!sourcesTab}
          onClick={() => setSourcesTab(false)}
        >
          <BriefcaseBusiness size={15} />
          Job feed
        </Button>
        <Button
          variant={sourcesTab ? 'default' : 'secondary'}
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
            className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            Could not load sources. <Button onClick={() => void sources.refetch()}>Retry</Button>
          </p>
        ) : sources.data ? (
          <SourcesPanel sources={sources.data} />
        ) : (
          <LoadingCards kind="sources" label="Loading sources…" />
        ))}

      <div hidden={sourcesTab} className="space-y-4">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="sm:ml-auto"
          aria-haspopup="dialog"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen(true)}
        >
          <SlidersHorizontal size={14} />
          Search & filters
          {filters ? ` (${Array.from(new URLSearchParams(filters).keys()).length})` : ''}
        </Button>
        <Sheet open={filtersOpen} title="Search & filter jobs" close={() => setFiltersOpen(false)}>
          <Button
            type="button"
            variant="secondary"
            loading={jobs.isFetching}
            disabled={jobs.isFetching}
            onClick={() => void jobs.refetch()}
          >
            Refresh results
          </Button>
          <ImportJobs />
          <form
            ref={form}
            className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm"
            onSubmit={(e) => {
              e.preventDefault();
              track('search');
              search();
              setFiltersOpen(false);
            }}
          >
            <QuickFilters initialIndia={boot.initialIndia} change={search} />
            <div className="grid items-end gap-3 md:grid-cols-[2fr_1fr_auto]">
              <label className="text-sm font-medium text-foreground">
                Search jobs
                <input
                  name="q"
                  maxLength={160}
                  defaultValue={boot.url.get('q') ?? ''}
                  className="field"
                  placeholder="Title, company, skill or keyword"
                />
              </label>
              <label className="text-sm font-medium text-foreground">
                Location
                <input
                  name="location"
                  maxLength={160}
                  defaultValue={boot.url.get('location') ?? ''}
                  className="field"
                  placeholder="Bengaluru, Remote, India…"
                />
              </label>
              <Button type="submit" loading={jobs.isFetching}>
                <Search size={16} />
                Search
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-4 border-t border-border pt-3">
              {(['remoteOnly', 'useMyPreferences'] as const).map((name) => (
                <label
                  key={name}
                  className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
                >
                  <input
                    className="accent-primary"
                    type="checkbox"
                    name={name}
                    value="true"
                    onChange={() => search('filter')}
                  />
                  {flags[name]}
                </label>
              ))}
            </div>
          </form>{' '}
          <div className="space-y-4 text-sm">
            {Object.entries(choices).map(([name, [label, values]]) => {
              const keyName = name as keyof typeof choices;
              return (
                <label key={name} className="block min-w-0 font-medium text-foreground">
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
            <label className="block min-w-0 font-medium text-foreground">
              Posted within
              <select
                className="field"
                value={extra.postedWithinDays}
                onChange={(e) => updateExtra({ postedWithinDays: e.target.value })}
              >
                {postedOptions.map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="space-y-2 border-t border-border pt-3">
              <legend className="font-medium text-foreground">Eligibility</legend>
              {eligibilityFlags.map(([tag, label]) => (
                <label key={tag} className="flex cursor-pointer items-center gap-2 text-foreground">
                  <input
                    className="accent-primary"
                    type="checkbox"
                    checked={extra.eligibility.includes(tag)}
                    onChange={(e) =>
                      updateExtra({
                        eligibility: e.target.checked
                          ? [...extra.eligibility, tag]
                          : extra.eligibility.filter((t) => t !== tag),
                      })
                    }
                  />
                  {label}
                </label>
              ))}
              <label className="block font-medium text-foreground">
                Graduation batch
                <select
                  className="field"
                  value={extra.eligibility.find((t) => t.startsWith('batch:'))?.slice(6) ?? ''}
                  onChange={(e) =>
                    updateExtra({
                      eligibility: [
                        ...extra.eligibility.filter((t) => !t.startsWith('batch:')),
                        ...(e.target.value ? ['batch:' + e.target.value] : []),
                      ],
                    })
                  }
                >
                  <option value="">Any batch</option>
                  {batchYears().map((year) => (
                    <option value={year} key={year}>
                      {year} batch
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            <IndiaFilterFields idPrefix="jobs" values={extra} onChange={updateExtra} />
            <div className="space-y-2 border-t border-border pt-3">
              {(['savedOnly', 'includeExpired', 'watchedOnly', 'includeRisky'] as const).map((name) => (
                <label
                  key={name}
                  className="flex cursor-pointer items-center gap-2 text-foreground"
                >
                  <input
                    className="accent-primary"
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
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  search();
                  setFiltersOpen(false);
                }}
              >
                Done
              </Button>
            </div>
          </div>
        </Sheet>

        {jobs.isLoading ? (
          <LoadingCards kind="jobs" label="Loading jobs…" />
        ) : (
          jobs.isFetching && <Loader label="Refreshing jobs…" />
        )}
        {jobs.isError && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            Could not load jobs. <Button onClick={() => void jobs.refetch()}>Retry</Button>
          </p>
        )}
        {save.error && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {save.error.message}
          </p>
        )}
        <UpgradeUnlockPrompt limitKey="saved_jobs" error={save.error} />

        {data && data.total === 0 && (
          <Section>
            <EmptyState
              className="py-8"
              icon={<BriefcaseBusiness size={34} className="text-primary" />}
              title={
                <h2 className="text-lg font-semibold text-foreground">
                  {emptySources ? 'No boards synced yet' : 'No jobs found'}
                </h2>
              }
              action={
                <Button variant="secondary" onClick={() => setSourcesTab(true)}>
                  Manage sources
                </Button>
              }
            >
              {emptySources
                ? 'Add and sync a public Greenhouse, Lever, Ashby, SmartRecruiters or Workable board, or a JSON feed.'
                : 'Try different filters, clear location restrictions, or check your source health.'}
            </EmptyState>
          </Section>
        )}

        <SavedSearches filters={filters} apply={applySaved} />

        {data && data.total > 0 && (
          <p className="text-sm font-medium text-muted-foreground">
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
                className="fd-surface fd-lift space-y-4 p-5"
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
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  <Button
                    size="sm"
                    variant="secondary"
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
                      className={job.isSaved ? 'fill-current text-primary' : ''}
                      size={15}
                    />
                    {job.isSaved ? 'Saved' : 'Save'}
                  </Button>
                  <JobFeedback jobId={job.id} company={job.companyName} feedback={job.feedback} />
                  <JobReport jobId={job.id} />
                  <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                    {!job.isExpired && (
                      <Button asChild variant="outline" size="sm">
                        <a href={'/resumes?job=' + job.id}>Tailor for this job</a>
                      </Button>
                    )}
                    {prepEnabled && !job.isExpired && (
                      <Button asChild variant="outline" size="sm">
                        <a href={'/interview/jobs/' + job.id}>Prepare for this job</a>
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
