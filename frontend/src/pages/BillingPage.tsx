import { ErrorState } from '@/components/ui/States';
import {
  BillingOverviewSchema,
  CheckoutSessionSchema,
  CouponValidateResponseSchema,
  DEFAULT_CREDIT_PACKS,
  GST_RATE_BPS,
  InvoiceDtoSchema,
  JOB_SPRINT_PAISE,
  LEGAL,
  PLAN_RANK,
  PlanCode,
  YEARLY_DISCOUNT_LABEL,
  getPlanBasePaise,
  type BillingIntervalDto,
  type CouponValidateResponseDto,
  type CreditPackCodeDto,
  type InvoiceDto,
  type PlanTierDto,
} from '@jobpilot/shared';
import { ToolDrawer } from '@/components/ToolDrawer';
import { Quotas } from '@/components/WorkspaceTools';
import { Loader } from '@/components/ui/Loader';
import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import { cancelSubscription, createRefundRequest, listRefundRequests } from '@/api/billing';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Check, Coins, FileText, Gauge, Printer, ReceiptText, Tag, WalletCards } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAutoApplyEnabled } from '@/components/interview/useInterview';
import { Sheet } from '@/components/ResultTools';
import { PageHeader } from '@/components/ui/PagePrimitives';
import { InvoicePrintModal, formatInrPaise } from '@/components/billing/InvoicePrintModal';
import { ReferralCard } from '@/components/billing/ReferralCard';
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
const gstFromInclusive = (totalPaise: number, rateBps = GST_RATE_BPS) =>
  totalPaise <= 0 || rateBps <= 0 ? 0 : Math.round((totalPaise * rateBps) / (10000 + rateBps));
const intervalUnit = (interval: BillingIntervalDto) =>
  interval === 'YEARLY'
    ? 'year'
    : interval === 'QUARTERLY'
      ? 'quarter'
      : interval === 'SPRINT'
        ? '30-day pass'
        : 'month';
