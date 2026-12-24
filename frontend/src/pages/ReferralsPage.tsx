import { Gift } from 'lucide-react';
import { PageHeader, Section } from '@/components/ui/PagePrimitives';
import { ReferralCard } from '@/components/billing/ReferralCard';

export function ReferralsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        icon={Gift}
        title="Referrals"
        accent="& rewards"
        subtitle="Share your personal invite code. Credits award after a friend verifies email and completes a qualifying paid plan."
      />
      <Section
        title="Your invite link & credit balance"
        description="Track pending invites, monthly cap progress, or enter a friend’s code below."
      >
        <ReferralCard />
      </Section>
    </div>
  );
}

export default ReferralsPage;
