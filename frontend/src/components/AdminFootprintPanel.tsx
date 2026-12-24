import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AdminFootprintReport, type AdminFootprintDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { LoadingCards } from '@/components/ui/Loader';
import { Activity, PieChart, RefreshCw, TrendingUp } from 'lucide-react';

const AdminGrowthFunnelCard = lazy(() => import('@/components/analytics/AdminGrowthFunnel'));

const SLICE_COLORS = ['#4f46e5', '#0d9488', '#7c3aed', '#0284c7', '#d97706', '#db2777', '#64748b'];

function compactBuckets(buckets: AdminFootprintDto['actions'], maxSlices = 6) {
  if (buckets.length <= maxSlices) return buckets;
  const head = buckets.slice(0, maxSlices);
  const tailCount = buckets.slice(maxSlices).reduce((sum, item) => sum + item.count, 0);
  return tailCount > 0 ? [...head, { label: 'Other', count: tailCount }] : head;
}

function DonutChart({
  title,
  buckets,
  total,
}: {
  title: string;
  buckets: AdminFootprintDto['actions'];
  total: number;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const slices = compactBuckets(buckets);
  const r = 40;
  const circumference = 2 * Math.PI * r;
  let offsetAccumulator = 0;

  return (
    <div className="space-y-4">
      <div className="grid items-center gap-5 sm:grid-cols-[170px_minmax(0,1fr)]">
        <div className="relative mx-auto flex h-40 w-40 items-center justify-center">
          <svg
            viewBox="0 0 110 110"
            role="img"
            aria-label={`${title} donut chart`}
            className="h-full w-full -rotate-90"
          >
            <circle cx="55" cy="55" r={r} fill="none" stroke="var(--border)" strokeWidth="16" />
            {total > 0 &&
              slices.map((slice, idx) => {
                const fraction = slice.count / total;
                const dashLength = fraction * circumference;
                const dashOffset = -offsetAccumulator;
                offsetAccumulator += dashLength;
                const highlighted = activeIndex === null || activeIndex === idx;
                return (
                  <circle
                    key={slice.label}
                    cx="55"
                    cy="55"
                    r={r}
                    fill="none"
                    stroke={SLICE_COLORS[idx % SLICE_COLORS.length]}
                    strokeWidth={activeIndex === idx ? 19 : 16}
                    strokeDasharray={`${dashLength} ${circumference}`}
                    strokeDashoffset={dashOffset}
                    opacity={highlighted ? 1 : 0.35}
                    className="transition-all duration-150"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseLeave={() => setActiveIndex(null)}
                  >
                    <title>
                      {slice.label}: {slice.count} ({Math.round(fraction * 100)}%)
                    </title>
                  </circle>
                );
              })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <strong className="text-xl font-bold tabular-nums text-foreground">
              {activeIndex !== null && slices[activeIndex] ? slices[activeIndex].count : total}
            </strong>
            <span className="max-w-[78px] truncate text-[11px] font-medium text-muted-foreground">
              {activeIndex !== null && slices[activeIndex] ? slices[activeIndex].label : 'events'}
            </span>
          </div>
        </div>

        <ul className="space-y-1.5 text-xs">
          {slices.map((slice, idx) => {
            const pct = total > 0 ? Math.round((slice.count / total) * 100) : 0;
            const color = SLICE_COLORS[idx % SLICE_COLORS.length];
            return (
              <li key={slice.label}>
                <button
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseLeave={() => setActiveIndex(null)}
                  onFocus={() => setActiveIndex(idx)}
                  onBlur={() => setActiveIndex(null)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-primary/10"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="inline-block size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="truncate font-medium text-foreground">{slice.label}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {slice.count} <span className="opacity-75">({pct}%)</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function FootprintTrendChart({ daily }: { daily: AdminFootprintDto['daily'] }) {
  const [selectedIdx, setSelectedIdx] = useState(Math.max(0, daily.length - 1));
  const safeIndex = Math.min(selectedIdx, Math.max(0, daily.length - 1));
  const point = daily[safeIndex];
  const peak = Math.max(1, ...daily.map((d) => d.events));

  if (!daily.length || daily.every((d) => d.events === 0)) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-muted/40 px-4 py-10 text-center text-sm text-muted-foreground">
        No daily events recorded in this filter window yet.
      </div>
    );
  }

  const xPos = (i: number) => (daily.length <= 1 ? 50 : (100 * i) / (daily.length - 1));
  const yEvents = (val: number) => 100 - (val / peak) * 92;
  const yUsers = (val: number) => 100 - (val / peak) * 92;
  const eventLinePoints = daily.map((d, i) => `${xPos(i)},${yEvents(d.events)}`).join(' ');
  const userLinePoints = daily.map((d, i) => `${xPos(i)},${yUsers(d.activeUsers)}`).join(' ');
  const areaPath = `M 0,100 L ${daily
    .map((d, i) => `${xPos(i)},${yEvents(d.events)}`)
    .join(' L ')} L 100,100 Z`;

  const formatDate = (isoDay: string) =>
    new Date(isoDay + 'T00:00:00Z').toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });

  return (
    <div className="space-y-3">
      {point && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/10 px-3 py-2 text-xs">
          <strong className="text-foreground">{formatDate(point.date)} UTC</strong>
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span className="inline-block size-2.5 rounded-full bg-primary" />
              Events <strong className="text-foreground">{point.events}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span className="inline-block size-2.5 rounded-full bg-teal-500" />
              Active users <strong className="text-foreground">{point.activeUsers}</strong>
            </span>
          </div>
        </div>
      )}

      <div className="relative ml-8 h-44">
        {[0, 0.5, 1].map((tick) => (
          <div
            key={tick}
            style={{ bottom: `${tick * 100}%` }}
            className="absolute w-full border-t border-dashed border-border"
          >
            <span className="absolute -left-9 -top-2 w-8 text-right text-[11px] tabular-nums text-muted-foreground">
              {Math.round(peak * tick)}
            </span>
          </div>
        ))}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="img"
          aria-label="Workspace footprint daily trend chart"
          className="absolute inset-0 size-full overflow-visible"
        >
          <defs>
            <linearGradient id="footprint-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4f46e5" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#4f46e5" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <path d={areaPath} fill="url(#footprint-area-grad)" />
          <polyline
            fill="none"
            stroke="#4f46e5"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            points={eventLinePoints}
          />
          <polyline
            fill="none"
            stroke="#0d9488"
            strokeWidth="2"
            strokeDasharray="4 3"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            points={userLinePoints}
          />
        </svg>
        {point && (
          <>
            <div
              className="pointer-events-none absolute h-full border-l border-primary/60"
              style={{ left: `${xPos(safeIndex)}%` }}
            />
            <span
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-card bg-primary shadow"
              style={{
                left: `${xPos(safeIndex)}%`,
                bottom: `${(point.events / peak) * 92}%`,
              }}
            />
          </>
        )}
        <input
          type="range"
          min={0}
          max={Math.max(0, daily.length - 1)}
          value={safeIndex}
          onChange={(e) => setSelectedIdx(Number(e.target.value))}
          aria-label="Inspect daily footprint metrics"
          aria-valuetext={point ? `${point.date}: ${point.events} events` : undefined}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </div>

      <div className="ml-8 flex justify-between text-[11px] text-muted-foreground">
        <span>{daily[0] ? formatDate(daily[0].date) : ''}</span>
        <span>{daily.length ? formatDate(daily[daily.length - 1]!.date) : ''}</span>
      </div>
    </div>
  );
}

export function AdminFootprintPanel({
  onOpenLogs,
  openPool,
}: {
  onOpenLogs: () => void;
  openPool?: () => void;
}) {
  const user = useSession();
  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [device, setDevice] = useState<'all' | 'desktop' | 'mobile'>('all');
  const [email, setEmail] = useState('');
  const [dimension, setDimension] = useState<'actions' | 'routes' | 'devices'>('actions');

  const query = useQuery({
    queryKey: ['admin', user?.id, 'footprint', days, device, email],
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({
        days: String(days),
        device,
        ...(email ? { email } : {}),
      });
      return AdminFootprintReport.parse(
        await authorized('/admin/footprint?' + qs.toString(), 'GET', undefined, signal),
      );
    },
    retry: false,
  });

  const d = query.data;
  const mobileCount = d?.devices.find((item) => item.label === 'mobile')?.count ?? 0;
  const mobileShare = d && d.totalEvents > 0 ? Math.round((mobileCount / d.totalEvents) * 100) : 0;
  const activeBuckets = d
    ? dimension === 'actions'
      ? d.actions
      : dimension === 'routes'
        ? d.routes
        : d.devices
    : [];

  return (
    <section aria-label="Workspace footprint analytics" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border bg-muted/50 p-0.5">
            {([7, 14, 30] as const).map((windowDays) => (
              <Button
                key={windowDays}
                type="button"
                size="sm"
                variant={days === windowDays ? 'default' : 'ghost'}
                aria-pressed={days === windowDays}
                onClick={() => setDays(windowDays)}
              >
                {windowDays}d
              </Button>
            ))}
          </div>

          <div className="flex rounded-lg border border-border bg-muted/50 p-0.5">
            {(
              [
                ['all', 'All devices'],
                ['desktop', 'Desktop'],
                ['mobile', 'Mobile'],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={device === key ? 'default' : 'ghost'}
                aria-pressed={device === key}
                onClick={() => setDevice(key)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>

        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setEmail(String(new FormData(e.currentTarget).get('footprintEmail') ?? '').trim());
          }}
        >
          <input
            name="footprintEmail"
            type="search"
            maxLength={254}
            aria-label="Filter footprint by user email"
            placeholder="Filter by user email"
            className="field mt-0 w-48 max-w-full"
          />
          <Button type="submit" size="sm" variant="outline" disabled={query.isFetching}>
            Apply
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw size={14} />
            Refresh
          </Button>
          {openPool && (
            <Button type="button" size="sm" onClick={openPool}>
              Manage Gemini keys
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={onOpenLogs}>
            <Activity size={14} />
            Raw logs
          </Button>
        </form>
      </div>

      {query.isLoading && <LoadingCards kind="stats" label="Loading workspace footprint…" />}

      {query.isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
        >
          <span>Could not load workspace footprint metrics.</span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
          </Button>
        </div>
      )}

      {d && !d.available && (
        <p className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground shadow-sm">
          Footprint analytics storage is waiting for database migration completion.
        </p>
      )}

      {d && d.available && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Tracked events ({d.days}d)</span>
              <strong className="mt-1 block text-2xl font-bold tabular-nums text-foreground">
                {d.totalEvents.toLocaleString()}
              </strong>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Active users</span>
              <strong className="mt-1 block text-2xl font-bold tabular-nums text-primary">
                {d.activeUsers.toLocaleString()}
              </strong>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Top route</span>
              <strong className="mt-1 block truncate text-lg font-bold text-foreground">
                {d.routes[0] ? d.routes[0].label : '—'}
              </strong>
              <span className="text-xs text-muted-foreground">
                {d.routes[0] ? `${d.routes[0].count} visits/events` : 'No route data'}
              </span>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Top action</span>
              <strong className="mt-1 block truncate text-lg font-bold text-foreground">
                {d.actions[0] ? d.actions[0].label : '—'}
              </strong>
              <span className="text-xs text-muted-foreground">
                {d.actions[0] ? `${d.actions[0].count} occurrences` : 'No action data'}
              </span>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Mobile footprint</span>
              <strong className="mt-1 block text-2xl font-bold tabular-nums text-teal-700 dark:text-teal-300">
                {mobileShare}%
              </strong>
              <span className="text-xs text-muted-foreground">{mobileCount} mobile events</span>
            </div>
          </div>

          {d.totalEvents === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">
              No workspace footprint events match these filters. Try widening the date window or
              clearing the email filter.
            </div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PieChart size={18} className="text-primary" />
                    <h2 className="text-base font-bold text-foreground">Footprint distribution</h2>
                  </div>
                  <div className="flex rounded-lg border border-border bg-muted/50 p-0.5">
                    {(
                      [
                        ['actions', 'Actions'],
                        ['routes', 'Routes'],
                        ['devices', 'Devices'],
                      ] as const
                    ).map(([dim, label]) => (
                      <Button
                        key={dim}
                        type="button"
                        size="sm"
                        variant={dimension === dim ? 'default' : 'ghost'}
                        aria-pressed={dimension === dim}
                        onClick={() => setDimension(dim)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
                <DonutChart
                  title={`Workspace ${dimension} distribution`}
                  buckets={activeBuckets}
                  total={d.totalEvents}
                />
              </section>

              <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <TrendingUp size={18} className="text-teal-600 dark:text-teal-400" />
                    <h2 className="text-base font-bold text-foreground">Daily footprint trend</h2>
                  </div>
                  <span className="text-xs text-muted-foreground">Slide or arrow across days</span>
                </div>
                <FootprintTrendChart daily={d.daily} />
              </section>
            </div>
          )}
        </>
      )}
      <Suspense fallback={null}>
        <AdminGrowthFunnelCard />
      </Suspense>
    </section>
  );
}
