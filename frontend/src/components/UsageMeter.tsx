import { Quotas } from './WorkspaceTools';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UsageMeterSchema, type UsageMeterDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Coins, Gauge, Sparkles } from 'lucide-react';

function MeterBar({
  label,
  used,
  max,
  remainingLabel,
}: {
  label: string;
  used: number;
  max: number | null;
  remainingLabel?: string;
}) {
  const pct = max === null || max <= 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
  const barTone =
    max !== null && used >= max ? 'bg-destructive' : pct >= 80 ? 'bg-amber-500' : 'bg-primary';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs font-medium tabular-nums">
        <span className="font-medium text-muted-foreground">{label}</span>
        <span className="tabular-nums font-medium text-foreground">
          {remainingLabel ?? (max === null ? `${used} / Unlimited` : `${used} of ${max}`)}
        </span>
      </div>
      {max !== null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full transition-all ${barTone}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function useUsageMeter() {
  const user = useSession();
  return useQuery<UsageMeterDto>({
    queryKey: ['usage-meter', user?.id],
    enabled: Boolean(user?.id),
    staleTime: 15_000,
    queryFn: async ({ signal }) =>
      UsageMeterSchema.parse(await authorized('/billing/usage-meter', 'GET', undefined, signal)),
  });
}

export function UsageMeter({ compact = false }: { compact?: boolean }) {
  const user = useSession();
  const { data, isError, isFetching, refetch } = useUsageMeter();
  if (!user) return null;
  if (!data)
    return compact ? null : isError ? (
      <p role="alert" className="text-sm text-destructive">
        Usage unavailable.{' '}
        <button className="underline" disabled={isFetching} onClick={() => void refetch()}>
          Retry
        </button>
      </p>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Loading usage…
      </p>
    );

  const totalAllowance = data.monthlyAllowance + data.bonusRemaining;
  const resetText = new Date(data.dailyResetAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  if (compact) {
    return (
      <div className="space-y-2 rounded-xl border border-border bg-muted/50 p-3 text-xs">
        <div className="flex items-center justify-between gap-1">
          <span className="inline-flex items-center gap-1 font-semibold text-foreground">
            <Coins size={13} className="text-primary" />
            {data.planCode}
          </span>
          <Link to="/billing" className="font-semibold text-primary hover:underline">
            {data.planCode === 'FREE' ? 'Upgrade' : 'Usage'}
          </Link>
        </div>
        <MeterBar
          label="AI credits"
          used={Math.max(0, totalAllowance - data.aiCreditsRemaining)}
          max={Math.max(totalAllowance, 1)}
          remainingLabel={`${data.aiCreditsRemaining} of ${data.monthlyAllowance} left`}
        />
        <MeterBar
          label="Quick searches"
          used={data.dailySearchesUsed}
          max={data.maxSearchesPerDay}
        />
        <MeterBar label="Match runs" used={data.dailyMatchRunsUsed} max={data.maxMatchRunsPerDay} />
        {data.trialCredits && data.trialCredits.remaining > 0 && (
          <p className="rounded-lg bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary">
            {data.trialCredits.remaining} trial credits · expires in {data.trialCredits.daysLeft}{' '}
            {data.trialCredits.daysLeft === 1 ? 'day' : 'days'}
          </p>
        )}
        <p className="text-[11px] text-muted-foreground">
          Resets {resetText} ({data.resetTimezone})
        </p>
      </div>
    );
  }

  return (
    <section
      aria-label="Live plan usage meter"
      className="space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-primary/10 text-primary">
            <Gauge size={16} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-foreground">Plan &amp; live usage meter</h3>
            <p className="text-xs text-muted-foreground">
              Daily counters reset at {new Date(data.dailyResetAt).toLocaleString()} (
              {data.resetTimezone})
            </p>
            {data.trialCredits && data.trialCredits.remaining > 0 && (
              <p className="mt-1 inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                {data.trialCredits.remaining} trial credits · expires in {data.trialCredits.daysLeft}{' '}
                {data.trialCredits.daysLeft === 1 ? 'day' : 'days'}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={data.planCode === 'FREE' ? 'secondary' : 'success'}>
            {data.planCode}
            {data.complimentary ? ' · Complimentary' : ''}
          </Badge>
          <Button asChild size="sm">
            <Link to="/billing">
              <Sparkles size={12} />
              {data.planCode === 'FREE' ? 'Upgrade plan' : 'Manage plan'}
            </Link>
          </Button>
        </div>
      </div>

      <Quotas
        rows={[
          [
            'AI credits remaining',
            Math.max(0, totalAllowance - data.aiCreditsRemaining),
            totalAllowance,
            data.monthlyUsed + ' used · ' + data.bonusRemaining + ' bonus',
            data.aiCreditsRemaining + ' of ' + totalAllowance,
          ],
          ['Quick searches', data.dailySearchesUsed, data.maxSearchesPerDay, 'Today'],
          [
            'Match runs',
            data.dailyMatchRunsUsed,
            data.maxMatchRunsPerDay,
            'Up to ' + data.maxJobsPerMatchRun + ' jobs/run',
          ],
          ['Saved jobs', data.savedJobsUsed, data.maxSavedJobs],
          [
            'Resume storage',
            data.resumesUsed,
            data.maxResumes,
            data.scheduledMatching ? 'Scheduled matching on' : 'Manual matching only',
          ],
        ]}
      />
    </section>
  );
}
