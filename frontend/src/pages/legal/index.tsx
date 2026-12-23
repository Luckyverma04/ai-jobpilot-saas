import { ContactPage } from './ContactPage';
import { PrivacyPage } from './PrivacyPage';
import { RefundsPage } from './RefundsPage';
import { TermsPage } from './TermsPage';

export const LEGAL_PAGES = {
  '/privacy': PrivacyPage,
  '/terms': TermsPage,
  '/refunds': RefundsPage,
  '/contact': ContactPage,
} as const;

export default function LegalRoute({ path }: { path: string }) {
  const Page = LEGAL_PAGES[path as keyof typeof LEGAL_PAGES];
  return <Page />;
}
