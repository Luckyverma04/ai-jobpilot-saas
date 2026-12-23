import { LEGAL, type LegalDetails } from '@jobpilot/shared';
import { LegalLayout, Mail, Part } from './LegalLayout';

export function ContactPage({ legal = LEGAL }: { legal?: LegalDetails }) {
  return (
    <LegalLayout title="Contact" legal={legal}>
      <Part title={legal.productName}>
        <p>Run by {legal.owner}</p>
        <p>{legal.location}</p>
        <p>
          Email: <Mail address={legal.contactEmail} />
        </p>
        {legal.gstRegistration && <p>GST registration: {legal.gstRegistration}</p>}
      </Part>
      <Part title="Grievance officer">
        <p>{legal.grievanceOfficer}</p>
        <p>
          Email: <Mail address={legal.grievanceEmail} />
        </p>
      </Part>
    </LegalLayout>
  );
}
