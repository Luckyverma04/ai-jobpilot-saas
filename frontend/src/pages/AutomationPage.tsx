import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  QueueStatusSchema,
  QueueReceiptSchema,
  AutomationFeedSchema,
  SubmissionMode,
  AutomationState,
  type AutomationLogDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { display } from './SourcesPanel';
export function Timeline({ items }: { items: AutomationLogDto[] }) {
  return (
    <ol className="border-l pl-4 space-y-3 text-sm">
      {items.map((l) => (
        <li key={l.id}>
          <time className="block text-xs text-muted-foreground">
            {new Date(l.createdAt).toLocaleString()}
          </time>
          <span className={l.level === 'WARN' ? 'text-amber-800' : ''}>{l.message}</span>
        </li>
      ))}
    </ol>
  );
}
export function useActivity(page: number) {
  const user = useSession();
  return useQuery({
    queryKey: ['automation', user?.id, page],
    queryFn: async ({ signal }) =>
      AutomationFeedSchema.parse(
        await authorized('/automation/logs?page=' + page, 'GET', undefined, signal),
      ),
    refetchInterval: 15000,
  });
}
function QueuePanel({ active }: { active: boolean }) {
  const user = useSession();
  const client = useQueryClient();
  const key = ['automation', user?.id, 'queues'];
  const { data, isError, isLoading } = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      QueueStatusSchema.parse(
        await authorized('/automation/queue-status', 'GET', undefined, signal),
      ),
    retry: false,
    refetchInterval: 6000,
  });
  const push = useMutation({
    mutationFn: async (path: 'job-sync' | 'matching') =>
      QueueReceiptSchema.parse(await authorized('/automation/enqueue/' + path, 'POST', {})),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['automation', user?.id] });
    },
  });
  const connected = !isError && data?.redisConnected;
  const enabled = connected && data?.workersEnabled;
  const disabled = !enabled || !active || push.isPending;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Background queues</h2>
        <div className="flex flex-wrap gap-2">
          <Badge variant={connected ? 'success' : 'secondary'}>
            Redis · {isLoading ? 'Checking' : connected ? 'Connected' : 'Offline / Fallback'}
          </Badge>
          <Badge variant={enabled ? 'success' : 'outline'}>
            Workers · {enabled ? 'Connected' : 'Offline'}
          </Badge>
        </div>
      </div>
      {!isLoading && !enabled && (
        <p className="text-sm text-muted-foreground">
          Background runs are unavailable. Direct actions in Jobs, Matches and Applications still
          work with your current settings.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {data?.queues.map(({ name, counts: c }) => (
          <div className="rounded-lg bg-muted/50 p-3" key={name}>
            <strong className="text-sm">{display(name)}</strong>
            <p className="text-xs mt-2">
              {c.WAITING} queued · {c.ACTIVE} running · {c.DELAYED} delayed
            </p>
            <p className="text-xs mt-1">
              {c.COMPLETED} completed · {c.FAILED} failed · {c.PAUSED} manual
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={disabled || !user?.isAdmin}
          title="Only administrators can sync shared boards"
          onClick={() => push.mutate('job-sync')}
        >
          Queue Job Sync
        </Button>
        <Button variant="outline" disabled={disabled} onClick={() => push.mutate('matching')}>
          Queue Job Matching
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {active
          ? 'Sync checks all active sources. Matching checks recent jobs and may use AI credits.'
          : 'Set automation to Active to queue a run.'}
      </p>
      {push.error && <p role="alert">{push.error.message}</p>}
      {push.data && (
        <p role="status">
          {display(push.data.queue)} {push.data.deduplicated ? 'already queued' : 'accepted'}.
        </p>
      )}
      {data?.tasks.map((t) => (
        <div
          key={t.id}
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm"
        >
          <span>
            {display(t.taskType)} · {new Date(t.createdAt).toLocaleString()}
          </span>
          <Badge
            variant={
              t.status === 'FAILED'
                ? 'destructive'
                : t.status === 'COMPLETED'
                  ? 'success'
                  : 'secondary'
            }
          >
            {display(t.status)}
          </Badge>
          {t.errorMessage && <p className="w-full text-muted-foreground">{t.errorMessage}</p>}
        </div>
      ))}
    </section>
  );
}
export default function AutomationPage() {
  const [page, setPage] = useState(1);
  const { data, isError } = useActivity(page);
  const client = useQueryClient(),
    user = useSession();
  const action = useMutation({
    mutationFn: async (body: Record<string, string>) =>
      authorized('/job-preferences/automation-state', 'PATCH', body),
    onSuccess: async () => {
      await Promise.all(
        ['automation', 'job-preferences'].map((k) =>
          client.invalidateQueries({ queryKey: [k, user?.id] }),
        ),
      );
    },
  });
  return (
    <main className="space-y-6">
      <h1 className="text-3xl font-bold tracking-tight">Automation control center</h1>
      {isError && <p role="alert">Unable to load automation settings.</p>}
      {action.error && <p role="alert">{action.error.message}</p>}
      {data ? (
        <>
          <section className="grid gap-6 rounded-xl border bg-card p-5 shadow-sm md:grid-cols-2">
            <div className="space-y-4">
              <Badge variant={data.automationState === 'ACTIVE' ? 'success' : 'secondary'}>
                {data.automationState}
              </Badge>
              <div className="flex flex-wrap gap-2">
                {Object.values(AutomationState).map((s) => (
                  <Button
                    variant={s === data.automationState ? 'default' : 'outline'}
                    disabled={action.isPending || data.automationState === s}
                    key={s}
                    onClick={() => action.mutate({ automationState: s })}
                  >
                    {display(s)}
                  </Button>
                ))}
              </div>
              <label className="block text-sm">
                Submission mode
                <select
                  className="field"
                  value={data.submissionMode}
                  disabled={action.isPending}
                  onChange={(e) => action.mutate({ submissionMode: e.target.value })}
                >
                  {Object.values(SubmissionMode).map((m) => (
                    <option key={m} value={m}>
                      {display(m)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-sm text-muted-foreground">
                Browser runs start in Applications. Auto submit permits real submissions. Pause or
                stop blocks new runs and pending submit checks.
              </p>
            </div>
            <div className="space-y-3 rounded-lg bg-muted/50 p-5">
              <h2 className="font-medium">Daily browser submissions</h2>
              <p className="text-3xl font-bold">
                {data.dailyApplicationsUsed} / {data.maxApplicationsPerDay}
              </p>
              <progress
                className="w-full"
                aria-label="Daily quota"
                value={data.dailyApplicationsUsed}
                max={data.maxApplicationsPerDay || 1}
              />
              <p className="text-sm">
                Resets at midnight UTC.{' '}
                <a className="underline" href="/preferences">
                  Edit limit
                </a>
              </p>
            </div>
          </section>
          <QueuePanel active={data.automationState === 'ACTIVE'} />
          <h2 className="text-xl font-semibold">Recent runs</h2>
          {!data.total && (
            <div>
              <p>No runs yet.</p>
              <a className="text-primary underline" href="/applications">
                Review an application to get started
              </a>
            </div>
          )}
          {data.items.map((t) => (
            <section className="space-y-4 rounded-xl border bg-card p-5" key={t.id}>
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{display(t.taskType)}</strong>
                <Badge variant="outline">{display(t.status)}</Badge>
              </div>
              <Timeline items={t.logs} />
            </section>
          ))}
          {data.total > 15 && (
            <div className="flex gap-3">
              <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button disabled={page * 15 >= data.total} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      ) : (
        !isError && <p>Loading activity…</p>
      )}
    </main>
  );
}
