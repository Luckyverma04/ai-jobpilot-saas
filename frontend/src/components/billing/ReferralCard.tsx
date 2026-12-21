import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReferralOverviewSchema } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Copy, Gift } from 'lucide-react';

export function ReferralCard() {
  const user = useSession();
  const client = useQueryClient();
  const [codeInput, setCodeInput] = useState('');
  const [copied, setCopied] = useState(false);

  const referralQuery = useQuery({
    queryKey: ['billing', user?.id, 'referral'],
    enabled: Boolean(user?.id),
    retry: false,
    queryFn: async () => {
      const raw = await authorized('/billing/referral');
      const parsed = ReferralOverviewSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
  });

  const applyMutation = useMutation({
    mutationFn: async (code: string) =>
      ReferralOverviewSchema.parse(
        await authorized('/billing/referral/apply', 'POST', { code: code.trim().toUpperCase() }),
      ),
    onSuccess: (next) => {
      client.setQueryData(['billing', user?.id, 'referral'], next);
      setCodeInput('');
    },
  });

  const data = referralQuery.data;
  if (!data) {
    return null;
  }

  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm backdrop-blur-md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Gift size={16} className="text-primary" />
            Invite friends &amp; earn bonus AI credits
          </h2>
          <p className="text-xs text-muted-foreground">
            Earn {data.bonusCreditsPerReferral} AI credits when an invited friend verifies their
            email and completes their first paid plan (released after a 7-day refund window, up to{' '}
            {data.monthlyRewardCap} rewards/month).
          </p>
        </div>
        <Badge variant="outline">
          {data.rewardsThisMonth}/{data.monthlyRewardCap} rewards this month
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/40 p-3">
        <span className="text-xs text-muted-foreground">Your code:</span>
        <code className="rounded bg-background px-2 py-0.5 text-sm font-bold tracking-wider">
          {data.code}
        </code>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard?.writeText(data.referralLink).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          <Copy size={13} />
          {copied ? 'Copied link' : 'Copy invite link'}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div className="rounded-lg border border-border bg-background/60 p-2.5">
          <span className="text-muted-foreground">Referred</span>
          <strong className="block text-base">{data.totalReferred}</strong>
        </div>
        <div className="rounded-lg border border-border bg-background/60 p-2.5">
          <span className="text-muted-foreground">Pending</span>
          <strong className="block text-base">{data.pendingCount}</strong>
        </div>
        <div className="rounded-lg border border-border bg-background/60 p-2.5">
          <span className="text-muted-foreground">Rewarded</span>
          <strong className="block text-base">{data.rewardedCount}</strong>
        </div>
        <div className="rounded-lg border border-border bg-background/60 p-2.5">
          <span className="text-muted-foreground">Credits earned</span>
          <strong className="block text-base">{data.totalCreditsEarned}</strong>
        </div>
      </div>

      {data.appliedByUser ? (
        <p className="text-xs text-muted-foreground">
          Applied referral code <strong>{data.appliedByUser.code}</strong> · Status:{' '}
          <Badge variant="outline">{data.appliedByUser.status}</Badge>
        </p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (codeInput.trim()) applyMutation.mutate(codeInput);
          }}
        >
          <label className="text-xs font-medium text-muted-foreground">
            Have a friend’s referral code?
            <input
              value={codeInput}
              maxLength={32}
              placeholder="e.g. JP7A9B2C"
              className="field mt-1 w-44 uppercase"
              onChange={(e) => setCodeInput(e.target.value)}
            />
          </label>
          <Button type="submit" size="sm" variant="secondary" loading={applyMutation.isPending}>
            Apply referral code
          </Button>
          {applyMutation.isError && (
            <p role="alert" className="w-full text-xs text-destructive">
              {applyMutation.error.message}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
