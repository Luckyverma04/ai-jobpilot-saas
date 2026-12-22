import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  DigestResultSchema,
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
import { SyncProgress, useSync, type SyncControl } from './sync';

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
const beforeScan =
  'Companies are found from your own Gmail after you connect it. None are assumed.';

function Overview({ data }: { data: IngestionOverviewDto }) {
  const { totals, settings } = data;
  const [status, tone] = gmailStatus[data.gmail.status];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Companies sending job alerts"
          value={totals.alertCompanies}
          icon={Building2}
        />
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
        <StatCard
          label="Duplicates prevented"
          value={totals.duplicatesPrevented}
          icon={RefreshCw}
        />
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

function GmailConnection({ data, sync }: { data: IngestionOverviewDto; sync: SyncControl }) {
  const client = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const { status: state } = data.gmail;
  const [status, tone] = gmailStatus[state];
  const connect = useMutation({
    mutationFn: async () => {
      const reply = await authorized('/admin/ingestion/gmail/start', 'POST', {});
      window.location.assign((reply as { url: string }).url);
    },
  });
  const disconnect = useMutation({
    mutationFn: () => authorized('/admin/ingestion/gmail/disconnect', 'POST', { deleteData }),
    onSuccess: async () => {
      setLeaving(false);
      setDeleteData(false);
      await client.invalidateQueries({ queryKey: ['ingestion'] });
    },
  });
  const error = connect.error ?? disconnect.error;
  const ready = data.databaseReady && data.encryptionReady && data.oauthReady;
  const missing = [
    !data.oauthReady && 'GMAIL_OAUTH_CLIENT_ID and GMAIL_OAUTH_CLIENT_SECRET',
    !data.encryptionReady && 'AI_CONFIG_ENCRYPTION_KEY',
  ].filter(Boolean);
  const hasData = data.sources.length > 0 || data.totals.jobs > 0;
  return (
    <Section
      title="Gmail connection"
      description="Read-only access through Google's own sign-in page. Your password is never requested."
      actions={<Badge variant={tone}>{status}</Badge>}
    >
      <div className="space-y-4 text-sm">
        {data.gmail.emailAddress && (
          <p className="break-words">
            <strong>{data.gmail.emailAddress}</strong>, connected {when(data.gmail.connectedAt)}
          </p>
        )}
        {state === 'NEEDS_RECONNECT' && (
          <p role="alert" className="text-amber-800 dark:text-amber-200">
            Google no longer accepts this connection. Reconnect to continue. Nothing found so far is
            lost.
          </p>
        )}
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>It cannot send, change or delete email.</li>
          <li>
            Google's read-only permission covers the whole mailbox, so strict filters decide which
            emails are opened.
          </li>
          <li>Access tokens are encrypted, and disconnecting deletes them.</li>
        </ul>
        {missing.length > 0 && (
          <p className="flex items-start gap-2 text-amber-800 dark:text-amber-200">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              Before connecting, set {missing.join(' and ')} on the server.
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant={state === 'CONNECTED' ? 'outline' : 'default'}
            disabled={!ready || sync.running}
            loading={connect.isPending}
            onClick={() => connect.mutate()}
          >
            <Mail size={16} />
            {state === 'NOT_CONNECTED' ? 'Connect Gmail' : 'Reconnect'}
          </Button>
          {state === 'CONNECTED' && <SyncButton sync={sync} label="Sync now" />}
          {(state !== 'NOT_CONNECTED' || hasData) && !leaving && (
            <Button
              variant="outline"
              disabled={!data.databaseReady}
              onClick={() => {
                // Without a connection, only the deletion is left to choose.
                setDeleteData(state === 'NOT_CONNECTED');
                setLeaving(true);
              }}
            >
              {state === 'NOT_CONNECTED' ? 'Delete Gmail data' : 'Disconnect'}
            </Button>
          )}
        </div>
        {leaving && (
          <div
            role="group"
            aria-label="Confirm"
            className="space-y-3 rounded-xl border border-border p-4"
          >
            <p>
              {state === 'NOT_CONNECTED'
                ? 'This deletes the companies, email references and jobs found in your Gmail.'
                : 'Synchronization stops and the stored access is deleted.'}{' '}
              Jobs you saved or applied to are always kept.
            </p>
            {state !== 'NOT_CONNECTED' && (
              <label className="flex w-fit cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={deleteData}
                  onChange={(event) => setDeleteData(event.target.checked)}
                />
                Also delete the companies and jobs found
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="destructive"
                loading={disconnect.isPending}
                onClick={() => {
                  sync.stop();
                  disconnect.mutate();
                }}
              >
                {state === 'NOT_CONNECTED' ? 'Delete data' : 'Disconnect Gmail'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setLeaving(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error.message}
          </p>
        )}
      </div>
    </Section>
  );
}

function SyncButton({
  sync,
  label,
  sourceId,
  name,
  disabled,
}: {
  sync: SyncControl;
  label: string;
  sourceId?: string;
  name?: string;
  disabled?: boolean;
}) {
  return (
    <Button
      size={sourceId ? 'sm' : 'default'}
      variant="outline"
      aria-label={name && 'Sync ' + name}
      disabled={disabled || !sync.ready || sync.running}
      title={sync.ready ? undefined : 'Connect Gmail first'}
      onClick={() => sync.start(sourceId ? { sourceId } : {})}
    >
      <RefreshCw size={14} aria-hidden="true" />
      {label}
    </Button>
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
function Companies({ data, sync }: { data: IngestionOverviewDto; sync: SyncControl }) {
  const update = useSourceUpdate();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const rows = data.sources.filter((source) =>
    (source.companyName + ' ' + source.senderEmail).toLowerCase().includes(term),
  );
  return (
    <Section
      title="Discovered companies"
      description="Every sender found in your Gmail that looks like recruitment."
      actions={<SyncButton sync={sync} label="Sync all enabled" />}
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
                          aria-label={
                            (source.enabled ? 'Disable ' : 'Enable ') + source.companyName
                          }
                          disabled={update.isPending}
                          onClick={() =>
                            update.mutate({
                              id: source.id,
                              enabled: !source.enabled,
                            })
                          }
                        >
                          {source.enabled ? 'Disable' : 'Enable'}
                        </Button>
                        <SyncButton
                          sync={sync}
                          label="Sync"
                          sourceId={source.id}
                          name={source.companyName}
                          disabled={!source.enabled}
                        />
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
      const params = new URLSearchParams({
        q: search.q,
        page: String(search.page),
      });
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
                      job.experience ?? 'Experience unknown',
                      job.externalJobId && 'ID ' + job.externalJobId,
                      job.deadline && 'Apply by ' + day(job.deadline),
                      'Emailed ' + day(job.foundAt),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {(job.matchScore === null
                    ? ([['Skills', job.skills]] as const)
                    : ([
                        ['Skills you have', job.matchedSkills],
                        ['Missing skills', job.missingSkills],
                      ] as const)
                  ).map(
                    ([label, skills]) =>
                      skills.length > 0 && (
                        <p key={label} className="text-xs text-muted-foreground">
                          {label}: {skills.slice(0, 8).join(', ')}
                        </p>
                      ),
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {job.closed && <Badge variant="secondary">Closed</Badge>}
                  {job.loginRequired && <Badge variant="warning">Login required</Badge>}
                  <Badge variant="outline">{job.confidence}% confidence</Badge>
                  <Badge variant={job.matchScore === null ? 'secondary' : 'info'}>
                    {job.matchScore === null
                      ? 'Not scored'
                      : Math.round(job.matchScore) + '% match'}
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

const digestText = {
  SENT: (jobs: number) => `Sent with ${jobs} ${jobs === 1 ? 'job' : 'jobs'}.`,
  NOTHING_NEW: () => 'Nothing new to send for your preferred roles.',
  FAILED: () => 'The email could not be sent. Check the mail settings on the server.',
  BUSY: () => 'A digest is already being sent.',
};
function DigestNow({ data }: { data: IngestionOverviewDto }) {
  const client = useQueryClient();
  const send = useMutation({
    mutationFn: async () =>
      DigestResultSchema.parse(await authorized('/admin/ingestion/digest', 'POST', {})),
    onSuccess: () => client.invalidateQueries({ queryKey: ['ingestion'] }),
  });
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <Button
        size="sm"
        variant="outline"
        disabled={!data.databaseReady || !data.totals.jobs}
        loading={send.isPending}
        onClick={() => send.mutate()}
      >
        <Mail size={14} aria-hidden="true" />
        Send digest now
      </Button>
      <span>Last digest: {when(data.lastDigestAt)}. Uses your saved settings.</span>
      {send.data && <span role="status">{digestText[send.data.status](send.data.jobs)}</span>}
      {send.isError && (
        <span role="alert" className="text-destructive">
          {send.error.message}
        </span>
      )}
    </div>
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
  const client = useQueryClient();
  const sync = useSync(data);
  const finish = useMutation({
    mutationFn: (body: { state: string; code: string }) =>
      authorized('/admin/ingestion/gmail/callback', 'POST', body),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['ingestion'] });
      sync.start({});
    },
  });
  const [denied, setDenied] = useState(false);
  const handled = useRef(false);
  const code = params.get('code');
  const state = params.get('state');
  const refused = params.has('error');
  useEffect(() => {
    if (handled.current || !((code && state) || refused)) return;
    handled.current = true;
    // The one-time code must not stay in the address bar or the browser history.
    setParams({ tab: 'gmail' }, { replace: true });
    if (code && state) finish.mutate({ code, state });
    else setDenied(true);
  }, [code, state, refused, setParams, finish]);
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
      {finish.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Finishing the Gmail connection…
        </p>
      )}
      {(finish.isError || denied) && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {finish.error?.message ?? 'Gmail was not connected, because access was not allowed.'}
        </p>
      )}
      <SyncProgress sync={sync} />
      <div role="tabpanel" id="ingestion-panel" aria-labelledby={'tab-' + tab}>
        {overview.isPending && <Loading label="Loading job ingestion" />}
        {overview.isError && !data && <Failed error={overview.error} retry={overview.refetch} />}
        {data && tab === 'overview' && <Overview data={data} />}
        {data && tab === 'gmail' && <GmailConnection data={data} sync={sync} />}
        {data && tab === 'companies' && <Companies data={data} sync={sync} />}
        {data && tab === 'subscriptions' && <Subscriptions data={data} />}
        {data && tab === 'jobs' && <Jobs data={data} />}
        {data && tab === 'schedule' && (
          <div className="space-y-3">
            <ScheduleForm data={data} />
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <CalendarClock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              {data.settings.syncPaused
                ? 'Automatic synchronization is paused.'
                : data.gmail.status === 'CONNECTED'
                  ? `Runs every ${days} at ${data.settings.syncTime} IST. It can start up to an hour later.`
                  : `Starts once Gmail is connected: every ${days} at ${data.settings.syncTime} IST.`}
            </p>
          </div>
        )}
        {data && tab === 'notifications' && (
          <div className="space-y-3">
            <DigestForm data={data} />
            <DigestNow data={data} />
          </div>
        )}
        {data && tab === 'activity' && <ActivityLog ready={data.databaseReady} />}
      </div>
    </div>
  );
}
