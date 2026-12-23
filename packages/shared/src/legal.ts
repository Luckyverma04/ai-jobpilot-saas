/**
 * Owner-supplied legal details, kept in one place. The legal pages read only this object.
 * A `null` value is pending and is left off the page: never fill one with a guess.
 */
export interface LegalDetails {
  productName: string;
  owner: string;
  contactEmail: string;
  location: string;
  grievanceOfficer: string;
  grievanceEmail: string;
  /** Proposed refund window; applies after the first payment. */
  refundWindowDays: number;
  minimumAge: number;
  livePayments: boolean;
  /** Pending owner confirmation: a number is shown only when set. */
  gstRegistration: string | null;
  /** Pending legal review. */
  jurisdiction: string | null;
  /** Policy version. Signup and the in-app banner record acceptance of this value. */
  version: string;
  /** Date the policy text was last changed (YYYY-MM-DD). */
  lastUpdated: string;
  reviewStatus: 'DRAFT_PENDING_LEGAL_REVIEW' | 'APPROVED';
  /** Mirror the server defaults JOB_RETENTION_DAYS and LOG_RETENTION_DAYS. */
  jobRetentionDays: number;
  logRetentionDays: number;
}

export const LEGAL: Readonly<LegalDetails> = {
  productName: 'AI JobPilot',
  owner: 'Lucky Verma',
  contactEmail: 'lv001490@gmail.com',
  location: 'Bengaluru, Karnataka, India',
  grievanceOfficer: 'Lucky Verma',
  grievanceEmail: 'lv001490@gmail.com',
  refundWindowDays: 7,
  minimumAge: 18,
  livePayments: false,
  gstRegistration: null,
  jurisdiction: null,
  version: '2026-12-v1',
  lastUpdated: '2026-12-23',
  reviewStatus: 'DRAFT_PENDING_LEGAL_REVIEW',
  jobRetentionDays: 30,
  logRetentionDays: 45,
};
