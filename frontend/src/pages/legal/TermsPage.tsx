import { Link } from 'react-router-dom';
import { LEGAL, type LegalDetails } from '@jobpilot/shared';
import { LegalLayout, Mail, Part, Points } from './LegalLayout';

export function TermsPage({ legal = LEGAL }: { legal?: LegalDetails }) {
  return (
    <LegalLayout title="Terms of Service" legal={legal}>
      <p>
        {legal.productName} is run by {legal.owner}, {legal.location}. By creating an account or
        using the service you agree to these terms.
      </p>

      <Part title="The service">
        <p>
          {legal.productName} helps you find and compare jobs, work on your resume, practise for
          interviews and track applications.
        </p>
        <Points
          items={[
            'It does not guarantee interviews, offers or a job.',
            'AI output, match scores and other automated results may be wrong or incomplete. Check them before you rely on them.',
            'It does not apply to jobs for you: there is no Auto-Apply or automatic job submission.',
            'Job listings come from other sources and may be out of date or inaccurate.',
          ]}
        />
      </Part>

      <Part title="Your account">
        <p>
          You must be at least {legal.minimumAge} years old, give accurate details and keep your
          password safe. You are responsible for what is done through your account.
        </p>
      </Part>

      <Part title="Acceptable use">
        <Points
          items={[
            'Do not break the law or infringe anyone’s rights.',
            'Do not upload another person’s information without their permission.',
            'Do not try to get around security or usage limits, overload the service or access other accounts.',
            'Do not copy the service or collect its data in bulk.',
          ]}
        />
      </Part>

      <Part title="Ending your use">
        <p>
          You can delete your account in Settings at any time. We may suspend or close an account
          that breaks these terms or puts the service or other people at risk.
        </p>
      </Part>

      <Part title="Your content">
        <p>
          You keep the rights in your resume, answers and other content. You allow us to store and
          process it only to provide the service, as described in the{' '}
          <Link className="text-primary underline underline-offset-4" to="/privacy">
            Privacy Policy
          </Link>
          .
        </p>
      </Part>

      <Part title="Payments">
        {legal.livePayments ? (
          <p>
            Prices are shown before you pay. Refunds are covered by the{' '}
            <Link className="text-primary underline underline-offset-4" to="/refunds">
              Refund Policy
            </Link>
            .
          </p>
        ) : (
          <p>Paid plans are not yet available. No payment is collected.</p>
        )}
        {legal.gstRegistration && <p>GST registration: {legal.gstRegistration}</p>}
      </Part>

      <Part title="Liability">
        <p>
          The service is provided as it is, and it may sometimes be unavailable or make mistakes. As
          far as the law allows, we are not responsible for indirect losses, such as a missed job
          opportunity or a deadline. Nothing in these terms removes a right or a liability that the
          law does not allow to be removed.
        </p>
      </Part>

      <Part title="Governing law">
        <p>
          {legal.jurisdiction
            ? `These terms are governed by the laws of India, and disputes are subject to the courts of ${legal.jurisdiction}.`
            : 'Governing law and jurisdiction will be stated after legal review.'}
        </p>
      </Part>

      <Part title="Changes and contact">
        <p>
          When these terms change, their version and date change, and you may be asked to accept
          them again. Questions: <Mail address={legal.contactEmail} />
        </p>
      </Part>
    </LegalLayout>
  );
}
