import { useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Briefcase,
  Building2,
  CalendarClock,
  ExternalLink,
  Inbox,
  Lock,
  Mail,
  RefreshCw,
} from 'lucide-react';
import {
  ExtractedJobsPageSchema,
  IngestionActivitySchema,
  IngestionOverviewSchema,
  RecruitmentCategories,
  weekdayNames,
  type IngestionOverviewDto,
  type RecruitmentCategoryDto,
  type RecruitmentSourceDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageHeader, Section, StatCard } from '@/components/ui/PagePrimitives';
import { Skeleton } from '@/components/ui/skeleton';
import { DigestForm, ScheduleForm } from './SettingsForms';

const tabs = [
  ['overview', 'Overview'],
  ['gmail', 'Gmail Connection'],
  ['companies', 'Discovered Companies'],
  ['subscriptions', 'Recruitment Subscriptions'],
  ['jobs', 'Extracted Jobs'],
  ['schedule', 'Synchronization Schedule'],
  ['notifications', 'Weekly Notifications'],
  ['activity', 'Activity Logs'],
] as const;
type Tab = (typeof tabs)[number][0];

const categories: Record<RecruitmentCategoryDto, [label: string, description: string]> = {
  CONFIRMED_ALERTS: ['Confirmed job alerts', 'At least one email contained real job links.'],
  POSSIBLE: ['Possible', 'Looks like recruitment, but no job links were found. You decide.'],
  REGISTRATION: ['Registration only', 'Welcome and account emails.'],
  APPLICATION_UPDATES: ['Application updates', 'Confirmations, interviews and rejections.'],
};
const gmailStatus = {
  NOT_CONNECTED: ['Not connected', 'secondary'],
  CONNECTED: ['Connected', 'success'],
  NEEDS_RECONNECT: ['Reconnect needed', 'warning'],
} as const;

const inIndia = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options });
const dateTime = inIndia({ dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = inIndia({ dateStyle: 'medium' });
const when = (value: string | null, none = 'Never') =>
  value ? dateTime.format(new Date(value)) + ' IST' : none;
const day = (value: string | null) => (value ? dateOnly.format(new Date(value)) : 'Never');

function frequency(gap: number | null) {
  if (gap === null) return 'Not enough data';
  if (gap <= 1.5) return 'Daily';
  if (gap <= 5) return 'Several times a week';
  if (gap <= 10) return 'Weekly';
  if (gap <= 20) return 'Every two weeks';
  return 'Monthly or less';
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
      <Inbox className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <p className="font-semibold text-foreground">{title}</p>
      <p className="max-w-md text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
function Failed({ error, retry }: { error: Error; retry: () => unknown }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-sm">
      <span className="text-destructive">{error.message}</span>
      <Button size="sm" variant="outline" onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}
const Loading = ({ label }: { label: string }) => (
  <div role="status" aria-label={label} className="space-y-3">
    <Skeleton className="h-16" />
    <Skeleton className="h-16" />
    <Skeleton className="h-16" />
  </div>
);
const beforeScan = 'Companies are found from your own Gmail after you connect it. None are assumed.';

function Overview({ data }: { data: IngestionOverviewDto }) {
  const { totals, settings } = data;
  const [status, tone] = gmailStatus[data.gmail.status];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Companies sending job alerts" value={totals.alertCompanies} icon={Building2} />
        <StatCard
          label="Jobs extracted"
          value={totals.jobs}
          hint={totals.jobsThisWeek + ' in the last 7 days'}
          icon={Briefcase}
        />
        <StatCard
          label="Emails processed"
          value={totals.emailsProcessed}
          hint={totals.emailsFailed + ' failed'}
          icon={Mail}
        />
        <StatCard label="Duplicates prevented" value={totals.duplicatesPrevented} icon={RefreshCw} />
      </div>
      <Section title="Status">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ['Gmail', <Badge variant={tone}>{status}</Badge>],
              ['Last synchronization', when(data.lastSyncAt)],
              [
                'Next synchronization',
                settings.syncPaused ? 'Paused' : when(data.nextSyncAt, 'After Gmail is connected'),
              ],
              [
                'Next weekly digest',
                settings.digestEnabled
                  ? when(data.nextDigestAt, 'After Gmail is connected')
                  : 'Turned off',
              ],
            ] as [string, ReactNode][]
          ).map(([label, value]) => (
            <div key={label} className="space-y-1">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        Jobs found in your Gmail are private to your account. Emails are read with fixed rules, not
        AI, and their text is not stored.
      </p>
    </div>
  );
}

function GmailConnection({ data }: { data: IngestionOverviewDto }) {
  const [status, tone] = gmailStatus[data.gmail.status];
  return (
    <Section
      title="Gmail connection"
      description="Read-only access through Google's own sign-in page. Your password is never requested."
      actions={<Badge variant={tone}>{status}</Badge>}
    >
      <div className="space-y-4 text-sm">
        {data.gmail.emailAddress && (
          <p>
            <strong>{data.gmail.emailAddress}</strong>, connected {when(data.gmail.connectedAt)}
          </p>
        )}
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>It cannot send, change or delete email.</li>
          <li>Google's read-only permission covers the whole mailbox, so strict filters decide which emails are opened.</li>
          <li>Access tokens are encrypted, and disconnecting deletes them.</li>
        </ul>
        {!data.encryptionReady && (
          <p className="flex items-start gap-2 text-amber-800 dark:text-amber-200">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              Set <code>AI_CONFIG_ENCRYPTION_KEY</code> on the server before connecting, so tokens
              can be encrypted.
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled aria-describedby="connect-note">
            <Mail size={16} />
            Connect Gmail
          </Button>
          <span id="connect-note" className="text-muted-foreground">
            Available in the next phase, after the Google Cloud setup.
          </span>
        </div>
      </div>
    </Section>
  );
}

function useSourceUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: string; enabled?: boolean; category?: string }) =>
      authorized('/admin/ingestion/sources/' + id, 'PATCH', change),
    onSuccess: () => client.invalidateQueries({ queryKey: ['ingestion'] }),
  });
}

