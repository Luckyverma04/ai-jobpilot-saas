import { ErrorState } from '@/components/ui/States';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Cpu, Gauge, ShieldAlert } from 'lucide-react';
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
import { Field, PageHeader, Section, StatCard } from '@/components/ui/PagePrimitives';
import { display } from './SourcesPanel';

type ControlSegment = {
  id: AutomationState.STOPPED | AutomationState.PAUSED | SubmissionMode;
  label: string;
  code: string;
  description: string;
  warning?: boolean;
};

const CONTROL_SEGMENTS: ControlSegment[] = [
  {
    id: AutomationState.STOPPED,
    label: 'Stopped',
    code: 'STOPPED',
    description: 'Halts all automation runs and blocks queued submit checks.',
  },
  {
    id: AutomationState.PAUSED,
    label: 'Paused',
    code: 'PAUSED',
    description: 'Temporarily suspends browser runs while preserving drafts.',
  },
  {
    id: SubmissionMode.SEARCH_ONLY,
    label: 'Search only',
    code: 'SEARCH_ONLY',
    description: 'Discovers and scores matching roles without filling forms.',
  },
  {
    id: SubmissionMode.FILL_ONLY,
    label: 'Fill only',
    code: 'FILL_ONLY',
    description: 'Prepares tailored application forms without submitting.',
  },
  {
    id: SubmissionMode.REVIEW_BEFORE_SUBMIT,
    label: 'Review before submit',
    code: 'REVIEW_BEFORE_SUBMIT',
    description: 'Fills applications and waits for your explicit approval.',
  },
  {
    id: SubmissionMode.AUTO_SUBMIT,
    label: 'Auto submit',
    code: 'AUTO_SUBMIT',
    description: 'Permits unattended live submissions up to your daily limit.',
    warning: true,
  },
];

