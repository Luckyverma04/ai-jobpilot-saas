import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Briefcase,
  Database,
  RefreshCw,
  Send,
  Server,
  Target,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useHealthQuery } from '@/hooks/useHealthQuery';

const plannedStats = [
  {
    label: 'Job Discovery',
    value: 'Job feed',
    sublabel: 'Browse listings in Job Discovery',
    icon: Briefcase,
  },
  {
    label: 'Matched Jobs',
    value: (
      <Link className="hover:underline" to="/matches">
        View matches
      </Link>
    ),
    sublabel: 'Compare your skills with discovered jobs',
    icon: Target,
  },
  {
    label: 'Applications Submitted',
    value: '—',
    sublabel: 'Track progress in Applications',
    icon: Send,
  },
  {
    label: 'Automation Status',
    value: <Link to="/automation">Controls</Link>,
    sublabel: 'Review mode and daily usage',
    icon: Bot,
  },
];

export function DashboardPage() {
  const { data: health, isLoading, isError, error, refetch, isFetching } = useHealthQuery();

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">AI JobPilot Dashboard</h2>
          <p className="text-sm text-muted-foreground">
            Manage your professional profile and check service availability.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          Refresh Health
        </Button>
      </div>

      {/* Live Infrastructure Status */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>System &amp; Database Connectivity</CardTitle>
              <CardDescription>
                Real-time probe against Express API (<code className="text-xs">/api/v1/health</code>
                )
              </CardDescription>
            </div>
            {health && !isError ? (
              <Badge
                variant={
                  health.status === 'ok'
                    ? 'success'
                    : health.status === 'degraded'
                      ? 'warning'
                      : 'destructive'
                }
              >
                {health.status.toUpperCase()}
              </Badge>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : isError ? (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
            >
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-semibold">Unable to check API health</p>
                <p className="mt-1 text-xs">
                  {error instanceof Error
                    ? error.message
                    : 'Ensure the Express server is running on port 4000.'}
                </p>
              </div>
            </div>
          ) : health ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border bg-background p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Server className="h-4 w-4 text-primary" />
                    Express API Server
                  </span>
                  <Badge variant="success">{health.checks.api.status.toUpperCase()}</Badge>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{health.checks.api.message}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  Environment:{' '}
                  <span className="font-medium text-foreground">{health.environment}</span> ·
                  Uptime:{' '}
                  <span className="font-medium text-foreground">{health.uptimeSeconds}s</span>
                </p>
              </div>

              <div className="rounded-lg border bg-background p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Database className="h-4 w-4 text-primary" />
                    Neon PostgreSQL (Prisma)
                  </span>
                  <Badge
                    variant={
                      health.checks.database.status === 'up'
                        ? 'success'
                        : health.checks.database.status === 'unconfigured'
                          ? 'warning'
                          : 'destructive'
                    }
                  >
                    {health.checks.database.status.toUpperCase()}
                  </Badge>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {health.checks.database.message}
                </p>
                {health.checks.database.latencyMs !== undefined ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Query latency:{' '}
                    <span className="font-medium text-foreground">
                      {health.checks.database.latencyMs}ms
                    </span>
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Pipeline KPIs (Empty Foundation State) */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {plannedStats.map((stat) => {
          const Icon = stat.icon;
          return (
            <Card key={stat.label}>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardDescription className="font-medium">{stat.label}</CardDescription>
                <Icon className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{stat.value}</div>
                <p className="mt-1 text-xs text-muted-foreground">{stat.sublabel}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
