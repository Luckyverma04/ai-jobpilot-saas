import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { SyncResultSchema, type IngestionOverviewDto, type SyncResultDto } from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';

type Target = { sourceId?: string };
const reasons: Record<string, string> = {
  GMAIL_REAUTHORIZE: 'Google no longer accepts this connection. Reconnect Gmail to continue.',
  GMAIL_ACCESS_DENIED:
    'Google refused access. Check that the Gmail API is enabled in your Google Cloud project.',
  GMAIL_API_DISABLED: 'Enable the Gmail API in your Google Cloud project, then try again.',
  GMAIL_UNAVAILABLE: 'Gmail did not respond. Nothing was lost. Try again in a few minutes.',
  DISCONNECTED: 'Gmail was disconnected during the synchronization.',
};
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The server works in short slices, so a long first scan is a series of requests. */
export function useSync(data: IngestionOverviewDto | undefined) {
  const client = useQueryClient();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SyncResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const stop = useCallback(() => {
    run.current++;
    setRunning(false);
  }, []);
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );
  const start = useCallback(
    async (target: Target) => {
      const id = ++run.current;
      const active = () => id === run.current;
      setRunning(true);
      setError(null);
      setResult(null);
      try {
        for (;;) {
          const next = SyncResultSchema.parse(
            await authorized('/admin/ingestion/sync', 'POST', target),
          );
          if (!active()) return;
          setResult(next);
          await client.invalidateQueries({ queryKey: ['ingestion'] });
          if (!next.remaining || next.status === 'FAILED') break;
          await new Promise((resolve) => setTimeout(resolve, next.retryInSeconds * 1000));
          if (!active()) return;
        }
      } catch (cause) {
        if (active()) setError(cause instanceof Error ? cause.message : 'Synchronization failed');
      } finally {
        if (active()) setRunning(false);
      }
    },
    [client],
  );
  return {
    ready: data?.gmail.status === 'CONNECTED' && data.databaseReady,
    // A scan that was interrupted, for example by closing this page, can be continued.
    unfinished: data?.run?.status === 'RUNNING' ? data.run : null,
    running,
    result,
    error,
    start,
    stop,
  };
}
export type SyncControl = ReturnType<typeof useSync>;

export function SyncProgress({ sync }: { sync: SyncControl }) {
  const { running, result, unfinished } = sync;
  const failure =
    sync.error ??
    (result?.status === 'FAILED'
      ? (reasons[result.errorCode ?? ''] ?? 'The synchronization stopped early. Try again.')
      : null);
  const found = result
    ? `${plural(result.emailsChecked, 'email')} checked, ${plural(result.jobsAdded, 'new job')}`
    : '';
  if (running)
    return (
      <div
        role="status"
        className="flex items-center gap-3 rounded-xl border border-border p-4 text-sm"
      >
        <Loader2
          size={18}
          className="shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span>
          {result
            ? `Synchronizing. ${found} so far, ${result.remaining} left.` +
              (result.retryInSeconds ? ' Pausing a minute for the Gmail limit.' : '')
            : 'Synchronizing with Gmail…'}
          <span className="block text-muted-foreground">
            Keep this page open. If you leave, you can continue later.
          </span>
        </span>
      </div>
    );
  if (failure)
    return (
      <p role="alert" className="text-sm font-medium text-destructive">
        {failure}
      </p>
    );
  if (result)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Synchronization finished: {found}.
        {result.status === 'PARTIAL' &&
          ' Some emails could not be read; the next sync tries again.'}
      </p>
    );
  if (unfinished && sync.ready)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-4 text-sm">
        <span>
          A synchronization is unfinished: {plural(unfinished.emailsChecked, 'email')} checked so
          far.
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void sync.start(unfinished.sourceId ? { sourceId: unfinished.sourceId } : {})
          }
        >
          Continue
        </Button>
      </div>
    );
  return null;
}
