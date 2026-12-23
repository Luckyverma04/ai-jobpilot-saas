import { LEGAL, type LegalDetails } from '@jobpilot/shared';
import { LegalLayout, Mail, Part } from './LegalLayout';

export function RefundsPage({ legal = LEGAL }: { legal?: LegalDetails }) {
  return (
    <LegalLayout title="Refund Policy" legal={legal}>
      <Part title="Paid plans">
        {!legal.livePayments && <p>Paid plans are not currently available.</p>}
        <p>
          {legal.livePayments
            ? 'You can request a refund'
            : 'When they launch: refund requests can be made'}{' '}
          within {legal.refundWindowDays} days of the first payment.
        </p>
      </Part>
      <Part title="How to request">
        <p>
          Write to <Mail address={legal.contactEmail} /> from the email address of your account, and
          include the invoice number and the reason for the request.
        </p>
      </Part>
    </LegalLayout>
  );
}
