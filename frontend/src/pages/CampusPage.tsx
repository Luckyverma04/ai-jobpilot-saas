import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { COHORT_MIN_GROUP_SIZE, CohortMembershipViewSchema } from '@jobpilot/shared';
import { GraduationCap, ShieldAlert, Users } from 'lucide-react';
import { authorized, useSession } from '@/api/client';
import { formatCohortTotal } from '@/utils/cohortTotals';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Section, StatCard } from '@/components/ui/PagePrimitives';
import { LoadingCards } from '@/components/ui/Loader';
import { ErrorState } from '@/components/ui/States';

export function CampusPage() {
  const user = useSession();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [consent, setConsent] = useState(false);

  const cohortQuery = useQuery({
    queryKey: ['cohorts', user?.id, 'me'],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const raw = await authorized('/cohorts/me');
      if (raw === null) return null;
      return CohortMembershipViewSchema.parse(raw);
    },
  });

  const joinMutation = useMutation({
    mutationFn: async () => {
      const raw = await authorized('/cohorts/join', 'POST', {
        code: code.trim().toUpperCase(),
        consentAccepted: consent,
      });
      return raw ? CohortMembershipViewSchema.parse(raw) : null;
    },
    onSuccess: (next) => {
      qc.setQueryData(['cohorts', user?.id, 'me'], next);
      setCode('');
      setConsent(false);
    },
  });

  const leaveMutation = useMutation({
    mutationFn: async () => authorized('/cohorts/me', 'DELETE'),
    onSuccess: () => {
      qc.setQueryData(['cohorts', user?.id, 'me'], null);
    },
  });

  const membership = cohortQuery.data;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={GraduationCap}
        title="Campus"
        accent="cohort"
        subtitle="Opt-in placement group view. Only combined group totals appear once at least 5 students join."
      />

      {cohortQuery.isLoading && <LoadingCards kind="stats" label="Loading campus cohort…" />}
      {cohortQuery.isError && (
        <ErrorState
          title="Could not load campus cohort"
          error={cohortQuery.error}
          retrying={cohortQuery.isFetching}
          onRetry={() => void cohortQuery.refetch()}
        />
      )}

      {!cohortQuery.isLoading && !cohortQuery.isError && !membership && (
        <Section
          title="Join your campus cohort (optional)"
          description="You stay completely in control. Leaving erases your cohort link immediately."
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-muted/40 p-4 text-xs space-y-1.5">
              <p className="font-semibold text-foreground">What is shared vs never shared</p>
              <p className="text-muted-foreground">
                • Only anonymized group sums (total resumes uploaded, applications tracked, and
                interview practice sessions) appear after {COHORT_MIN_GROUP_SIZE}+ verified members
                join.
              </p>
              <p className="text-muted-foreground">
                • Your name, email, resume text, and personal applications are never shown to other
                students or coordinators.
              </p>
            </div>

            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim() && consent) joinMutation.mutate();
              }}
            >
              <label className="block text-xs font-medium text-muted-foreground">
                Campus invite code
                <input
                  value={code}
                  maxLength={24}
                  placeholder="e.g. IITD-2027"
                  className="field mt-1 max-w-xs uppercase"
                  onChange={(e) => setCode(e.target.value)}
                />
              </label>

              <label className="flex min-h-[44px] items-start gap-2.5 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={consent}
                  className="mt-1"
                  onChange={(e) => setConsent(e.target.checked)}
                />
                <span>
                  I consent to include my anonymized activity counts in my campus cohort’s combined
                  group totals (shown only with {COHORT_MIN_GROUP_SIZE}+ members).
                </span>
              </label>

              <Button
                type="submit"
                className="min-h-[44px]"
                loading={joinMutation.isPending}
                disabled={!code.trim() || !consent}
              >
                Join cohort
              </Button>

              {joinMutation.isError && (
                <p role="alert" className="text-xs text-destructive">
                  {joinMutation.error.message}
                </p>
              )}
            </form>
          </div>
        </Section>
      )}

      {!cohortQuery.isLoading && !cohortQuery.isError && membership && (
        <>
          <Section
            title={membership.cohort.name}
            description={`${membership.cohort.institution} · Code: ${membership.cohort.code}`}
            actions={
              <Badge variant="outline">
                <Users className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                {membership.memberCount}
                {membership.meetsThreshold ? '+' : ''} member
                {membership.memberCount === 1 ? '' : 's'}
              </Badge>
            }
          >
            {!membership.meetsThreshold || !membership.totals ? (
              <div
                role="status"
                className="flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-900 dark:text-amber-200"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Privacy guard active ({membership.memberCount}/{membership.privacyThreshold}{' '}
                    members)
                  </p>
                  <p>
                    Combined cohort totals remain hidden until at least {membership.privacyThreshold}{' '}
                    students join so no individual’s progress can ever be inferred.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StatCard
                    label="Cohort resumes uploaded"
                    value={formatCohortTotal(membership.totals.totalResumesUploaded)}
                  />
                  <StatCard
                    label="Cohort applications tracked"
                    value={formatCohortTotal(membership.totals.totalApplicationsSubmitted)}
                  />
                  <StatCard
                    label="Cohort interview sessions"
                    value={formatCohortTotal(membership.totals.totalInterviewSessions)}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  Totals and member numbers are rounded down to protect individuals.
                </p>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs">
              <span className="text-muted-foreground">
                Consented on {new Date(membership.consentGivenAt).toLocaleDateString()}. Revoking
                immediately removes your membership record.
              </span>
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                loading={leaveMutation.isPending}
                onClick={() => leaveMutation.mutate()}
              >
                Leave cohort &amp; revoke consent
              </Button>
            </div>
          </Section>
        </>
      )}
    </div>
  );
}

export default CampusPage;
