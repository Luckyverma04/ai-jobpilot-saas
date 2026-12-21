import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminJobReportPageSchema, JobReportStatuses } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/Loader';
import { Section } from '@/components/ui/PagePrimitives';

const reasonText = {
  SCAM: 'Scam',
  EXPIRED: 'Expired',
  DUPLICATE: 'Duplicate',
  WRONG_DETAILS: 'Wrong details',
} as const;
const limit = 10;

/** Moderation queue for job reports (admin only; the API enforces it). */
export function JobReportsPanel() {
  const user = useSession();
  const client = useQueryClient();
  const [status, setStatus] = useState<(typeof JobReportStatuses)[number]>('OPEN');
  const [page, setPage] = useState(1);
  const key = ['admin-job-reports', user?.id, status, page];
  const query = useQuery({
    queryKey: key,
    enabled: !!user,
    queryFn: async ({ signal }) =>
      AdminJobReportPageSchema.parse(
        await authorized(
          '/admin/job-reports?status=' + status + '&page=' + page + '&limit=' + limit,
          'GET',
          undefined,
          signal,
        ),
      ),
  });
  const resolve = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'CONFIRM' | 'DISMISS' }) =>
      authorized('/admin/job-reports/' + id, 'PATCH', { action }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin-job-reports', user?.id] }),
  });
  const data = query.data;
  return (
    <Section title="Job reports" description="Review what job seekers flagged as scams, expired, duplicate or wrong.">
      <div className="space-y-4 text-sm">
        <label className="block max-w-xs font-medium text-foreground">
          Status
          <select
            className="field"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as typeof status);
              setPage(1);
            }}
          >
            {JobReportStatuses.map((value) => (
              <option key={value} value={value}>
                {value.charAt(0) + value.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        {query.isPending && <Loader label="Loading reports…" />}
        {query.isError && (
          <p role="alert" className="text-destructive">
            Could not load job reports.{' '}
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </p>
        )}
        {resolve.isError && (
          <p role="alert" className="text-destructive">
            Could not update the report. Try again.
          </p>
        )}
        {data && !data.items.length && <p className="text-muted-foreground">No {status.toLowerCase()} reports.</p>}
        {!!data?.items.length && (
          <ul className="space-y-3" aria-label="Job reports">
            {data.items.map((report) => (
              <li key={report.id} className="space-y-2 rounded-xl border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={report.reason === 'SCAM' ? 'destructive' : 'warning'}>
                    {reasonText[report.reason]}
                  </Badge>
                  {report.riskLevel && <Badge variant="outline">Risk {report.riskLevel.toLowerCase()}</Badge>}
                  <span className="text-xs text-muted-foreground">
                    {report.reporterCount} {report.reporterCount === 1 ? 'report' : 'reports'} on this job
                  </span>
                </div>
                <p className="font-medium text-foreground">
                  <a href={report.jobUrl} target="_blank" rel="noopener noreferrer" className="underline">
                    {report.jobTitle}
                  </a>
                  {report.companyName ? ' · ' + report.companyName : ''}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">{report.sourcePlatform}</span>
                </p>
                {report.note && <p className="break-words text-muted-foreground">“{report.note}”</p>}
                {report.status === 'OPEN' && (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      aria-label={'Confirm report for ' + report.jobTitle}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate({ id: report.id, action: 'CONFIRM' })}
                    >
                      Confirm
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={'Dismiss report for ' + report.jobTitle}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate({ id: report.id, action: 'DISMISS' })}
                    >
                      Dismiss
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {data && data.total > limit && (
          <div className="flex items-center gap-3">
            <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            Page {page} of {Math.ceil(data.total / limit)}
            <Button
              size="sm"
              variant="outline"
              disabled={page * limit >= data.total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </Section>
  );
}
