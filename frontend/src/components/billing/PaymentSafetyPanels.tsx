import { useMutation, useQuery } from '@tanstack/react-query';
import { PaymentsModeSchema, type AdminReconciliationReportDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatInrPaise } from './InvoicePrintModal';

const amount = (paise: number | null) => (paise === null ? '—' : formatInrPaise(paise));

export function PaymentsModePanel() {
  const user = useSession();
  const { data } = useQuery({
    queryKey: ['admin-payments-mode', user?.id],
    queryFn: async () =>
      PaymentsModeSchema.parse(await authorized('/admin/billing/payments-mode')),
  });
  if (!data) return null;

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-foreground">Payments mode</h3>
        <Badge variant={data.livePaymentsEnabled ? 'success' : 'outline'}>
          Live payments {data.livePaymentsEnabled ? 'ON' : 'OFF'}
        </Badge>
      </div>
      <ul className="space-y-1 text-xs">
        {(
          [
            ['Razorpay', data.razorpay],
            ['Stripe', data.stripe],
          ] as const
        ).map(([name, p]) => (
          <li key={name}>
            <strong>{name}</strong> ·{' '}
            {p.configured
              ? `${p.mode === 'UNKNOWN' ? 'unrecognised' : p.mode?.toLowerCase()} key ${p.keyPrefix ?? ''}`
              : 'keys not configured'}{' '}
            · webhook secret configured: {p.webhookSecretConfigured ? 'yes' : 'no'}
          </li>
        ))}
      </ul>
      {data.warnings.map((warning) => (
        <p key={warning} role="alert" className="text-xs text-destructive">
          {warning}
        </p>
      ))}
    </section>
  );
}

export function RazorpayReconcilePanel({
  report,
  onRan,
}: {
  report: AdminReconciliationReportDto['razorpay'];
  onRan: () => Promise<void>;
}) {
  const run = useMutation({
    mutationFn: async () =>
      (await authorized('/admin/billing/reconciliation', 'POST')) as { skipped?: string },
    onSuccess: onRan,
  });

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-foreground">Razorpay reconciliation (last 48h)</h3>
          <p className="text-xs text-muted-foreground">
            Report only: nothing is changed automatically.
          </p>
        </div>
        <Button size="sm" variant="outline" loading={run.isPending} onClick={() => run.mutate()}>
          Run now
        </Button>
      </div>

      {run.data?.skipped && (
        <p role="status" className="text-xs text-muted-foreground">
          Razorpay keys are not configured.
        </p>
      )}
      {run.isError && (
        <p role="alert" className="text-xs text-destructive">
          {run.error.message}
        </p>
      )}
      {!report ? (
        <p className="text-xs text-muted-foreground">No report yet.</p>
      ) : 'failed' in report ? (
        <p role="alert" className="text-xs text-destructive">
          The run on {new Date(report.generatedAt).toLocaleString()} could not read Razorpay.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Run {new Date(report.generatedAt).toLocaleString()}
            {report.truncated ? ' · incomplete: too many records to check them all' : ''}
          </p>
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            {(
              [
                ['Matched', report.matched],
                ['Captured, no invoice', report.capturedWithoutInvoice],
                ['Invoice, no capture', report.invoiceWithoutCapture],
                ['Amount mismatch', report.amountMismatch],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-xl border border-border bg-background/60 p-3">
                <span className="text-muted-foreground">{label}</span>
                <strong className="mt-1 block text-base">{value}</strong>
              </div>
            ))}
          </div>
          {report.rows.length > 0 && (
            <ul className="divide-y divide-border text-xs">
              {report.rows.map((row) => (
                <li key={`${row.category}-${row.paymentId}-${row.invoiceNumber}`} className="py-2">
                  <Badge variant="destructive" className="mr-2">
                    {row.category.replace(/_/g, ' ')}
                  </Badge>
                  <span className="break-all font-medium">{row.paymentId}</span>
                  {row.invoiceNumber ? ` · ${row.invoiceNumber}` : ''} · invoice{' '}
                  {amount(row.invoiceAmountPaise)} · Razorpay {amount(row.razorpayAmountPaise)} ·{' '}
                  {row.status}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
