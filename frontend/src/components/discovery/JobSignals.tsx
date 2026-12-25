import { sourceLabel } from '@/components/discovery/SourceBadge';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Clock,
  Link2,
  ShieldAlert,
  Sparkles,
  Timer,
  Zap,
} from 'lucide-react';
import { CompanyWatchListSchema, type CompanyWatchListDto, type JobListingDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const empty: CompanyWatchListDto = { items: [], used: 0, limit: 0 };

/** Followed companies; an unavailable list simply means nothing is shown as followed. */
export function useWatched() {
  const user = useSession();
  return useQuery({
    queryKey: ['company-watches', user?.id],
    enabled: !!user,
    queryFn: async ({ signal }) => {
      const parsed = CompanyWatchListSchema.safeParse(
        await authorized('/jobs/companies/watched', 'GET', undefined, signal),
      );
      return parsed.success ? parsed.data : empty;
    },
  });
}

export function FreshnessBadge({ freshness }: { freshness: JobListingDto['freshness'] }) {
  if (!freshness) return null;
  const view = {
    NEW: { text: 'New', variant: 'success', icon: Sparkles, hint: 'Posted in the last 3 days' },
    CLOSING_SOON: {
      text: 'Closing soon',
      variant: 'warning',
      icon: Timer,
      hint: 'Application deadline within 7 days',
    },
    STALE: {
      text: 'May be stale',
      variant: 'outline',
      icon: Clock,
      hint: 'Not seen on the source this week, or posted over 30 days ago with no recent sighting',
    },
  } as const;
  const { text, variant, icon: Icon, hint } = view[freshness];
  return (
    <Badge variant={variant} title={hint}>
      <Icon size={12} aria-hidden="true" />
      {text}
    </Badge>
  );
}

const DAY_MS = 86_400_000;

export function formatPostedAge(postedAt: string | null | undefined, nowMs = Date.now()): string | null {
  if (!postedAt) return null;
  const ms = Date.parse(postedAt);
  if (!Number.isFinite(ms)) return null;
  const diffDays = Math.max(0, Math.floor((nowMs - ms) / DAY_MS));
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return '1 day ago';
  if (diffDays < 30) return `${diffDays} days ago`;
  const months = Math.floor(diffDays / 30);
  return months === 1 ? '1 month ago' : `${months} months ago`;
}

export function PostedAgo({ postedAt }: { postedAt: string | null | undefined }) {
  const label = formatPostedAge(postedAt);
  if (!label) return null;
  return (
    <time
      className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground"
      dateTime={postedAt ?? undefined}
      title={postedAt ? new Date(postedAt).toLocaleString() : undefined}
    >
      <Clock size={12} aria-hidden="true" />
      {label}
    </time>
  );
}

export function SalaryApprox({ job }: { job: JobListingDto }) {
  const normalized = job.salaryNormalized;
  if (!normalized?.label) return null;
  return (
    <span
      title="Approximate yearly figure converted to rupees at fixed rates"
      className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
    >
      {normalized.label} (approx.)
    </span>
  );
}

export function IndiaSignals({ job }: { job: JobListingDto }) {
  const hasNotice = job.noticePeriodDays != null;
  const hasFresher = job.fresherFriendly === true;
  const hasCampus = job.campusDrive === true;
  if (!hasNotice && !hasFresher && !hasCampus) return null;
  return (
    <>
      {hasNotice && (
        <Badge variant={job.noticePeriodDays === 0 ? 'success' : 'info'}>
          {job.noticePeriodDays === 0
            ? 'Immediate joiner'
            : `Notice ≤ ${job.noticePeriodDays} days`}
        </Badge>
      )}
      {hasFresher && <Badge variant="info">Fresher-friendly</Badge>}
      {hasCampus && <Badge variant="violet">Campus drive</Badge>}
    </>
  );
}

export function RiskNotice({ job }: { job: JobListingDto }) {
  if (job.riskLevel !== 'MEDIUM' && job.riskLevel !== 'HIGH') return null;
  const high = job.riskLevel === 'HIGH';
  return (
    <div
      role="note"
      aria-label={high ? 'High risk warning' : 'Caution'}
      className={
        'rounded-xl border p-3 text-xs ' +
        (high
          ? 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200'
          : 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200')
      }
    >
      <p className="flex items-center gap-1.5 font-semibold">
        {high ? <ShieldAlert size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />}
        {high ? 'High risk: this posting looks like a scam' : 'Check this posting carefully before applying'}
      </p>
      {!!job.riskReasons?.length && (
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {job.riskReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <p className="mt-1">Never pay to get a job. Apply only through the company&apos;s own website.</p>
    </div>
  );
}

const eligibilityLabels: Record<string, string> = {
  fresher: 'Fresher',
  internship: 'Internship',
  'remote-india': 'Remote (India)',
  'remote-us-only': 'US-only remote',
  'remote-eu-only': 'EU-only remote',
  'visa-sponsorship': 'Visa sponsorship',
  'degree-required': 'Degree required',
};
export const eligibilityLabel = (tag: string) =>
  eligibilityLabels[tag] ?? (tag.startsWith('batch:') ? tag.slice(6) + ' batch' : tag);

export function EligibilityChips({ job }: { job: JobListingDto }) {
  if (!job.eligibility?.length && !job.eligibilityNote) return null;
  return (
    <div className="space-y-1.5">
      {!!job.eligibility?.length && (
        <ul aria-label="Eligibility" className="flex flex-wrap gap-1.5">
          {job.eligibility.map((tag) => (
            <li key={tag}>
              <Badge variant="info">{eligibilityLabel(tag)}</Badge>
            </li>
          ))}
        </ul>
      )}
      {job.eligibilityNote && (
        <p role="note" className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          {job.eligibilityNote}
        </p>
      )}
    </div>
  );
}

export function WhyRecommended({ job }: { job: JobListingDto }) {
  if (!job.whyRecommended?.length) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Zap size={13} className="text-primary" aria-hidden="true" />
      <span className="font-medium text-foreground">Why recommended:</span>
      {job.whyRecommended.join(' · ')}
    </p>
  );
}

export function AlsoListedOn({ job }: { job: JobListingDto }) {
  if (!job.alsoListedOn?.length) return null;
  return (
    <section aria-label="Also listed on" className="space-y-1.5 text-sm">
      <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
        <Link2 size={14} aria-hidden="true" /> Also listed on
      </h3>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {job.alsoListedOn.map((entry) => (
          <li key={entry.jobUrl}>
            <a
              className="text-primary underline hover:opacity-80"
              href={entry.jobUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {sourceLabel(entry.sourcePlatform)}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Follow / unfollow a company; follows feed the “followed companies” filter and the digest. */
export function FollowButton({ companyKey, name }: { companyKey: string; name: string }) {
  const user = useSession();
  const client = useQueryClient();
  const watched = useWatched();
  const following = !!watched.data?.items.some((item) => item.companyKey === companyKey);
  const mutation = useMutation({
    mutationFn: async () =>
      authorized(
        '/jobs/companies/' + encodeURIComponent(companyKey) + '/watch',
        following ? 'DELETE' : 'POST',
        following ? undefined : { displayName: name },
      ),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['company-watches', user?.id] }),
        client.invalidateQueries({ queryKey: ['jobs', user?.id] }),
      ]);
    },
  });
  const Icon = following ? BellRing : Bell;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-xs"
        aria-pressed={following}
        aria-label={(following ? 'Unfollow ' : 'Follow ') + name}
        disabled={mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        <Icon size={13} className={following ? 'fill-current text-primary' : ''} aria-hidden="true" />
        {following ? 'Following' : 'Follow'}
      </Button>
      {mutation.isError && (
        <span role="alert" className="text-xs text-destructive">
          {mutation.error instanceof Error ? mutation.error.message : 'Could not update. Try again.'}
        </span>
      )}
    </span>
  );
}
