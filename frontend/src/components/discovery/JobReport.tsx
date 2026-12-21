import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Flag } from 'lucide-react';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';

const reasons = [
  ['SCAM', 'Looks like a scam'],
  ['EXPIRED', 'Already closed'],
  ['DUPLICATE', 'Duplicate listing'],
  ['WRONG_DETAILS', 'Wrong details'],
] as const;
type Reason = (typeof reasons)[number][0];

/** Report menu for a job card. A reported job disappears from this user's lists immediately. */
export function JobReport({ jobId }: { jobId: string }) {
  const user = useSession();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>('SCAM');
  const [note, setNote] = useState('');
  const mutation = useMutation({
    mutationFn: async () =>
      authorized('/jobs/' + jobId + '/report', 'POST', { reason, ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: async () => {
      setOpen(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['jobs', user?.id] }),
        client.invalidateQueries({ queryKey: ['matches', user?.id] }),
      ]);
    },
  });
  return (
    <div className="relative">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Flag size={14} aria-hidden="true" />
        Report
      </Button>
      {open && (
        <form
          role="dialog"
          aria-label="Report this job"
          className="mt-2 w-72 max-w-full space-y-2 rounded-xl border border-border bg-card p-3 text-sm shadow-md"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
        >
          <fieldset className="space-y-1.5">
            <legend className="font-medium text-foreground">Why are you reporting it?</legend>
            {reasons.map(([value, label]) => (
              <label key={value} className="flex cursor-pointer items-center gap-2 text-foreground">
                <input
                  type="radio"
                  name={'report-reason-' + jobId}
                  className="accent-primary"
                  checked={reason === value}
                  onChange={() => setReason(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <label className="block text-xs font-medium text-foreground">
            Note (optional)
            <textarea
              className="field mt-1"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {mutation.isError && (
            <p role="alert" className="text-xs text-destructive">
              Could not send the report. Try again.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={mutation.isPending} disabled={mutation.isPending}>
              Send report
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            The job is hidden for you right away. Reports help us protect other job seekers.
          </p>
        </form>
      )}
    </div>
  );
}