export function Timeline({ items }: { items: AutomationLogDto[] }) {
  return (
    <ol className="space-y-3 border-l border-border pl-4 text-sm">
      {items.map((l) => (
        <li key={l.id}>
          <time className="block text-xs text-muted-foreground">
            {new Date(l.createdAt).toLocaleString()}
          </time>
          <span
            className={
              l.level === 'WARN' ? 'text-amber-700 dark:text-amber-300' : 'text-foreground'
            }
          >
            {l.message}
          </span>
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
    <Section
      title="Redis & worker health"
      description="Live BullMQ connection state, background queue counts, and manual enqueue controls."
      actions={
        <div className="flex flex-wrap gap-2">
          <Badge variant={connected ? 'success' : 'secondary'}>
            Redis · {isLoading ? 'Checking' : connected ? 'Connected' : 'Offline / Fallback'}
          </Badge>
          <Badge variant={enabled ? 'success' : 'outline'}>
            Workers · {enabled ? 'Connected' : 'Offline'}
          </Badge>
        </div>
      }
    >
      {!isLoading && !enabled && (
        <div className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
          Background runs are unavailable. Direct actions in Jobs, Matches and Applications still
          work with your current settings.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data?.queues.map(({ name, counts: c }) => (
          <div
            className="rounded-xl border border-border bg-muted/40 p-4 transition-colors"
            key={name}
          >
            <div className="flex items-center justify-between gap-2">
              <strong className="text-sm font-semibold text-foreground">{display(name)}</strong>
              <Cpu className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {c.WAITING} queued · {c.ACTIVE} running · {c.DELAYED} delayed
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {c.COMPLETED} completed · {c.FAILED} failed · {c.PAUSED} manual
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={disabled || !user?.isAdmin}
          title="Only administrators can sync shared boards"
          onClick={() => push.mutate('job-sync')}
        >
          Queue Job Sync
        </Button>
        <Button variant="secondary" disabled={disabled} onClick={() => push.mutate('matching')}>
          Queue Job Matching
        </Button>
        <p className="text-sm text-muted-foreground">
          {active
            ? 'Sync checks all active sources. Matching checks recent jobs and may use AI credits.'
            : 'Set automation to Active to queue a run.'}
        </p>
      </div>

      {push.error && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {push.error.message}
        </p>
      )}
      {push.data && (
        <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
          {display(push.data.queue)} {push.data.deduplicated ? 'already queued' : 'accepted'}.
        </p>
      )}

      {Boolean(data?.tasks.length) && (
        <div className="divide-y divide-border rounded-xl border border-border bg-muted/20">
          {data?.tasks.map((t) => (
            <div
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
            >
              <span className="text-foreground">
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
              {t.errorMessage && (
                <p className="w-full text-xs text-muted-foreground">{t.errorMessage}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

export default function AutomationPage() {
  const [page, setPage] = useState(1);
  const { data, isError, isFetching, refetch } = useActivity(page);
  const client = useQueryClient();
  const user = useSession();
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

  const activeSegmentId =
    data?.automationState === AutomationState.ACTIVE ? data.submissionMode : data?.automationState;

  function requestMode(payload: Record<string, string>) {
    if (action.isPending || !data) return;
    if (
      (payload.submissionMode ?? data.submissionMode) === SubmissionMode.AUTO_SUBMIT &&
      payload.automationState !== AutomationState.STOPPED &&
      payload.automationState !== AutomationState.PAUSED &&
      !window.confirm('Allow automatic submission of live applications?')
    )
      return;
    action.mutate(payload);
  }
  const selectSegment = (seg: ControlSegment) => {
    if (action.isPending || seg.id === activeSegmentId) return;
    if (seg.id === AutomationState.STOPPED || seg.id === AutomationState.PAUSED) {
      if (data?.automationState !== seg.id) {
        requestMode({ automationState: seg.id });
      }
      return;
    }
    const payload: Record<string, string> = { submissionMode: seg.id };
    if (data?.automationState !== AutomationState.ACTIVE) {
      payload.automationState = AutomationState.ACTIVE;
    }
    requestMode(payload);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Automation"
        accent="control center"
        subtitle="Manage background queue health, submission guardrails, daily limits, and run history."
        icon={Bot}
        badge={
          data ? (
            <Badge variant={data.automationState === 'ACTIVE' ? 'success' : 'secondary'}>
              {data.automationState}
            </Badge>
          ) : undefined
        }
      />

      {isError && (
        <ErrorState
          title="Unable to load automation settings."
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {action.error && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {action.error.message}
        </p>
      )}

      {data ? (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Engine state"
              value={display(data.automationState)}
              hint="Global execution gate"
              icon={Bot}
            />
            <StatCard
              label="Submission mode"
              value={display(data.submissionMode)}
              hint="Active workflow profile"
              icon={ShieldAlert}
            />
            <StatCard
              label="Daily browser submissions"
              value={`${data.dailyApplicationsUsed} / ${data.maxApplicationsPerDay}`}
              hint="Resets at midnight UTC"
              icon={Gauge}
            >
              <div className="space-y-2 pt-1">
                <progress
                  className="h-2 w-full overflow-hidden rounded-full"
                  aria-label="Daily quota"
                  value={data.dailyApplicationsUsed}
                  max={data.maxApplicationsPerDay || 1}
                />
                <a className="text-xs font-medium text-primary underline" href="/preferences">
                  Edit limit
                </a>
              </div>
            </StatCard>
            <StatCard
              label="Recorded runs"
              value={data.total}
              hint="Logged worker & browser tasks"
              icon={Cpu}
            />
          </div>

          <Section
            title="Mode selector"
            description="Choose whether automation is stopped, paused, or running under a specific submission guardrail."
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant={
                    data.automationState === AutomationState.ACTIVE ? 'default' : 'secondary'
                  }
                  disabled={action.isPending || data.automationState === AutomationState.ACTIVE}
                  onClick={() => requestMode({ automationState: AutomationState.ACTIVE })}
                >
                  Active
                </Button>
                <div className="min-w-[190px]">
                  <Field label="Submission mode" htmlFor="automation-submission-mode">
                    <select
                      id="automation-submission-mode"
                      className="field"
                      value={data.submissionMode}
                      disabled={action.isPending}
                      onChange={(e) => requestMode({ submissionMode: e.target.value })}
                    >
                      {Object.values(SubmissionMode).map((m) => (
                        <option key={m} value={m}>
                          {display(m)}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
              </div>
            }
          >
            <div
              role="radiogroup"
              aria-label="Automation mode selector"
              onKeyDown={(e) => {
                const items = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]'),
                );
                if (
                  !['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(
                    e.key,
                  )
                )
                  return;
                e.preventDefault();
                const i = items.indexOf(e.target as HTMLButtonElement);
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? items.length - 1
                      : (i + (/Right|Down/.test(e.key) ? 1 : -1) + items.length) % items.length;
                items[next]?.focus();
              }}
              className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
            >
              {CONTROL_SEGMENTS.map((seg) => {
                const selected = activeSegmentId === seg.id;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    role="radio"
                    tabIndex={selected ? 0 : -1}
                    aria-checked={selected}
                    disabled={action.isPending}
                    onClick={() => selectSegment(seg)}
                    className={`flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left transition-all ${
                      seg.warning
                        ? selected
                          ? 'border-amber-500/70 bg-amber-500/15 text-foreground shadow-sm ring-2 ring-amber-500/30'
                          : 'border-amber-500/40 bg-amber-500/5 text-foreground hover:border-amber-500/60 hover:bg-amber-500/10'
                        : selected
                          ? 'border-primary/60 bg-primary/10 text-foreground shadow-sm ring-2 ring-primary/25'
                          : 'border-border bg-muted/35 text-foreground hover:border-primary/35 hover:bg-muted/60'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{seg.label}</span>
                      <Badge variant={seg.warning ? 'warning' : selected ? 'default' : 'outline'}>
                        {seg.warning ? 'Caution' : seg.code}
                      </Badge>
                    </div>
                    <span className="text-xs leading-relaxed text-muted-foreground">
                      {seg.description}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Use arrow keys to explore modes and Space to apply. Browser runs start in
              Applications. Auto submit permits live submissions; Pause or Stop blocks new runs and
              pending submit checks.
            </p>
          </Section>

          <QueuePanel active={data.automationState === 'ACTIVE'} />

          <Section
            title="Recent runs"
            description="Chronological log of automation tasks and queue executions."
            actions={
              data.total > 15 ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={page * 15 >= data.total}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </Button>
                </div>
              ) : undefined
            }
          >
            {!data.total ? (
              <div className="rounded-xl border border-dashed border-border bg-muted/30 p-6 text-sm text-muted-foreground">
                <p className="font-medium text-foreground">No runs yet.</p>
                <a className="mt-1 inline-block text-primary underline" href="/applications">
                  Review an application to get started
                </a>
              </div>
            ) : (
              <div className="space-y-4">
                {data.items.map((t) => (
                  <div
                    className="space-y-3 rounded-xl border border-border bg-muted/30 p-4"
                    key={t.id}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="text-sm font-semibold text-foreground">
                        {display(t.taskType)}
                      </strong>
                      <Badge variant="outline">{display(t.status)}</Badge>
                    </div>
                    <Timeline items={t.logs} />
                  </div>
                ))}
              </div>
            )}
          </Section>
        </>
      ) : (
        !isError && (
          <Section title="Loading automation settings">
            <p role="status" className="text-sm text-muted-foreground">
              Loading activity…
            </p>
          </Section>
        )
      )}
    </div>
  );
}
