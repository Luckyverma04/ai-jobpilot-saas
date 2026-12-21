import { useState } from 'react';
import { CalendarPlus, AlertTriangle, ChevronDown } from 'lucide-react';
import type { ApplicationDto } from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeadlineBadge } from '@/components/discovery/deadline';
import { display } from './SourcesPanel';

export type BoardStatus = 'SAVED' | 'SUBMITTED' | 'INTERVIEW' | 'OFFER' | 'REJECTED';
export const boardColumns: {
  key: string;
  label: string;
  move: BoardStatus;
  statuses: string[];
}[] = [
  { key: 'saved', label: 'Saved', move: 'SAVED', statuses: ['DISCOVERED', 'MATCHED', 'SAVED', 'PENDING'] },
  {
    key: 'applied',
    label: 'Applied',
    move: 'SUBMITTED',
    statuses: ['IN_PROGRESS', 'SUBMITTED', 'NEEDS_MANUAL_ACTION', 'FAILED'],
  },
  { key: 'interview', label: 'Interview', move: 'INTERVIEW', statuses: ['INTERVIEW'] },
  { key: 'offer', label: 'Offer', move: 'OFFER', statuses: ['OFFER'] },
  { key: 'rejected', label: 'Rejected', move: 'REJECTED', statuses: ['REJECTED'] },
];
export const columnOf = (status: string) =>
  boardColumns.find((c) => c.statuses.includes(status)) ?? boardColumns[0]!;
const day = 86_400_000;
const date = (iso: string) => new Date(iso).toLocaleDateString();
export function stageAge(row: Pick<ApplicationDto, 'stageUpdatedAt' | 'updatedAt'>, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - new Date(row.stageUpdatedAt ?? row.updatedAt).getTime()) / day));
  return days === 0 ? 'Today' : days + (days === 1 ? ' day' : ' days') + ' in stage';
}

/** Browser download of a private binary response (used for calendar files). */
export async function downloadPrivate(path: string, filename: string) {
  const blob = await authorized(path, 'GET', undefined, undefined, true);
  if (!(blob instanceof Blob)) throw new Error('Download unavailable');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function MoveMenu({
  row,
  disabled,
  onMove,
}: {
  row: ApplicationDto;
  disabled: boolean;
  onMove: (row: ApplicationDto, status: BoardStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = columnOf(row.status);
  return (
    <div
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <Button
        size="sm"
        variant="outline"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled || row.status === 'IN_PROGRESS'}
        onClick={() => setOpen(!open)}
      >
        Move to… <ChevronDown size={12} />
      </Button>
      {open && (
        <ul
          role="menu"
          aria-label={'Move ' + row.job.title + ' to'}
          className="absolute z-10 mt-1 min-w-36 space-y-0.5 rounded-lg border border-border bg-card p-1 shadow-lg"
        >
          {boardColumns
            .filter((c) => c.key !== current.key)
            .map((c) => (
              <li role="none" key={c.key}>
                <button
                  type="button"
                  role="menuitem"
                  className="w-full rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    onMove(row, c.move);
                  }}
                >
                  {c.label}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

export function ApplicationBoard({
  items,
  busy,
  onMove,
  onOpen,
}: {
  items: ApplicationDto[];
  busy: boolean;
  onMove: (row: ApplicationDto, status: BoardStatus) => void;
  onOpen: (row: ApplicationDto) => void;
}) {
  return (
    <div
      className="flex gap-3 overflow-x-auto pb-3 md:grid md:grid-cols-5 md:overflow-visible"
      role="list"
      aria-label="Application board"
    >
      {boardColumns.map((column) => {
        const cards = items.filter((r) => column.statuses.includes(r.status));
        return (
          <section
            key={column.key}
            role="listitem"
            aria-label={column.label + ' column'}
            className="min-w-64 shrink-0 space-y-2 rounded-2xl border border-border bg-muted/30 p-3 md:min-w-0"
          >
            <h3 className="flex items-center justify-between text-sm font-semibold">
              {column.label}
              <Badge variant="secondary">{cards.length}</Badge>
            </h3>
            {cards.map((r) => (
              <article key={r.id} className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm shadow-sm">
                <button
                  type="button"
                  className="block w-full break-words text-left font-semibold hover:underline"
                  aria-haspopup="dialog"
                  onClick={() => onOpen(r)}
                >
                  {r.job.title}
                </button>
                {r.job.companyName && <p className="text-muted-foreground">{r.job.companyName}</p>}
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{stageAge(r)}</span>
                  {(r.status === 'FAILED' || r.status === 'NEEDS_MANUAL_ACTION') && (
                    <Badge variant="warning">
                      <AlertTriangle size={12} aria-hidden="true" />
                      {display(r.status)}
                    </Badge>
                  )}
                  <DeadlineBadge deadline={r.applicationDeadline} source={r.deadlineSource} />
                </div>
                {r.nextFollowUpAt && (
                  <p className="text-xs">
                    Follow up: <time dateTime={r.nextFollowUpAt}>{date(r.nextFollowUpAt)}</time>
                  </p>
                )}
                {r.interviewAt && (
                  <p className="text-xs">
                    Interview: <time dateTime={r.interviewAt}>{new Date(r.interviewAt).toLocaleString()}</time>
                  </p>
                )}
                <MoveMenu row={r} disabled={busy} onMove={onMove} />
              </article>
            ))}
          </section>
        );
      })}
    </div>
  );
}

const toLocal = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const toIso = (local: string) => (local ? new Date(local).toISOString() : null);

/** Notes, follow-up and interview dates for one application. */
export function TrackingPanel({
  row,
  busy,
  save,
}: {
  row: ApplicationDto;
  busy: boolean;
  save: (body: Record<string, string | null>) => void;
}) {
  const [notes, setNotes] = useState(row.notes ?? '');
  const [follow, setFollow] = useState(toLocal(row.nextFollowUpAt));
  const [interview, setInterview] = useState(toLocal(row.interviewAt));
  const [failed, setFailed] = useState(false);
  const changes: Record<string, string | null> = {};
  if (notes !== (row.notes ?? '')) changes.notes = notes;
  if (follow !== toLocal(row.nextFollowUpAt)) changes.nextFollowUpAt = toIso(follow);
  if (interview !== toLocal(row.interviewAt)) changes.interviewAt = toIso(interview);
  return (
    <section aria-label="Tracking" className="space-y-3 rounded-lg border bg-muted/30 p-4">
      <h3 className="font-semibold">Tracking</h3>
      <label className="block">
        Notes
        <textarea
          className="field min-h-20"
          maxLength={5000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          Next follow-up
          <input
            type="datetime-local"
            className="field"
            value={follow}
            onChange={(e) => setFollow(e.target.value)}
          />
        </label>
        <label className="block">
          Interview
          <input
            type="datetime-local"
            className="field"
            value={interview}
            onChange={(e) => setInterview(e.target.value)}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !Object.keys(changes).length} onClick={() => save(changes)}>
          Save tracking
        </Button>
        {row.interviewAt && (
          <Button
            variant="outline"
            onClick={() => {
              setFailed(false);
              downloadPrivate('/applications/' + row.id + '/calendar.ics', 'interview.ics').catch(() =>
                setFailed(true),
              );
            }}
          >
            <CalendarPlus size={14} />
            Add to calendar
          </Button>
        )}
      </div>
      {failed && <p role="status">Calendar download failed. Try again.</p>}
    </section>
  );
}
