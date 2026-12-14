import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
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
                Runs start in Applications. Auto submit permits real submissions. Pause or stop
                blocks new runs and pending submit checks.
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
          <h2 className="text-xl font-semibold">Recent runs</h2>
          {!data.total && <p>No browser runs yet.</p>}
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
