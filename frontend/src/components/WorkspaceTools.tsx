import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { logout } from '@/api/client';
import { Button } from './ui/button';
import { Sheet } from './ResultTools';

export function LogoutButton({ icon = false }: { icon?: boolean }) {
  const [open, set] = useState(false);
  const navigate = useNavigate();
  const exit = useMutation({
    mutationFn: logout,
    onSuccess: () => navigate('/login', { replace: true }),
  });
  return (
    <>
      <Button
        type="button"
        aria-haspopup="dialog"
        aria-label="Logout"
        variant="outline"
        size={icon ? 'icon' : 'sm'}
        onClick={() => {
          exit.reset();
          set(true);
        }}
      >
        <LogOut size={16} />
        {!icon && 'Logout'}
      </Button>
      {open && (
        <Sheet title="Log out" busy={exit.isPending} close={() => set(false)}>
          <p className="text-lg font-semibold">Are you sure you want to log out?</p>
          <div className="flex gap-2">
            <Button
              data-initial-focus=""
              variant="outline"
              disabled={exit.isPending}
              onClick={() => set(false)}
            >
              Cancel
            </Button>
            <Button
              loading={exit.isPending}
              onClick={() => {
                if (!exit.isPending) exit.mutate();
              }}
            >
              Confirm
            </Button>
          </div>
          {exit.isError && <p role="alert">Logout failed. Please retry.</p>}
        </Sheet>
      )}
    </>
  );
}

const colors = [
  '#6366f1',
  '#0d9488',
  '#f59e0b',
  '#db2777',
  '#0284c7',
  '#9333ea',
  '#84cc16',
  '#e11d48',
];
export function Distribution({
  label,
  rows,
  filter,
}: {
  label: string;
  rows: [string, number][];
  filter?: (value: string) => void;
}) {
  const [selection, select] = useState('');
  const selected = rows.find(([key]) => key === selection);
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  let angle = 0;
  const stops = rows.map(([key, n], i) => {
    const start = angle;
    angle += (360 * n) / (total || 1);
    return (
      (selected && key !== selection ? 'var(--track)' : colors[i % colors.length]) +
      ' ' +
      start +
      'deg ' +
      angle +
      'deg'
    );
  });
  return (
    <div className="distribution" role="group" aria-label={label}>
      <div
        className="ring-chart"
        aria-hidden="true"
        style={{ background: total ? 'conic-gradient(' + stops.join(',') + ')' : 'var(--track)' }}
      >
        <span>
          <b>{(selected?.[1] ?? total).toLocaleString()}</b>
          {selected && total ? Math.round((100 * selected[1]) / total) + '%' : 'Total'}
        </span>
      </div>
      <div className="grid min-w-0 gap-1">
        {rows.map(([key, n], i) => (
          <button
            type="button"
            key={key}
            aria-pressed={selected?.[0] === key}
            onClick={() => {
              const next = selection === key ? '' : key;
              select(next);
              filter?.(next);
            }}
          >
            <i style={{ background: colors[i % colors.length] }} />
            {key}
            <strong>{n}</strong>
          </button>
        ))}
        {selected && (
          <button
            type="button"
            onClick={() => {
              select('');
              filter?.('');
            }}
          >
            Show all
          </button>
        )}
      </div>
    </div>
  );
}
export type Quota = [
  label: string,
  used: number,
  limit: number | null,
  hint?: string,
  displayValue?: string,
];
export function Quotas({ rows }: { rows: Quota[] }) {
  const [view, set] = useState('All');
  const items = rows.filter(
    ([, used, max]) =>
      view === 'All' || (view === 'Near limit' ? max !== null && used >= max * 0.8 : used > 0),
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {['All', 'In use', 'Near limit'].map((v) => (
          <Button
            type="button"
            size="sm"
            aria-pressed={view === v}
            variant={view === v ? 'default' : 'outline'}
            key={v}
            onClick={() => set(v)}
          >
            {v}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Rings show the percentage used. Near limit starts at 80%.
      </p>
      <div className="quota-list">
        {items.map(([label, used, max, hint, displayValue]) => {
          const percent =
            max === null ? 0 : max <= 0 ? 100 : Math.min(100, Math.round((100 * used) / max));
          return (
            <div key={label}>
              <div
                className="ring-chart"
                style={{
                  background:
                    'conic-gradient(' +
                    (percent === 100 ? '#e11d48' : percent >= 80 ? '#d97706' : '#0d9488') +
                    ' ' +
                    percent +
                    '%,var(--track) 0)',
                }}
              >
                <span>{max === null ? '∞' : percent + '%'}</span>
              </div>
              <div>
                <b>{label}</b>
                <p>
                  {displayValue ?? (max === null ? used + ' / Unlimited' : used + ' of ' + max)}
                </p>
                {hint && <small>{hint}</small>}
              </div>
            </div>
          );
        })}
      </div>
      {!items.length && <p role="status">No quotas in this group.</p>}
    </div>
  );
}
