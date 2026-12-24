import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import {
  AuthSessionSchema,
  MfaRecoveryCodesSchema,
  MfaSetupSchema,
  MfaStatusSchema,
  type MfaSetupDto,
} from '@jobpilot/shared';
import { ApiClientError, authorized, publicPost, setSession, useSession } from '@/api/client';
import { closeMfaChallenge } from '@/api/mfaChallenge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/Loader';
import { Section } from '@/components/ui/PagePrimitives';

type Action = 'setup' | 'enable' | 'regenerate' | 'disable';
const paths: Record<Action, string> = {
  setup: 'setup',
  enable: 'enable',
  regenerate: 'recovery-codes/regenerate',
  disable: 'disable',
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [note, setNote] = useState('');
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() =>
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(text))
            .then(
              () => setNote('Copied'),
              () => setNote('Could not copy. Select the text instead.'),
            )
        }
      >
        {label}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {note}
      </span>
    </>
  );
}

function download(codes: string[]) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob(['AI JobPilot recovery codes. Each works once.\n\n' + codes.join('\n') + '\n'], {
      type: 'text/plain',
    }),
  );
  link.download = 'jobpilot-recovery-codes.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function TwoFactorCard() {
  const user = useSession();
  const { hash } = useLocation();
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  // Held only here, so the key and the codes are gone once the card is left.
  const [pending, setPending] = useState<MfaSetupDto>();
  const [codes, setCodes] = useState<string[]>();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  /** The action waiting for the password to be typed again. */
  const [reauth, setReauth] = useState<Action>();
  const query = useQuery({
    queryKey: ['mfa-status', user?.id],
    queryFn: async () => MfaStatusSchema.parse(await authorized('/auth/mfa/status')),
  });
  const act = useMutation({
    gcTime: 0,
    mutationFn: async ({ action, entered }: { action: Action; entered?: string }) => {
      // The server wants a recent password entry: sign in again, then carry on.
      if (entered && user)
        setSession(
          AuthSessionSchema.parse(
            await publicPost('login', { email: user.email, password: entered }),
          ),
        );
      const data = await authorized(
        '/auth/mfa/' + paths[action],
        'POST',
        action === 'setup' ? {} : { code },
      );
      if (action === 'setup') setPending(MfaSetupSchema.parse(data));
      else if (action !== 'disable') setCodes(MfaRecoveryCodesSchema.parse(data).recoveryCodes);
      if (action === 'enable') {
        setPending(undefined);
        closeMfaChallenge(false);
      }
    },
    onSuccess: () => {
      setCode('');
      setPassword('');
      setReauth(undefined);
      void query.refetch();
    },
    onError: (error, { action }) => {
      if (error instanceof ApiClientError && error.code === 'REAUTH_REQUIRED') setReauth(action);
    },
  });
  const loaded = !!query.data;
  useEffect(() => {
    if (!loaded || hash !== '#two-factor-login') return;
    anchor.current?.scrollIntoView?.();
    anchor.current?.focus();
  }, [loaded, hash]);

  const failed =
    act.error && !(act.error instanceof ApiClientError && act.error.code === 'REAUTH_REQUIRED');
  const status = query.data;
  const codeField = (
    <>
      <label className="block font-medium" htmlFor={id + 'code'}>
        6-digit code from your authenticator app
      </label>
      <input
        id={id + 'code'}
        className="field max-w-xs"
        autoComplete="one-time-code"
        inputMode="numeric"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
        aria-invalid={!!failed}
        aria-describedby={failed ? id + 'error' : undefined}
      />
    </>
  );

  return (
    <div ref={anchor} id="two-factor-login" tabIndex={-1}>
      <Section
        title="Two-factor login (admins)"
        description="Admin pages will ask for a code from your phone as well as your password."
      >
        <div className="space-y-4 text-sm">
          {query.isPending && <Loader label="Checking two-factor login…" />}
          {query.isError && (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <span>{query.error.message}</span>
              <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                Try again
              </Button>
            </div>
          )}

          {reauth ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                act.mutate({ action: reauth, entered: password });
              }}
            >
              <p role="status">Enter your password to confirm it is you.</p>
              <label className="block max-w-xs font-medium">
                Password
                <input
                  autoFocus
                  className="field"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <div className="flex gap-3">
                <Button type="submit" size="sm" loading={act.isPending}>
                  Continue
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setReauth(undefined);
                    setPassword('');
                    act.reset();
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : codes ? (
            <div className="space-y-3">
              <p role="status" className="font-medium">
                Two-factor login is on. Save these recovery codes now: they are not shown again.
              </p>
              <p className="text-muted-foreground">
                Each code works once, in place of the app, if you lose your phone.
              </p>
              <ul aria-label="Recovery codes" className="grid gap-1 font-mono sm:grid-cols-2">
                {codes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                <CopyButton text={codes.join('\n')} label="Copy codes" />
                <Button type="button" size="sm" variant="outline" onClick={() => download(codes)}>
                  Download .txt
                </Button>
                <Button type="button" size="sm" onClick={() => setCodes(undefined)}>
                  I have saved them
                </Button>
              </div>
            </div>
          ) : status && !status.enrolled ? (
            pending ? (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.mutate({ action: 'enable' });
                }}
              >
                <p>
                  In Google Authenticator / Microsoft Authenticator choose “Enter a setup key”, then
                  type this key (time-based):
                </p>
                <p className="break-all rounded-lg border bg-muted/40 p-3 font-mono text-base">
                  <span aria-label="Setup key">{pending.secret}</span>
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <CopyButton text={pending.secret} label="Copy key" />
                  <a className="text-primary underline underline-offset-4" href={pending.otpauthUri}>
                    Open in an authenticator app on this device
                  </a>
                </div>
                {codeField}
                <Button type="submit" size="sm" loading={act.isPending}>
                  Turn on
                </Button>
              </form>
            ) : (
              <>
                <p>
                  Two-factor login is off.
                  {status.required && ' It is required to use the admin pages.'}
                </p>
                <Button
                  type="button"
                  size="sm"
                  loading={act.isPending}
                  onClick={() => act.mutate({ action: 'setup' })}
                >
                  Set up two-factor login
                </Button>
              </>
            )
          ) : status ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                act.mutate({ action: 'regenerate' });
              }}
            >
              <p>
                Two-factor login is on. Recovery codes left: {status.recoveryCodesLeft}.{' '}
                {status.verifiedForSession
                  ? 'This session is verified.'
                  : 'This session has not been verified yet.'}
              </p>
              <p className="text-muted-foreground">
                To replace the recovery codes or turn this off, enter a current code.
                {status.required && ' The server requires it, so it cannot be turned off.'}
              </p>
              {codeField}
              <div className="flex flex-wrap gap-3">
                <Button type="submit" size="sm" variant="outline" loading={act.isPending}>
                  New recovery codes
                </Button>
                {!status.required && (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={act.isPending}
                    onClick={(e) => {
                      if (e.currentTarget.form?.reportValidity())
                        act.mutate({ action: 'disable' });
                    }}
                  >
                    Turn off
                  </Button>
                )}
              </div>
            </form>
          ) : null}

          {failed && (
            <p id={id + 'error'} role="alert" className="text-destructive">
              {act.error.message}
            </p>
          )}
        </div>
      </Section>
    </div>
  );
}
