import { useMutation, useQueryClient } from '@tanstack/react-query';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';
import {
  CuratedResultSchema,
  ImportJobSchema,
  ImportResultSchema,
  JobSyncSummarySchema,
} from '@jobpilot/shared';
export function ImportJobs() {
  const client = useQueryClient();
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
      let count = 0;
      const skipped = [];
      for (const board of boards) {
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
      await Promise.all(
        ['job-sources', 'jobs', 'matches', 'workflow'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Find roles in India and worldwide</h2>
          <p className="text-sm text-muted-foreground">
            Sync GitLab, JumpCloud, Linear and Freshworks.
          </p>
        </div>
        <Button disabled={run.isPending} onClick={() => run.mutate(null)}>
          Add Popular Tech Boards
        </Button>
      </div>
      <details className="border-t pt-3">
        <summary className="cursor-pointer text-sm font-semibold text-primary">
          Import a private job description
        </summary>
        <form
          className="mt-4 grid gap-3 text-sm sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate(new FormData(e.currentTarget));
          }}
        >
          {(['title', 'companyName', 'location', 'applyUrl'] as const).map((name, i) => (
            <label key={name}>
              {['Job title', 'Company', 'Location (optional)', 'Public application URL'][i]}
              <input
                className="field"
                name={name}
                required={i !== 2}
                type={i === 3 ? 'url' : 'text'}
                maxLength={[240, 160, 240, 4096][i]}
              />
            </label>
          ))}
          <label className="sm:col-span-2">
            Full job description
            <textarea className="field" name="description" rows={5} required maxLength={150000} />
          </label>
          <label>
            <input type="checkbox" name="bookmark" defaultChecked /> Save to shortlist
          </label>
          <label>
            <input type="checkbox" name="match" /> Calculate match now
          </label>
          <Button disabled={run.isPending}>Import job</Button>
          <p className="text-muted-foreground">
            Only you can see this listing. We use the text you paste here.
          </p>
        </form>
      </details>
      {run.isPending && (
        <p role="status">{run.variables ? 'Importing…' : 'Syncing four boards…'}</p>
      )}
      {run.isError && (
        <p role="alert" className="text-sm text-red-800">
          {run.error.message}
        </p>
      )}
      {run.data && (
        <p role="status" className="text-sm font-medium">
          {run.data}
        </p>
      )}
    </section>
  );
}
