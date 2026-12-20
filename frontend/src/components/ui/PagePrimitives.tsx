import {
  cloneElement,
  isValidElement,
  useId,
  createContext,
  useContext,
  type ReactNode,
} from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/utils/cn';

export const WorkflowActionContext = createContext<(() => ReactNode) | null>(null);

export function PageHeader({
  title,
  accent,
  subtitle,
  icon: Icon,
  badge,
  actions,
  hideWorkflow = false,
  className,
}: {
  title: string;
  accent?: string;
  subtitle?: string;
  icon?: LucideIcon;
  badge?: ReactNode;
  actions?: ReactNode;
  hideWorkflow?: boolean;
  className?: string;
}) {
  const renderWorkflowTrigger = useContext(WorkflowActionContext);
  const workflowAction = !hideWorkflow && renderWorkflowTrigger ? renderWorkflowTrigger() : null;

  return (
    <header
      className={cn(
        'rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm backdrop-blur-md md:p-6',
        className,
      )}
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          {Icon && (
            <span className="mt-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-border bg-primary/10 text-primary">
              <Icon className="h-5 w-5" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[28px] font-bold leading-tight tracking-tight text-foreground sm:text-[32px]">
                {title}
                {accent && (
                  <>
                    {' '}
                    <span className="text-indigo-800 dark:text-indigo-200">{accent}</span>
                  </>
                )}
              </h1>
              {badge}
            </div>
            {subtitle && (
              <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
                {subtitle}
              </p>
            )}
          </div>
        </div>
        {(actions || workflowAction) && (
          <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
            {actions}
            {workflowAction}
          </div>
        )}
      </div>
    </header>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
  id,
  'aria-label': ariaLabel,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
  'aria-label'?: string;
}) {
  return (
    <section
      id={id}
      aria-label={ariaLabel}
      className={cn(
        'rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm backdrop-blur-md md:p-6',
        className,
      )}
    >
      {(title || description || actions) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-3.5">
          <div className="min-w-0 space-y-1">
            {title && (
              <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
            )}
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function FieldGroup({
  cols = 3,
  children,
  className,
}: {
  cols?: 1 | 2 | 3;
  children: ReactNode;
  className?: string;
}) {
  const gridCols =
    cols === 1
      ? 'grid-cols-1'
      : cols === 2
        ? 'grid-cols-1 md:grid-cols-2'
        : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';
  return <div className={cn('grid gap-4', gridCols, className)}>{children}</div>;
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-foreground">
        {label}
        {required && (
          <span className="ml-1 text-destructive" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {htmlFor && isValidElement<Record<string, unknown>>(children)
        ? cloneElement(children, {
            id: htmlFor,
            'aria-required': required,
            'aria-invalid': !!error,
            'aria-describedby':
              [children.props['aria-describedby'], hint && id + '-hint', error && id + '-error']
                .filter(Boolean)
                .join(' ') || undefined,
          })
        : children}
      {hint && (
        <p id={id + '-hint'} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={id + '-error'} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  active,
  onClick,
  className,
  children,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  active?: boolean;
  onClick?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const classes = cn(
    'flex min-w-0 flex-col justify-between gap-2 rounded-2xl border border-border bg-card p-4 text-left text-card-foreground shadow-sm transition',
    onClick && 'cursor-pointer hover:border-primary/50 hover:bg-accent/40',
    active && 'border-primary ring-2 ring-ring/40',
    className,
  );

  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        {Icon && (
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-border bg-primary/10 text-primary">
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
        )}
      </div>
      <strong className="text-2xl font-bold tracking-tight tabular-nums text-foreground">
        {value ?? '–'}
      </strong>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      {children}
    </>
  );

  if (onClick) {
    return (
      <button type="button" aria-pressed={active} onClick={onClick} className={classes}>
        {inner}
      </button>
    );
  }
  return <div className={classes}>{inner}</div>;
}
