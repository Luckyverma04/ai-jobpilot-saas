import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ActivityReport } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from './ui/button';
import { Loader } from './ui/Loader';
export function ActivityPanel() {
  const user = useSession(),
    [email, setEmail] = useState(''),
    [page, setPage] = useState(1);
  const report = useQuery({
    queryKey: ['admin', user?.id, 'activity', email, page],
    queryFn: async ({ signal }) =>
      ActivityReport.parse(
        await authorized(
          '/admin/activity?' + new URLSearchParams({ email, page: String(page) }),
          'GET',
          undefined,
          signal,
        ),
      ),
    retry: false,
  });
  const d = report.data;
  return (
    <section className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-foreground">Workspace activity</h2>
          <p className="text-sm text-muted-foreground">
            Last 30 days · Browser-reported visits and actions, including attempts
          </p>
        </div>
        <Button variant="outline" loading={report.isFetching} onClick={() => void report.refetch()}>
          Refresh activity
        </Button>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setEmail(String(new FormData(e.currentTarget).get('email') ?? '').trim());
          setPage(1);
        }}
      >
        <label className="min-w-0 flex-1 text-sm">
          Filter by user email
          <input
            name="email"
            type="search"
            maxLength={254}
            className="field"
            placeholder="All users"
          />
        </label>
        <Button disabled={report.isFetching}>Filter activity</Button>
      </form>
      {report.isLoading && <Loader label="Loading activity…" />}
      {report.isError && (
        <p role="alert">
          Activity could not be loaded.{' '}
          <Button disabled={report.isFetching} onClick={() => void report.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {d &&
        (!d.available ? (
          <p>Activity storage is waiting for the database upgrade.</p>
        ) : !d.total ? (
          <p>No recent activity for this filter.</p>
        ) : (
          <>
            <p className="font-semibold">{d.total} events</p>
            {[d.routes, d.actions].map((group, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 text-xs">
                <strong>{i ? 'Actions' : 'Routes'}</strong>
                {Object.entries(group).map(([key, count]) => (
                  <span
                    key={key}
                    className={
                      i
                        ? 'rounded-lg border border-teal-500/25 bg-teal-500/10 px-2 py-1 text-teal-800 dark:text-teal-200'
                        : 'rounded-lg border border-primary/20 bg-primary/10 px-2 py-1 text-primary'
                    }
                  >
                    {key} · {count}
                  </span>
                ))}
              </div>
            ))}
            <ul className="divide-y divide-border">
              {d.items.map((r) => (
                <li
                  className="grid gap-1 py-2 text-sm sm:grid-cols-[2fr_1fr_1fr_1fr_2fr]"
                  key={r.id}
                >
                  <strong className="break-all text-foreground">{r.email}</strong>
                  <span className="text-foreground">{r.route}</span>
                  <span className="font-medium text-primary">{r.action}</span>
                  <span className="text-muted-foreground">{r.device}</span>
                  <time className="text-muted-foreground" dateTime={r.createdAt}>
                    {new Date(r.createdAt).toLocaleString()}
                  </time>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-3">
              <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                Earlier page
              </Button>
              <span>{page}</span>
              <Button disabled={page * 20 >= d.total} onClick={() => setPage(page + 1)}>
                Older events
              </Button>
            </div>
          </>
        ))}
    </section>
  );
}
