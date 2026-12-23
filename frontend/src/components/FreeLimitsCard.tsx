import { useQuery } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import { FreeLimitsResponseSchema, type FreeLimitMeterDto } from '@jobpilot/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/Loader';
import { Gauge, RefreshCw } from 'lucide-react';

function badgeForStatus(status: FreeLimitMeterDto['status']) {
  switch (status) {
    case 'full':
      return { variant: 'destructive' as const, label: 'full', barClass: 'bg-destructive' };
    case 'warning':
      return { variant: 'warning' as const, label: 'warning', barClass: 'bg-amber-500' };
    case 'ok':
      return { variant: 'success' as const, label: 'ok', barClass: 'bg-emerald-500' };
    case 'disabled':
      return { variant: 'outline' as const, label: 'disabled', barClass: 'bg-muted-foreground/40' };
    case 'unknown':
    default:
      return { variant: 'outline' as const, label: 'not tracked yet', barClass: 'bg-muted-foreground/40' };
  }
}

function formatMeterText(meter: FreeLimitMeterDto): string {
  if (meter.status === 'disabled') return 'turned off in the AI control center';
  if (meter.status === 'unknown' || meter.used === null || meter.limit === null || meter.percent === null) {
    if (meter.used !== null && meter.limit === null) {
      return `${meter.used} ${meter.unit} used — limit not tracked yet`;
    }
    return 'not tracked yet';
  }
  return `${meter.used} / ${meter.limit} ${meter.unit} (${meter.percent}%)`;
}

function meterValueText(meter: FreeLimitMeterDto): string {
  if (meter.status === 'disabled') return 'turned off';
  if (meter.used === null || meter.limit === null || meter.percent === null) {
    return 'not tracked yet';
  }
  return `${meter.used} of ${meter.limit} ${meter.unit} (${meter.percent}%)`;
}

export function FreeLimitsCard() {
  const user = useSession();
  const query = useQuery({
    queryKey: ['admin-free-limits', user?.id],
    queryFn: async () => FreeLimitsResponseSchema.parse(await authorized('/admin/free-limits')),
  });

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-5 text-sm shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge size={17} className="text-primary" />
          <div>
            <h3 className="font-semibold text-foreground">Free limits</h3>
            <p className="text-xs text-muted-foreground">
              Alerts email admins at 80% (warning) and 100% (full) via hourly maintenance.
            </p>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw size={14} />
          Refresh limits
        </Button>
      </div>

      {query.isLoading && <Loader label="Loading free-tier usage limits…" />}

      {query.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          <span>Could not load free-limit meters right now.</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      )}

      {query.data && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {query.data.meters.map((meter) => {
            const ui = badgeForStatus(meter.status);
            const widthPct = meter.percent !== null ? Math.min(100, Math.max(0, meter.percent)) : 0;
            return (
              <div
                key={meter.key}
                className="space-y-2 rounded-lg border border-border/80 bg-background/40 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{meter.name}</span>
                  <Badge variant={ui.variant}>{ui.label}</Badge>
                </div>
                <p className="text-xs font-medium text-muted-foreground">
                  {formatMeterText(meter)}
                </p>
                <div
                  role="progressbar"
                  aria-label={meter.name}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={meter.percent ?? undefined}
                  aria-valuetext={meterValueText(meter)}
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className={`h-full transition-all duration-200 ${ui.barClass}`}
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
