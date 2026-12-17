import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UsageMeterSchema, type UsageMeterDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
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
    max !== null && used >= max
      ? 'bg-rose-500'
      : pct >= 80
        ? 'bg-amber-500'
        : 'bg-indigo-600';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-slate-700">{label}</span>
        <span className="tabular-nums text-slate-900">
          {remainingLabel ?? (max === null ? `${used} / Unlimited` : `${used} of ${max}`)}
        </span>
      </div>
      {max !== null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
          <div className={`h-full rounded-full transition-all ${barTone}`} style={{ width: `${pct}%` }} />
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
  const { data } = useUsageMeter();
  if (!user || !data) return null;

  const totalAllowance = data.monthlyAllowance + data.bonusRemaining;
  const resetText = new Date(data.dailyResetAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  if (compact) {
    return (
      <div className="mx-2 mb-2 space-y-2 rounded-xl border border-slate-200 bg-slate-50/90 p-3 text-xs">
        <div className="flex items-center justify-between gap-1">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
            <Coins size={13} className="text-indigo-600" />
            {data.planCode}
          </span>
          <Link to="/billing" className="font-semibold text-indigo-600 hover:underline">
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
        <p className="text-[11px] text-slate-500">
          Resets {resetText} ({data.resetTimezone})
        </p>
      </div>
    );
  }

  return (
    <section
      aria-label="Live plan usage meter"
      className="space-y-4 rounded-2xl border border-indigo-100 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <Gauge size={16} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Plan &amp; live usage meter</h3>
            <p className="text-xs text-muted-foreground">
              Daily counters reset at {new Date(data.dailyResetAt).toLocaleString()} ({data.resetTimezone})
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={data.planCode === 'FREE' ? 'secondary' : 'success'}>
            {data.planCode}
            {data.complimentary ? ' · Complimentary' : ''}
          </Badge>
          <Link
            to="/billing"
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Sparkles size={12} />
            {data.planCode === 'FREE' ? 'Upgrade plan' : 'Manage plan'}
          </Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border bg-slate-50/70 p-3">
          <MeterBar
            label="AI credits remaining"
            used={Math.max(0, totalAllowance - data.aiCreditsRemaining)}
            max={Math.max(totalAllowance, 1)}
            remainingLabel={`${data.aiCreditsRemaining} of ${data.monthlyAllowance}`}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            {data.monthlyUsed} used · {data.bonusRemaining} bonus
          </p>
        </div>
        <div className="rounded-xl border bg-slate-50/70 p-3">
          <MeterBar
            label="Daily searches"
            used={data.dailySearchesUsed}
            max={data.maxSearchesPerDay}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">Quick searches today</p>
        </div>
        <div className="rounded-xl border bg-slate-50/70 p-3">
          <MeterBar
            label="Match runs"
            used={data.dailyMatchRunsUsed}
            max={data.maxMatchRunsPerDay}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Up to {data.maxJobsPerMatchRun} jobs/run
          </p>
        </div>
        <div className="rounded-xl border bg-slate-50/70 p-3">
          <MeterBar label="Saved jobs" used={data.savedJobsUsed} max={data.maxSavedJobs} />
          <p className="mt-1 text-[11px] text-muted-foreground">Bookmarks in catalog</p>
        </div>
        <div className="rounded-xl border bg-slate-50/70 p-3">
          <MeterBar label="Resume storage" used={data.resumesUsed} max={data.maxResumes} />
          <p className="mt-1 text-[11px] text-muted-foreground">
            {data.scheduledMatching ? 'Scheduled matching ON' : 'Manual matching only'}
          </p>
        </div>
      </div>
    </section>
  );
}
