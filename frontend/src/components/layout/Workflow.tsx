import { Spinner } from '@/components/ui/Loader';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { GuideSchema } from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { useAutoApplyEnabled } from '@/components/interview/useInterview';
export function Workflow({ id }: { id: string }) {
  const { pathname } = useLocation(),
    client = useQueryClient();
  const autoApply = useAutoApplyEnabled();
  const { data: g, isError } = useQuery({
    queryKey: ['workflow', id, pathname],
    queryFn: async () => GuideSchema.parse(await authorized('/jobs/workflow')),
    staleTime: 0,
  });
  useEffect(
    () =>
      client.getMutationCache().subscribe((e) => {
        if (e.type === 'updated' && e.action.type === 'success')
          void client.invalidateQueries({ queryKey: ['workflow', id] });
      }),
    [client, id],
  );
  const steps = [
    {
      label: 'Profile & Resume',
      done: Boolean(g?.resume),
      path: g?.profile ? '/resumes' : '/profile',
      hint: g?.profile ? 'Upload resume' : 'Add skills or resume',
    },
    { label: 'Import/Sync Jobs', done: g?.jobs, path: '/jobs', hint: 'Import or save a job' },
    {
      label: 'Run Matches & Drafts',
      done: g?.matched && g.draft,
      path: '/matches',
      hint: g?.matched ? 'Create a draft' : 'Run matches',
    },
    {
      label: autoApply ? 'Review & Automate' : 'Review drafts',
      done: g?.review,
      path: autoApply && g?.review ? '/automation' : '/applications',
      hint: 'Review draft',
    },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <nav
      aria-label="Job search progress"
      className="mx-auto mb-6 grid max-w-6xl grid-cols-2 gap-2 xl:grid-cols-4"
    >
      {steps.map((s, i) => (
        <Link
          key={s.label}
          to={s.path}
          aria-current={g && i === next ? 'step' : undefined}
          className={
            'flex min-w-0 items-center gap-2 rounded-xl border border-border p-2.5 text-xs shadow-sm transition hover:border-primary sm:p-3 ' +
            (g && i === next ? 'border-primary bg-primary/10' : 'bg-card')
          }
        >
          <span
            className={
              'grid h-6 w-6 shrink-0 place-items-center rounded-full font-bold ' +
              (s.done
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : g && i === next
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground')
            }
          >
            {i + 1}
          </span>
          <span>
            <strong className="block font-semibold text-foreground">{s.label}</strong>
            <span
              className={
                s.done
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-muted-foreground'
              }
            >
              {isError ? (
                'View step'
              ) : !g ? (
                <span className="inline-flex gap-1">
                  <Spinner /> Checking…
                </span>
              ) : s.done ? (
                '✓ Complete'
              ) : (
                (next === i ? 'Next · ' : '') + s.hint
              )}
            </span>
          </span>
        </Link>
      ))}
    </nav>
  );
}
