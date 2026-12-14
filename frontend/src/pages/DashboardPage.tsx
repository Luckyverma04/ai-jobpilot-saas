import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, RefreshCw, CheckCircle2, Circle } from 'lucide-react';
import { DashboardAnalyticsSchema, type DashboardAnalyticsDto } from '@jobpilot/shared';
import { useSession, authorized } from '@/api/client';
import { useHealthQuery } from '@/hooks/useHealthQuery';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { display } from './SourcesPanel';

const series = [
  ['matchedCount', 'Matched', '#2563eb'],
  ['applicationsCreated', 'Created', '#0d9488'],
  ['applicationsSubmitted', 'Submitted', '#9333ea'],
] as const;
const stamp = (date: string) =>
  new Date(date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
function Trend({ days }: { days: DashboardAnalyticsDto['dailyActivity'] }) {
  const [index, pick] = useState(days.length - 1);
  const peak = Math.max(0, ...days.flatMap((d) => series.map(([key]) => d[key])));
  const point = days[index];
  if (!peak || !point)
    return (
      <p className="py-10 text-sm text-muted-foreground">
        No matches or applications in this period.
      </p>
    );
  const x = (i: number) => (100 * i) / (days.length - 1);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <strong>{stamp(point.date)} UTC</strong>
        {series.map(([k, label, color]) => (
          <span key={k}>
            <span style={{ background: color }} className="mr-1 inline-block size-2 rounded-full" />
            {label} <b>{point[k]}</b>
          </span>
        ))}
      </div>
      <div className="relative ml-7 h-44">
        {[0, 0.5, 1]
          .filter((n) => n !== 0.5 || peak % 2 === 0)
          .map((n) => (
            <div
              key={n}
              style={{ bottom: n * 100 + '%' }}
              className="absolute w-full border-t border-dashed"
            >
              <span className="absolute -left-8 -top-2 w-7 text-right text-xs text-muted-foreground">
                {peak * n}
              </span>
            </div>
          ))}
        <svg
          aria-label="Daily activity chart"
          role="img"
          className="absolute size-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {series.map(([key, , color]) => (
            <polyline
              key={key}
              vectorEffect="non-scaling-stroke"
              stroke={color}
              strokeWidth="2.5"
              fill="none"
              points={days.map((d, i) => x(i) + ',' + (100 - (100 * d[key]) / peak)).join(' ')}
            />
          ))}
        </svg>
        <div
          className="absolute h-full border-l border-slate-400"
          style={{ left: x(index) + '%' }}
        />
        {series.map(([k, , color]) => (
          <span
            key={k}
            className="absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border border-white"
            style={{
              left: x(index) + '%',
              bottom: (point[k] * 100) / peak + '%',
              background: color,
            }}
          />
        ))}
        <input
          type="range"
          aria-label="Inspect daily activity"
          aria-valuetext={point.date}
          min={0}
          max={days.length - 1}
          value={index}
          onChange={(e) => pick(+e.target.value)}
          onPointerMove={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            pick(
              Math.max(
                0,
                Math.min(
                  days.length - 1,
                  Math.round(((e.clientX - b.left) / b.width) * (days.length - 1)),
                ),
              ),
            );
          }}
          className="absolute inset-0 h-full w-full cursor-crosshair opacity-0 focus-visible:opacity-25"
        />
      </div>
      <div className="ml-7 flex justify-between text-xs text-muted-foreground">
        {[0, Math.floor(days.length / 2), days.length - 1].map((i) => (
          <span key={i}>{stamp(days[i]!.date)}</span>
        ))}
      </div>
    </div>
  );
}
function Panel({ title, to, children }: { title: string; to?: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-5 rounded-xl border bg-card p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold tracking-tight">{title}</h3>
        {to && (
          <Link
            className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            to={to}
          >
            View all <ArrowUpRight size={14} />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}
function Bars({ rows, total, color }: { rows: [string, number][]; total: number; color: string }) {
  return (
    <div className="space-y-3">
      {rows.map(([label, value]) => (
        <div key={label}>
          <div className="mb-1 flex items-start justify-between gap-3 text-sm">
            <span className="break-words">{label}</span>
            <b>{value}</b>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div
              className={'h-full rounded-full ' + color}
              style={{ width: (100 * value) / total + '%' }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
function Overview({ data }: { data: DashboardAnalyticsDto }) {
  const { kpis: k } = data;
  const cards = [
    ['Matched jobs', k.matchedJobsCount, '/matches'],
    ['Strong matches', k.strongMatchesCount, '/matches'],
    ['Submitted applications', k.submittedApplications, '/applications'],
    ['Needs manual action', k.needsManualActionCount, '/applications'],
    ['Interview rate', k.interviewRatePct + '%', '/applications'],
    ['Daily quota', k.dailyApplicationsUsed + ' / ' + k.maxApplicationsPerDay, '/automation'],
    ['AI credits remaining', k.aiCreditsRemaining, '/billing'],
    ['Automation', k.automationState, '/automation'],
  ] as const;
  const steps = [
    ['Upload a resume', data.hasResume, '/resumes'],
    ['Sync job sources', k.totalDiscoveredJobs > 0, '/jobs'],
    ['Run matching', k.matchedJobsCount > 0, '/matches'],
  ] as const;
  return (
    <>
      {steps.some(([, done]) => !done) && (
        <section className="rounded-xl border border-blue-200 bg-blue-50 p-5 text-blue-950">
          <h3 className="font-semibold">Set up your job search</h3>
          <div className="mt-3 flex flex-wrap gap-5 text-sm">
            {steps.map(([label, done, to]) => (
              <Link key={label} to={to} className="flex items-center gap-2 hover:underline">
                {done ? (
                  <CheckCircle2 size={16} aria-label="Completed" />
                ) : (
                  <Circle size={16} aria-label="Pending" />
                )}
                {label}
              </Link>
            ))}
          </div>
        </section>
      )}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {cards.map(([label, value, to]) => (
          <Link
            key={label}
            to={to}
            className="min-w-0 rounded-xl border bg-card p-4 shadow-sm hover:border-primary"
          >
            <p className="mb-2 text-sm text-muted-foreground">{label}</p>
            {label === 'Automation' ? (
              <Badge variant={value === 'ACTIVE' ? 'success' : 'secondary'}>{value}</Badge>
            ) : (
              <strong className="text-2xl tracking-tight tabular-nums">{value}</strong>
            )}
            {label === 'Automation' && <p className="mt-2 text-xs">{display(k.submissionMode)}</p>}
            {label === 'Daily quota' && (
              <progress
                aria-label="Applications used today"
                max={k.maxApplicationsPerDay || 1}
                value={k.dailyApplicationsUsed}
                className="mt-2 block h-1.5 w-full accent-blue-600"
              />
            )}
          </Link>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
        <Link to="/jobs">{k.totalDiscoveredJobs} active catalog jobs</Link>
        <Link to="/jobs">{k.savedJobsCount} saved</Link>
        <span>{k.averageMatchScore}% average match</span>
        <span>{k.totalApplications} applications</span>
        <span>{k.offerCount} offers</span>
      </div>
      <div className="grid gap-5 xl:grid-cols-[1.6fr_1fr]">
        <Panel title="Daily activity">
          <Trend key={data.dailyActivity.length} days={data.dailyActivity} />
        </Panel>
        <Panel title="Application pipeline" to="/applications">
          {k.totalApplications ? (
            <>
              <Bars
                color="bg-blue-600"
                rows={data.statusBreakdown
                  .filter((r) => r.count)
                  .map((r) => [display(r.status), r.count])}
                total={k.totalApplications}
              />
              <p className="text-xs text-muted-foreground">
                Current status per application. Interview rate counts active interviews among all
                submissions.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Prepare an application from a job to start tracking.
            </p>
          )}
        </Panel>
      </div>
      <div className="grid gap-5 xl:grid-cols-3">
        <Panel title="Top skill gaps" to="/matches">
          {data.topMissingSkills.length ? (
            <>
              <p className="text-xs text-muted-foreground">
                Number of matched jobs missing each skill
              </p>
              <Bars
                color="bg-teal-600"
                rows={data.topMissingSkills.map((s) => [s.skill, s.demandCount])}
                total={data.topMissingSkills[0]!.demandCount}
              />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No skill gaps recorded.</p>
          )}
        </Panel>
        <Panel title="Recent applications" to="/applications">
          {!data.recentApplications.length && (
            <p className="text-sm text-muted-foreground">No applications yet.</p>
          )}
          {data.recentApplications.map((a) => (
            <Link
              key={a.id}
              className="block space-y-1 border-t pt-3 text-sm hover:text-primary"
              to={'/applications?id=' + a.id}
            >
              <strong className="block break-words">{a.title}</strong>
              <p>
                {a.companyName} · {stamp(a.updatedAt)}
              </p>
              <Badge variant="outline">{display(a.status)}</Badge>
            </Link>
          ))}
        </Panel>
        <Panel title="Recent automation" to="/automation">
          {!data.recentAutomationEvents.length && (
            <p className="text-sm text-muted-foreground">
              No automation events yet.{' '}
              <a href="/applications" className="text-primary underline">
                Review drafts
              </a>
            </p>
          )}
          {data.recentAutomationEvents.map((e) => (
            <div key={e.id} className="border-l-2 border-blue-200 pl-3 text-sm">
              <p className="break-words">{e.message}</p>
              <time className="text-xs text-muted-foreground">
                {new Date(e.createdAt).toLocaleString()}
              </time>
            </div>
          ))}
        </Panel>
      </div>
    </>
  );
}
export function DashboardPage() {
  const user = useSession();
  const [range, setRange] = useState(30);
  const health = useHealthQuery();
  const query = useQuery({
    queryKey: ['dashboard', user?.id, range],
    enabled: !!user,
    refetchInterval: 30000,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) =>
      DashboardAnalyticsSchema.parse(
        await authorized('/analytics/dashboard?rangeDays=' + range, 'GET', undefined, signal),
      ),
  });
  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">AI JobPilot Dashboard</h2>
          <p className="text-sm text-muted-foreground">Account totals and daily activity in UTC</p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg border bg-card p-1"
          role="group"
          aria-label="Daily activity range"
        >
          {[7, 30, 90].map((n) => (
            <Button
              size="sm"
              key={n}
              aria-pressed={n === range}
              variant={range === n ? 'default' : 'ghost'}
              onClick={() => setRange(n)}
            >
              {n}d
            </Button>
          ))}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Refresh dashboard"
            disabled={query.isFetching}
            onClick={() => {
              void query.refetch();
              void health.refetch();
            }}
          >
            <RefreshCw size={16} className={query.isFetching ? 'animate-spin' : ''} />
          </Button>
        </div>
      </header>
      {query.isLoading && <p role="status">Loading dashboard…</p>}
      {query.isError && <p role="alert">Could not refresh analytics. Please retry.</p>}
      {query.data && <Overview data={query.data} />}
      {health.data && (
        <footer className="flex flex-wrap items-center gap-3 border-t pt-4 text-xs text-muted-foreground">
          <span>Express API Server</span>
          <Badge variant="outline">{health.data.status.toUpperCase()}</Badge>
          <span>Database</span>
          <Badge variant="outline">{health.data.checks.database.status.toUpperCase()}</Badge>
        </footer>
      )}
    </div>
  );
}
