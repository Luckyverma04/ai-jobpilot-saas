import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, X } from 'lucide-react';
import { OnboardingSchema } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Section } from '@/components/ui/PagePrimitives';

const steps = {
  search: ['Find your first job', '/jobs'],
  interview: ['Explore interview prep', '/interview'],
  profile: ['Complete your profile', '/profile'],
  resume: ['Upload a resume', '/resumes'],
  preferences: ['Set job preferences', '/preferences'],
  firstMatch: ['Run your first match', '/matches'],
  savedSearch: ['Save a search', '/jobs'],
} as const;
const dismissKey = (id: string) => 'jobpilot:onboarding-dismissed:' + id;
const read = (id: string) => {
  try {
    return localStorage.getItem(dismissKey(id)) === '1';
  } catch {
    return false;
  }
};

/** Setup checklist on the dashboard; hidden once complete or dismissed. */
export function OnboardingCard({ discovered }: { discovered?: number }) {
  const user = useSession();
  const [dismissed, setDismissed] = useState(() => (user ? read(user.id) : false));
  const query = useQuery({
    queryKey: ['onboarding', user?.id],
    enabled: !!user && !dismissed,
    queryFn: async ({ signal }) =>
      OnboardingSchema.parse(await authorized('/onboarding', 'GET', undefined, signal)),
  });
  const base = query.data;
  const data =
    base && discovered !== undefined && user
      ? guidedProgress(base, discovered, readInterview(user.id))
      : base;
  if (!user || dismissed || !data || data.completed >= data.total) return null;
  const percent = Math.round((data.completed / data.total) * 100);
  return (
    <Section
      aria-label="Getting started"
      title="Get started with AI JobPilot"
      description={data.completed + ' of ' + data.total + ' steps done'}
      actions={
        <div className="flex items-center gap-2">
          {!base?.wizard?.completedAt && (
            <Link className="text-xs font-semibold text-primary underline" to="/welcome">
              {base?.wizard && base.wizard.step > 1
                ? `Resume setup (${base.wizard.step} of 3)`
                : 'Start 3-step setup'}
            </Link>
          )}
          <button
            type="button"
            aria-label="Dismiss getting started"
            className="rounded-md p-1 text-muted-foreground hover:bg-accent"
            onClick={() => {
              try {
                localStorage.setItem(dismissKey(user.id), '1');
              } catch {
                /* Storage unavailable: dismiss for this visit only. */
              }
              setDismissed(true);
            }}
          >
            <X size={16} />
          </button>
        </div>
      }
    >
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={data.total}
        aria-valuenow={data.completed}
        className="mb-4 h-2 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full bg-primary transition-all" style={{ width: percent + '%' }} />
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {data.steps.map((step) => {
          const [label, to] = steps[step.key];
          return (
            <li
              key={step.key}
              className="flex items-center gap-2 rounded-xl border bg-background p-3 text-sm"
            >
              {step.done ? (
                <CheckCircle2 size={16} className="text-emerald-600" aria-label="Done" />
              ) : (
                <Circle size={16} className="text-muted-foreground" aria-label="To do" />
              )}
              {step.done ? (
                <span className="text-muted-foreground line-through">{label}</span>
              ) : (
                <Link className="font-medium text-primary underline" to={to}>
                  {label}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function readInterview(id: string) {
  try {
    return localStorage.getItem('jobpilot:prep-visited:' + id) === '1';
  } catch {
    return false;
  }
}
export function guidedProgress(
  base: { steps: { key: keyof typeof steps; done: boolean }[] },
  discovered: number,
  visited: boolean,
) {
  const done = new Set(base.steps.filter((s) => s.done).map((s) => s.key));
  const order = ['profile', 'resume', 'preferences', 'search', 'firstMatch', 'interview'] as const;
  const items = order.map((key) => ({
    key,
    done:
      key === 'search'
        ? discovered > 0 || done.has('savedSearch') || done.has('firstMatch')
        : key === 'interview'
          ? visited
          : done.has(key),
  }));
  return {
    steps: items,
    total: items.length,
    completed: items.filter((s) => s.done).length,
  };
}
