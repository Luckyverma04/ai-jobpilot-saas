import { ActivityPanel } from '@/components/ActivityPanel';
import { Loader } from '@/components/ui/Loader';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import {
  AdminPageSchema,
  AdminOverviewSchema,
  AccessSchema,
  type AdminUserDto,
} from '@jobpilot/shared';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
function Account({ row }: { row: AdminUserDto }) {
  const user = useSession(),
    client = useQueryClient();
  const change = useMutation({
    mutationFn: async (value: unknown) =>
      authorized('/admin/users/' + row.id + '/access', 'PATCH', AccessSchema.parse(value)),
    onSuccess: () => client.invalidateQueries(),
  });
  const suspended = row.accountStatus === 'SUSPENDED';
  return (
    <article className="space-y-3 rounded-xl border bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="break-all">{row.email}</strong>
        <Badge>{row.planCode}</Badge>
        {row.complimentary && <Badge variant="success">Complimentary</Badge>}
        {suspended && <Badge variant="destructive">Suspended</Badge>}
      </div>
      <p className="text-sm text-slate-700">
        {row.fullName} · {row.aiCreditsRemaining} AI credits · {row.dailyApplicationsUsed}/
        {row.maxApplicationsPerDay} today · {row.applicationCount} applications
      </p>
      <fieldset disabled={change.isPending} className="flex min-w-0 flex-wrap gap-2">
        {['PRO', 'SCALE', 'FREE'].map((planCode) => (
          <Button
            key={planCode}
            variant="outline"
            size="sm"
            onClick={() => change.mutate({ planCode })}
          >
            {planCode === 'FREE' ? 'Reset to FREE' : 'Grant Free ' + planCode}
          </Button>
        ))}
        <Button size="sm" onClick={() => change.mutate({ addCredits: 100 })}>
          +100 Credits
        </Button>
        {user?.id !== row.id && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (suspended || window.confirm('Suspend ' + row.email + ' and sign them out?'))
                change.mutate({ accountStatus: suspended ? 'ACTIVE' : 'SUSPENDED' });
            }}
          >
            {suspended ? 'Activate' : 'Suspend'}
          </Button>
        )}
      </fieldset>
      <details>
        <summary className="cursor-pointer text-sm text-primary">
          Set credit balance or daily limit
        </summary>
        <form
          className="mt-2 flex flex-wrap items-end gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const patch = Object.fromEntries(
              [...data].filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]),
            );
            if (Object.keys(patch).length) change.mutate(patch);
          }}
        >
          <label>
            Credits
            <input
              className="field"
              type="number"
              min="0"
              max="1000000"
              name="aiCreditsRemaining"
            />
          </label>
          <label>
            Applications per day
            <input
              className="field"
              type="number"
              min="1"
              max="1000"
              name="maxApplicationsPerDay"
            />
          </label>
          <Button loading={change.isPending}>Save limits</Button>
          <Button
            type="button"
            variant="outline"
            disabled={change.isPending}
            onClick={() => change.mutate({ maxApplicationsPerDay: null })}
          >
            Use plan limit
          </Button>
        </form>
      </details>
      {change.isError && <p role="alert">Could not update access. Refresh and try again.</p>}
      {change.isSuccess && (
        <p role="status" className="text-sm text-emerald-800">
          Access updated
        </p>
      )}
    </article>
  );
}
export default function AdminPage() {
  const [search, setSearch] = useState(''),
    [plan, setPlan] = useState(''),
    [page, setPage] = useState(1);
  const user = useSession(),
    key = ['admin', user?.id];
  const overview = useQuery({
    queryKey: [...key, 'overview'],
    queryFn: async () => AdminOverviewSchema.parse(await authorized('/admin/overview')),
  });
  const list = useQuery({
    queryKey: [...key, search, plan, page],
    queryFn: async () =>
      AdminPageSchema.parse(
        await authorized(
          '/admin/users?' +
            new URLSearchParams({
              search,
              page: String(page),
              ...(plan ? { planCode: plan } : {}),
            }),
        ),
      ),
  });
  const o = overview.data,
    d = list.data;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="text-2xl font-bold">Manage access</h1>
      {o && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {Object.entries({
            Users: o.totalUsers,
            Pro: o.proUsers,
            Scale: o.scaleUsers,
            Complimentary: o.complimentaryUsers,
            Applications: o.totalApplications,
          }).map(([label, value]) => (
            <div className="rounded-xl border bg-white p-3 text-sm" key={label}>
              {label}
              <strong className="block text-xl">{value}</strong>
            </div>
          ))}
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(String(new FormData(e.currentTarget).get('search')));
          setPage(1);
        }}
      >
        <label className="min-w-0 flex-1">
          Name or email
          <input className="field" name="search" maxLength={160} />
        </label>
        <select
          aria-label="Filter by plan"
          className="field sm:w-36"
          value={plan}
          onChange={(e) => {
            setPlan(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All plans</option>
          {['FREE', 'PRO', 'SCALE'].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <Button>Search</Button>
      </form>
      {overview.isLoading && <Loader label="Loading account overview…" />}
      {(overview.isError || list.isError) && (
        <p role="alert">Could not load account data. Refresh and try again.</p>
      )}
      {list.isPending && <Loader label="Loading users…" />}
      {d && (
        <>
          {!d.total && <p>No users found. Try another name or plan.</p>}
          {d.items.map((row) => (
            <Account key={row.id} row={row} />
          ))}
          <div className="flex items-center gap-3">
            <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            Page {page}
            <Button disabled={page * d.limit >= d.total} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        </>
      )}
      <ActivityPanel />
    </div>
  );
}
