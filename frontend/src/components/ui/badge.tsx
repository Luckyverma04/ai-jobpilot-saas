import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '@/utils/cn';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-xs font-semibold leading-5 tracking-wide transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground shadow-sm',
        secondary: 'border-primary/20 bg-primary/10 text-primary',
        info: 'border-sky-500/30 bg-sky-500/15 text-sky-800 dark:text-sky-200',
        violet: 'border-violet-500/30 bg-violet-500/15 text-violet-800 dark:text-violet-200',
        success: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
        warning: 'border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-200',
        destructive: 'border-rose-500/30 bg-rose-500/15 text-rose-800 dark:text-rose-200',
        outline: 'border-border bg-card text-card-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

/** Colour for an application status. Display only: the status value itself is unchanged. */
export function applicationStatusTone(status: string): NonNullable<BadgeProps['variant']> {
  switch (status) {
    case 'OFFER':
      return 'success';
    case 'INTERVIEW':
      return 'violet';
    case 'SUBMITTED':
    case 'IN_PROGRESS':
      return 'info';
    case 'NEEDS_MANUAL_ACTION':
    case 'PENDING':
      return 'warning';
    case 'FAILED':
    case 'REJECTED':
      return 'destructive';
    default:
      return 'secondary';
  }
}
