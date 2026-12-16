import { LoaderCircle } from 'lucide-react';
import { useIsFetching, useIsMutating } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';

export function Spinner() {
  return (
    <LoaderCircle aria-hidden="true" size={17} className="shrink-0 motion-safe:animate-spin" />
  );
}
export function Loader({ label }: { label: string }) {
  return (
    <span
      role="status"
      className="inline-flex items-center gap-2 py-2 text-sm font-medium text-indigo-800"
    >
      <Spinner />
      {label}
    </span>
  );
}
export function LoadingCards({
  kind,
  label,
}: {
  kind: 'stats' | 'jobs' | 'matches' | 'sources';
  label: string;
}) {
  return (
    <div className="space-y-3">
      <Loader label={label} />
      <div aria-hidden="true" className={'placeholders ' + kind}>
        {Array.from({ length: kind === 'stats' ? 4 : kind === 'sources' ? 3 : 2 }, (_, i) => (
          <div key={i}>
            {kind === 'matches' && <i />}
            <b />
            <b />
            {kind !== 'stats' && (
              <>
                <b />
                <b />
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
export function ActivityBar() {
  const fetching = useIsFetching({ predicate: (q) => q.state.data !== undefined });
  const pending = useIsMutating();
  const { pathname } = useLocation();
  return pathname !== '/automation' && (fetching || pending) ? (
    <div
      className="pilot-progress"
      role="progressbar"
      aria-label={pending ? 'Working' : 'Refreshing data'}
    />
  ) : null;
}
