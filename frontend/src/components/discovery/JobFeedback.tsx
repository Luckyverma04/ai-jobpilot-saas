import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EyeOff, ThumbsDown, ThumbsUp } from 'lucide-react';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';

type Kind = 'INTERESTED' | 'NOT_INTERESTED';
type Change = { kind: Kind | null; hideCompany?: boolean };
type Cached = { items?: { id?: string; feedback?: Kind; job?: { id: string; feedback?: Kind } }[] };

/** Compact verdict controls for a job card; updates every cached job and match list at once. */
export function JobFeedback({
  jobId,
  company,
  feedback,
}: {
  jobId: string;
  company?: string | null;
  feedback?: Kind;
}) {
  const user = useSession();
  const client = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const keys = [['jobs', user?.id], ['matches', user?.id]] as const;
  const mutation = useMutation({
    mutationFn: async ({ kind, hideCompany }: Change) => {
      if (kind === null) return authorized('/jobs/' + jobId + '/feedback', 'DELETE');
      if (hideCompany && company)
        await authorized('/jobs/hidden-companies', 'POST', { company });
      return authorized('/jobs/' + jobId + '/feedback', 'PUT', { kind });
    },
    onMutate: async ({ kind }) => {
      await Promise.all(keys.map((queryKey) => client.cancelQueries({ queryKey })));
      const snapshots = keys.flatMap((queryKey) => client.getQueriesData<Cached>({ queryKey }));
      for (const [queryKey, data] of snapshots) {
        if (!data?.items) continue;
        client.setQueryData<Cached>(queryKey, {
          ...data,
          items: data.items.map((item) => {
            const next = kind ?? undefined;
            if (item.id === jobId) return { ...item, feedback: next };
            if (item.job?.id === jobId) return { ...item, job: { ...item.job, feedback: next } };
            return item;
          }),
        });
      }
      return { snapshots };
    },
    onError: (_error, _vars, context) => {
      for (const [queryKey, data] of context?.snapshots ?? []) client.setQueryData(queryKey, data);
    },
    onSettled: async () => {
      setChoosing(false);
      await Promise.all([
        ...keys.map((queryKey) => client.invalidateQueries({ queryKey })),
        client.invalidateQueries({ queryKey: ['hidden-companies', user?.id] }),
      ]);
    },
  });
  const busy = mutation.isPending;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Your interest">
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={feedback === 'INTERESTED'}
        disabled={busy}
        onClick={() => mutation.mutate({ kind: feedback === 'INTERESTED' ? null : 'INTERESTED' })}
      >
        <ThumbsUp size={14} className={feedback === 'INTERESTED' ? 'fill-current text-primary' : ''} />
        Interested
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={feedback === 'NOT_INTERESTED'}
        aria-expanded={choosing}
        disabled={busy}
        onClick={() =>
          feedback === 'NOT_INTERESTED'
            ? mutation.mutate({ kind: null })
            : setChoosing((open) => !open)
        }
      >
        <ThumbsDown size={14} className={feedback === 'NOT_INTERESTED' ? 'fill-current' : ''} />
        {feedback === 'NOT_INTERESTED' ? 'Undo not interested' : 'Not interested'}
      </Button>
      {choosing && (
        <div
          role="group"
          aria-label="Not interested options"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 p-1"
        >
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => mutation.mutate({ kind: 'NOT_INTERESTED' })}
          >
            Hide this job
          </Button>
          {company && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => mutation.mutate({ kind: 'NOT_INTERESTED', hideCompany: true })}
            >
              <EyeOff size={14} />
              Hide this company
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setChoosing(false)}>
            Cancel
          </Button>
        </div>
      )}
      {mutation.isError && (
        <span role="status" className="text-xs text-destructive">
          Could not save. Try again.
        </span>
      )}
    </div>
  );
}
