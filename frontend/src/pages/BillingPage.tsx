import { Loader } from '@/components/ui/Loader';
import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BillingOverviewSchema, CheckoutSessionSchema, type PlanTierDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Check, WalletCards } from 'lucide-react';
import { Link } from 'react-router-dom';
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
type Action = { label: string; path: string; body: Record<string, unknown>; detail: string };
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
      </div>
      <ul className="flex-1 space-y-3 border-t pt-4 text-sm">
        {[
          plan.monthlyAiCredits + ' AI credits per month',
          'Up to ' + plan.maxDailyApplications + ' applications per day',
          ...plan.features,
        ].map((f) => (
          <li key={f} className="flex gap-2">
            <Check size={16} className="shrink-0 text-emerald-600" />
            {f}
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
  const dialog = useRef<HTMLDialogElement>(null);
  const mutation = useMutation({
    mutationFn: async (action: Action) =>
      BillingOverviewSchema.parse(await authorized('/billing/' + action.path, 'POST', action.body)),
    onSuccess: async (data) => {
      client.setQueryData(key, data);
      dialog.current?.close();
      setPending(undefined);
      await Promise.all(
        ['dashboard', 'automation', 'matches', 'job-preferences'].map((k) =>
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
  const gatewayActive = Boolean(providers?.stripeEnabled || providers?.razorpayEnabled);
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {checkout.isPending && <Loader label="Opening secure checkout…" />}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-bold tracking-tight">Plans, credits &amp; usage</h2>
        <Badge variant="outline">
          {sandbox ? 'Development sandbox' : gatewayActive ? 'Live billing' : 'Read only'}
        </Badge>
      </header>
      <p className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
        {sandbox
          ? 'Test changes update your account balance. No payment will be taken.'
          : gatewayActive
            ? 'Upgrade securely via Stripe or Razorpay. Credits activate automatically on confirmation.'
            : 'Plan changes and test grants are disabled. No payment gateway is connected.'}{' '}
        Prices shown are illustrative USD amounts.
      </p>
      {checkout.isError && <p role="alert">{checkout.error.message}</p>}
      {checkout.data && <p role="status">Payment verified. Your plan is updated.</p>}
      {query.isError && <p role="alert">Unable to refresh your usage.</p>}
      {mutation.isSuccess && (
        <p role="status" className="text-emerald-700">
          Sandbox account updated.
        </p>
      )}
      <section className="grid gap-4 md:grid-cols-3">
        <div className="space-y-3 rounded-xl bg-slate-900 p-5 text-white">
          <WalletCards />
          <h3 className="text-sm">Current subscription</h3>
          <strong className="block text-2xl">
            {s.planCode} · {s.status}
            {s.complimentary ? ' · Complimentary' : ''}
          </strong>
          <p className="text-xs">Allowance renews {date(s.currentPeriodEnd)}</p>
        </div>
        <div className="space-y-3 rounded-xl border bg-card p-5">
          <h3 className="text-sm text-muted-foreground">AI credits remaining</h3>
          <strong className="block text-3xl">{u.aiCreditsRemaining}</strong>
          <p className="text-sm">
            {u.monthlyUsed} monthly credits used · {u.bonusRemaining} bonus remaining
          </p>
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
            Resets {date(u.dailyResetAt)} ·{' '}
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
      <section className="rounded-xl border bg-card p-5">
        <h2 className="text-lg font-semibold">Recent account activity</h2>
        {!data.recentCreditEvents.length && (
          <p>
            No account changes yet.{' '}
            <a className="text-primary underline" href="/matches">
              Explore matches
            </a>
          </p>
        )}
        <ul className="mt-3 divide-y">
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
      </section>
      <dialog
        ref={dialog}
        aria-labelledby="billing-confirm"
        className="w-[90vw] max-w-md space-y-4 rounded-xl p-6 shadow-xl backdrop:bg-slate-950/40"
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
