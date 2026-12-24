import { type InvoiceDto } from '@jobpilot/shared';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Printer, X } from 'lucide-react';

export function formatInrPaise(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise) / 100;
  return `${neg ? '-' : ''}₹${abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function InvoicePrintModal({
  invoice,
  onClose,
}: {
  invoice: InvoiceDto;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="invoice-print-title"
      className="print-invoice-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
    >
      <div className="print-invoice-root max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              AI JobPilot · {invoice.businessGstin ? 'Tax Invoice' : 'Invoice'}
            </p>
            <h2 id="invoice-print-title" className="mt-1 text-xl font-bold">
              {invoice.invoiceNumber}
            </h2>
            <p className="text-xs text-muted-foreground">
              Issued {new Date(invoice.createdAt).toLocaleString()}
              {invoice.provider ? ` · ${invoice.provider}` : ''}
            </p>
            {invoice.businessLegalName && (
              <p className="mt-1 text-sm font-medium">{invoice.businessLegalName}</p>
            )}
            {invoice.businessGstin && (
              <p className="text-xs text-muted-foreground">GSTIN: {invoice.businessGstin}</p>
            )}
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <Badge variant={invoice.status === 'PAID' ? 'success' : 'outline'}>
              {invoice.status}
            </Badge>
            <Button size="sm" variant="secondary" onClick={() => window.print()}>
              <Printer size={14} />
              Print / Save PDF
            </Button>
            <Button size="sm" variant="ghost" aria-label="Close invoice" onClick={onClose}>
              <X size={16} />
            </Button>
          </div>
        </div>

        <div className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-muted/30 p-3">
            <p className="text-xs font-semibold uppercase text-muted-foreground">Billed To</p>
            <p className="mt-1 font-medium">{invoice.customerName || 'AI JobPilot Customer'}</p>
            <p className="text-xs text-muted-foreground">
              {invoice.customerEmail || 'Private account record'}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-muted/30 p-3">
            <p className="text-xs font-semibold uppercase text-muted-foreground">Subscription</p>
            <p className="mt-1 font-medium">
              {invoice.planCode} · {invoice.billingInterval}
            </p>
            <p className="text-xs text-muted-foreground">
              Period: {new Date(invoice.periodStart).toLocaleDateString()} –{' '}
              {new Date(invoice.periodEnd).toLocaleDateString()}
            </p>
          </div>
        </div>

        <table className="mt-5 w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="py-2">Description</th>
              <th className="py-2 text-right">Qty</th>
              <th className="py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {invoice.lines.map((line, i) => (
              <tr key={`${line.description}-${i}`}>
                <td className="py-2.5 pr-3">{line.description}</td>
                <td className="py-2.5 text-right tabular-nums">{line.quantity}</td>
                <td className="py-2.5 text-right tabular-nums">
                  {formatInrPaise(line.amountPaise)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-4 space-y-1.5 border-t border-border pt-4 text-sm">
          <div className="flex justify-between text-muted-foreground">
            <span>Taxable value (ex-GST)</span>
            <span className="tabular-nums">{formatInrPaise(invoice.subtotalPaise)}</span>
          </div>
          <div className="flex justify-between text-muted-foreground">
            <span>GST ({(invoice.taxRateBps / 100).toFixed(0)}%)</span>
            <span className="tabular-nums">{formatInrPaise(invoice.taxPaise)}</span>
          </div>
          <div className="flex justify-between text-base font-bold">
            <span>Total Paid ({invoice.currency})</span>
            <span className="tabular-nums">{formatInrPaise(invoice.totalPaise)}</span>
          </div>
        </div>

        {invoice.creditNotes.length > 0 && (
          <div className="mt-5 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
            <p className="font-semibold">Credit Notes / Refunds</p>
            {invoice.creditNotes.map((cn) => (
              <div key={cn.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {cn.creditNoteNumber} · {cn.reason} ({new Date(cn.createdAt).toLocaleDateString()})
                </span>
                <strong className="tabular-nums">-{formatInrPaise(cn.totalPaise)}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
