import { Quotas } from '@/components/WorkspaceTools';
import { ToolDrawer } from '@/components/ToolDrawer';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { z } from 'zod';
import {
  Activity,
  Award,
  BarChart3,
  CalendarCheck2,
  CheckCircle2,
  Download,
  History as HistoryIcon,
  MessageSquare,
  Sparkles,
  Target,
} from 'lucide-react';
import { authorized, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Loader } from '@/components/ui/Loader';
import { PageHeader } from '@/components/ui/PagePrimitives';
const metric = z.number().int().min(0).max(100);
const points = z.array(z.object({ name: z.string(), score: metric }));
const evidence = z.object({
  score: metric.nullable(),
  count: z.number(),
  limited: z.number(),
  dimensions: z.array(
    z.object({
      name: z.string(),
      score: metric,
      weight: z.number(),
      count: z.number(),
    }),
  ),
});
const counters = z.record(z.string(), z.number());
const schema = z.object({
  version: z.string(),
  completed: z.number(),
  practiced: z.number(),
  answered: z.number(),
  average: metric.nullable(),
  topics: points,
  trend: points,
  active: z.string().nullable(),
  readiness: evidence,
  jobs: z.array(evidence.extend({ id: z.uuid() })),
  learning: z.object({
    total: z.number(),
    done: z.number(),
    next: z.object({ topic: z.string(), date: z.string() }).nullable(),
  }),
  meter: z.object({ name: z.string(), used: counters, limits: counters }),
  history: z.array(
    z.object({
      id: z.uuid(),
      createdAt: z.string(),
      status: z.string(),
      targetRole: z.string(),
    }),
  ),
  practice: z.array(z.object({ exerciseId: z.string(), createdAt: z.string() })),
});
const link = 'font-semibold text-primary hover:text-foreground underline underline-offset-4';
const insufficient = 'Complete more practice sessions to calculate readiness.';
function Bars({ items }: { items: z.infer<typeof points> }) {
  return items.length ? (
    <ul className="space-y-3.5">
      {items.map(({ name, score }) => (
        <li key={name} className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="truncate font-medium text-muted-foreground">{name}</span>
            <Badge
              variant="outline"
              className={
                score < 60
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                  : 'border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300'
              }
            >
              {score}%
            </Badge>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted/50">
            <div
              role="progressbar"
              aria-label={name}
              aria-valuenow={score}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ width: `${score}%` }}
              className={
                'h-full rounded-full transition-all ' +
                (score < 60
                  ? 'bg-gradient-to-r from-amber-500 to-orange-500'
                  : 'bg-gradient-to-r from-teal-500 to-emerald-500')
              }
            />
          </div>
        </li>
      ))}
    </ul>
  ) : (
    <p className="rounded-xl border border-dashed border-border bg-muted/50 p-4 text-sm text-muted-foreground">
      No assessments yet. Complete a mock interview or practice question to see analytics.
    </p>
  );
}
export default function InterviewProgress({ compact = false }: { compact?: boolean }) {
  const history = useLocation().pathname.endsWith('/history');
  const user = useSession(),
    features = useInterviewFeatures();
  const enabled = !!(user?.emailVerified && features.data?.prepEnabled);
  const query = useQuery({
    queryKey: ['practice-progress', user?.id],
    enabled,
    retry: false,
    queryFn: async () => schema.parse(await authorized('/interview/analytics')),
  });
  if (!enabled)
    return compact ? null : features.isLoading ? (
      <Loader label="Loading practice…" />
    ) : (
      <p>Verified account and Interview Prep access required.</p>
    );
  const d = query.data;
  if (!d)
    return query.isError ? (
      <button disabled={query.isFetching} onClick={() => void query.refetch()}>
        Retry loading progress
      </button>
    ) : (
      <Loader label="Loading progress…" />
    );
  const { meter, learning, readiness: r } = d;
  const weak = d.topics.find((t) => t.score < 60);
  const studyPct = learning.total ? Math.round((learning.done / learning.total) * 100) : 0;
  const next = (
    <section className="relative overflow-hidden rounded-2xl border border-primary/30 bg-primary/10 p-6 text-foreground shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-card px-3 py-1 text-xs font-medium text-primary">
            <CalendarCheck2 className="h-3.5 w-3.5" />
            Study Progress
          </div>
          <h2 className="text-xl font-bold text-foreground">Interview preparation</h2>
          <p className="text-sm text-muted-foreground">
            {learning.done} of {learning.total} study tasks complete ({studyPct}%)
          </p>
          {learning.next && (
            <p className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground">
              Next · {learning.next.date} · {learning.next.topic}
            </p>
          )}
          {weak && (
            <p className="text-xs font-medium text-amber-800 dark:text-amber-3000 dark:text-amber-300">
              Suggested focus: Review {weak.name} with a worked example.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <Link to={d.active ? '/interview/mock/' + d.active : '/interview/roadmap'}>
              {d.active ? 'Resume interview' : 'Open study plan'}
            </Link>
          </Button>
          <Button asChild size="sm" variant="secondary">
            <Link to="/interview/analytics">Review progress</Link>
          </Button>
        </div>
      </div>
      <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          style={{ width: `${studyPct}%` }}
          className="h-full rounded-full bg-teal-500/100 transition-all"
        />
      </div>
    </section>
  );
  if (compact) return next;
  const report = JSON.stringify(
    {
      method: d.version,
      readiness: r,
      completed: d.completed,
      average: d.average,
      trend: d.trend,
      completedTasks: learning.done,
    },
    null,
    2,
  );
  const labels: Record<string, string> = {
    questions: 'Generated practice questions',
    mocks: 'Standard mocks',
    weeklyAiMocks: 'AI mocks this week',
    documents: 'Stored documents',
    batches: 'AI batches',
    evaluations: 'AI evaluations',
  };
  return (
    <div className="space-y-6 pb-10 text-foreground">
      <InterviewSubNav />
      <PageHeader
        title={history ? 'Practice' : 'Interview'}
        accent={history ? 'history' : 'progress'}
        subtitle={
          history
            ? 'Review completed mock interviews and saved coding or system design sessions.'
            : 'Track practice consistency, readiness across rubrics, and daily quota consumption.'
        }
        icon={history ? HistoryIcon : BarChart3}
        actions={
          !history ? (
            <Button asChild size="sm" variant="secondary">
              <a
                download="practice-summary.json"
                href={'data:application/json;charset=utf-8,' + encodeURIComponent(report)}
              >
                <Download className="mr-1.5 h-4 w-4" />
                Download anonymous summary
              </a>
            </Button>
          ) : undefined
        }
      />

      {history ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="border-border shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <HistoryIcon className="h-5 w-5 text-primary" />
                Recent interviews
              </CardTitle>
              <CardDescription>Click any session to review or continue.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {!d.history.length ? (
                <div className="rounded-xl border border-dashed border-border bg-muted/50 p-5 text-sm text-muted-foreground">
                  No mock interviews yet.{' '}
                  <Link className={link} to="/interview/mock">
                    Start your first mock
                  </Link>
                </div>
              ) : (
                d.history.map((x) => (
                  <Link
                    key={x.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3.5 text-sm transition hover:border-primary/35 hover:bg-primary/10"
                    to={'/interview/mock/' + x.id}
                  >
                    <span className="font-semibold text-foreground">{x.targetRole}</span>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{x.status}</Badge>
                      <span className="text-xs text-muted-foreground">{x.createdAt.slice(0, 10)}</span>
                    </div>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>

          <ToolDrawer title="Coding and design history">
            {' '}
            <Card className="border-border shadow-sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Activity className="h-5 w-5 text-violet-600" />
                  Coding and design activity
                </CardTitle>
                <CardDescription>
                  Saved problem-solving and system architecture attempts.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {!d.practice.length ? (
                  <p className="rounded-xl border border-dashed border-border bg-muted/50 p-5 text-sm text-muted-foreground">
                    No attempts saved.
                  </p>
                ) : (
                  d.practice.map((x, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between rounded-xl border border-border px-3.5 py-2.5 text-sm"
                    >
                      <span className="font-medium text-foreground">{x.exerciseId}</span>
                      <span className="text-xs text-muted-foreground">{x.createdAt.slice(0, 10)}</span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </ToolDrawer>
        </div>
      ) : (
        <>
          {next}
          <ToolDrawer title="Practice metrics" label={<>Practice metrics</>}>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {[
                {
                  name: 'Completed mocks',
                  value: d.completed,
                  icon: CheckCircle2,
                  tone: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
                },
                {
                  name: 'Bank questions practiced',
                  value: d.practiced,
                  icon: Sparkles,
                  tone: 'bg-primary/10 text-primary',
                },
                {
                  name: 'Answers submitted',
                  value: d.answered,
                  icon: MessageSquare,
                  tone: 'bg-sky-50 text-sky-600',
                },
                {
                  name: 'Average assessment',
                  value: d.average === null ? '—' : d.average + '%',
                  icon: Award,
                  tone: 'bg-violet-50 text-violet-600',
                },
              ].map((stat) => {
                const StatIcon = stat.icon;
                return (
                  <Card key={stat.name} className="border-border shadow-sm">
                    <CardContent className="flex items-center justify-between p-4">
                      <div>
                        <p className="text-xs font-medium text-muted-foreground">{stat.name}</p>
                        <strong className="mt-1 block text-2xl font-bold tabular-nums text-foreground">
                          {stat.value}
                        </strong>
                      </div>
                      <span className={`grid h-10 w-10 place-items-center rounded-xl ${stat.tone}`}>
                        <StatIcon className="h-5 w-5" />
                      </span>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </ToolDrawer>

          <Card className="border-border shadow-sm">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Target className="h-5 w-5 text-primary" />
                    Practice readiness
                  </CardTitle>
                  <CardDescription>
                    {r.count} distinct assessments · {r.limited} limited estimates. Measures
                    practice progress, not hiring probability.
                  </CardDescription>
                </div>
                <Badge className="bg-primary/10 text-primary hover:bg-primary/10 text-sm px-3 py-1">
                  {r.score === null ? insufficient : `${r.score}% Readiness`}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <Bars items={r.dimensions} />
              <ToolDrawer title="How scores work" label={<>How scores work · {d.version}</>}>
                <p className="mt-2 leading-relaxed">
                  Latest score per question or turn in the 300 most recent bank and completed mock
                  assessments. Requires three items across two dimensions. Coding and technical
                  dimensions for engineers and system design for senior roles carry double weight.
                  Trend and average include retries. Limited feedback cannot verify code
                  correctness.
                </p>
              </ToolDrawer>
              {d.jobs.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Job-specific readiness
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {d.jobs.map((j, i) => (
                      <Link
                        key={j.id}
                        className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-primary hover:border-primary/35"
                        to={'/interview/jobs/' + j.id}
                      >
                        Job {i + 1} · {j.score === null ? insufficient : j.score + '%'}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-5 md:grid-cols-2">
            <Card className="border-border shadow-sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BarChart3 className="h-4 w-4 text-primary" />
                  Topics · weakest to strongest
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Bars items={d.topics} />
              </CardContent>
            </Card>
            <Card className="border-border shadow-sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Activity className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                  Recent practice days
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Bars items={d.trend} />
              </CardContent>
            </Card>
          </div>

          <ToolDrawer title="Practice allowances">
            <Card className="border-border shadow-sm">
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      {meter.name} plan allowances · daily unless stated · UTC
                    </CardTitle>
                    <CardDescription>
                      Recent session history retention: {meter.limits.history} sessions
                    </CardDescription>
                  </div>
                  <Button asChild size="sm" variant="outline">
                    <Link to="/billing">Compare plans and credits</Link>
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <Quotas
                  rows={Object.entries(meter.used).map(([k, v]) => [
                    labels[k] ?? k,
                    v,
                    meter.limits[k] ?? 1,
                  ])}
                />
              </CardContent>
            </Card>
          </ToolDrawer>
        </>
      )}
    </div>
  );
}
