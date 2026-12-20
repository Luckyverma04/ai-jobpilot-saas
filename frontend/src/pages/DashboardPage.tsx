import { ToolDrawer } from '@/components/ToolDrawer';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Distribution } from '@/components/WorkspaceTools';
import { downloadRows, Sheet, useExport } from '@/components/ResultTools';
import { Flight } from '@/components/Flight';
import InterviewProgress from './InterviewProgress';
import { LoadingCards } from '@/components/ui/Loader';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  RefreshCw,
  CheckCircle2,
  Circle,
  Download,
  SlidersHorizontal,
  Sparkles,
  Target,
  Send,
  AlertCircle,
  TrendingUp,
  Gauge,
  Coins,
  Bot,
} from 'lucide-react';
import { DashboardAnalyticsSchema, type DashboardAnalyticsDto } from '@jobpilot/shared';
import { useSession, authorized } from '@/api/client';
import { useHealthQuery } from '@/hooks/useHealthQuery';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { UsageMeter, useUsageMeter } from '@/components/UsageMeter';
import { display } from './SourcesPanel';

const series = [
  ['matchedCount', 'Matched', '#4f46e5'],
  ['applicationsCreated', 'Created', '#0d9488'],
  ['applicationsSubmitted', 'Submitted', '#9333ea'],
] as const;

const stamp = (date: string) =>
  new Date(date).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

