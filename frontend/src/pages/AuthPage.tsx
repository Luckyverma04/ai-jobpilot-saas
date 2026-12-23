import { EmailCheck } from './EmailCheck';
import { Navigate } from 'react-router-dom';
import { Flight } from '@/components/Flight';
import { triggerLoginRocket } from '@/components/RocketLaunch';
import type { z } from 'zod';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { Brand } from '@/components/Brand';
import { LegalLinks } from '@/components/LegalLinks';
import { PostAuthDestination } from '@/components/onboarding/PostAuthDestination';
import { SceneArt } from '@/components/layout/PageBackground';
import {
  AuthSessionSchema,
  AuthUserSchema,
  LoginSchema,
  SignupSchema,
  ForgotPasswordSchema,
  VerifyEmailSchema,
  ResetPasswordSchema,
  LEGAL,
} from '@jobpilot/shared';
import {
  logoutUnconfirmed,
  setSession,
  publicPost,
  useSession,
  updateUser,
  authorized,
} from '@/api/client';
import { Button } from '@/components/ui/button';

const actions = {
  login: ['Welcome back', 'Sign in', LoginSchema],
  signup: ['Create your account', 'Create account', SignupSchema],
  'forgot-password': ['Forgot your password?', 'Send reset link', ForgotPasswordSchema],
  'reset-password': ['Choose a new password', 'Reset password', ResetPasswordSchema],
  'verify-email': ['Confirm your email', 'Verify email', VerifyEmailSchema],
} as const;
type Mode = keyof typeof actions;
/** Text fields, plus the two signup checkboxes. */
type Values = Record<string, string | boolean>;
export function AuthPage({ mode }: { mode: Mode }) {
  const { hash } = useLocation();
  const user = useSession();
  if (mode === 'verify-email' && !new URLSearchParams(hash.slice(1)).get('token')) {
    if (!user) return <Navigate to="/login" replace />;
    return user.emailVerified ? (
      <PostAuthDestination />
    ) : (
      <EmailCheck key={user.id} email={user.email} id={user.id} />
    );
  }
  return <AuthForm key={mode + hash} mode={mode} hash={hash} />;
}
function AuthForm({ mode, hash }: { mode: Mode; hash: string }) {
  const [title, button, schema] = actions[mode];
  const user = useSession();
  const [message, setMessage] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema as z.ZodType<Values, Values>),
    defaultValues:
      mode === 'verify-email' || mode === 'reset-password'
        ? { token: new URLSearchParams(hash.slice(1)).get('token') ?? '' }
        : mode === 'signup'
          ? { acceptedTerms: false, aiConsent: false, termsVersion: LEGAL.version }
          : {},
  });
  const action = useMutation({
    mutationFn: async (data: Values) => {
      const result = await publicPost(mode, data);
      if (mode === 'login' || mode === 'signup') {
        const session = AuthSessionSchema.parse(result);
        if (mode === 'login' && session.user.emailVerified) triggerLoginRocket();
        setSession(session);
      } else if (mode === 'verify-email') {
        if (user) {
          const current = AuthUserSchema.parse(await authorized('/auth/me'));
          if (current.id === user.id) updateUser(current);
        }
        setMessage('Email verified.');
      } else if (mode === 'reset-password') {
        setSession(null);
        setMessage('Password updated. Sign in with your new password.');
      } else setMessage('If an account exists, a reset link will be sent.');
    },
  });
  const fields = [
    ...(mode === 'signup' ? ['fullName'] : []),
    ...(['login', 'signup', 'forgot-password'].includes(mode) ? ['email'] : []),
    ...(['login', 'signup', 'reset-password'].includes(mode) ? ['password'] : []),
  ];
  return (
    <main className="access">
      <aside className="sky">
        <SceneArt variant="auth" className="sky-scene" />
        <div className="sky-caption">
          <span aria-hidden="true" /> AI JobPilot career workspace
        </div>
        <Flight />
        <div>
          <p className="sky-head">
            Find your next
            <br /> opportunity.
          </p>
          <p className="sky-description">
            Discover roles, tailor your application and rehearse the interview in one place.
          </p>
        </div>
      </aside>
      <div className="access-form">
        <div className="mb-7 flex items-center justify-center gap-2 font-bold">
          <Brand />
        </div>
        <section className="fd-surface p-6 sm:p-9">
          <h1 className="mb-6 font-display text-[1.9rem] font-bold leading-tight">{title}</h1>
          {message ? (
            <p role="status" className="rounded-xl border border-runway/30 bg-runway/10 px-4 py-3 text-runway">
              {message}
            </p>
          ) : (
            <form className="space-y-4" onSubmit={handleSubmit((data) => action.mutate(data))}>
              {mode === 'login' && logoutUnconfirmed() && (
                <p role="status">
                  Signed out on this device. Server sign-out is unconfirmed. If offline, clear site
                  cookies before sharing this device.
                </p>
              )}
              {fields.map((name) => (
                <label key={name} className="block text-sm font-medium">
                  {name === 'fullName' ? 'Full name' : name === 'email' ? 'Email' : 'Password'}
                  <input
                    className="field"
                    type={name === 'fullName' ? 'text' : name}
                    autoComplete={
                      name === 'password'
                        ? mode === 'login'
                          ? 'current-password'
                          : 'new-password'
                        : name === 'email'
                          ? 'email'
                          : 'name'
                    }
                    {...register(name)}
                  />
                  {name === 'password' && mode !== 'login' && (
                    <small className="mt-1.5 block text-xs font-normal text-muted-foreground">
                      At least 10 characters, up to 72 UTF-8 bytes.
                    </small>
                  )}
                  {errors[name] && (
                    <span className="mt-1 block text-xs text-destructive">{errors[name]?.message}</span>
                  )}
                </label>
              ))}
              {mode === 'signup' && (
                <div className="space-y-3 text-sm">
                  <label className="flex items-start gap-3">
                    <input type="checkbox" className="mt-1" {...register('acceptedTerms')} />
                    <span>
                      I agree to the{' '}
                      <Link className="text-primary underline" to="/terms" target="_blank">
                        Terms
                      </Link>{' '}
                      and{' '}
                      <Link className="text-primary underline" to="/privacy" target="_blank">
                        Privacy Policy
                      </Link>
                      , and I am at least {LEGAL.minimumAge} years old
                    </span>
                  </label>
                  {errors.acceptedTerms && (
                    <span role="alert" className="block text-xs text-destructive">
                      {errors.acceptedTerms.message}
                    </span>
                  )}
                  <label className="flex items-start gap-3 text-muted-foreground">
                    <input type="checkbox" className="mt-1" {...register('aiConsent')} />
                    <span>
                      Optional: allow approved AI providers to process my personal data (CV, profile
                      and answers). You can change this in Settings.
                    </span>
                  </label>
                </div>
              )}
              {errors.token && (
                <p role="alert" className="text-sm text-destructive">
                  Invalid link. Open the complete link from your email.
                </p>
              )}
              {action.error && (
                <p role="alert" className="text-sm text-destructive">
                  {action.error.message}
                </p>
              )}
              <Button className="h-11 w-full text-[15px]" loading={action.isPending}>
                {action.isPending ? 'Please wait…' : button}
              </Button>
            </form>
          )}
          <div className="mt-6 flex flex-wrap justify-between gap-3 border-t border-border pt-5 text-sm font-medium text-primary [&_a:hover]:underline [&_a]:underline-offset-4">
            {mode === 'login' ? (
              <>
                <Link to="/signup">Create account</Link>
                <Link to="/forgot-password">Forgot password?</Link>
              </>
            ) : (
              <Link to={user ? (user.emailVerified ? '/' : '/verify-email') : '/login'}>
                {user
                  ? user.emailVerified
                    ? 'Continue to workspace'
                    : 'Enter verification code'
                  : 'Back to sign in'}
              </Link>
            )}
          </div>
        </section>
        <LegalLinks className="mt-4 justify-center text-muted-foreground" />
      </div>
    </main>
  );
}
