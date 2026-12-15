import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw } from 'lucide-react';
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
  return (
    <div className="space-y-5">
      {canManage ? (
        <form
          className="rounded-xl border bg-white p-5 shadow-sm"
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
          <h2 className="text-lg font-semibold">Add a source</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Sources and listings are shared. Use public boards only. Never paste private links or
            API keys.
          </p>
          <div className="mt-4 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1.5fr_auto]">
            <label className="text-sm font-medium">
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
            <label className="text-sm font-medium">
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
              <label className="text-sm font-medium">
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
            <p role="alert" className="mt-3 text-sm text-red-700">
              {validation}
            </p>
          )}
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          Administrators manage shared boards. Use Quick Search or import a private job above.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Source health · {sources.length}</h2>
        {canManage && (
          <Button
            variant="outline"
            size="sm"
            disabled={action.isPending || !sources.some((s) => s.isActive)}
            onClick={() => sync()}
          >
            <RefreshCw size={15} />
            Sync all active
          </Button>
        )}
      </div>
      {action.isPending && <p role="status">Updating sources…</p>}
      {action.error && (
        <p role="alert" className="text-sm text-red-700">
          {action.error.message}
        </p>
      )}
      {action.isSuccess && (
        <p role="status" className="text-sm font-medium">
          {action.data}
        </p>
      )}
      {results.map((r) => (
        <div className="rounded-lg border bg-slate-50 p-4 text-sm" key={r.sourceId}>
          <strong>{sources.find((s) => s.id === r.sourceId)?.name}</strong>
          <p>
            {r.fetchedCount} fetched · {r.createdCount} created · {r.updatedCount} updated ·{' '}
            {r.deduplicatedCount} duplicates · {r.expiredCount} expired · {r.durationMs} ms
          </p>
          {r.errors.length > 0 && (
            <p role="alert" className="text-red-700">
              {r.errors.join(' ')}
            </p>
          )}
        </div>
      ))}
      {!sources.length && (
        <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
          Add your first board above to get started.
        </p>
      )}
      {sources.map((s) => (
        <article
          key={s.id}
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-white p-5 shadow-sm"
        >
          <div className="min-w-0 flex-1 basis-64 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="break-all font-semibold">{s.name}</h3>
              <Badge
                variant={
                  s.healthStatus === 'HEALTHY'
                    ? 'success'
                    : s.healthStatus === 'FAILING'
                      ? 'destructive'
                      : s.healthStatus === 'DEGRADED'
                        ? 'warning'
                        : 'secondary'
                }
              >
                {s.healthStatus}
              </Badge>
            </div>
            <p className="text-sm">
              {display(s.type)} · {s.activeJobCount} active jobs
            </p>
            <p className="break-all text-xs text-muted-foreground">{s.baseUrl}</p>
            <p className="text-xs text-muted-foreground">
              Last sync · {s.lastSyncedAt ? new Date(s.lastSyncedAt).toLocaleString() : 'Never'}
            </p>
            {s.lastError && <p className="text-sm text-red-700">{s.lastError}</p>}
          </div>
          {canManage && (
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-blue-600"
                  checked={s.isActive}
                  disabled={action.isPending}
                  onChange={() => {
                    setResults([]);
                    action.mutate(async () => {
                      await authorized('/job-sources/' + s.id, 'PATCH', { isActive: !s.isActive });
                      return s.isActive ? 'Source paused' : 'Source enabled';
                    });
                  }}
                />
                {s.isActive ? 'Active' : 'Inactive'}
              </label>
              <Button
                size="sm"
                disabled={!s.isActive || action.isPending}
                onClick={() => sync(s.id)}
              >
                Sync now
              </Button>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
