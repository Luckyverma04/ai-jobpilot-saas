import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { authorized } from '@/api/client';
import { closeMfaChallenge, type MfaChallenge } from '@/api/mfaChallenge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/PagePrimitives';

function CodePrompt() {
  const id = useId();
  const [recovery, setRecovery] = useState(false);
  const [value, setValue] = useState('');
  const verify = useMutation({
    mutationFn: () =>
      authorized('/auth/mfa/verify', 'POST', recovery ? { recoveryCode: value } : { code: value }),
    onSuccess: () => closeMfaChallenge(true),
  });
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!verify.isPending) verify.mutate();
      }}
    >
      <label className="block max-w-xs font-medium" htmlFor={id}>
        {recovery ? 'Recovery code' : '6-digit code from your authenticator app'}
      </label>
      <input
        // The page is waiting on this code, so the keyboard starts here.
        autoFocus
        key={String(recovery)}
        id={id}
        className="field max-w-xs"
        required
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-invalid={verify.isError}
        aria-describedby={verify.isError ? id + '-error' : undefined}
        {...(recovery
          ? { autoComplete: 'off', placeholder: 'xxxx-xxxx-xxxx', maxLength: 64 }
          : {
              autoComplete: 'one-time-code',
              inputMode: 'numeric' as const,
              pattern: '[0-9]{6}',
              maxLength: 6,
            })}
      />
      {verify.isError && (
        <p id={id + '-error'} role="alert" className="text-destructive">
          {verify.error.message}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={verify.isPending}>
          Verify
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => closeMfaChallenge(false)}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          variant="link"
          onClick={() => {
            setRecovery(!recovery);
            setValue('');
            verify.reset();
          }}
        >
          {recovery ? 'Use the authenticator app' : 'Use a recovery code'}
        </Button>
      </div>
    </form>
  );
}

export default function AdminMfaPrompt({ challenge }: { challenge: MfaChallenge }) {
  return (
    <Section
      className="mb-6"
      title={challenge === 'code' ? 'Confirm it is you' : 'Set up two-factor login'}
      description={
        challenge === 'code'
          ? 'Admin pages ask for a code every 12 hours.'
          : 'Admin pages are closed to this account until two-factor login is on.'
      }
    >
      {challenge === 'code' ? (
        <CodePrompt />
      ) : (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <Link
            to="/settings#two-factor-login"
            className="font-semibold text-primary underline underline-offset-4"
            onClick={() => closeMfaChallenge(false)}
          >
            Set it up in Settings
          </Link>
          <Button size="sm" variant="secondary" onClick={() => closeMfaChallenge(false)}>
            Dismiss
          </Button>
        </div>
      )}
    </Section>
  );
}
