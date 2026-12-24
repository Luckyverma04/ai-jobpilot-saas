import { LEGAL, type LegalDetails } from '@jobpilot/shared';
import { LegalLayout, Mail, Part, Points } from './LegalLayout';

export function PrivacyPage({ legal = LEGAL }: { legal?: LegalDetails }) {
  return (
    <LegalLayout title="Privacy Policy" legal={legal}>
      <p>
        {legal.productName} is run by {legal.owner}, {legal.location}. This page says what the
        service collects, why, who else processes it and what you can do about it.
      </p>

      <Part title="What we collect">
        <Points
          items={[
            'Account details: your name, email address and password. The password is stored only as a one-way hash.',
            'CV and resume files you upload, the text taken from them and the details parsed from that text.',
            'Your profile and job preferences, such as contact details, links, skills, work history, education, target roles, locations, salary expectations and work authorisation.',
            'Job activity: jobs you save or import, match results, application drafts and records, notes, follow-ups and interview dates.',
            'Interview practice answers, mock interview sessions, documents you add to your library and your career agent chat.',
            'GitHub, only if you use it: the repository code you choose to analyse and, if you connect your account, access tokens stored encrypted.',
            'Gmail, only if you connect it with read-only access: the service searches your mail for job-related messages and reads those to find job alerts. It keeps sender details, message identifiers and the jobs found, not copies of your emails. Access tokens are stored encrypted.',
            'Usage and security records: the IP address and browser of each sign-in, pages and actions used with the type of device, AI usage, and notifications sent to you.',
            'Referrals, if used: your personal invite code, pending/rewarded invite status, and bonus credit grants without showing another person’s resume or email to you.',
            'Campus cohorts, only if you opt in: your cohort membership and consent timestamp, used only to compute combined group totals once at least 5 students join.',
          ]}
        />
        <p>
          The website uses one sign-in cookie and your browser&rsquo;s local storage for interface
          settings. It does not use advertising cookies or third-party analytics. Administrators of
          the service can see account and usage information in order to run and secure it. Optional
          first-party page counts and onboarding funnel counts are stored only after you choose
          Accept on the analytics banner, with no user identifier, no IP address, no user-agent,
          and no query strings.
        </p>
      </Part>

      <Part title="Why we use it">
        <Points
          items={[
            'Finding and matching jobs, and tracking your applications.',
            'CV tools and interview preparation.',
            'Keeping your account and the service secure.',
            'Service emails: account verification, password reset, and job digests or reminders that you can turn off.',
          ]}
        />
        <p>
          Job titles and locations from saved job preferences are used as search terms on job boards
          and job search services. Your name and contact details are not sent with them.
        </p>
      </Part>

      <Part title="Basis for processing">
        <p>
          We process your data with your consent, given when you create an account, and as needed to
          provide the service you signed up for.
        </p>
      </Part>

      <Part title="AI and your personal data">
        <p>
          AI processing of personal data needs a separate consent that is off unless you turn it on.
          Your CV, your profile, the skills and target roles taken from them, your answers and your
          chat messages all count as personal data.
        </p>
        <Points
          items={[
            'Personal data is sent to an AI service only when an administrator has approved that service, with its data-handling terms recorded, and you have consented.',
            'Free-tier AI services are never used for personal data.',
            'Contact details are removed before sending, but the rest can still identify you.',
            'Without consent or an approved service, these features use built-in rules.',
            'Free AI is used only for public information, such as facts about your public GitHub repositories.',
          ]}
        />
        <p>You can withdraw the AI consent in Settings at any time, and it applies immediately.</p>
      </Part>

      <Part title="Who processes data for us">
        <Points
          items={[
            'Hosting: Vercel, which runs the website and server and keeps request logs.',
            'Database: Neon.',
            'File storage: S3-compatible object storage, for resume files and other uploads.',
            'Email delivery: Brevo.',
            'Cache and rate limiting: Upstash Redis.',
            'AI services: Google Gemini, Groq and OpenRouter, subject to the AI rules above. The software also supports OpenAI, Together, DeepSeek and Mistral, which receive nothing unless an administrator sets them up.',
            'Connected accounts: Google and GitHub, only if you connect them.',
            'Error monitoring: optional, using Sentry, and only if the administrator switches it on. Then only technical error details are sent: the error type, a shortened message, the place in the code and the page or request path without its query. CV text, form contents, cookies, headers, tokens and email addresses are removed first; the message is also cut to one line and filtered, although no automatic filter is perfect. A report from your browser goes to Sentry directly, so it sees your IP address and browser type when receiving it; we ask it not to store the IP address.',
            legal.livePayments
              ? 'Payments: the payment provider shown at checkout.'
              : 'Payments: paid plans are not yet available, so no payment provider receives your data.',
          ]}
        />
        <p>These providers may process data outside India.</p>
      </Part>

      <Part title="How long we keep it">
        <Points
          items={[
            'Account data: until you delete your account. Some records have shorter periods, below.',
            `Job listings: removed about ${legal.jobRetentionDays} days after they close, unless you saved or applied to them.`,
            `Logs and old notifications: about ${legal.logRetentionDays} days, sometimes longer for unread notifications, and shorter if the database is close to its storage limit.`,
            'Page and action history: about 30 days.',
            'Opt-in anonymous path counts and funnel totals: up to 90 days.',
            'Financial records, such as invoices and credit history: kept as required by law.',
          ]}
        />
        <p>
          Deleting your account erases your data and files and removes your name and email from the
          account. Financial records, administrator audit records and AI usage logs without your
          identifier may remain. Copies in provider backups may persist for a limited time.
        </p>
      </Part>

      <Part title="Your choices and rights">
        <Points
          items={[
            'Access and export: use “Download my data” in Settings.',
            'Correction: edit your profile, resume details and preferences in the app.',
            'Deletion: delete your account in Settings.',
            'AI consent: withdraw it in Settings.',
            'Campus cohort & analytics consent: leave a cohort at any time on the Campus Cohort page to erase your membership, or decline first-party analytics in the consent prompt.',
            'Complaints and other requests: write to the grievance officer named below.',
          ]}
        />
      </Part>

      <Part title="Age">
        <p>
          You must be at least {legal.minimumAge} years old to use the service. It is not meant for
          children, and it has no way of collecting parental consent.
        </p>
      </Part>

      <Part title="Changes and contact">
        <p>
          When this policy changes, its version and date change, and you may be asked to accept it
          again.
        </p>
        <p>
          Grievance officer: {legal.grievanceOfficer}, <Mail address={legal.grievanceEmail} />
        </p>
      </Part>
    </LegalLayout>
  );
}
