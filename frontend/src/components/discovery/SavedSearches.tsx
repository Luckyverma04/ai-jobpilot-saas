import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Play, Trash2 } from 'lucide-react';
import {
  maxSavedSearches,
  SavedSearchFrequencies,
  SavedSearchQuerySchema,
  SavedSearchSchema,
  type SavedSearchDto,
  type SavedSearchQuery,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';

const frequencyLabel = { NONE: 'No emails', DAILY: 'Daily', WEEKLY: 'Weekly' } as const;

export function SavedSearches({
  filters,
  apply,
}: {
  /** Current job feed filters as a query string (without paging). */
  filters: string;
  apply: (query: SavedSearchQuery) => void;
}) {
  const user = useSession();
  const client = useQueryClient();
  const key = ['saved-searches', user?.id];
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<SavedSearchDto['frequency']>('NONE');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const list = useQuery({
    queryKey: key,
    enabled: !!user,
    queryFn: async ({ signal }) =>
      SavedSearchSchema.array().parse(await authorized('/saved-searches', 'GET', undefined, signal)),
  });
  const parsed = SavedSearchQuerySchema.safeParse(Object.fromEntries(new URLSearchParams(filters)));
  const done = () => client.invalidateQueries({ queryKey: key });
  const create = useMutation({
    mutationFn: async () =>
      authorized('/saved-searches', 'POST', {
        name: name.trim(),
        query: parsed.success ? parsed.data : {},
        frequency,
      }),
    onSuccess: async () => {
      setSaving(false);
      setName('');
      setFrequency('NONE');
      setOpen(true);
      await done();
    },
  });
  const change = useMutation({
    mutationFn: async ({ id, ...body }: { id: string; name?: string; frequency?: string }) =>
      authorized('/saved-searches/' + id, 'PATCH', body),
    onSuccess: async () => {
      setRenaming(null);
      await done();
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) => authorized('/saved-searches/' + id, 'DELETE'),
    onSuccess: done,
  });
  const items = list.data ?? [];
  const failure = create.error ?? change.error ?? remove.error;
  return (
    <section aria-label="Saved searches" className="space-y-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          aria-expanded={saving}
          disabled={!parsed.success}
          onClick={() => setSaving(!saving)}
        >
          <BellRing size={14} />
          Save this search
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          My saved searches ({items.length}/{maxSavedSearches})
        </Button>
      </div>
      {saving && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !create.isPending) create.mutate();
          }}
        >
          <label className="min-w-0 flex-1 text-sm font-medium">
            Search name
            <input
              className="field"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Remote backend roles"
            />
          </label>
          <label className="text-sm font-medium">
            Email me
            <select
              className="field"
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as typeof frequency)}
            >
              {SavedSearchFrequencies.map((f) => (
                <option key={f} value={f}>
                  {frequencyLabel[f]}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" size="sm" loading={create.isPending} disabled={!name.trim()}>
            Create saved search
          </Button>
        </form>
      )}
      {failure && (
        <p role="status" className="text-sm text-destructive">
          {failure.message}
        </p>
      )}
      {open &&
        (items.length ? (
          <ul className="space-y-2">
            {items.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 p-2.5 text-sm"
              >
                {renaming?.id === s.id ? (
                  <form
                    className="flex min-w-0 flex-1 items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (renaming.name.trim())
                        change.mutate({ id: s.id, name: renaming.name.trim() });
                    }}
                  >
                    <input
                      className="field"
                      aria-label="Saved search name"
                      maxLength={60}
                      value={renaming.name}
                      onChange={(e) => setRenaming({ id: s.id, name: e.target.value })}
                    />
                    <Button size="sm" type="submit">
                      Save name
                    </Button>
                    <Button size="sm" type="button" variant="ghost" onClick={() => setRenaming(null)}>
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <>
                    <strong className="min-w-0 flex-1 break-words">{s.name}</strong>
                    <select
                      aria-label={'Email frequency for ' + s.name}
                      className="field max-w-36"
                      value={s.frequency}
                      onChange={(e) => change.mutate({ id: s.id, frequency: e.target.value })}
                    >
                      {SavedSearchFrequencies.map((f) => (
                        <option key={f} value={f}>
                          {frequencyLabel[f]}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={'Run ' + s.name}
                      onClick={() => apply(s.query)}
                    >
                      <Play size={13} />
                      Run
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={'Rename ' + s.name}
                      onClick={() => setRenaming({ id: s.id, name: s.name })}
                    >
                      Rename
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={'Delete ' + s.name}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(s.id)}
                    >
                      <Trash2 size={13} />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {list.isError ? 'Saved searches are unavailable right now.' : 'No saved searches yet.'}
          </p>
        ))}
    </section>
  );
}
