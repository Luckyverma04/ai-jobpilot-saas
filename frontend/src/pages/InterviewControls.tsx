import { ToolDrawer } from '@/components/ToolDrawer';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import { Loader } from '@/components/ui/Loader';
type Tier = Record<string, number>;
type Policy = Record<string, boolean | number | string | Tier>;
type Panel = {
  effective: Record<string, number | boolean>;
  pending: number;
  policy: Policy;
  sessions: number;
  evaluations: number;
  failures: number;
  lastFailure: string | null;
  usage: Array<{
    vendor: string;
    pool: string;
    reservedCount: number;
    failureCount: number;
  }>;
  shared: Array<{ id: string; title: string }>;
  providers: string[];
};
const endpoint = '/interview/admin';
export function InterviewControls() {
  const user = useSession(),
    qc = useQueryClient();
  const data = useQuery({
    queryKey: ['interview-controls', user?.id],
    retry: false,
    enabled: !!user?.isAdmin,
    queryFn: async () =>
      z
        .object({
          effective: z.record(z.string(), z.union([z.number(), z.boolean()])),
          pending: z.number(),
          policy: z.record(
            z.string(),
            z.union([z.string(), z.boolean(), z.number(), z.record(z.string(), z.number())]),
          ),
          sessions: z.number(),
          evaluations: z.number(),
          failures: z.number(),
          lastFailure: z.string().nullable(),
          providers: z.array(z.string()),
          usage: z.array(
            z.object({
              vendor: z.string(),
              pool: z.string(),
              reservedCount: z.number(),
              failureCount: z.number(),
            }),
          ),
          shared: z.array(z.object({ id: z.string(), title: z.string() })),
        })
        .parse(await authorized(endpoint)) satisfies Panel,
  });
  const save = useMutation({
    mutationFn: (policy: Policy | string) =>
      typeof policy === 'string'
        ? authorized(endpoint + '/shared/' + policy, 'DELETE')
        : authorized(endpoint, 'PATCH', policy),
    onSuccess: async () => {
      await Promise.all([data.refetch(), qc.invalidateQueries({ queryKey: ['interview'] })]);
    },
  });
  if (!data.data)
    return data.isError ? (
      <button onClick={() => void data.refetch()}>Retry interview controls</button>
    ) : (
      <Loader label="Loading interview controls…" />
    );
  const d = data.data;
  const fields = (obj: Policy, prefix = '') =>
    Object.entries(obj)
      .filter(([, v]) => typeof v !== 'object' && typeof v !== 'string')
      .map(([name, v]) => (
        <label
          key={name}
          className="flex items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/10 p-3 text-foreground"
        >
          {name.replace(/[A-Z]/g, (x) => ' ' + x.toLowerCase())}
          {typeof v === 'boolean' ? (
            <input type="checkbox" name={prefix + name} defaultChecked={v} />
          ) : (
            <input
              type="number"
              className="w-20 rounded border border-input bg-background p-1 text-foreground"
              name={prefix + name}
              defaultValue={Number(v)}
              required
              min={0}
              max={10000}
            />
          )}
        </label>
      ));
  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5 text-sm shadow-sm backdrop-blur-md">
      <h2 className="text-xl font-bold">Interview controls</h2>
      <p>
        {d.sessions} sessions · {d.evaluations} assessments · {d.failures} failed operations ·{' '}
        {d.pending} unresolved · Last failure {d.lastFailure ?? 'none'}
      </p>
      <ToolDrawer title="Effective server settings" label={<>Effective server settings</>}>
        {Object.entries(d.effective).map(([k, v]) => (
          <p key={k}>
            {k} · {String(v)}
          </p>
        ))}
      </ToolDrawer>
      <p>
        Environment provider priority · {d.providers.join(', ') || 'Automatic'}. Check availability
        in AI controls.
      </p>
      {d.usage.map((u) => (
        <p key={u.vendor + u.pool}>
          {u.vendor} · {u.pool} · {u.reservedCount} reserved · {u.failureCount} failed
        </p>
      ))}
      <p>
        Clear Enabled to pause Interview Prep immediately for new requests. Environment switches and
        server limits always take precedence. Daily AI counts operations across all plans. Provider
        retries also consume provider budgets.
      </p>
      <form
        key={data.dataUpdatedAt}
        onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          const values = new FormData(event.currentTarget),
            policy = structuredClone(d.policy);
          for (const [k, v] of Object.entries(policy)) {
            if (typeof v === 'object') {
              for (const field of Object.keys(v)) v[field] = Number(values.get(k + field));
            } else
              policy[k] =
                typeof v === 'string'
                  ? String(values.get(k))
                  : typeof v === 'boolean'
                    ? values.has(k)
                    : Number(values.get(k));
          }
          save.mutate(policy);
        }}
      >
        <fieldset disabled={save.isPending} className="space-y-3">
          <div className="grid gap-2 md:grid-cols-3">{fields(d.policy)}</div>
          {['FREE', 'PRO', 'SCALE'].map((k) => (
            <ToolDrawer key={k} title="Plan allowances" label={<>{k} allowances</>}>
              <div className="grid gap-2 md:grid-cols-3">{fields(d.policy[k] as Tier, k)}</div>
            </ToolDrawer>
          ))}
          <label className="block">
            Public practice questions · one per line. Never include private candidate data.
            <textarea
              className="block w-full rounded border p-2"
              name="prompts"
              maxLength={6000}
              defaultValue={String(d.policy.prompts ?? '')}
            />
          </label>
          <div className="save-strip">
            <button className="rounded-lg bg-primary px-4 py-2 text-primary-foreground">
              {save.isPending ? 'Saving…' : 'Save interview policy'}
            </button>
          </div>
        </fieldset>
      </form>
      {save.isError && <p role="alert">Update failed. Check limits and permissions.</p>}
      {save.isSuccess && <p role="status">Updated</p>}
      <h3 className="font-bold">Approved learning resources</h3>
      <a className="underline" href="/interview/library">
        Manage resources in Library
      </a>
      {d.shared.map((x) => (
        <p key={x.id}>
          {x.title}{' '}
          <button className="underline" disabled={save.isPending} onClick={() => save.mutate(x.id)}>
            Unpublish
          </button>
        </p>
      ))}
    </section>
  );
}