const headings = [
  'Company',
  'Alert emails',
  'Jobs',
  'Last alert',
  'Frequency',
  'Last sync',
  'Direct links',
  'Status',
  'Actions',
];
function Companies({ data }: { data: IngestionOverviewDto }) {
  const update = useSourceUpdate();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const rows = data.sources.filter((source) =>
    (source.companyName + ' ' + source.senderEmail).toLowerCase().includes(term),
  );
  const sync = (label: string, name?: string) => (
    <Button
      size="sm"
      variant="outline"
      disabled
      aria-label={name && 'Sync ' + name}
      title="Synchronization is added in a later phase"
    >
      <RefreshCw size={14} />
      {label}
    </Button>
  );
  return (
    <Section
      title="Discovered companies"
      description="Every sender found in your Gmail that looks like recruitment."
      actions={sync('Sync all enabled')}
    >
      {!data.sources.length ? (
        <Empty title="No companies discovered yet">{beforeScan}</Empty>
      ) : (
        <div className="space-y-3">
          <input
            className="field max-w-sm"
            type="search"
            aria-label="Search companies"
            placeholder="Search company or sender"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {update.isError && (
            <p role="alert" className="text-sm text-destructive">
              {update.error.message}
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[60rem] text-left text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  {headings.map((heading) => (
                    <th key={heading} scope="col" className="px-2 py-2 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((source) => (
                  <tr key={source.id} className="border-t border-border">
                    <td className="px-2 py-3 font-medium text-foreground">
                      {source.companyName}
                      <span className="block text-xs font-normal text-muted-foreground">
                        {source.senderEmail}
                      </span>
                    </td>
                    <td className="px-2 tabular-nums">{source.alertEmails}</td>
                    <td className="px-2 tabular-nums">{source.jobs}</td>
                    <td className="px-2">{day(source.lastEmailAt)}</td>
                    <td className="px-2">{frequency(source.averageGapDays)}</td>
                    <td className="px-2">{day(source.lastSyncedAt)}</td>
                    <td className="px-2">
                      {source.directLinks === null ? 'Unknown' : source.directLinks ? 'Yes' : 'No'}
                    </td>
                    <td className="px-2">
                      <Badge variant={source.enabled ? 'success' : 'secondary'}>
                        {source.enabled ? 'Enabled' : 'Disabled'}
                      </Badge>
                    </td>
                    <td className="px-2">
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={(source.enabled ? 'Disable ' : 'Enable ') + source.companyName}
                          disabled={update.isPending}
                          onClick={() => update.mutate({ id: source.id, enabled: !source.enabled })}
                        >
                          {source.enabled ? 'Disable' : 'Enable'}
                        </Button>
                        {sync('Sync', source.companyName)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!rows.length && (
            <p className="py-6 text-center text-sm text-muted-foreground">No matching companies.</p>
          )}
        </div>
      )}
    </Section>
  );
}

function Subscriptions({ data }: { data: IngestionOverviewDto }) {
  const update = useSourceUpdate();
  const row = (source: RecruitmentSourceDto) => (
    <li
      key={source.id}
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3 first:border-t-0"
    >
      <div className="min-w-0 grow basis-56">
        <p className="font-medium text-foreground">{source.companyName}</p>
        <p className="break-all text-xs text-muted-foreground">
          {source.senderEmail}
          {source.reviewed && ' · confirmed by you'}
        </p>
      </div>
      <select
        className="field w-full sm:w-56"
        aria-label={'Group for ' + source.companyName}
        value={source.category}
        disabled={update.isPending}
        onChange={(event) => update.mutate({ id: source.id, category: event.target.value })}
      >
        {RecruitmentCategories.map((category) => (
          <option key={category} value={category}>
            {categories[category][0]}
          </option>
        ))}
      </select>
    </li>
  );
  return (
    <div className="space-y-4">
      {update.isError && (
        <p role="alert" className="text-sm text-destructive">
          {update.error.message}
        </p>
      )}
      {RecruitmentCategories.map((category) => {
        const sources = data.sources.filter((source) => source.category === category);
        const [label, description] = categories[category];
        return (
          <Section key={category} title={`${label} (${sources.length})`} description={description}>
            {sources.length ? (
              <ul>{sources.map(row)}</ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {data.sources.length ? 'None in this group.' : 'Filled in by the first Gmail scan.'}
              </p>
            )}
          </Section>
        );
      })}
    </div>
  );
}

function Jobs({ data }: { data: IngestionOverviewDto }) {
  const user = useSession();
  const [search, setSearch] = useState({ q: '', sourceId: '', page: 1 });
  const jobs = useQuery({
    queryKey: ['ingestion', user?.id, 'jobs', search],
    enabled: data.databaseReady,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const params = new URLSearchParams({ q: search.q, page: String(search.page) });
      if (search.sourceId) params.set('sourceId', search.sourceId);
      return ExtractedJobsPageSchema.parse(await authorized('/admin/ingestion/jobs?' + params));
    },
  });
  const result = jobs.data;
  const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  return (
    <Section title="Extracted jobs" description="Found in your Gmail and visible only to you.">
      {!data.totals.jobs ? (
        <Empty title="No jobs extracted yet">
          Each job in an alert email becomes its own entry here, with its original application link.
        </Empty>
      ) : (
        <div className="space-y-3">
          <form
            className="flex flex-wrap gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              setSearch({
                q: String(form.get('q')).trim(),
                sourceId: String(form.get('sourceId')),
                page: 1,
              });
            }}
          >
            <input
              className="field min-w-0 grow basis-56"
              type="search"
              name="q"
              maxLength={120}
              aria-label="Search jobs"
              placeholder="Title, company or location"
            />
            <select className="field w-full sm:w-56" name="sourceId" aria-label="Filter by company">
              <option value="">All companies</option>
              {data.sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.companyName}
                </option>
              ))}
            </select>
            <Button className="mt-1.5" loading={jobs.isFetching}>
              Search
            </Button>
          </form>
          {jobs.isPending && <Loading label="Loading jobs" />}
          {jobs.isError && <Failed error={jobs.error} retry={jobs.refetch} />}
          {result && !result.items.length && (
            <p className="py-6 text-center text-sm text-muted-foreground">No matching jobs.</p>
          )}
          <ul>
            {result?.items.map((job) => (
              <li
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3 text-sm first:border-t-0"
              >
                <div className="min-w-0 grow basis-56 space-y-1">
                  <p className="font-medium text-foreground">{job.title}</p>
                  <p className="text-muted-foreground">
                    {[
                      job.companyName ?? 'Unknown company',
                      job.location ?? 'Location unknown',
                      job.externalJobId && 'ID ' + job.externalJobId,
                      'Found ' + day(job.foundAt),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {job.closed && <Badge variant="secondary">Closed</Badge>}
                  {job.loginRequired && <Badge variant="warning">Login required</Badge>}
                  <Badge variant="outline">{job.confidence}% confidence</Badge>
                  <Badge variant={job.matchScore === null ? 'secondary' : 'info'}>
                    {job.matchScore === null ? 'Not scored' : Math.round(job.matchScore) + '% match'}
                  </Badge>
                  {/^https?:\/\//i.test(job.applyUrl) && (
                    <Button asChild size="sm" variant="outline">
                      <a href={job.applyUrl} target="_blank" rel="noopener noreferrer">
                        Open job
                        <ExternalLink size={14} aria-hidden="true" />
                      </a>
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label="Job pages" className="flex items-center justify-between gap-3 text-sm">
              <Button
                size="sm"
                variant="outline"
                disabled={search.page <= 1 || jobs.isFetching}
                onClick={() => setSearch({ ...search, page: search.page - 1 })}
              >
                Previous
              </Button>
              Page {search.page} of {pages}
              <Button
                size="sm"
                variant="outline"
                disabled={search.page >= pages || jobs.isFetching}
                onClick={() => setSearch({ ...search, page: search.page + 1 })}
              >
                Next
              </Button>
            </nav>
          )}
        </div>
      )}
    </Section>
  );
}

const runTone = {
  RUNNING: 'info',
  SUCCEEDED: 'success',
  PARTIAL: 'warning',
  FAILED: 'destructive',
} as const;
function ActivityLog({ ready }: { ready: boolean }) {
  const user = useSession();
  const log = useQuery({
    queryKey: ['ingestion', user?.id, 'activity'],
    enabled: ready,
    queryFn: async () =>
      IngestionActivitySchema.parse(await authorized('/admin/ingestion/activity')).items,
  });
  return (
    <Section title="Activity logs" description="Your latest 50 synchronizations and changes.">
      {ready && log.isPending && <Loading label="Loading activity" />}
      {log.isError && <Failed error={log.error} retry={log.refetch} />}
      {(!ready || log.data?.length === 0) && (
        <Empty title="No activity yet">Synchronizations and settings changes appear here.</Empty>
      )}
      <ul>
        {log.data?.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border py-3 text-sm first:border-t-0"
          >
            <Badge variant={item.status ? runTone[item.status] : 'outline'}>
              {item.kind === 'SYNC' ? 'Sync ' + (item.status ?? '').toLowerCase() : 'Admin'}
            </Badge>
            <span className="min-w-0 grow basis-56 break-words">{item.summary}</span>
            <time dateTime={item.at} className="text-xs text-muted-foreground">
              {when(item.at)}
            </time>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export default function IngestionPage() {
  const user = useSession();
  const [params, setParams] = useSearchParams();
  const tab: Tab = tabs.find(([id]) => id === params.get('tab'))?.[0] ?? 'overview';
  const overview = useQuery({
    queryKey: ['ingestion', user?.id, 'overview'],
    queryFn: async () => IngestionOverviewSchema.parse(await authorized('/admin/ingestion')),
  });
  const data = overview.data;
  const days = data?.settings.syncDays.map((value) => weekdayNames[value - 1]).join(' and ');
  return (
    <div className="space-y-6">
      <PageHeader
        title="Job Scraping"
        accent="& Ingestion"
        subtitle="Find the companies already emailing you jobs, and collect their openings in one place."
        icon={Inbox}
        hideWorkflow
        actions={
          <Button asChild size="sm" variant="secondary">
            <Link to="/admin">Back to admin</Link>
          </Button>
        }
      />
      <div role="tablist" aria-label="Ingestion sections" className="flex flex-wrap gap-2">
        {tabs.map(([id, label]) => (
          <Button
            key={id}
            role="tab"
            id={'tab-' + id}
            aria-selected={tab === id}
            aria-controls="ingestion-panel"
            size="sm"
            variant={tab === id ? 'default' : 'secondary'}
            onClick={() => setParams(id === 'overview' ? {} : { tab: id }, { replace: true })}
          >
            {label}
          </Button>
        ))}
      </div>
      {data && !data.databaseReady && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/15 p-4 text-sm text-amber-800 dark:text-amber-200"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          The database update for this page has not been applied yet. Settings cannot be saved until
          it is.
        </p>
      )}
      <div role="tabpanel" id="ingestion-panel" aria-labelledby={'tab-' + tab}>
        {overview.isPending && <Loading label="Loading job ingestion" />}
        {overview.isError && !data && <Failed error={overview.error} retry={overview.refetch} />}
        {data && tab === 'overview' && <Overview data={data} />}
        {data && tab === 'gmail' && <GmailConnection data={data} />}
        {data && tab === 'companies' && <Companies data={data} />}
        {data && tab === 'subscriptions' && <Subscriptions data={data} />}
        {data && tab === 'jobs' && <Jobs data={data} />}
        {data && tab === 'schedule' && (
          <div className="space-y-3">
            <ScheduleForm data={data} />
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <CalendarClock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              Saved plan: {days} at {data.settings.syncTime} IST. Nothing runs automatically yet;
              that starts in a later phase, once Gmail is connected.
            </p>
          </div>
        )}
        {data && tab === 'notifications' && (
          <div className="space-y-3">
            <DigestForm data={data} />
            <p className="text-sm text-muted-foreground">
              No digest is sent yet. Sending starts in a later phase.
            </p>
          </div>
        )}
        {data && tab === 'activity' && <ActivityLog ready={data.databaseReady} />}
      </div>
    </div>
  );
}
