import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminAnalyticsFunnelSchema, AdminRetentionReportSchema } from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatCohortTotal } from '@/utils/cohortTotals';

type AdminCohortRow = {
  id: string;
  code: string;
  name: string;
  institution: string;
  memberCount: number;
  privacyThreshold: number;
  meetsThreshold: boolean;
  totals: {
    totalResumesUploaded: number;
    totalApplicationsSubmitted: number;
    totalInterviewSessions: number;
  } | null;
  totalsRounded: true;
};

export function AdminGrowthFunnelCard() {
  const qc = useQueryClient();
  const [days, setDays] = useState(30);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('');

  const funnelQuery = useQuery({
    queryKey: ['admin', 'analytics', 'funnel', days],
    queryFn: async () =>
      AdminAnalyticsFunnelSchema.parse(await authorized(`/admin/analytics/funnel?days=${days}`)),
  });

  const retentionQuery = useQuery({
    queryKey: ['admin', 'analytics', 'retention'],
    queryFn: async () =>
      AdminRetentionReportSchema.parse(await authorized('/admin/analytics/retention?weeks=8')),
  });

  const cohortsQuery = useQuery({
    queryKey: ['admin', 'cohorts'],
    queryFn: async () => (await authorized('/cohorts/admin')) as AdminCohortRow[],
  });

  const createCohort = useMutation({
    mutationFn: async () =>
      authorized('/cohorts/admin', 'POST', {
        code: code.trim().toUpperCase(),
        name: name.trim(),
        institution: institution.trim(),
      }),
    onSuccess: () => {
      setCode('');
      setName('');
      setInstitution('');
      void qc.invalidateQueries({ queryKey: ['admin', 'cohorts'] });
    },
  });

  const funnel = funnelQuery.data;
  const retention = retentionQuery.data;

  return (
    <div className="space-y-5">
      <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-foreground">
              Consent-gated Path Views &amp; Signup Funnel
            </h2>
            <p className="text-xs text-muted-foreground">
              Anonymous opted-in counters only (zero user IDs, IPs, or query strings; pruned after
              90 days).
            </p>
          </div>
          <label className="text-xs text-muted-foreground">
            Window
            <select
              aria-label="Analytics funnel window"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="field ml-2 inline-block w-28"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
            </select>
          </label>
        </div>

        {funnel && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
              <div className="rounded-xl border border-border bg-muted/40 p-3">
                <span className="text-muted-foreground">Signup starts</span>
                <strong className="mt-1 block text-xl tabular-nums text-foreground">
                  {funnel.funnel.signupStart}
                </strong>
              </div>
              <div className="rounded-xl border border-border bg-muted/40 p-3">
                <span className="text-muted-foreground">Signups completed</span>
                <strong className="mt-1 block text-xl tabular-nums text-foreground">
                  {funnel.funnel.signupComplete}
                </strong>
              </div>
              <div className="rounded-xl border border-border bg-muted/40 p-3">
                <span className="text-muted-foreground">First match</span>
                <strong className="mt-1 block text-xl tabular-nums text-foreground">
                  {funnel.funnel.firstMatch}
                </strong>
              </div>
              <div className="rounded-xl border border-border bg-muted/40 p-3">
                <span className="text-muted-foreground">First application</span>
                <strong className="mt-1 block text-xl tabular-nums text-foreground">
                  {funnel.funnel.firstApplication}
                </strong>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Top viewed paths ({funnel.totalEvents} opted-in events)
              </h3>
              {funnel.topPaths.length === 0 ? (
                <p className="text-xs text-muted-foreground">No opted-in path events recorded yet.</p>
              ) : (
                <ul className="divide-y divide-border rounded-xl border border-border text-xs">
                  {funnel.topPaths.map((p) => (
                    <li key={p.path} className="flex items-center justify-between px-3 py-2">
                      <code className="text-foreground">{p.path}</code>
                      <Badge variant="secondary">{p.views}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </section>

      <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div>
          <h2 className="text-base font-bold text-foreground">Campus Cohorts</h2>
          <p className="text-xs text-muted-foreground">
            Create placement cohorts. Group totals unlock once at least 5 students consent and join,
            and are rounded down to protect individuals.
          </p>
        </div>

        <form
          className="grid gap-3 sm:grid-cols-4 items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim() && name.trim() && institution.trim()) createCohort.mutate();
          }}
        >
          <label className="text-xs text-muted-foreground">
            Code (6+ characters)
            <input
              value={code}
              placeholder="IITD-2027"
              minLength={6}
              maxLength={24}
              className="field mt-1 uppercase"
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Cohort name
            <input
              value={name}
              placeholder="CSE Batch 2027"
              maxLength={120}
              className="field mt-1"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Institution
            <input
              value={institution}
              placeholder="IIT Delhi"
              maxLength={120}
              className="field mt-1"
              onChange={(e) => setInstitution(e.target.value)}
            />
          </label>
          <Button
            type="submit"
            loading={createCohort.isPending}
            disabled={!code.trim() || !name.trim() || !institution.trim()}
          >
            Create cohort
          </Button>
        </form>
        {createCohort.isError && (
          <p role="alert" className="text-xs text-destructive">
            {createCohort.error.message}
          </p>
        )}

        {cohortsQuery.data && cohortsQuery.data.length > 0 && (
          <div className="divide-y divide-border rounded-xl border border-border text-xs">
            {cohortsQuery.data.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div>
                  <strong className="text-foreground">{c.name}</strong> · {c.institution} (
                  <code>{c.code}</code>)
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline">
                    {c.memberCount} member{c.memberCount === 1 ? '' : 's'}
                  </Badge>
                  {c.totals ? (
                    <span className="text-muted-foreground">
                      CVs {formatCohortTotal(c.totals.totalResumesUploaded)} · Apps{' '}
                      {formatCohortTotal(c.totals.totalApplicationsSubmitted)} · Mocks{' '}
                      {formatCohortTotal(c.totals.totalInterviewSessions)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Totals hidden (&lt;5 members)</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      {retention && (
        <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
          <div>
            <h2 className="text-base font-bold text-foreground">
              Retention cohorts &amp; email outcomes
            </h2>
            <p className="text-xs text-muted-foreground">
              Weekly signup cohort D1/D7/D30 retention and aggregate 30-day delivery/outcome counts
              (no user identifiers).
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <span className="text-muted-foreground">Outcome updates (30d)</span>
              <strong className="mt-1 block text-xl tabular-nums text-foreground">
                {retention.totals.outcomeUpdates}
              </strong>
            </div>
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <span className="text-muted-foreground">Daily digests (30d)</span>
              <strong className="mt-1 block text-xl tabular-nums text-foreground">
                {retention.totals.dailyEmailsSent}
              </strong>
            </div>
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <span className="text-muted-foreground">Weekly recaps (30d)</span>
              <strong className="mt-1 block text-xl tabular-nums text-foreground">
                {retention.totals.weeklyEmailsSent}
              </strong>
            </div>
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <span className="text-muted-foreground">Unsubscribes (30d)</span>
              <strong className="mt-1 block text-xl tabular-nums text-foreground">
                {retention.totals.unsubscribes}
              </strong>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-2 pr-3">Cohort week</th>
                  <th className="py-2 pr-3 text-right">Signups</th>
                  <th className="py-2 pr-3 text-right">D1</th>
                  <th className="py-2 pr-3 text-right">D7</th>
                  <th className="py-2 text-right">D30</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {retention.cohorts.map((c) => (
                  <tr key={c.weekKey}>
                    <td className="py-2 pr-3 font-mono">
                      {c.weekKey} ({c.weekStart})
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{c.signups}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {c.d1Pct !== null ? `${c.d1Pct}% (${c.d1Count}/${c.d1Eligible})` : '—'}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {c.d7Pct !== null ? `${c.d7Pct}% (${c.d7Count}/${c.d7Eligible})` : '—'}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {c.d30Pct !== null ? `${c.d30Pct}% (${c.d30Count}/${c.d30Eligible})` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export default AdminGrowthFunnelCard;