function Trend({ days }: { days: DashboardAnalyticsDto['dailyActivity'] }) {
  const [index, pick] = useState(days.length - 1);
  const peak = Math.max(0, ...days.flatMap((d) => series.map(([key]) => d[key])));
  const point = days[index];
  if (!peak || !point)
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-10 text-center text-sm text-muted-foreground">
        No matches or applications in this period yet. Sync jobs and run matching to populate daily
        trends.
      </div>
    );
  const x = (i: number) => (100 * i) / (days.length - 1);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs">
        <strong className="text-slate-900">{stamp(point.date)} UTC</strong>
        {series.map(([k, label, color]) => (
          <span key={k} className="inline-flex items-center gap-1.5 text-slate-700">
            <span style={{ background: color }} className="inline-block size-2.5 rounded-full" />
            {label} <b className="text-slate-900">{point[k]}</b>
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
              className="absolute w-full border-t border-dashed border-slate-200"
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
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              points={days.map((d, i) => x(i) + ',' + (100 - (100 * d[key]) / peak)).join(' ')}
            />
          ))}
        </svg>
        <div
          className="absolute h-full border-l border-indigo-300"
          style={{ left: x(index) + '%' }}
        />
        {series.map(([k, , color]) => (
          <span
            key={k}
            className="absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-white shadow-sm"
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

function Panel({
  title,
  accent = 'bg-indigo-500',
  to,
  children,
}: {
  title: string;
  accent?: string;
  to?: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-4 rounded-2xl border border-slate-200/90 bg-card p-5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className={`h-2.5 w-2.5 rounded-full ${accent}`} />
          <h3 className="font-semibold tracking-tight text-slate-900">{title}</h3>
        </div>
        {to && (
          <Link
            className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-indigo-600 transition hover:bg-indigo-50"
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
          <div className="mb-1.5 flex items-start justify-between gap-3 text-sm">
            <span className="break-words font-medium text-slate-700">{label}</span>
            <b className="tabular-nums text-slate-900">{value}</b>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div
              className={'h-full rounded-full transition-all ' + color}
              style={{
                width: Math.min(100, (100 * value) / (total || 1)) + '%',
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function Overview({ data }: { data: DashboardAnalyticsDto }) {
  const [panel, setPanel] = useState<'Usage' | 'Study progress' | 'Performance' | null>(null);
  const { data: features } = useInterviewFeatures();
  const [insights, showInsights] = useState(false);
  const { kpis: k } = data;
  const cards = [
    {
      label: 'Matched jobs',
      value: k.matchedJobsCount,
      to: '/matches',
      icon: Target,
      tone: 'border-t-indigo-500 hover:border-indigo-300',
      iconTone: 'bg-indigo-50 text-indigo-600',
    },
    {
      label: 'Strong matches',
      value: k.strongMatchesCount,
      to: '/matches',
      icon: Sparkles,
      tone: 'border-t-emerald-500 hover:border-emerald-300',
      iconTone: 'bg-emerald-50 text-emerald-600',
    },
    {
      label: 'Submitted applications',
      value: k.submittedApplications,
      to: '/applications',
      icon: Send,
      tone: 'border-t-violet-500 hover:border-violet-300',
      iconTone: 'bg-violet-50 text-violet-600',
    },
    {
      label: 'Needs manual action',
      value: k.needsManualActionCount,
      to: '/applications',
      icon: AlertCircle,
      tone: 'border-t-amber-500 hover:border-amber-300',
      iconTone: 'bg-amber-50 text-amber-700',
    },
    {
      label: 'Interview rate',
      value: k.interviewRatePct + '%',
      to: '/applications',
      icon: TrendingUp,
      tone: 'border-t-sky-500 hover:border-sky-300',
      iconTone: 'bg-sky-50 text-sky-600',
    },
    {
      label: 'Daily quota',
      value: k.dailyApplicationsUsed + ' / ' + k.maxApplicationsPerDay,
      to: '/automation',
      icon: Gauge,
      tone: 'border-t-teal-500 hover:border-teal-300',
      iconTone: 'bg-teal-50 text-teal-600',
    },
    {
      label: 'AI credits remaining',
      value: k.aiCreditsRemaining,
      to: '/billing',
      icon: Coins,
      tone: 'border-t-fuchsia-500 hover:border-fuchsia-300',
      iconTone: 'bg-fuchsia-50 text-fuchsia-600',
    },
    {
      label: 'Automation',
      value: k.automationState,
      to: '/automation',
      icon: Bot,
      tone: 'border-t-slate-400 hover:border-slate-300',
      iconTone: 'bg-slate-100 text-slate-700',
    },
  ] as const;

  const steps = [
    ['Upload a resume', data.hasResume, '/resumes'],
    ['Sync job sources', k.totalDiscoveredJobs > 0, '/jobs'],
    ['Run matching', k.matchedJobsCount > 0, '/matches'],
  ] as const;

  return (
    <>
      {steps.some(([, done]) => !done) && (
        <ToolDrawer
          title="Quick setup"
          label={
            <>
              Quick setup · {steps.filter(([, done]) => done).length} of {steps.length} complete
            </>
          }
        >
          <section className="rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50 via-white to-violet-50 p-5 text-indigo-950 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-indigo-950">Set up your job search</h3>
              <Badge variant="secondary">Quick onboarding</Badge>
            </div>
            <div className="mt-3 flex flex-wrap gap-4 text-sm">
              {steps.map(([label, done, to]) => (
                <Link
                  key={label}
                  to={to}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 font-medium transition ${
                    done
                      ? 'border-emerald-200 bg-emerald-50/80 text-emerald-800'
                      : 'border-indigo-200 bg-white text-indigo-900 hover:border-indigo-400'
                  }`}
                >
                  {done ? (
                    <CheckCircle2 size={16} className="text-emerald-600" aria-label="Completed" />
                  ) : (
                    <Circle size={16} className="text-indigo-500" aria-label="Pending" />
                  )}
                  {label}
                </Link>
              ))}
            </div>
          </section>
        </ToolDrawer>
      )}
      <div className="overview-tools">
        <Button
          size="sm"
          variant="outline"
          aria-haspopup="dialog"
          onClick={() => setPanel('Usage')}
        >
          Plan &amp; live usage
        </Button>
        {features?.prepEnabled && (
          <Button
            size="sm"
            variant="outline"
            aria-haspopup="dialog"
            onClick={() => setPanel('Study progress')}
          >
            Study progress
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          aria-haspopup="dialog"
          onClick={() => setPanel('Performance')}
        >
          Performance &amp; quotas
        </Button>
      </div>
      {panel && (
        <Sheet title={panel} close={() => setPanel(null)}>
          {panel === 'Usage' ? (
            <UsageMeter />
          ) : panel === 'Study progress' ? (
            <InterviewProgress compact />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-2">
              {cards.map((card) => {
                const Icon = card.icon;
                return (
                  <Link
                    key={card.label}
                    to={card.to}
                    className={`min-w-0 rounded-2xl border border-t-4 bg-card p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${card.tone}`}
                  >
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {card.label}
                      </p>
                      <span className={`rounded-lg p-1.5 ${card.iconTone}`}>
                        <Icon className="h-4 w-4" />
                      </span>
                    </div>
                    {card.label === 'Automation' ? (
                      <Badge variant={card.value === 'ACTIVE' ? 'success' : 'secondary'}>
                        {card.value}
                      </Badge>
                    ) : (
                      <strong className="text-2xl font-bold tracking-tight tabular-nums text-slate-900">
                        {card.value}
                      </strong>
                    )}
                    {card.label === 'Automation' && (
                      <p className="mt-2 text-xs text-muted-foreground">
                        {display(k.submissionMode)}
                      </p>
                    )}
                    {card.label === 'Daily quota' && (
                      <progress
                        aria-label="Applications used today"
                        max={k.maxApplicationsPerDay || 1}
                        value={k.dailyApplicationsUsed}
                        className="mt-2.5 block h-1.5 w-full accent-teal-600"
                      />
                    )}
                  </Link>
                );
              })}
            </div>
          )}
        </Sheet>
      )}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-white px-4 py-2.5 text-sm text-muted-foreground shadow-sm">
        <Link to="/jobs" className="font-medium text-indigo-600 hover:underline">
          {k.totalDiscoveredJobs} active catalog {k.totalDiscoveredJobs === 1 ? 'job' : 'jobs'}
        </Link>
        <span className="text-slate-300">·</span>
        <Link
          to="/jobs"
          className="font-medium text-slate-700 hover:text-indigo-600 hover:underline"
        >
          {k.savedJobsCount} saved
        </Link>
        <span className="text-slate-300">·</span>
        <span>{k.averageMatchScore}% average match</span>
        <span className="text-slate-300">·</span>
        <span>
          {k.totalApplications} {k.totalApplications === 1 ? 'application' : 'applications'}
        </span>
        <span className="text-slate-300">·</span>
        <span className="font-medium text-emerald-700">{k.offerCount} offers</span>
        <Button
          size="sm"
          variant="outline"
          aria-haspopup="dialog"
          onClick={() => showInsights(true)}
        >
          Skill gaps &amp; activity
        </Button>
      </div>

      <div className="grid gap-5 xl:grid-cols-[1.6fr_1fr]">
        <Panel title="Daily activity" accent="bg-indigo-500">
          <Trend key={data.dailyActivity.length} days={data.dailyActivity} />
        </Panel>
        <Panel title="Application pipeline" accent="bg-violet-500" to="/applications">
          {k.totalApplications ? (
            <>
              <Distribution
                label="Application pipeline by status"
                rows={data.statusBreakdown
                  .filter((r) => r.count)
                  .map((r) => [display(r.status), r.count])}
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

      {insights && (
        <Sheet title="Skill gaps & activity" close={() => showInsights(false)}>
          <Panel title="Top skill gaps" accent="bg-amber-500" to="/matches">
            {data.topMissingSkills.length ? (
              <>
                <p className="text-xs text-muted-foreground">
                  Number of matched jobs missing each skill
                </p>
                <Bars
                  color="bg-gradient-to-r from-amber-500 to-orange-500"
                  rows={data.topMissingSkills.map((s) => [s.skill, s.demandCount])}
                  total={data.topMissingSkills[0]!.demandCount}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No skill gaps recorded.</p>
            )}
          </Panel>
          <Panel title="Recent applications" accent="bg-emerald-500" to="/applications">
            {!data.recentApplications.length && (
              <p className="text-sm text-muted-foreground">No applications yet.</p>
            )}
            <div className="divide-y">
              {data.recentApplications.map((a) => (
                <Link
                  key={a.id}
                  className="block space-y-1.5 py-3 text-sm first:pt-0 last:pb-0 hover:text-indigo-600"
                  to={'/applications?id=' + a.id}
                >
                  <strong className="block break-words text-slate-900">{a.title}</strong>
                  <p className="text-xs text-muted-foreground">
                    {a.companyName} · {stamp(a.updatedAt)}
                  </p>
                  <Badge variant="secondary">{display(a.status)}</Badge>
                </Link>
              ))}
            </div>
          </Panel>
          <Panel title="Recent automation" accent="bg-sky-500" to="/automation">
            {!data.recentAutomationEvents.length && (
              <p className="text-sm text-muted-foreground">
                No automation events yet.{' '}
                <a href="/applications" className="font-medium text-indigo-600 underline">
                  Review drafts
                </a>
              </p>
            )}
            <div className="space-y-3">
              {data.recentAutomationEvents.map((e) => (
                <div
                  key={e.id}
                  className="rounded-lg border-l-2 border-indigo-400 bg-slate-50/80 py-1.5 pl-3 pr-2 text-sm"
                >
                  <p className="break-words text-slate-800">{e.message}</p>
                  <time className="text-xs text-muted-foreground">
                    {new Date(e.createdAt).toLocaleString()}
                  </time>
                </div>
              ))}
            </div>
          </Panel>
        </Sheet>
      )}
    </>
  );
}

function AdvancedAnalyticsSection() {
  const user = useSession();
  const meter = useUsageMeter();
  const adv = useQuery({
    queryKey: ['advanced-analytics', user?.id],
    enabled: Boolean(user?.id && meter.data?.advancedAnalytics),
    queryFn: async ({ signal }) =>
      (await authorized('/analytics/advanced', 'GET', undefined, signal)) as {
        planCode: string;
        byPlatform: { platform: string; total: number; avgScore: number }[];
        matchDistribution: { recommendation: string; count: number }[];
      },
  });
  if (!user || !meter.data) return null;
  if (!meter.data.advancedAnalytics) {
    return (
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 text-sm">
        <div>
          <strong className="text-slate-900">Advanced Analytics</strong>
          <p className="text-xs text-slate-600">
            Source-level match scores and recommendation breakdowns are unlocked on Pro and Scale
            plans.
          </p>
        </div>
        <Link
          to="/billing"
          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
        >
          Upgrade to Pro
        </Link>
      </section>
    );
  }
  if (!adv.data) return null;
  return (
    <Panel title="Advanced match insights" accent="bg-teal-500" to="/matches">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2 text-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Match score by source platform
          </p>
          {adv.data.byPlatform.length ? (
            <Distribution
              label="Jobs by source"
              rows={adv.data.byPlatform.map((row) => [
                display(row.platform) + ' · ' + row.avgScore + '% avg',
                row.total,
              ])}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Run matching to populate platform insights.
            </p>
          )}
        </div>
        <div className="space-y-2 text-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Recommendation distribution
          </p>
          {adv.data.matchDistribution.length ? (
            <Distribution
              label="Recommendations"
              rows={adv.data.matchDistribution.map((row) => [
                display(row.recommendation),
                row.count,
              ])}
            />
          ) : (
            <p className="text-xs text-muted-foreground">No recommendation tiers yet.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}

export function DashboardPage() {
  const user = useSession();
  const [range, setRange] = useState(30);
  const csv = useExport();
  const [toolsOpen, setToolsOpen] = useState(false);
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
      <header className="flight-banner flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-gradient-to-r from-indigo-50/70 via-white to-violet-50/60 p-5 shadow-sm">
        <Flight small />
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">
            AI JobPilot Dashboard
          </h2>
          <p className="text-sm text-muted-foreground">Account totals and daily activity in UTC</p>
        </div>
        <div
          className="flex flex-wrap items-center gap-1.5 rounded-xl border bg-white p-1 shadow-sm"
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
            size="sm"
            variant="outline"
            aria-expanded={toolsOpen}
            aria-label="Dashboard actions & export"
            onClick={() => setToolsOpen(true)}
          >
            <SlidersHorizontal size={14} />
            Tools
          </Button>
        </div>
      </header>
      {toolsOpen && (
        <Sheet
          busy={csv.exporting}
          title="Dashboard tools & export"
          close={() => setToolsOpen(false)}
        >
          <div className="space-y-4 text-sm">
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <p className="font-semibold text-slate-900">Export analytics CSV</p>
              <p className="text-xs text-slate-600">
                Download your {range}-day UTC matches and application counts cleanly as CSV.
              </p>
              <Button
                size="sm"
                variant="outline"
                loading={csv.exporting}
                disabled={csv.exporting || !query.data?.dailyActivity.length || query.isFetching}
                onClick={() =>
                  csv.run(() =>
                    downloadRows(
                      'activity',
                      ['Date (UTC)', 'Matches', 'Applications created', 'Submitted'],
                      (query.data?.dailyActivity ?? []).map((d) => [
                        d.date,
                        d.matchedCount,
                        d.applicationsCreated,
                        d.applicationsSubmitted,
                      ]),
                    ),
                  )
                }
              >
                <Download size={14} />
                Export CSV ({range}d)
              </Button>
              {csv.error && <p role="alert">Export failed. Try again.</p>}
              {query.isError && (
                <p role="alert">Analytics unavailable. Use refresh below to retry.</p>
              )}
            </div>
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <p className="font-semibold text-slate-900">Refresh dashboard metrics</p>
              <p className="text-xs text-slate-600">
                Refresh activity for this date range and check system health.
              </p>
              <Button
                variant="outline"
                size="sm"
                aria-label="Refresh dashboard"
                loading={query.isFetching || health.isFetching}
                onClick={() => {
                  void query.refetch();
                  void health.refetch();
                }}
              >
                {!query.isFetching && <RefreshCw size={14} />}
                Refresh dashboard
              </Button>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button asChild size="sm" variant="ghost">
                <Link to="/billing" onClick={() => setToolsOpen(false)}>
                  Billing &amp; usage meter
                </Link>
              </Button>
              <Button asChild size="sm" variant="ghost">
                <Link to="/matches" onClick={() => setToolsOpen(false)}>
                  Run job matching
                </Link>
              </Button>
            </div>
          </div>
        </Sheet>
      )}

      {query.isLoading && <LoadingCards kind="stats" label="Loading dashboard…" />}
      {query.isError && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          Could not refresh analytics. Please retry.
        </p>
      )}

      {query.data && <Overview data={query.data} />}
      <ToolDrawer title="Advanced analytics" label={<>Advanced analytics</>}>
        <AdvancedAnalyticsSection />
      </ToolDrawer>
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
