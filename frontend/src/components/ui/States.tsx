import { AlertCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/utils/cn';

export function EmptyState({
  title,
  children,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-state="empty"
      className={cn(
        'flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground',
        className,
      )}
    >
      {icon}
      <div className="max-w-md font-medium">{title}</div>
      {children && <div className="max-w-md">{children}</div>}
      {action && <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

type RetryProps = { onRetry?: () => void; retrying?: boolean; retryLabel?: string };

function RetryButton({ onRetry, retrying, retryLabel = 'Retry' }: RetryProps) {
  return onRetry ? (
    <Button type="button" size="sm" variant="outline" loading={retrying} onClick={onRetry}>
      {retryLabel}
    </Button>
  ) : null;
}

export function ErrorState({
  title = 'Could not load this section',
  error,
  className,
  ...retry
}: { title?: ReactNode; error?: unknown; className?: string } & RetryProps) {
  return (
    <div
      role="alert"
      data-state="error"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground',
        className,
      )}
    >
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        {error instanceof Error && error.message && (
          <p className="break-words text-muted-foreground">{error.message}</p>
        )}
      </div>
      <RetryButton {...retry} />
    </div>
  );
}

export function PageLoading({ label }: { label: string }) {
  return (
    <div role="status" data-state="loading" className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <span className="sr-only">{label}</span>
      <Skeleton aria-hidden="true" className="h-10 w-64 max-w-full" />
      <Skeleton aria-hidden="true" className="h-24 w-full" />
      <Skeleton aria-hidden="true" className="h-64 w-full" />
    </div>
  );
}

export function PageError({
  title,
  message,
  ...retry
}: { title: string; message?: ReactNode } & RetryProps) {
  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div
        role="alert"
        data-state="error"
        className="space-y-3 rounded-2xl border border-destructive/35 bg-card p-6 text-card-foreground shadow-[var(--panel-shadow)]"
      >
        <AlertCircle aria-hidden="true" className="h-6 w-6 text-destructive" />
        <h1 className="text-xl font-semibold">{title}</h1>
        {message && <p className="text-sm text-muted-foreground">{message}</p>}
        <RetryButton {...retry} />
      </div>
    </div>
  );
}
