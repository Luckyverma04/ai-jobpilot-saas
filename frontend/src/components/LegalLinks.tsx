import { Link } from 'react-router-dom';
import { cn } from '@/utils/cn';

const links = [
  ['/privacy', 'Privacy'],
  ['/terms', 'Terms'],
  ['/refunds', 'Refunds'],
  ['/contact', 'Contact'],
] as const;

export function LegalLinks({ className }: { className?: string }) {
  return (
    <nav
      aria-label="Legal"
      className={cn('flex flex-wrap items-center gap-x-1 text-sm', className)}
    >
      {links.map(([to, label]) => (
        <Link
          key={to}
          to={to}
          className="inline-flex min-h-[44px] items-center rounded-lg px-3 hover:bg-accent"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
