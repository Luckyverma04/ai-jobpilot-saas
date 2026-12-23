import { useState } from 'react';

const CONFIRM =
  'Approve only keys on paid, billing-linked projects whose terms exclude training on your data.';

export function PersonalDataApproval({
  name,
  allowed,
  approved,
  termsRef,
  busy,
  onChange,
}: {
  name: string;
  allowed: boolean;
  approved: boolean;
  termsRef: string | null;
  busy: boolean;
  onChange: (patch: { personalDataApproved: boolean; personalDataTermsRef?: string }) => void;
}) {
  const [terms, setTerms] = useState(termsRef ?? '');
  const ready = terms.trim().length >= 3;
  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
      <label className="flex items-center gap-2 font-medium text-foreground">
        <input
          type="checkbox"
          role="switch"
          aria-label={`Approved for personal data: ${name}`}
          checked={approved}
          disabled={!allowed || busy || (!approved && !ready)}
          onChange={(e) => {
            if (!e.target.checked) onChange({ personalDataApproved: false });
            else if (window.confirm(CONFIRM))
              onChange({ personalDataApproved: true, personalDataTermsRef: terms.trim() });
          }}
        />
        Approved for personal data
      </label>
      {allowed ? (
        <label className="block text-muted-foreground">
          Terms reference (required to approve)
          <input
            aria-label={`Terms reference: ${name}`}
            className="field mt-1"
            maxLength={300}
            value={terms}
            disabled={busy || approved}
            placeholder="Link or ticket for the data-handling terms"
            onChange={(e) => setTerms(e.target.value)}
          />
        </label>
      ) : (
        <p className="text-muted-foreground">
          This provider can never receive personal data: its terms allow use of prompts.
        </p>
      )}
    </div>
  );
}
