import { Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

type Source = 'SOURCE' | 'PARSED' | null | undefined;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Text for a closing date; null when there is nothing worth showing. */
export function deadlineLabel(
  deadline: string | null | undefined,
  source: Source,
  now = new Date(),
): { text: string; estimated: boolean; urgent: boolean; closed: boolean } | null {
  if (!deadline) return null;
  const at = new Date(deadline);
  if (Number.isNaN(at.getTime())) return null;
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  const estimated = source === 'PARSED';
  const mark = estimated ? '~' : '';
  if (days < 0) return { text: 'Closed', estimated, urgent: false, closed: true };
  const when = days === 0 ? 'today' : 'in ' + days + (days === 1 ? ' day' : ' days');
  return { text: 'Closes ' + mark + when, estimated, urgent: days <= 3, closed: false };
}

export function DeadlineBadge({
  deadline,
  source,
}: {
  deadline: string | null | undefined;
  source?: Source;
}) {
  const label = deadlineLabel(deadline, source);
  if (!label) return null;
  return (
    <Badge
      variant={label.closed ? 'outline' : label.urgent ? 'warning' : 'info'}
      title={label.estimated ? 'Estimated from the job description' : undefined}
    >
      <Clock size={12} aria-hidden="true" />
      {label.text}
    </Badge>
  );
}