function Plan({
  plan,
  selected,
  choose,
  enabled,
  onCheckout,
  stripeEnabled,
  razorpayEnabled,
  checkoutPending,
  billingInterval,
  isDowngrade,
  canScheduleDowngrade,
  couponDiscountPaise,
}: {
  plan: PlanTierDto;
  selected: boolean;
  choose: () => void;
  enabled: boolean;
  onCheckout?: (provider: 'STRIPE' | 'RAZORPAY') => void;
  stripeEnabled?: boolean;
  razorpayEnabled?: boolean;
  checkoutPending?: boolean;
  billingInterval: BillingIntervalDto;
  isDowngrade?: boolean;
  canScheduleDowngrade?: boolean;
  couponDiscountPaise?: number;
}) {
  const baseInrPaise =
    plan.planCode === 'PRO' || plan.planCode === 'SCALE'
      ? getPlanBasePaise(plan.planCode, billingInterval, plan)
      : 0;
  const discountedPaise =
    couponDiscountPaise && baseInrPaise > 0
      ? Math.max(0, baseInrPaise - couponDiscountPaise)
      : baseInrPaise;
  const gstPaise = gstFromInclusive(discountedPaise, plan.gstRateBps ?? GST_RATE_BPS);
  // Quarterly plans are paid through Razorpay only.
  const stripeOffered = stripeEnabled && billingInterval !== 'QUARTERLY';

  return (
    <article
      className={
        'fd-surface flex flex-col gap-4 p-6 ' +
        (plan.planCode === 'PRO' ? 'fd-beam ' : '') +
        (selected ? 'border-primary ring-1 ring-primary' : '')
      }
    >
      <div className="flex items-center justify-between">
        <h3 className="font-display text-xl font-bold">{plan.name}</h3>
        {selected && <Badge>Current plan</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{plan.tagline}</p>
      <div>
        <strong className="text-3xl">{formatInrPaise(discountedPaise)}</strong>
        <span className="text-sm text-muted-foreground">
          {' '}
          {plan.planCode === 'FREE' ? '/ forever' : `per ${intervalUnit(billingInterval)}`}
        </span>
        {(plan.planCode === 'PRO' || plan.planCode === 'SCALE') && (
          <p className="text-xs text-muted-foreground">
            {razorpayEnabled ? 'Razorpay ' : ''}
            INR {(discountedPaise / 100).toLocaleString('en-IN')} per {intervalUnit(billingInterval)}{' '}
            · incl. 18% GST ({formatInrPaise(gstPaise)} GST)
            {billingInterval === 'YEARLY'
              ? ` (${plan.yearlyDiscountLabel ?? YEARLY_DISCOUNT_LABEL})`
              : ''}
          </p>
        )}
      </div>
      <ul className="flex-1 space-y-2.5 border-t pt-4 text-sm">
        {[
          ...new Set(
            plan.features.length
              ? plan.features
              : [plan.monthlyAiCredits + ' AI credits per month'],
          ),
        ].map((f) => (
          <li key={f} className="flex gap-2">
            <Check size={16} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>{f}</span>
          </li>
        ))}
      </ul>
      {plan.planCode !== 'FREE' &&
      !selected &&
      !enabled &&
      !isDowngrade &&
      (stripeOffered || razorpayEnabled) ? (
        <div className="flex flex-col gap-2">
          {stripeOffered && (
            <Button disabled={checkoutPending} onClick={() => onCheckout?.('STRIPE')}>
              Upgrade with Stripe
            </Button>
          )}
          {razorpayEnabled && (
            <Button
              variant={stripeOffered ? 'outline' : 'default'}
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
          disabled={selected || (!enabled && !canScheduleDowngrade)}
          onClick={choose}
        >
          {selected
            ? 'Selected'
            : canScheduleDowngrade && !enabled
              ? 'Schedule downgrade'
              : enabled || canScheduleDowngrade
                ? 'Switch to ' + plan.name
                : 'Unavailable'}
        </Button>
      )}
    </article>
  );
}
export default function BillingPage() {
  const autoApply = useAutoApplyEnabled();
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
  const [billingInterval, setBillingInterval] = useState<BillingIntervalDto>('MONTHLY');
  const [couponCodeInput, setCouponCodeInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<CouponValidateResponseDto | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceDto | null>(null);
  const [refundInvoiceId, setRefundInvoiceId] = useState<string | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [pending, setPending] = useState<Action>();
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  const invoicesQuery = useQuery({
    queryKey: ['billing', user?.id, 'invoices'],
    enabled: Boolean(user?.id),
    retry: false,
    queryFn: async () => {
      const raw = await authorized('/billing/invoices');
      const parsed = InvoiceDtoSchema.array().safeParse(raw);
      return parsed.success ? parsed.data : [];
    },
  });

  const refundRequestsQuery = useQuery({
    queryKey: ['billing', user?.id, 'refund-requests'],
    enabled: Boolean(user?.id),
    retry: false,
    queryFn: listRefundRequests,
  });

  const requestRefund = useMutation({
    mutationFn: createRefundRequest,
    onSuccess: async () => {
      setRefundInvoiceId(null);
      setRefundReason('');
      await Promise.all([
        client.invalidateQueries({ queryKey: ['billing', user?.id, 'refund-requests'] }),
        client.invalidateQueries({ queryKey: ['billing', user?.id, 'invoices'] }),
      ]);
    },
  });

  const validateCoupon = useMutation({
    mutationFn: async (code: string) =>
      CouponValidateResponseSchema.parse(
        await authorized('/billing/coupon/validate', 'POST', {
          code: code.trim().toUpperCase(),
          planCode: PlanCode.PRO,
          billingInterval,
        }),
      ),
    onSuccess: (res) => setAppliedCoupon(res),
  });

  const cancelScheduled = useMutation({
    mutationFn: async () =>
      BillingOverviewSchema.parse(await authorized('/billing/cancel-scheduled-change', 'POST', {})),
    onSuccess: async (next) => {
      client.setQueryData(key, next);
      await client.invalidateQueries({ queryKey: key });
    },
  });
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
    mutationFn: async (input: {
      planCode?: 'PRO' | 'SCALE';
      creditPackCode?: CreditPackCodeDto;
      provider: 'STRIPE' | 'RAZORPAY';
      billingInterval?: BillingIntervalDto;
      couponCode?: string;
    }) => {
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
          ...(session.creditPackCode
            ? { creditPackCode: session.creditPackCode }
            : {
                planCode: session.planCode,
                ...(session.billingInterval ? { billingInterval: session.billingInterval } : {}),
              }),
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
  const undoCancel = useMutation({
    mutationFn: async () =>
      BillingOverviewSchema.parse(await authorized('/billing/cancel-scheduled-change', 'POST', {})),
    onSuccess: async (next) => {
      cancel.reset();
      client.setQueryData(key, next);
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
  const scheduledCancel = s.pendingPlanCode === PlanCode.FREE && s.billingInterval !== 'SPRINT';
  const canCancel =
    !scheduledCancel &&
    (s.provider === 'STRIPE' || s.provider === 'RAZORPAY') &&
    s.planCode !== 'FREE' &&
    !s.complimentary &&
    ['ACTIVE', 'PAST_DUE'].includes(s.status) &&
    s.billingInterval !== 'SPRINT';
  const scheduledEnd = cancel.data?.currentPeriodEnd ?? s.pendingPlanEffectiveAt ?? s.currentPeriodEnd;
  const refundByInvoice = new Map((refundRequestsQuery.data ?? []).map((r) => [r.invoiceId, r]));
  const activeRefundInvoice =
    refundInvoiceId ? (invoicesQuery.data ?? []).find((inv) => inv.id === refundInvoiceId) ?? null : null;
  const gatewayActive = Boolean(providers?.stripeEnabled || providers?.razorpayEnabled);
  const modeBadge = sandbox
    ? 'Development sandbox'
    : gatewayActive
      ? providers?.livePaymentsEnabled
        ? 'Live billing'
        : 'Test gateway mode'
      : 'Read only';
  const proPlan = data.availablePlans.find((p) => p.planCode === PlanCode.PRO);
  const sprintPaise = proPlan?.sprintPriceInrPaise ?? JOB_SPRINT_PAISE;
  const sprintGstPaise = gstFromInclusive(sprintPaise, proPlan?.gstRateBps ?? GST_RATE_BPS);
  const creditPacks = data.creditPacks ?? Object.values(DEFAULT_CREDIT_PACKS);
  const planRunning =
    s.planCode !== PlanCode.FREE &&
    (new Date(s.currentPeriodEnd).getTime() > Date.now() ||
      new Date(s.gracePeriodEndsAt ?? 0).getTime() > Date.now());
  const activeSprint =
    planRunning &&
    s.planCode === PlanCode.PRO &&
    s.billingInterval === 'SPRINT' &&
    !s.complimentary;
  // The server rejects a Sprint over a running plan; say so instead of offering it.
  const sprintBlocked = planRunning && !activeSprint;
  return (
    <div className="space-y-6">
      {checkout.isPending && <Loader label="Opening secure checkout…" />}
      <PageHeader
        title="Plans, credits"
        accent="& usage"
        subtitle="Manage your subscription allowance, monthly AI credits, and transaction ledger."
        icon={WalletCards}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            {!providers?.livePaymentsEnabled && (
              <Badge variant="secondary">Test mode, no real money</Badge>
            )}
            <Badge variant="outline">{modeBadge}</Badge>
          </div>
        }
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
        {!providers?.livePaymentsEnabled && (
          <strong className="mr-1">Payments are in test mode.</strong>
        )}
        {sandbox
          ? 'Test changes update your account balance. No payment will be taken.'
          : gatewayActive
            ? providers?.livePaymentsEnabled
              ? 'Upgrade securely via Stripe or Razorpay. Credits activate automatically on confirmation.'
              : 'Payment gateways are running in test/sandbox mode (ENABLE_LIVE_PAYMENTS=false). Razorpay orders grant 30-day access; Stripe manages recurring subscriptions.'
            : 'Plan changes and test grants are disabled. No payment gateway is connected.'}{' '}
        Confirm the final amount and currency at checkout.
      </p>
      {s.status === 'PAST_DUE' && s.gracePeriodEndsAt && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-amber-500" />
            Payment failed — your {s.planCode} access remains active during your grace period until{' '}
            {date(s.gracePeriodEndsAt)}.
          </span>
        </div>
      )}
      {s.pendingPlanCode && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 p-4 text-sm"
        >
          <span>
            Scheduled change: your plan will switch to <strong>{s.pendingPlanCode}</strong>{' '}
            {s.pendingPlanEffectiveAt ? `on ${date(s.pendingPlanEffectiveAt)}` : 'at period end'}
            . Your existing paid limits stay active until then.
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={cancelScheduled.isPending}
            onClick={() => cancelScheduled.mutate()}
          >
            Undo scheduled change
          </Button>
        </div>
      )}
      {data.overLimitWarnings && data.overLimitWarnings.length > 0 && (
        <div
          role="alert"
          className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <p className="font-semibold">Over current plan allowance (existing data preserved)</p>
          {data.overLimitWarnings.map((w) => (
            <p key={w.resource} className="text-xs text-muted-foreground">
              {w.message}
            </p>
          ))}
        </div>
      )}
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
            {s.billingInterval === 'SPRINT' && s.planCode !== 'FREE' && (
              <p className="text-xs text-muted-foreground">
                Job Sprint is a one-time 30-day pass and expires automatically on{' '}
                {date(s.currentPeriodEnd)}. Nothing to cancel.
              </p>
            )}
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
            {(cancel.isSuccess || scheduledCancel) && (
              <div role="status" className="space-y-2 text-xs">
                <p>
                  Your subscription will end{' '}
                  {scheduledEnd ? 'on ' + date(scheduledEnd) : 'at the end of the period'}
                  . You will not be charged again.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  loading={undoCancel.isPending}
                  disabled={undoCancel.isPending}
                  onClick={() => undoCancel.mutate()}
                >
                  Undo cancel
                </Button>
                {undoCancel.isError && (
                  <p role="alert" className="text-xs text-destructive">
                    {undoCancel.error.message}
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="space-y-3 rounded-xl border bg-card p-5">
            <h3 className="text-sm text-muted-foreground">AI credits remaining</h3>
            <strong className="block text-3xl">{u.aiCreditsRemaining}</strong>
            <p className="text-sm">
              {u.monthlyUsed} monthly credits used · {u.bonusRemaining} bonus remaining
            </p>
            {u.trialCredits && u.trialCredits.remaining > 0 && (
              <p className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                {u.trialCredits.remaining} trial credits · expires in {u.trialCredits.daysLeft}{' '}
                {u.trialCredits.daysLeft === 1 ? 'day' : 'days'}
              </p>
            )}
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
          {autoApply && (
            <div className="space-y-3 rounded-xl border bg-card p-5">
              <h3 className="text-sm text-muted-foreground">Daily applications</h3>
              <strong className="block text-3xl">
                {u.dailyApplicationsUsed} / {u.maxApplicationsPerDay}
              </strong>
              <p className="text-xs text-muted-foreground">
                Up to {u.maxApplicationsPerDay} applications per day
              </p>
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
          )}
        </section>
      </ToolDrawer>

      {u.maxSearchesPerDay !== undefined && (
        <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Compare plans</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-card p-1 text-xs">
            <button
              type="button"
              onClick={() => setBillingInterval('MONTHLY')}
              className={
                'rounded-md px-3 py-1 font-medium transition ' +
                (billingInterval === 'MONTHLY'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground')
              }
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBillingInterval('QUARTERLY')}
              className={
                'rounded-md px-3 py-1 font-medium transition ' +
                (billingInterval === 'QUARTERLY'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground')
              }
            >
              Quarterly
            </button>
            <button
              type="button"
              onClick={() => setBillingInterval('YEARLY')}
              className={
                'rounded-md px-3 py-1 font-medium transition ' +
                (billingInterval === 'YEARLY'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground')
              }
            >
              Yearly
            </button>
          </div>
          <form
            className="flex items-center gap-1.5 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              if (couponCodeInput.trim()) validateCoupon.mutate(couponCodeInput);
            }}
          >
            <Tag size={14} className="text-muted-foreground" />
            <input
              aria-label="Coupon code"
              value={couponCodeInput}
              maxLength={40}
              placeholder="Coupon code"
              className="field h-8 w-32 text-xs uppercase"
              onChange={(e) => setCouponCodeInput(e.target.value)}
            />
            <Button type="submit" size="sm" variant="outline" loading={validateCoupon.isPending}>
              Apply
            </Button>
          </form>
        </div>
      </div>
      {appliedCoupon && (
        <p role="status" className="text-xs text-muted-foreground">
          {appliedCoupon.valid
            ? `Coupon ${appliedCoupon.code} applied (-${formatInrPaise(appliedCoupon.discountPaise)} on Pro).`
            : appliedCoupon.reason || 'Coupon could not be applied.'}
        </p>
      )}
      <section className="grid gap-4 lg:grid-cols-3">
        {data.availablePlans.map((plan) => {
          const isDowngrade = PLAN_RANK[plan.planCode] < PLAN_RANK[s.planCode];
          const canScheduleDowngrade = Boolean(isDowngrade && s.provider && s.planCode !== 'FREE');
          const basePlanPaise =
            plan.planCode === 'PRO' || plan.planCode === 'SCALE'
              ? getPlanBasePaise(plan.planCode, billingInterval, plan)
              : 0;
          const couponDiscount =
            appliedCoupon?.valid && plan.planCode !== 'FREE'
              ? appliedCoupon.discountType === 'PERCENT' && appliedCoupon.discountValue
                ? Math.floor((basePlanPaise * appliedCoupon.discountValue) / 100)
                : appliedCoupon.discountPaise
              : 0;
          return (
            <Plan
              key={plan.planCode}
              plan={plan}
              enabled={enabled}
              selected={plan.planCode === s.planCode}
              stripeEnabled={providers?.stripeEnabled}
              razorpayEnabled={providers?.razorpayEnabled}
              checkoutPending={checkout.isPending}
              billingInterval={billingInterval}
              isDowngrade={isDowngrade}
              canScheduleDowngrade={canScheduleDowngrade}
              couponDiscountPaise={couponDiscount}
              onCheckout={(provider) =>
                plan.planCode !== 'FREE' &&
                checkout.mutate({
                  planCode: plan.planCode,
                  provider,
                  billingInterval,
                  ...(appliedCoupon?.valid ? { couponCode: appliedCoupon.code } : {}),
                })
              }
              choose={() => {
                if (canScheduleDowngrade || (isDowngrade && s.planCode !== 'FREE' && !sandbox)) {
                  ask({
                    path: 'change-plan',
                    label: 'Schedule downgrade to ' + plan.name,
                    body: { planCode: plan.planCode, billingInterval, schedule: true },
                    detail:
                      'Your current ' +
                      s.planCode +
                      ' plan stays active until ' +
                      date(s.currentPeriodEnd) +
                      ', then switches to ' +
                      plan.name +
                      ' with no refund. Existing resumes and saved jobs are preserved.',
                  });
                  return;
                }
                ask({
                  path: 'change-plan',
                  label: 'Switch to ' + plan.name,
                  body: {
                    planCode: plan.planCode,
                    ...(plan.planCode !== 'FREE' ? { billingInterval } : {}),
                  },
                  detail:
                    'Your new balance will be ' +
                    (Math.max(0, plan.monthlyAiCredits - u.monthlyUsed) + u.bonusRemaining) +
                    ' credits.' +
                    (autoApply
                      ? ' The daily ceiling becomes ' +
                        plan.maxDailyApplications +
                        '. A lower custom cap is preserved.'
                      : ''),
                });
              }}
            />
          );
        })}
      </section>

      <section
        aria-label="Job Sprint and AI credit packs"
        className="grid gap-4 lg:grid-cols-2"
      >
        <article className="fd-surface flex flex-col justify-between gap-4 border-primary/35 p-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-xl font-bold">Job Sprint · 30-day pass</h3>
              <Badge variant="outline">One-time pass · no auto-renew</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Full Pro allowances for 30 days with no subscription or recurring renewal. Buying a
              second pass extends 30 days from your current end date.
            </p>
            <div>
              <strong className="text-3xl">{formatInrPaise(sprintPaise)}</strong>
              <span className="text-sm text-muted-foreground"> / 30 days</span>
              <p className="text-xs text-muted-foreground">
                Incl. 18% GST ({formatInrPaise(sprintGstPaise)} GST)
              </p>
            </div>
            {activeSprint && (
              <p role="status" className="text-xs font-medium text-primary">
                Active pass ends {date(s.currentPeriodEnd)} — another pass extends from this date.
              </p>
            )}
            {sprintBlocked && (
              <p role="status" className="text-xs font-medium text-muted-foreground">
                Job Sprint is for accounts without an active plan. Your current plan already includes
                these allowances.
              </p>
            )}
          </div>
          <div>
            {providers?.razorpayEnabled && !enabled ? (
              <Button
                disabled={checkout.isPending || sprintBlocked}
                onClick={() =>
                  checkout.mutate({
                    planCode: PlanCode.PRO,
                    provider: 'RAZORPAY',
                    billingInterval: 'SPRINT',
                    ...(appliedCoupon?.valid ? { couponCode: appliedCoupon.code } : {}),
                  })
                }
              >
                {activeSprint ? 'Extend Job Sprint (Razorpay INR)' : 'Buy Job Sprint (Razorpay INR)'}
              </Button>
            ) : (
              <Button
                disabled={!enabled || sprintBlocked}
                onClick={() =>
                  ask({
                    path: 'change-plan',
                    label: activeSprint ? 'Extend Job Sprint (30 days)' : 'Activate Job Sprint (30 days)',
                    body: { planCode: PlanCode.PRO, billingInterval: 'SPRINT' },
                    detail:
                      'One-time 30-day Pro pass (no auto-renew).' +
                      (activeSprint
                        ? ' Extends 30 days from ' + date(s.currentPeriodEnd) + '.'
                        : ''),
                  })
                }
              >
                {activeSprint ? 'Extend Job Sprint (30 days)' : 'Get Job Sprint (₹299)'}
              </Button>
            )}
          </div>
        </article>

        <article className="fd-surface flex flex-col justify-between gap-4 p-6">
          <div className="space-y-2">
            <h3 className="font-display text-xl font-bold">AI Credit Packs</h3>
            <p className="text-sm text-muted-foreground">
              Extra AI credits never expire at month-end and stack on top of your plan allowance.
              Prices include 18% GST.
            </p>
            <div className="grid gap-3 pt-1 sm:grid-cols-2">
              {creditPacks.map((pack) => {
                const packGst = gstFromInclusive(pack.amountPaise, GST_RATE_BPS);
                return (
                  <div
                    key={pack.code}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-background/60 p-4"
                  >
                    <div>
                      <strong className="block text-base">{pack.label}</strong>
                      <span className="text-lg font-bold tabular-nums">
                        {formatInrPaise(pack.amountPaise)}
                      </span>
                      <p className="text-xs text-muted-foreground">
                        Incl. 18% GST ({formatInrPaise(packGst)} GST)
                      </p>
                    </div>
                    {providers?.razorpayEnabled && !enabled ? (
                      <Button
                        size="sm"
                        disabled={checkout.isPending}
                        onClick={() =>
                          checkout.mutate({
                            creditPackCode: pack.code,
                            provider: 'RAZORPAY',
                          })
                        }
                      >
                        Buy {pack.credits} credits
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!enabled}
                        onClick={() =>
                          ask({
                            path: 'credits/topup',
                            label: 'Add ' + pack.label,
                            body: { packCode: pack.code },
                            detail: `Add ${pack.credits} bonus AI credits (${formatInrPaise(pack.amountPaise)} incl. 18% GST)?`,
                          })
                        }
                      >
                        Top up {pack.credits} credits
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </article>
      </section>

      <ReferralCard />

      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <FileText size={16} className="text-primary" />
            Invoices &amp; credit notes
          </h2>
          <Button
            size="sm"
            variant="outline"
            loading={invoicesQuery.isFetching}
            onClick={() => void invoicesQuery.refetch()}
          >
            Refresh invoices
          </Button>
        </div>
        {invoicesQuery.isError ? (
          <ErrorState
            title="Could not load invoices"
            error={invoicesQuery.error}
            retryLabel="Retry invoices"
            retrying={invoicesQuery.isFetching}
            onRetry={() => void invoicesQuery.refetch()}
          />
        ) : !invoicesQuery.data?.length ? (
          <p className="text-sm text-muted-foreground">No invoices issued yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 pr-3">Invoice #</th>
                  <th className="py-2 pr-3">Plan</th>
                  <th className="py-2 pr-3">Total (incl. GST)</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Issued</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {invoicesQuery.data.map((inv) => {
                  const refundReq = refundByInvoice.get(inv.id);
                  const withinWindow =
                    Date.now() - new Date(inv.createdAt).getTime() <=
                    LEGAL.refundWindowDays * 86_400_000;
                  const canRequestRefund =
                    !refundReq &&
                    inv.status === 'PAID' &&
                    inv.provider === 'RAZORPAY' &&
                    inv.totalPaise > 0 &&
                    withinWindow;
                  return (
                    <tr key={inv.id}>
                      <td className="py-2.5 pr-3 font-mono text-xs font-semibold">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-2.5 pr-3">
                        {inv.planCode} ({inv.billingInterval.toLowerCase()})
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums">{formatInrPaise(inv.totalPaise)}</td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={inv.status === 'PAID' ? 'success' : 'outline'}>
                            {inv.status}
                          </Badge>
                          {refundReq && (
                            <Badge variant="secondary">Refund: {refundReq.status}</Badge>
                          )}
                        </div>
                        {refundReq?.adminNote && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Note: {refundReq.adminNote}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                        {new Date(inv.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {canRequestRefund && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                requestRefund.reset();
                                setRefundInvoiceId(inv.id);
                                setRefundReason('');
                              }}
                            >
                              Request refund
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedInvoice(inv)}
                          >
                            <Printer size={13} />
                            View / Print
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {activeRefundInvoice && (
          <form
            className="space-y-3 rounded-xl border border-border bg-muted/40 p-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              requestRefund.mutate({
                invoiceId: activeRefundInvoice.id,
                reason: refundReason,
              });
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-foreground">
                Request refund for {activeRefundInvoice.invoiceNumber} (
                {formatInrPaise(activeRefundInvoice.totalPaise)})
              </strong>
              <span className="text-xs text-muted-foreground">
                Within {LEGAL.refundWindowDays}-day refund window
              </span>
            </div>
            <label className="block space-y-1 text-xs">
              <span>Reason for refund</span>
              <input
                aria-label="Refund reason"
                required
                minLength={5}
                maxLength={1000}
                value={refundReason}
                placeholder="Tell us why you would like a refund (min 5 characters)"
                className="field w-full"
                onChange={(e) => setRefundReason(e.target.value)}
              />
            </label>
            {requestRefund.isError && (
              <p role="alert" className="text-xs text-destructive">
                {requestRefund.error.message}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                size="sm"
                loading={requestRefund.isPending}
                disabled={refundReason.trim().length < 5}
              >
                Submit refund request
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={requestRefund.isPending}
                onClick={() => {
                  setRefundInvoiceId(null);
                  setRefundReason('');
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}
        {requestRefund.isSuccess && (
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
            Refund request submitted. You will receive an email once an administrator reviews it.
          </p>
        )}
      </section>

      {selectedInvoice && (
        <InvoicePrintModal
          invoice={selectedInvoice}
          onClose={() => setSelectedInvoice(null)}
        />
      )}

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
        <p className="text-sm text-muted-foreground">
          {pending?.body?.schedule
            ? 'Takes effect at the end of your current period. No refund or charge.'
            : 'Sandbox only. No charge.'}
        </p>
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
            disabled={!enabled && !pending?.body?.schedule}
            onClick={() => pending && mutation.mutate(pending)}
          >
            {mutation.isPending ? 'Updating…' : 'Confirm'}
          </Button>
        </div>
      </dialog>
    </div>
  );
}
