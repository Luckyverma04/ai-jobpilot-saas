import { INR_AMOUNTS_PAISE } from '@jobpilot/shared';
import { ToolDrawer } from '@/components/ToolDrawer';
import { Quotas } from '@/components/WorkspaceTools';
import { Loader } from '@/components/ui/Loader';
import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BillingOverviewSchema, CheckoutSessionSchema, type PlanTierDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { cancelSubscription } from '@/api/billing';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Check, Coins, Gauge, ReceiptText, WalletCards } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Sheet } from '@/components/ResultTools';
import { PageHeader } from '@/components/ui/PagePrimitives';
type PaymentResult = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};
type PaymentModal = new (options: {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  handler: (p: PaymentResult) => void;
  modal: { ondismiss: () => void };
}) => { open: () => void };
async function loadCheckout() {
  const browser = window as Window & { Razorpay?: PaymentModal };
  if (!browser.Razorpay)
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve();
      script.onerror = () => reject(Error('Could not load Razorpay. Please retry.'));
      document.head.append(script);
    });
  if (!browser.Razorpay) throw Error('Checkout unavailable');
  return browser.Razorpay;
}
type Action = {
  label: string;
  path: string;
  body: Record<string, unknown>;
  detail: string;
};
const date = (value: string) => new Date(value).toLocaleString();
function Plan({
  plan,
  selected,
  choose,
  enabled,
  onCheckout,
  stripeEnabled,
  razorpayEnabled,
  checkoutPending,
}: {
  plan: PlanTierDto;
  selected: boolean;
  choose: () => void;
  enabled: boolean;
  onCheckout?: (provider: 'STRIPE' | 'RAZORPAY') => void;
  stripeEnabled?: boolean;
  razorpayEnabled?: boolean;
  checkoutPending?: boolean;
}) {
  const featureLines = [
    plan.monthlyAiCredits + ' AI credits per month',
    ...(plan.quickSearchesPerDay !== undefined
      ? [plan.quickSearchesPerDay + ' quick searches per day']
      : []),
    ...(plan.matchRunsPerDay !== undefined
      ? [
          plan.matchRunsPerDay +
            ' match runs per day' +
            (plan.maxJobsPerMatchRun ? ` (up to ${plan.maxJobsPerMatchRun} jobs)` : ''),
        ]
      : []),
    ...(plan.maxResumes !== undefined ? [plan.maxResumes + ' stored resumes'] : []),
    ...(plan.maxSavedJobs !== undefined
      ? [plan.maxSavedJobs === null ? 'Unlimited saved jobs' : plan.maxSavedJobs + ' saved jobs']
      : []),
    'Up to ' + plan.maxDailyApplications + ' applications per day',
    ...plan.features,
  ];

  return (
    <article
      className={
        'flex flex-col gap-4 rounded-xl border bg-card p-5 shadow-sm ' +
        (selected ? 'border-primary ring-1 ring-primary' : '')
      }
    >
      <div className="flex items-center justify-between">
        <h3 className="text-xl font-semibold">{plan.name}</h3>
        {selected && <Badge>Current plan</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{plan.tagline}</p>
      <div>
        <strong className="text-3xl">${plan.monthlyPriceUsd}</strong>
        <span className="text-sm text-muted-foreground"> / month</span>
        {razorpayEnabled && (plan.planCode === 'PRO' || plan.planCode === 'SCALE') && (
          <p>Razorpay INR {INR_AMOUNTS_PAISE[plan.planCode] / 100} per month</p>
        )}
      </div>
      <ul className="flex-1 space-y-2.5 border-t pt-4 text-sm">
        {[...new Set(featureLines)].map((f) => (
          <li key={f} className="flex gap-2">
            <Check size={16} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>{f}</span>
          </li>
        ))}
      </ul>
      {plan.planCode !== 'FREE' && !selected && !enabled && (stripeEnabled || razorpayEnabled) ? (
        <div className="flex flex-col gap-2">
          {stripeEnabled && (
            <Button disabled={checkoutPending} onClick={() => onCheckout?.('STRIPE')}>
              Upgrade with Stripe
            </Button>
          )}
          {razorpayEnabled && (
            <Button
              variant={stripeEnabled ? 'outline' : 'default'}
              disabled={checkoutPending}
              onClick={() => onCheckout?.('RAZORPAY')}
            >
              Pay with Razorpay (INR)
            </Button>
          )}
        </div>
      ) : (
        <Button
          variant={selected ? 'outline' : 'default'}
          disabled={selected || !enabled}
          onClick={choose}
        >
          {selected ? 'Selected' : enabled ? 'Switch to ' + plan.name : 'Unavailable'}
        </Button>
      )}
    </article>
  );
}
export default function BillingPage() {
  const user = useSession(),
    client = useQueryClient();
  const key = ['billing', user?.id];
  const query = useQuery({
    queryKey: key,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) =>
      BillingOverviewSchema.parse(await authorized('/billing/overview', 'GET', undefined, signal)),
  });
  const [amount, setAmount] = useState('25');
  const [pending, setPending] = useState<Action>();
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const mutation = useMutation({
    mutationFn: async (action: Action) =>
      BillingOverviewSchema.parse(await authorized('/billing/' + action.path, 'POST', action.body)),
    onSuccess: async (data) => {
      client.setQueryData(key, data);
      dialog.current?.close();
      setPending(undefined);
      await Promise.all(
        ['dashboard', 'automation', 'matches', 'job-preferences', 'usage-meter'].map((k) =>
          client.invalidateQueries({ queryKey: [k, user?.id] }),
        ),
      );
    },
  });
  const checkout = useMutation({
    mutationFn: async (input: { planCode: 'PRO' | 'SCALE'; provider: 'STRIPE' | 'RAZORPAY' }) => {
      const session = CheckoutSessionSchema.parse(
        await authorized('/billing/checkout', 'POST', input),
      );
      if (session.provider === 'STRIPE') {
        if (!session.checkoutUrl || new URL(session.checkoutUrl).protocol !== 'https:')
          throw Error('Invalid checkout link');
        window.location.assign(session.checkoutUrl);
        return;
      }
      const key = session.keyId;
      if (!key) throw Error('Razorpay key missing');
      const Checkout = await loadCheckout();
      const result = await new Promise<PaymentResult | null>((resolve) => {
        new Checkout({
          key,
          amount: session.amount,
          currency: session.currency,
          order_id: session.orderId,
          name: 'AI JobPilot',
          handler: resolve,
          modal: { ondismiss: () => resolve(null) },
        }).open();
      });
      if (!result) return;
      if (result.razorpay_order_id !== session.orderId) throw Error('Unexpected payment order');
      return BillingOverviewSchema.parse(
        await authorized('/billing/razorpay/verify', 'POST', {
          orderId: session.orderId,
          paymentId: result.razorpay_payment_id,
          signature: result.razorpay_signature,
          planCode: session.planCode,
        }),
      );
    },
    onSuccess: async (data) => {
      if (data) {
        client.setQueryData(key, data);
        await client.invalidateQueries();
      }
    },
  });
  const [confirmCancel, setConfirmCancel] = useState(false);
  const cancel = useMutation({
    mutationFn: cancelSubscription,
    onSuccess: async () => {
      setConfirmCancel(false);
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const ask = (action: Action) => {
    mutation.reset();
    setPending(action);
    dialog.current?.showModal();
  };
  const data = query.data;
  if (!data)
    return query.isError ? (
      <div role="alert">
        Billing is unavailable. <Button onClick={() => void query.refetch()}>Retry</Button>
      </div>
    ) : (
      <Loader label="Loading plans and usage…" />
    );
  const { subscription: s, usage: u, sandbox, providers } = data;
  const enabled = sandbox && !mutation.isPending;
  const canCancel =
    s.provider === 'STRIPE' && s.planCode !== 'FREE' && !s.complimentary && s.status === 'ACTIVE';
  const gatewayActive = Boolean(providers?.stripeEnabled || providers?.razorpayEnabled);
  const modeBadge = sandbox
    ? 'Development sandbox'
    : gatewayActive
      ? providers?.livePaymentsEnabled
        ? 'Live billing'
        : 'Test gateway mode'
      : 'Read only';
  return (
    <div className="space-y-6">
      {checkout.isPending && <Loader label="Opening secure checkout…" />}
      <PageHeader
        title="Plans, credits"
        accent="& usage"
        subtitle="Manage your subscription allowance, monthly AI credits, and transaction ledger."
        icon={WalletCards}
        badge={<Badge variant="outline">{modeBadge}</Badge>}
        actions={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-expanded={ledgerOpen}
            onClick={() => setLedgerOpen(true)}
          >
            <ReceiptText size={14} />
            Ledger &amp; credit rules
          </Button>
        }
      />
      <p className="rounded-xl border border-primary/25 bg-primary/10 p-4 text-sm text-foreground">
        {sandbox
          ? 'Test changes update your account balance. No payment will be taken.'
          : gatewayActive
            ? providers?.livePaymentsEnabled
              ? 'Upgrade securely via Stripe or Razorpay. Credits activate automatically on confirmation.'
              : 'Payment gateways are running in test/sandbox mode (ENABLE_LIVE_PAYMENTS=false). Razorpay orders grant 30-day access; Stripe manages recurring subscriptions.'
            : 'Plan changes and test grants are disabled. No payment gateway is connected.'}{' '}
        Confirm the final amount and currency at checkout.
      </p>
      {checkout.isError && <p role="alert">{checkout.error.message}</p>}
      {checkout.data && <p role="status">Payment verified. Your plan is updated.</p>}
      {query.isError && <p role="alert">Unable to refresh your usage.</p>}
      {mutation.isSuccess && (
        <p role="status" className="text-emerald-700 dark:text-emerald-300">
          Sandbox account updated.
        </p>
      )}
      <ToolDrawer title="Subscription and account totals">
        {' '}
        <section className="grid gap-4 md:grid-cols-3">
          <div className="space-y-3 rounded-xl border border-primary/35 bg-primary/10 p-5 text-foreground">
            <WalletCards className="text-primary" />
            <h3 className="text-sm text-muted-foreground">Current subscription</h3>
            <strong className="block text-2xl">
              {s.planCode} · {s.status}
              {s.complimentary ? ' · Complimentary' : ''}
            </strong>
            <p className="text-xs text-muted-foreground">
              Allowance renews {date(s.currentPeriodEnd)}
            </p>
            {s.adminNote && <p className="text-xs text-muted-foreground">{s.adminNote}</p>}
            {canCancel && !cancel.isSuccess && (
              <div className="space-y-2">
                {confirmCancel ? (
                  <>
                    <p className="text-xs">
                      Cancel your subscription? You keep your plan until the current period ends,
                      then it will not renew.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="destructive"
                        loading={cancel.isPending}
                        disabled={cancel.isPending}
                        onClick={() => cancel.mutate()}
                      >
                        Confirm cancellation
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={cancel.isPending}
                        onClick={() => setConfirmCancel(false)}
                      >
                        Keep subscription
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      cancel.reset();
                      setConfirmCancel(true);
                    }}
                  >
                    Cancel subscription
                  </Button>
                )}
              </div>
            )}
            {cancel.isError && <p role="alert" className="text-xs">{cancel.error.message}</p>}
            {cancel.isSuccess && (
              <p role="status" className="text-xs">
                Your subscription will end{' '}
                {cancel.data.currentPeriodEnd ? 'on ' + date(cancel.data.currentPeriodEnd) : 'at the end of the period'}
                . You will not be charged again.
              </p>
            )}
          </div>
          <div className="space-y-3 rounded-xl border bg-card p-5">
            <h3 className="text-sm text-muted-foreground">AI credits remaining</h3>
            <strong className="block text-3xl">{u.aiCreditsRemaining}</strong>
            <p className="text-sm">
              {u.monthlyUsed} monthly credits used · {u.bonusRemaining} bonus remaining
            </p>
            {u.monthlyAllowance !== undefined && (
              <progress
                aria-label="AI credit usage"
                value={Math.min(u.monthlyUsed, Math.max(u.monthlyAllowance, 1))}
                max={Math.max(u.monthlyAllowance, 1)}
                className="h-2 w-full accent-indigo-600"
              />
            )}
            {sandbox && (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  ask({
                    label: 'Add test credits',
                    path: 'credits/topup',
                    body: { amount: Number(amount) },
                    detail: 'Add ' + amount + ' bonus credits to this account?',
                  });
                }}
              >
                <label className="text-xs">
                  Credits
                  <input
                    value={amount}
                    required
                    type="number"
                    min={1}
                    max={1000}
                    step={1}
                    className="field w-24"
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </label>
                <Button type="submit" disabled={!enabled}>
                  Top up
                </Button>
              </form>
            )}
          </div>
          <div className="space-y-3 rounded-xl border bg-card p-5">
            <h3 className="text-sm text-muted-foreground">Daily applications</h3>
            <strong className="block text-3xl">
              {u.dailyApplicationsUsed} / {u.maxApplicationsPerDay}
            </strong>
            <progress
              aria-label="Daily application usage"
              value={u.dailyApplicationsUsed}
              max={u.maxApplicationsPerDay}
              className="h-2 w-full accent-blue-600"
            />
            <p className="text-xs">
              Resets {date(u.dailyResetAt)} ({u.resetTimezone ?? 'UTC'}) ·{' '}
              <Link className="underline" to="/preferences">
                Edit cap
              </Link>
            </p>
            {sandbox && (
              <Button
                variant="outline"
                disabled={!enabled}
                onClick={() =>
                  ask({
                    label: 'Reset daily quota',
                    path: 'quota/reset-daily',
                    body: {},
                    detail:
                      'Set today’s application usage to zero? This does not remove application records.',
                  })
                }
              >
                Reset daily quota
              </Button>
            )}
          </div>
        </section>
      </ToolDrawer>

      {u.maxSearchesPerDay !== undefined && (
        <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm backdrop-blur-md">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Gauge size={16} className="text-primary" />
            Feature usage &amp; allowances
          </h2>
          <Quotas
            rows={[
              ['Daily quick searches', u.dailySearchesUsed ?? 0, u.maxSearchesPerDay],
              [
                'Daily match runs',
                u.dailyMatchRunsUsed ?? 0,
                u.maxMatchRunsPerDay ?? 3,
                'Up to ' + (u.maxJobsPerMatchRun ?? 30) + ' jobs/run',
              ],
              [
                'Saved jobs',
                u.savedJobsUsed ?? 0,
                u.maxSavedJobs === undefined ? 20 : u.maxSavedJobs,
              ],
              [
                'Stored resumes',
                u.resumesUsed ?? 0,
                u.maxResumes ?? 1,
                (u.advancedAnalytics ? 'Advanced analytics' : 'Basic analytics') +
                  ' · ' +
                  (u.scheduledMatching ? 'Scheduled matching on' : 'Manual matching'),
              ],
            ]}
          />
        </section>
      )}

      <h2 className="text-lg font-semibold">Compare plans</h2>
      <section className="grid gap-4 lg:grid-cols-3">
        {data.availablePlans.map((plan) => (
          <Plan
            key={plan.planCode}
            plan={plan}
            enabled={enabled}
            selected={plan.planCode === s.planCode}
            stripeEnabled={providers?.stripeEnabled}
            razorpayEnabled={providers?.razorpayEnabled}
            checkoutPending={checkout.isPending}
            onCheckout={(provider) =>
              plan.planCode !== 'FREE' && checkout.mutate({ planCode: plan.planCode, provider })
            }
            choose={() =>
              ask({
                path: 'change-plan',
                label: 'Switch to ' + plan.name,
                body: { planCode: plan.planCode },
                detail:
                  'Your new balance will be ' +
                  (Math.max(0, plan.monthlyAiCredits - u.monthlyUsed) + u.bonusRemaining) +
                  ' credits. The daily ceiling becomes ' +
                  plan.maxDailyApplications +
                  '. A lower custom cap is preserved.',
              })
            }
          />
        ))}
      </section>

      {ledgerOpen && (
        <Sheet title="Credit rules & account ledger" close={() => setLedgerOpen(false)}>
          <section className="space-y-2 rounded-xl border border-border bg-muted/40 p-4">
            <div className="flex items-center gap-2">
              <Coins size={18} className="text-primary" />
              <h3 className="text-base font-semibold text-foreground">
                AI credit accounting rules
              </h3>
            </div>
            <p className="text-xs text-muted-foreground">
              Credits are provider-independent and only charged on validated, successful AI
              responses. Failed AI calls and deterministic fallbacks never deduct credits.
            </p>
            <div className="grid gap-2 pt-2 text-xs">
              {[
                ['Basic job discovery & deterministic match', '0 credits'],
                ['Basic resume extraction', '0 credits'],
                ['AI match review batch', '1 credit'],
                ['Career Coach recommendation', '1 credit'],
                ['AI cover letter', '1 credit'],
                ['AI resume analysis', '2 credits'],
                ['Personalized application package', '2 credits'],
              ].map(([op, cost]) => (
                <div
                  key={op}
                  className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2"
                >
                  <span className="text-muted-foreground">{op}</span>
                  <strong className="text-foreground">{cost}</strong>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-2 rounded-xl border border-border bg-card p-4">
            <h3 className="text-base font-semibold text-foreground">Recent account activity</h3>
            <Button
              variant="outline"
              size="sm"
              loading={query.isFetching}
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {query.isFetching
                ? 'Updating ledger…'
                : query.isError
                  ? 'Retry ledger'
                  : 'Refresh ledger'}
            </Button>
            {query.isError && (
              <p role="alert">Refresh failed. Showing the last available entries.</p>
            )}
            {!data.recentCreditEvents.length ? (
              <p className="text-sm text-muted-foreground">
                No account changes yet.{' '}
                <Link
                  className="text-primary underline"
                  to="/matches"
                  onClick={() => setLedgerOpen(false)}
                >
                  Explore matches
                </Link>
              </p>
            ) : (
              <ul className="divide-y">
                {data.recentCreditEvents.map((e) => (
                  <li key={e.id} className="flex flex-wrap justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{e.description}</p>
                      <time className="text-xs text-muted-foreground">{date(e.createdAt)}</time>
                    </div>
                    <div className="text-right tabular-nums">
                      <strong>
                        {e.delta > 0 ? '+' : ''}
                        {e.delta} credits
                      </strong>
                      <p className="text-xs text-muted-foreground">Balance {e.balance}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </Sheet>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="billing-confirm"
        className="w-[90vw] max-w-md space-y-4 rounded-xl border border-border bg-card p-6 text-foreground shadow-xl backdrop:bg-slate-950/50"
        onCancel={(e) => {
          if (mutation.isPending) e.preventDefault();
        }}
      >
        <h3 id="billing-confirm" className="text-lg font-semibold">
          {pending?.label}
        </h3>
        <p>{pending?.detail}</p>
        <p className="text-sm text-muted-foreground">Sandbox only. No charge.</p>
        {mutation.error && <p role="alert">{mutation.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={mutation.isPending}
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </Button>
          <Button
            loading={mutation.isPending}
            disabled={!enabled}
            onClick={() => pending && mutation.mutate(pending)}
          >
            {mutation.isPending ? 'Updating…' : 'Confirm'}
          </Button>
        </div>
      </dialog>
    </div>
  );
}
