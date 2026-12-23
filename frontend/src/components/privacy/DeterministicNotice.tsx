import { PRIVACY_FALLBACK_MESSAGE } from '@jobpilot/shared';
import { Link } from 'react-router-dom';

/** Shown where a result was produced without AI to protect the user's personal data. */
export function DeterministicNotice({ when }: { when: unknown }) {
  if (!when) return null;
  return (
    <span role="note" className="block text-xs text-muted-foreground">
      {PRIVACY_FALLBACK_MESSAGE}{' '}
      <Link className="text-primary underline" to="/settings#ai-privacy">
        AI privacy settings
      </Link>
    </span>
  );
}

/** A server status message, with the settings link when it is the privacy fallback. */
export function FallbackText({ text }: { text: string | null | undefined }) {
  return text === PRIVACY_FALLBACK_MESSAGE ? <DeterministicNotice when /> : <>{text}</>;
}
