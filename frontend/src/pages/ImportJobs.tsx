import { track } from '@/components/Workspace';
import { Loader } from '@/components/ui/Loader';
import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Compass, Globe, Search, Sparkles } from 'lucide-react';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import {
  CuratedResultSchema,
  ImportJobSchema,
  ImportPreviewResultSchema,
  ImportResultSchema,
  JobSyncSummarySchema,
  QuickSearchJobsSchema,
  QuickSearchResultSchema,
} from '@jobpilot/shared';

export function ImportJobs() {
  const user = useSession();
  const client = useQueryClient();
  const importForm = useRef<HTMLFormElement>(null);
  const preview = useMutation({
    mutationFn: async (url: string) =>
      ImportPreviewResultSchema.parse(await authorized('/jobs/import-preview', 'POST', { url })),
    onSuccess: (data) => {
      const el = importForm.current;
      if (!el) return;
      const setVal = (name: string, value: string) => {
        const input = el.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
        if (input) input.value = value;
      };
      setVal('title', data.title);
      setVal('companyName', data.companyName);
      setVal('location', data.location ?? '');
      setVal('description', data.description);
      setVal('applyUrl', data.applyUrl);
    },
  });
  const quick = useMutation({
    mutationFn: async (form: FormData) => {
      const parsed = QuickSearchJobsSchema.safeParse({
        role: form.get('role'),
        location: String(form.get('location') || '').trim() || undefined,
        autoMatch: true,
      });
      if (!parsed.success) throw Error('Enter a target role to search and match.');
      return QuickSearchResultSchema.parse(
        await authorized('/jobs/quick-search', 'POST', parsed.data),
      );
    },
    onSettled: async () => {
      setProgress('Refreshing results…');
      await Promise.all(
        ['dashboard', 'job-sources', 'jobs', 'matches', 'workflow'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  const [progress, setProgress] = useState('');
  const run = useMutation({
    mutationFn: async (form: FormData | null) => {
      if (form) {
        const input = ImportJobSchema.safeParse({
          ...Object.fromEntries(form),
          bookmark: form.has('bookmark'),
          match: form.has('match'),
        });
        if (!input.success)
          throw Error('Check the title, company, public HTTPS link and description.');
        const result = ImportResultSchema.parse(
          await authorized('/jobs/import', 'POST', input.data),
        );
        return (
          result.warning ||
          'Private job imported.' +
            (result.saved ? ' Saved to your shortlist.' : '') +
            (result.matched ? ' See Matches for your score.' : '')
        );
      }
      const { boards } = CuratedResultSchema.parse(
        await authorized('/jobs/sources/seed-curated', 'POST', {}),
      );
      if (!user?.isAdmin) {
        return (
          boards.length +
          ' popular tech boards linked to your workspace. Use quick search above or browse Job feed.'
        );
      }
      let count = 0;
      const skipped = [];
      for (const [index, board] of boards.entries()) {
        setProgress(`Syncing ${board.name} (${index + 1}/${boards.length})…`);
        try {
          if (!board.active) {
            skipped.push(board.name);
            continue;
          }
          const row = JobSyncSummarySchema.parse(
            await authorized('/job-sources/' + board.id + '/sync', 'POST'),
          );
          if (row.errors.length) skipped.push(board.name);
          else count += row.fetchedCount;
        } catch {
          skipped.push(board.name);
        }
      }
      return (
        count +
        ' listings fetched.' +
        (skipped.length
          ? ' Check Sources for inactive, busy or failed boards · ' + skipped.join(', ')
          : '')
      );
    },
    onSettled: async () => {
      setProgress('Refreshing results…');
      await Promise.all(
        ['dashboard', 'job-sources', 'jobs', 'matches', 'workflow'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  return (
    <section className="space-y-4 rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/70 via-white to-violet-50/50 p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <Globe size={18} />
          </span>
          <div>
            <h2 className="font-semibold text-slate-900">Find roles in India and worldwide</h2>
            <p className="text-sm text-muted-foreground">
              One-click sync for GitLab, Stripe, CRED, Linear, Freshworks, The Muse, and remote tech
              feeds.
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          className="border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50"
          loading={run.isPending && !run.variables}
          disabled={run.isPending || quick.isPending || preview.isPending}
          onClick={() => {
            setProgress('');
            track('sync');
            run.mutate(null);
          }}
        >
          <Sparkles size={15} />
          Add Popular Tech Boards
        </Button>
      </div>
      <form
        aria-label="Quick search by role"
        className="grid items-end gap-3 border-t border-indigo-100 pt-4 sm:grid-cols-[2fr_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (preview.isPending || run.isPending || quick.isPending) return;
          track('search');
          track('match');
          quick.mutate(new FormData(e.currentTarget));
        }}
      >
        <label className="text-sm font-medium text-slate-800">
          Quick role search
          <input
            aria-label="Quick role search"
            className="field"
            name="role"
            required
            maxLength={160}
            placeholder="e.g., Full Stack developer, SDE, Applied AI"
          />
        </label>
        <label className="text-sm font-medium text-slate-800">
          Preferred location (optional)
          <input
            aria-label="Preferred location (optional)"
            className="field"
            name="location"
            maxLength={160}
            placeholder="Remote, Bengaluru, London…"
          />
        </label>
        <Button
          type="submit"
          className="bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm hover:from-indigo-500 hover:to-violet-500"
          loading={quick.isPending}
          disabled={quick.isPending || run.isPending || preview.isPending}
        >
          <Search size={15} />
          {quick.isPending ? 'Searching & matching…' : 'Find & Match Jobs'}
        </Button>
      </form>
      {quick.isError && (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {quick.error.message}
        </p>
      )}
      {quick.data && (
        <p
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-sm font-medium text-emerald-900"
        >
          {quick.data.discoveredCount} matching jobs found · {quick.data.matchedJobsCount} matched
          {quick.data.syncedSources > 0
            ? ' · ' + quick.data.syncedSources + ' boards synced'
            : ''}.{' '}
          <a className="font-semibold text-indigo-700 underline" href="/matches">
            View matches
          </a>
          {quick.data.syncWarnings[0] ? ' · ' + quick.data.syncWarnings[0] : ''}
        </p>
      )}
      <details className="border-t border-indigo-100 pt-3">
        <summary className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-indigo-700 hover:text-indigo-800">
          <Compass size={15} />
          Import a private job description
        </summary>
        <form
          ref={importForm}
          className="mt-4 grid gap-3 rounded-xl border bg-white p-4 text-sm sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (preview.isPending || run.isPending || quick.isPending) return;
            track('import');
            run.mutate(new FormData(e.currentTarget));
          }}
        >
          {(['title', 'companyName', 'location', 'applyUrl'] as const).map((name, i) => (
            <label key={name} className="font-medium text-slate-800">
              {['Job title', 'Company', 'Location (optional)', 'Public application URL'][i]}
              <input
                readOnly={preview.isPending || run.isPending}
                className="field"
                name={name}
                required={i !== 2}
                type={i === 3 ? 'url' : 'text'}
                maxLength={[240, 160, 240, 4096][i]}
              />
            </label>
          ))}
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={preview.isPending}
              disabled={preview.isPending || run.isPending || quick.isPending}
              onClick={() => {
                const url = (
                  importForm.current?.elements.namedItem('applyUrl') as HTMLInputElement | null
                )?.value?.trim();
                if (url) preview.mutate(url);
              }}
            >
              {preview.isPending ? 'Fetching details…' : 'Auto-fill from public URL'}
            </Button>
            <span className="text-xs text-muted-foreground">
              For LinkedIn, Naukri, Wellfound, Instahyre or Foundit, paste the JD directly below.
            </span>
          </div>
          {preview.isError && (
            <p role="alert" className="text-xs text-rose-700 sm:col-span-2">
              {preview.error.message}
            </p>
          )}
          <label className="font-medium text-slate-800 sm:col-span-2">
            Full job description
            <textarea
              readOnly={preview.isPending || run.isPending}
              className="field"
              name="description"
              rows={5}
              required
              maxLength={150000}
            />
          </label>
          <label className="flex items-center gap-2 font-medium text-slate-700">
            <input type="checkbox" className="accent-indigo-600" name="bookmark" defaultChecked />{' '}
            Save to shortlist
          </label>
          <label className="flex items-center gap-2 font-medium text-slate-700">
            <input type="checkbox" className="accent-indigo-600" name="match" /> Calculate match now
          </label>
          <Button
            loading={run.isPending && !!run.variables}
            disabled={run.isPending || preview.isPending || quick.isPending}
          >
            Import job
          </Button>
          <p className="self-center text-xs text-muted-foreground">
            Only you can see this listing. We use the text you paste here.
          </p>
        </form>
      </details>
      {run.isPending && (
        <p role="status" className="text-sm text-indigo-700">
          <Loader label={run.variables ? 'Importing…' : progress || 'Syncing popular boards…'} />
        </p>
      )}
      {run.isError && (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {run.error.message}
        </p>
      )}
      {run.data && (
        <p
          role="status"
          className="rounded-lg border border-indigo-200 bg-white px-3 py-2 text-sm font-medium text-slate-800"
        >
          {run.data}
        </p>
      )}
    </section>
  );
}
