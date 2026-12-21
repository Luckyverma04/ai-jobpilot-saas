import { useEffect, useState, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AuthUserSchema } from '@jobpilot/shared';
import { authorized, logout, updateUser } from '@/api/client';
import { Brand } from '@/components/Brand';
import { Button } from '@/components/ui/button';
import { Bell, MailCheck } from 'lucide-react';
import { z } from 'zod';
export function EmailCheck({ email, id }: { email: string; id: string }) {
  const key = 'verification-read:' + id;
  const [read, mark] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const [notice, show] = useState(false),
    [code, setCode] = useState(''),
    [wait, tick] = useState(0),
    [message, say] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const status = useQuery({
    queryKey: ['verification', id],
    staleTime: 0,
    queryFn: async () =>
      z
        .object({ available: z.boolean(), delivery: z.string().optional(), retryAfter: z.number() })
        .parse(await authorized('/auth/verification')),
  });
  useEffect(() => {
    if (status.data) tick(status.data.retryAfter);
  }, [status.data, status.dataUpdatedAt]);
  useEffect(() => {
    if (!wait) return;
    const timer = setTimeout(() => tick((n) => Math.max(n - 1, 0)), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  const action = useMutation({
    mutationFn: async (kind: 'code' | 'send' | 'check' | 'exit') => {
      say('');
      if (kind === 'exit') return logout();
      if (kind === 'send') {
        try {
          await authorized('/auth/resend-verification', 'POST', {});
        } catch (error) {
          await status.refetch();
          throw error;
        }
        tick(60);
        setCode('');
        say('New code requested. Check your inbox and spam folder for the latest email.');
        void status.refetch();
        return;
      }
      if (kind === 'code') await authorized('/auth/verify-code', 'POST', { code });
      const current = AuthUserSchema.parse(await authorized('/auth/me'));
      if (current.id !== id || !current.emailVerified)
        throw Error(
          'Still waiting for verification. Enter the code or open the link in your email.',
        );
      updateUser(current);
    },
  });
  const busy = action.isPending;
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4">
      <section className="w-full max-w-md space-y-5 rounded-3xl border bg-card p-6 shadow-lg">
        <div className="flex items-center justify-between">
          <Brand />
          <Button
            variant="outline"
            aria-expanded={notice}
            aria-label={read ? 'Notifications' : 'Notifications · 1 unread'}
            onClick={() => {
              show(!notice);
              mark(true);
              try {
                localStorage.setItem(key, '1');
              } catch {
                /* storage optional */
              }
            }}
          >
            <Bell size={18} />
            {!read && '1'}
          </Button>
        </div>
        {notice && (
          <button
            className="w-full rounded-xl border bg-muted p-3 text-left text-sm"
            onClick={() => {
              show(false);
              input.current?.focus();
            }}
          >
            Verify your email to unlock JobPilot →
          </button>
        )}
        <MailCheck className="text-primary" size={30} />
        <h1 className="text-2xl font-bold">Verify your email</h1>
        <p className="break-words text-sm">
          Check <strong>{email}</strong> for a six-digit code. It expires in 10 minutes. You can
          also use the verification link in the same email.
        </p>
        {status.isPending ? (
          <p role="status">Checking for an active code…</p>
        ) : status.isError ? (
          <p role="alert">
            Could not check your code. <button onClick={() => void status.refetch()}>Retry</button>
          </p>
        ) : (
          !status.data.available &&
          !message &&
          !(busy && action.variables === 'send') &&
          !action.error && (
            <p role="status">
              {status.data.delivery === 'FAILED'
                ? 'We could not send your email. Check your address, then select Resend code.'
                : 'No active code. Select Resend code to request a new email.'}
            </p>
          )
        )}
        <Button
          className="w-full"
          variant={status.data?.available ? 'outline' : 'default'}
          loading={busy && action.variables === 'send'}
          disabled={busy || wait > 0 || status.isPending}
          onClick={() => action.mutate('send')}
        >
          {wait ? 'Resend in ' + wait + 's' : 'Resend code'}
        </Button>
        {message && <p role="status">{message}</p>}
        {action.error && (
          <p role="alert" className="text-sm text-destructive">
            {action.error.message}
          </p>
        )}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && code.length === 6) action.mutate('code');
          }}
        >
          <label className="block text-sm font-semibold">
            Verification code
            <input
              ref={input}
              className="field mt-2 text-center text-xl tracking-[.35em]"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
              required
            />
          </label>
          <Button
            className="w-full"
            disabled={busy || code.length !== 6}
            loading={busy && action.variables === 'code'}
          >
            Verify and continue
          </Button>
        </form>
        <p className="text-sm text-muted-foreground">
          No email? Check Spam and Promotions, then confirm the address above.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => action.mutate('check')}>
            I verified via link
          </Button>
        </div>
        <button
          className="text-sm font-semibold text-primary"
          disabled={busy}
          onClick={() => action.mutate('exit')}
        >
          Wrong email? Sign out
        </button>
      </section>
    </main>
  );
}
