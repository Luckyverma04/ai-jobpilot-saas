import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AdminCostPerUserResponseSchema,
  AdminCouponSchema,
  AdminCreateCouponSchema,
  AdminReconciliationReportSchema,
  AdminUpdatePlanPriceSchema,
  PlanPriceItemSchema,
  REFUND_PROCESSING_STALE_MS,
  RefundRequestItemSchema,
  type PlanPriceItemDto,
  type RefundRequestItemDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { adminDecideRefundRequest } from '@/api/billing';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatInrPaise } from './InvoicePrintModal';
import { PaymentsModePanel, RazorpayReconcilePanel } from './PaymentSafetyPanels';

export function AdminBillingPanels() {
  const user = useSession();
  const client = useQueryClient();
  const [costPage, setCostPage] = useState(1);
  const [couponCode, setCouponCode] = useState('');
  const [discountType, setDiscountType] = useState<'PERCENT' | 'FIXED_PAISE'>('PERCENT');
  const [discountValue, setDiscountValue] = useState('20');
  const [maxRedemptions, setMaxRedemptions] = useState('');
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [refundNotes, setRefundNotes] = useState<Record<string, string>>({});

  const refundRequestsQuery = useQuery({
    queryKey: ['admin-billing-refund-requests', user?.id],
    queryFn: async () =>
      RefundRequestItemSchema.array().parse(await authorized('/admin/billing/refund-requests')),
    refetchInterval: (query) =>
      query.state.data?.some((r) => r.status === 'PROCESSING') ? 15_000 : false,
  });

  const decideRefund = useMutation({
    mutationFn: async (input: {
      id: string;
      decision: 'APPROVED' | 'REJECTED';
      note: string;
    }) => adminDecideRefundRequest(input.id, { decision: input.decision, note: input.note }),
    // Refetch after errors too: a failed or concurrent decision still changes the row.
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin-billing-refund-requests', user?.id] }),
        client.invalidateQueries({ queryKey: ['admin-billing-reconciliation', user?.id] }),
      ]);
    },
  });

  const pricesQuery = useQuery({
    queryKey: ['admin-billing-prices', user?.id],
    queryFn: async () =>
      PlanPriceItemSchema.array().parse(await authorized('/admin/billing/prices')),
  });

  const updatePrice = useMutation({
    mutationFn: async (item: PlanPriceItemDto) => {
      const key = `${item.planCode}:${item.billingInterval}`;
      const rawRupees = priceDrafts[key] ?? String(Math.round(item.amountPaise / 100));
      const amountPaise = Math.round(Number(rawRupees) * 100);
      const payload = AdminUpdatePlanPriceSchema.parse({
        planCode: item.planCode,
        billingInterval: item.billingInterval,
        amountPaise,
        active: true,
      });
      return PlanPriceItemSchema.array().parse(
        await authorized('/admin/billing/prices', 'PATCH', payload),
      );
    },
    onSuccess: async (next) => {
      client.setQueryData(['admin-billing-prices', user?.id], next);
      await client.invalidateQueries({ queryKey: ['billing'] });
    },
  });

  const reconQuery = useQuery({
    queryKey: ['admin-billing-reconciliation', user?.id],
    queryFn: async () =>
      AdminReconciliationReportSchema.parse(await authorized('/admin/billing/reconciliation')),
  });

  const costQuery = useQuery({
    queryKey: ['admin-billing-cost-per-user', user?.id, costPage],
    queryFn: async () =>
      AdminCostPerUserResponseSchema.parse(
        await authorized(`/admin/billing/cost-per-user?page=${costPage}&limit=10`),
      ),
  });

  const couponsQuery = useQuery({
    queryKey: ['admin-billing-coupons', user?.id],
    queryFn: async () => AdminCouponSchema.array().parse(await authorized('/admin/billing/coupons')),
  });

  const createCoupon = useMutation({
    mutationFn: async () => {
      const payload = AdminCreateCouponSchema.parse({
        code: couponCode,
        discountType,
        discountValue: Number(discountValue),
        maxRedemptions: maxRedemptions ? Number(maxRedemptions) : null,
        active: true,
      });
      return AdminCouponSchema.parse(await authorized('/admin/billing/coupons', 'POST', payload));
    },
    onSuccess: async () => {
      setCouponCode('');
      setMaxRedemptions('');
      await client.invalidateQueries({ queryKey: ['admin-billing-coupons', user?.id] });
    },
  });

  const recon = reconQuery.data;
  const cost = costQuery.data;
  const coupons = couponsQuery.data;

  return (
    <div className="space-y-6">
      <PaymentsModePanel />
      <RazorpayReconcilePanel
        report={recon?.razorpay}
        onRan={async () => {
          await reconQuery.refetch();
        }}
      />
      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-foreground">Billing reconciliation report</h3>
            <p className="text-xs text-muted-foreground">
              Compares recorded payment events against issued GST invoices and refund credit notes.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            loading={reconQuery.isFetching}
            onClick={() => void reconQuery.refetch()}
          >
            Refresh reconciliation
          </Button>
        </div>

        {recon && (
          <>
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              <div className="rounded-xl border border-border bg-background/60 p-3">
                <span className="text-muted-foreground">Gross billed</span>
                <strong className="mt-1 block text-base">
                  {formatInrPaise(recon.summary.grossBilledPaise)}
                </strong>
              </div>
              <div className="rounded-xl border border-border bg-background/60 p-3">
                <span className="text-muted-foreground">Refunded</span>
                <strong className="mt-1 block text-base">
                  {formatInrPaise(recon.summary.refundedPaise)}
                </strong>
              </div>
              <div className="rounded-xl border border-border bg-background/60 p-3">
                <span className="text-muted-foreground">Net revenue</span>
                <strong className="mt-1 block text-base">
                  {formatInrPaise(recon.summary.netBilledPaise)}
                </strong>
              </div>
              <div className="rounded-xl border border-border bg-background/60 p-3">
                <span className="text-muted-foreground">Mismatches</span>
                <strong className="mt-1 block text-base">{recon.summary.mismatchCount}</strong>
              </div>
            </div>

            {recon.mismatches.length === 0 ? (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">
                All {recon.summary.totalInvoicesIssued} invoices and{' '}
                {recon.summary.totalCreditNotesIssued} credit notes reconcile cleanly.
              </p>
            ) : (
              <ul className="divide-y divide-border text-xs">
                {recon.mismatches.map((m, idx) => (
                  <li key={`${m.kind}-${m.referenceId}-${idx}`} className="py-2">
                    <Badge variant="destructive" className="mr-2">
                      {m.kind}
                    </Badge>
                    <span className="font-medium">{m.referenceId}</span> · {m.details}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-foreground">Cost-per-user &amp; plan margins (30d)</h3>
            <p className="text-xs text-muted-foreground">
              Aggregated AI spend vs net billed revenue over the trailing 30 days.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            loading={costQuery.isFetching}
            onClick={() => void costQuery.refetch()}
          >
            Refresh costs
          </Button>
        </div>

        {cost && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="py-2 pr-3">Plan</th>
                    <th className="py-2 pr-3">Users</th>
                    <th className="py-2 pr-3">Net revenue</th>
                    <th className="py-2 pr-3">AI calls (30d)</th>
                    <th className="py-2 pr-3">AI cost (USD)</th>
                    <th className="py-2">Est. margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {cost.byPlan.map((row) => (
                    <tr key={row.planCode}>
                      <td className="py-2 pr-3 font-semibold">{row.planCode}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.activeUsers}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {formatInrPaise(row.netRevenuePaise)}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{row.aiRequests30d}</td>
                      <td className="py-2 pr-3 tabular-nums">${row.aiCostUsd30d.toFixed(4)}</td>
                      <td className="py-2 tabular-nums">
                        {formatInrPaise(row.estimatedMarginPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="py-2 pr-3">User</th>
                    <th className="py-2 pr-3">Plan</th>
                    <th className="py-2 pr-3">Net rev (30d)</th>
                    <th className="py-2 pr-3">AI calls</th>
                    <th className="py-2 pr-3">Credits used</th>
                    <th className="py-2">Margin est.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {cost.items.map((row) => (
                    <tr key={row.userId}>
                      <td className="py-2 pr-3">{row.email}</td>
                      <td className="py-2 pr-3">{row.planCode}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {formatInrPaise(row.netRevenue30dPaise)}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{row.aiRequests30d}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.creditsUsed30d}</td>
                      <td className="py-2 tabular-nums">
                        {formatInrPaise(row.marginPaiseApprox)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <Button
                size="sm"
                variant="outline"
                disabled={costPage === 1}
                onClick={() => setCostPage((p) => Math.max(1, p - 1))}
              >
                Prev
              </Button>
              <span>
                Page {cost.page} of {Math.max(1, Math.ceil(cost.total / cost.limit))}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={cost.page * cost.limit >= cost.total}
                onClick={() => setCostPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </>
        )}
      </section>

      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <h3 className="font-semibold text-foreground">Promotional coupons</h3>
        <form
          className="flex flex-wrap items-end gap-2 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createCoupon.mutate();
          }}
        >
          <label>
            Code
            <input
              required
              maxLength={40}
              value={couponCode}
              placeholder="WELCOME20"
              className="field mt-1 w-32 uppercase"
              onChange={(e) => setCouponCode(e.target.value)}
            />
          </label>
          <label>
            Type
            <select
              className="field mt-1 w-32"
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as 'PERCENT' | 'FIXED_PAISE')}
            >
              <option value="PERCENT">Percent (%)</option>
              <option value="FIXED_PAISE">Fixed (paise)</option>
            </select>
          </label>
          <label>
            Value
            <input
              required
              type="number"
              min={1}
              value={discountValue}
              className="field mt-1 w-24"
              onChange={(e) => setDiscountValue(e.target.value)}
            />
          </label>
          <label>
            Max uses
            <input
              type="number"
              min={1}
              value={maxRedemptions}
              placeholder="Unlimited"
              className="field mt-1 w-24"
              onChange={(e) => setMaxRedemptions(e.target.value)}
            />
          </label>
          <Button type="submit" size="sm" loading={createCoupon.isPending}>
            Create coupon
          </Button>
        </form>
        {createCoupon.isError && (
          <p role="alert" className="text-xs text-destructive">
            {createCoupon.error.message}
          </p>
        )}
        {coupons && coupons.length > 0 && (
          <ul className="divide-y divide-border text-xs">
            {coupons.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <strong className="font-mono">{c.code}</strong> ·{' '}
                  {c.discountType === 'PERCENT'
                    ? `${c.discountValue}% off`
                    : `${formatInrPaise(c.discountValue)} off`}{' '}
                  · {c.redemptionCount}
                  {c.maxRedemptions ? `/${c.maxRedemptions}` : ''} redeemed
                </span>
                <Badge variant={c.active ? 'success' : 'outline'}>
                  {c.active ? 'Active' : 'Inactive'}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div>
          <h3 className="font-semibold text-foreground">Plan pricing (INR, incl. 18% GST)</h3>
          <p className="text-xs text-muted-foreground">
            Free stays ₹0. Valid amounts are ₹1–₹1,00,000. Changes apply to new checkouts only;
            existing subscribers keep their current price until renewal.
          </p>
        </div>
        {updatePrice.isError && (
          <p role="alert" className="text-xs text-destructive">
            {updatePrice.error.message}
          </p>
        )}
        {updatePrice.isSuccess && (
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
            Plan price updated. New checkouts will use this amount.
          </p>
        )}
        {pricesQuery.data && (
          <div className="grid gap-2 sm:grid-cols-2">
            {pricesQuery.data.map((item) => {
              const slotKey = `${item.planCode}:${item.billingInterval}`;
              const value = priceDrafts[slotKey] ?? String(Math.round(item.amountPaise / 100));
              return (
                <form
                  key={slotKey}
                  className="flex flex-wrap items-end justify-between gap-2 rounded-xl border border-border bg-background/60 p-3 text-xs"
                  onSubmit={(e) => {
                    e.preventDefault();
                    updatePrice.mutate(item);
                  }}
                >
                  <label className="space-y-1">
                    <span className="block font-semibold text-foreground">{item.label}</span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      step={1}
                      required
                      aria-label={`${item.label} INR`}
                      value={value}
                      className="field h-8 w-28 text-xs"
                      onChange={(e) =>
                        setPriceDrafts((prev) => ({ ...prev, [slotKey]: e.target.value }))
                      }
                    />
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">
                      {formatInrPaise(item.amountPaise)}
                    </span>
                    <Button type="submit" size="sm" variant="outline" loading={updatePrice.isPending}>
                      Save
                    </Button>
                  </div>
                </form>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-foreground">Refund requests</h3>
            <p className="text-xs text-muted-foreground">
              Review user refund requests. Approval calls Razorpay test refund API, issues a
              credit note, and downgrades active plans when applicable.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            loading={refundRequestsQuery.isFetching}
            onClick={() => void refundRequestsQuery.refetch()}
          >
            Refresh
          </Button>
        </div>
        {decideRefund.isError && (
          <p role="alert" className="text-xs text-destructive">
            {decideRefund.error.message}
          </p>
        )}
        {decideRefund.isSuccess && (
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
            Refund request {decideRefund.data.status.toLowerCase()}.
          </p>
        )}
        {refundRequestsQuery.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading refund requests…</p>
        ) : !refundRequestsQuery.data?.length ? (
          <p className="text-xs text-muted-foreground">No refund requests submitted yet.</p>
        ) : (
          <ul className="divide-y divide-border text-xs">
            {refundRequestsQuery.data.map((req: RefundRequestItemDto) => {
              const processing = req.status === 'PROCESSING';
              const stuck =
                processing &&
                Date.now() - new Date(req.updatedAt).getTime() > REFUND_PROCESSING_STALE_MS;
              const canDecide =
                processing || req.status === 'REQUESTED' || req.status === 'FAILED';
              const noteVal = refundNotes[req.id] ?? '';
              return (
                <li key={req.id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong className="font-mono">{req.invoiceNumber}</strong> ·{' '}
                      {req.userEmail ?? req.userId} · {formatInrPaise(req.amountPaise)}
                    </span>
                    <Badge
                      variant={
                        req.status === 'REFUNDED' || req.status === 'APPROVED'
                          ? 'success'
                          : req.status === 'REJECTED' || req.status === 'FAILED'
                            ? 'destructive'
                            : 'outline'
                      }
                    >
                      {req.status}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">User reason: {req.reason}</p>
                  {req.providerRefundId && (
                    <p className="font-mono text-muted-foreground">
                      Refund ref: {req.providerRefundId}
                    </p>
                  )}
                  {req.subscriptionCancelFailed && (
                    <p role="alert" className="font-medium text-destructive">
                      Cancel the Razorpay subscription manually
                    </p>
                  )}
                  {processing && (
                    <p className="text-muted-foreground">
                      {stuck
                        ? 'Still processing after 10 minutes. Approve again to retry.'
                        : 'Refund is being processed with Razorpay.'}
                    </p>
                  )}
                  {req.adminNote && !canDecide && (
                    <p className="text-muted-foreground">Admin note: {req.adminNote}</p>
                  )}
                  {canDecide && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        aria-label={`Decision note for ${req.invoiceNumber}`}
                        placeholder="Decision note (min 2 chars)"
                        value={noteVal}
                        className="field h-8 min-w-[200px] flex-1 text-xs"
                        onChange={(e) =>
                          setRefundNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          noteVal.trim().length < 2 ||
                          decideRefund.isPending ||
                          (processing && !stuck)
                        }
                        onClick={() =>
                          decideRefund.mutate({
                            id: req.id,
                            decision: 'APPROVED',
                            note: noteVal.trim(),
                          })
                        }
                      >
                        Approve refund
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={noteVal.trim().length < 2 || decideRefund.isPending || processing}
                        onClick={() =>
                          decideRefund.mutate({
                            id: req.id,
                            decision: 'REJECTED',
                            note: noteVal.trim(),
                          })
                        }
                      >
                        Reject
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
