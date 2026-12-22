import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, MessageSquareText } from 'lucide-react';
import {
  ChannelJobSchema,
  ChannelPreviewResultSchema,
  ChannelPublishResultSchema,
  type ChannelPreviewItemDto,
} from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

type Row = ChannelPreviewItemDto & { selected: boolean; open: boolean };
const labels = {
  READY: ['Ready', 'success'],
  NEEDS_DETAILS: ['Needs details', 'warning'],
  DUPLICATE: ['Already listed', 'secondary'],
  CLOSED: ['Closed', 'secondary'],
} as const;
const fields = [
  ['title', 'Job title', 240],
  ['companyName', 'Company', 160],
  ['location', 'Location (optional)', 240],
  ['applyUrl', 'Application link', 4096],
] as const;

const jobOf = (row: Row) =>
  ChannelJobSchema.safeParse({
    title: row.title,
    companyName: row.companyName,
    location: row.location?.trim() || null,
    description: row.description,
    applyUrl: row.applyUrl,
    postedAt: row.postedAt,
    applicationDeadline: row.applicationDeadline,
  });

/** Admin tool: turn pasted channel messages into reviewed listings that every user can see. */
export function ChannelPostsPanel() {
  const client = useQueryClient();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const preview = useMutation({
    mutationFn: async () =>
      ChannelPreviewResultSchema.parse(
        await authorized('/job-sources/channel-posts/preview', 'POST', { text }),
      ),
    onSuccess: ({ items }) =>
      setRows(
        items.map((item) => ({
          ...item,
          selected: item.status === 'READY' && item.riskLevel !== 'HIGH',
          open: item.status === 'NEEDS_DETAILS',
        })),
      ),
  });
  const selected = rows.filter((row) => row.selected);
  const incomplete = selected.filter((row) => !jobOf(row).success);
  const publish = useMutation({
    mutationFn: async () =>
      ChannelPublishResultSchema.parse(
        await authorized('/job-sources/channel-posts/publish', 'POST', {
          jobs: selected.map((row) => jobOf(row).data),
        }),
      ),
    onSuccess: async () => {
      setRows((current) => current.filter((row) => !row.selected));
      setText('');
      preview.reset();
      await Promise.all(
        ['job-sources', 'jobs'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
  const busy = preview.isPending || publish.isPending;
  const change = (index: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <section
      aria-label="Add jobs from channel posts"
      className="rounded-2xl border border-border bg-card p-5 shadow-sm"
    >
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <MessageSquareText size={16} />
        </span>
        <div>
          <h2 className="text-lg font-semibold text-foreground">Add jobs from channel posts</h2>
          <p className="text-sm text-muted-foreground">
            Paste messages from WhatsApp or any other channel. Nothing is published until you approve
            it.
          </p>
        </div>
      </div>
      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          publish.reset();
          preview.mutate();
        }}
      >
        <label className="block text-sm font-medium text-foreground">
          Channel messages
          <textarea
            className="field"
            rows={6}
            required
            maxLength={50000}
            readOnly={busy}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste one or more posts, including their links"
          />
        </label>
        <Button loading={preview.isPending} disabled={busy || !text.trim()}>
          {preview.isPending ? 'Reading links…' : 'Find jobs'}
        </Button>
      </form>
      {(preview.error ?? publish.error) && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {(preview.error ?? publish.error)?.message}
        </p>
      )}
      {publish.data && (
        <p
          role="status"
          className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700 dark:text-emerald-300"
        >
          {publish.data.added} added · {publish.data.refreshed} refreshed · {publish.data.skipped}{' '}
          skipped as duplicate or closed
        </p>
      )}
      {rows.length > 0 && (
        <div className="mt-5 space-y-3">
          {preview.data && (preview.data.ignoredLinks > 0 || preview.data.omittedLinks > 0) && (
            <p className="text-sm text-muted-foreground">
              {preview.data.ignoredLinks > 0 &&
                `${preview.data.ignoredLinks} channel, social or invalid links ignored. `}
              {preview.data.omittedLinks > 0 &&
                `${preview.data.omittedLinks} links are over the limit. Paste them again separately.`}
            </p>
          )}
          <ul className="space-y-3">
            {rows.map((row, i) => (
              <li key={i} className="rounded-xl border border-border bg-background p-4 text-sm">
                <div className="flex flex-wrap items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1 accent-primary"
                    aria-label={'Publish ' + (row.title || row.applyUrl)}
                    checked={row.selected}
                    disabled={busy}
                    onChange={(e) =>
                      change(i, {
                        selected: e.target.checked,
                        open: row.open || (e.target.checked && !jobOf(row).success),
                      })
                    }
                  />
                  <div className="min-w-0 grow basis-56 space-y-1">
                    <strong className="break-words text-foreground">
                      {row.title || 'Untitled job'}
                    </strong>
                    <p className="text-muted-foreground">
                      {[row.companyName || 'Company missing', row.location]
                        .filter(Boolean)
                        .join(' · ')}{' '}
                      ·{' '}
                      {row.postedAt
                        ? 'Posted ' + new Date(row.postedAt).toLocaleDateString()
                        : 'Posting date not provided'}
                    </p>
                    {row.message && <p className="text-muted-foreground">{row.message}</p>}
                    {(row.riskLevel === 'HIGH' || row.riskLevel === 'MEDIUM') && (
                      <p className="flex items-start gap-1.5 text-destructive">
                        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                        <span>Possible scam: {row.riskReasons.join('; ')}</span>
                      </p>
                    )}
                  </div>
                  <Badge variant={labels[row.status][1]}>{labels[row.status][0]}</Badge>
                  <a
                    className="font-medium text-primary underline"
                    href={/^https:\/\//i.test(row.applyUrl) ? row.applyUrl : undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open page
                  </a>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-expanded={row.open}
                    onClick={() => change(i, { open: !row.open })}
                  >
                    {row.open ? 'Hide details' : 'Edit details'}
                  </Button>
                </div>
                {row.open && (
                  <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
                    {row.postText && (
                      <p className="whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
                        {row.postText}
                      </p>
                    )}
                    {fields.map(([name, label, max]) => (
                      <label key={name} className="font-medium text-foreground">
                        {label}
                        <input
                          className="field"
                          maxLength={max}
                          readOnly={busy}
                          value={row[name] ?? ''}
                          onChange={(e) => change(i, { [name]: e.target.value })}
                        />
                      </label>
                    ))}
                    <label className="font-medium text-foreground sm:col-span-2">
                      Description (at least 30 characters)
                      <textarea
                        className="field"
                        rows={5}
                        maxLength={30000}
                        readOnly={busy}
                        value={row.description}
                        onChange={(e) => change(i, { description: e.target.value })}
                      />
                    </label>
                    <p className="text-xs text-muted-foreground sm:col-span-2">
                      Every user will see this. For LinkedIn, Naukri and similar sites, write a short
                      summary in your own words instead of copying their text.
                    </p>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              loading={publish.isPending}
              disabled={busy || !selected.length || incomplete.length > 0}
              onClick={() => publish.mutate()}
            >
              Publish {selected.length} {selected.length === 1 ? 'job' : 'jobs'}
            </Button>
            {incomplete.length > 0 && (
              <p className="text-sm text-destructive">
                {incomplete.length} selected {incomplete.length === 1 ? 'job needs' : 'jobs need'} a
                title, company, valid link and description.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
