import { ToolDrawer } from '@/components/ToolDrawer';
import { Distribution } from '@/components/WorkspaceTools';
import { track } from '@/components/Workspace';
import { Loader } from '@/components/ui/Loader';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CheckCircle2,
  Clock,
  Database,
  Plus,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import {
  fixedFeeds,
  CreateJobSourceSchema,
  DiscoveryPlatform,
  JobSyncSummarySchema,
  type JobSourceDto,
  type JobSyncSummaryDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export const display = (value: string) =>
  value === 'ADZUNA_IN'
    ? 'Adzuna India'
    : value === 'CAREERJET_IN'
      ? 'Careerjet India'
      : value === 'JSEARCH'
        ? 'JSearch'
        : value === 'THE_MUSE'
          ? 'The Muse'
          : value === 'SMARTRECRUITERS'
            ? 'SmartRecruiters'
            : value[0] + value.slice(1).replace(/_/g, ' ').toLowerCase();

export function SourcesPanel({ sources }: { sources: JobSourceDto[] }) {
  const canManage = useSession()?.isAdmin === true;
  const client = useQueryClient();
  const [type, setType] = useState<DiscoveryPlatform>('GREENHOUSE');
  const [name, setName] = useState('');
  const [board, setBoard] = useState('');
  const [validation, setValidation] = useState('');
  const [results, setResults] = useState<JobSyncSummaryDto[]>([]);
  const fixed = fixedFeeds.includes(type);
  const feed = type === 'PUBLIC_FEED';

  const action = useMutation({
    mutationFn: async (fn: () => Promise<string>) => fn(),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['job-sources'] }),
        client.invalidateQueries({ queryKey: ['jobs'] }),
      ]);
    },
  });

  function sync(id?: string) {
    track('sync');
    setResults([]);
    action.mutate(async () => {
      const response = await authorized('/job-sources/' + (id ? id + '/sync' : 'sync-all'), 'POST');
      const rows = id
        ? [JobSyncSummarySchema.parse(response)]
        : JobSyncSummarySchema.array().parse(response);
      setResults(rows);
      return 'Sync finished';
    });
  }

  const [health, filterHealth] = useState('');
  const healthGroups = Array.from(new Set(sources.map((s) => s.healthStatus)));
  const visible = healthGroups.some((h) => h === health)
    ? sources.filter((s) => s.healthStatus === health)
    : sources;
  const healthyCount = sources.filter((s) => s.healthStatus === 'HEALTHY').length;
  const totalJobs = sources.reduce((sum, s) => sum + s.activeJobCount, 0);

  return (
    <div className="space-y-5">
      {canManage ? (
        <form
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = CreateJobSourceSchema.safeParse({
              name,
              type,
              ...(fixed ? {} : feed ? { baseUrl: board } : { boardIdentifier: board }),
            });
            if (!parsed.success) {
              setValidation(
                'Enter a name and ' +
                  (feed ? 'a public HTTPS feed URL.' : 'a board identifier without the URL.'),
              );
              return;
            }
            setValidation('');
            setResults([]);
            action.mutate(async () => {
              await authorized('/job-sources', 'POST', parsed.data);
              setName('');
              setBoard('');
              return 'Source added. Sync it to load jobs.';
            });
          }}
        >
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Database size={16} />
            </span>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Add a source</h2>
              <p className="text-sm text-muted-foreground">
                Sources and listings are shared. Use public boards only. Never paste private links
                or API keys.
              </p>
            </div>
          </div>
          <div className="mt-4 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1.5fr_auto]">
            <label className="text-sm font-medium text-slate-800">
              Platform
              <select
                className="field"
                value={type}
                onChange={(e) => {
                  setType(DiscoveryPlatform.parse(e.target.value));
                  setBoard('');
                  setValidation('');
                }}
              >
                {DiscoveryPlatform.options.map((v) => (
                  <option key={v} value={v}>
                    {v === 'PUBLIC_FEED' ? 'Public JSON feed' : display(v)}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm font-medium text-slate-800">
              {fixed || feed ? 'Feed name' : 'Company name'}
              <input
                className="field"
                maxLength={160}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {!fixed && (
              <label className="text-sm font-medium text-slate-800">
                {feed
                  ? 'Public JSON URL'
                  : type === 'GREENHOUSE'
                    ? 'Board token'
                    : type === 'LEVER'
                      ? 'Company slug'
                      : 'Board name'}
                <input
                  className="field"
                  required
                  value={board}
                  onChange={(e) => setBoard(e.target.value)}
                  placeholder={feed ? 'https://…' : 'Identifier only'}
                />
              </label>
            )}
            <Button disabled={action.isPending}>
              <Plus size={16} />
              Add source
            </Button>
          </div>
          {validation && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {validation}
            </p>
          )}
        </form>
      ) : (
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 px-4 py-3 text-sm text-indigo-950">
          Administrators manage shared boards. Use Quick Search or import a private job above.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-white px-5 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold text-slate-900">Source health · {sources.length}</h2>
          <Badge variant="success">
            <CheckCircle2 size={12} /> {healthyCount} healthy
          </Badge>
          <Badge variant="secondary">
            <Activity size={12} /> {totalJobs.toLocaleString()} active jobs
          </Badge>
        </div>
        {canManage && (
          <Button
            variant="outline"
            size="sm"
            className="border-indigo-200 text-indigo-700 hover:bg-indigo-50"
            disabled={action.isPending || !sources.some((s) => s.isActive)}
            onClick={() => sync()}
          >
            <RefreshCw size={15} className={action.isPending ? 'animate-spin' : ''} />
            Sync all active
          </Button>
        )}
      </div>

      {action.isPending && (
        <p
          role="status"
          className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-800"
        >
          <Loader label="Updating sources…" />
        </p>
      )}
      {action.error && (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {action.error.message}
        </p>
      )}
      {action.isSuccess && (
        <p
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900"
        >
          {action.data}
        </p>
      )}

      {results.length > 0 && (
        <div className="space-y-2">
          {results.map((r) => (
            <div
              className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 text-sm"
              key={r.sourceId}
            >
              <strong className="text-slate-900">
                {sources.find((s) => s.id === r.sourceId)?.name}
              </strong>
              <p className="mt-1 text-slate-700">
                {r.fetchedCount} fetched · {r.createdCount} created · {r.updatedCount} updated ·{' '}
                {r.deduplicatedCount} duplicates · {r.expiredCount} expired · {r.durationMs} ms
              </p>
              {r.errors.length > 0 && (
                <p role="alert" className="mt-1 text-rose-700">
                  {r.errors.join(' ')}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {!sources.length && (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-muted-foreground">
          Add your first board above to get started.
        </div>
      )}

      {sources.length > 0 && (
        <ToolDrawer
          title="Source health breakdown"
          label={
            <>
              Source health breakdown{' '}
              {health && healthGroups.some((h) => h === health) ? ' · ' + display(health) : ''}
            </>
          }
        >
          <Distribution
            label="Filter sources by health"
            rows={healthGroups.map((h) => [
              display(h),
              sources.filter((s) => s.healthStatus === h).length,
            ])}
            filter={(label) => filterHealth(healthGroups.find((h) => display(h) === label) ?? '')}
          />
        </ToolDrawer>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {visible.map((s) => {
          const healthVariant =
            s.healthStatus === 'HEALTHY'
              ? 'success'
              : s.healthStatus === 'FAILING'
                ? 'destructive'
                : s.healthStatus === 'DEGRADED'
                  ? 'warning'
                  : 'secondary';
          return (
            <article
              key={s.id}
              className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-indigo-200"
            >
              <div className="min-w-0 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <h3 className="break-words font-semibold text-slate-900">{s.name}</h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{display(s.type)}</Badge>
                      <Badge variant="info">{s.activeJobCount} active jobs</Badge>
                    </div>
                  </div>
                  <Badge variant={healthVariant}>{s.healthStatus}</Badge>
                </div>
                <p className="break-all text-xs text-muted-foreground">{s.baseUrl}</p>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Clock size={12} />
                  Last sync · {s.lastSyncedAt ? new Date(s.lastSyncedAt).toLocaleString() : 'Never'}
                  {s.lastSuccessAt ? ` (OK ${new Date(s.lastSuccessAt).toLocaleTimeString()})` : ''}
                </p>
                {(s.successfulSyncCount !== undefined || s.failedSyncCount !== undefined) && (
                  <p className="text-[11px] text-slate-600 tabular-nums">
                    Syncs: {s.successfulSyncCount ?? 0} ok / {s.failedSyncCount ?? 0} failed · Last
                    batch: {s.lastFetchedCount ?? 0} fetched, {s.lastInvalidCount ?? 0} invalid,{' '}
                    {s.lastDuplicateCount ?? 0} duplicates
                    {s.quotaUsedToday ? ` · Quota today: ${s.quotaUsedToday}` : ''}
                  </p>
                )}
                {s.missingCredentialState && (
                  <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                    {s.missingCredentialState}
                  </p>
                )}
                {s.lastError && (
                  <p className="flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span>{s.lastError}</span>
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="checkbox"
                      className="accent-indigo-600"
                      checked={s.isActive}
                      disabled={action.isPending}
                      onChange={() => {
                        setResults([]);
                        action.mutate(async () => {
                          await authorized('/job-sources/' + s.id, 'PATCH', {
                            isActive: !s.isActive,
                          });
                          return s.isActive ? 'Source paused' : 'Source enabled';
                        });
                      }}
                    />
                    {s.isActive ? 'Active' : 'Inactive'}
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                    disabled={!s.isActive || action.isPending}
                    onClick={() => sync(s.id)}
                  >
                    Sync now
                  </Button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
