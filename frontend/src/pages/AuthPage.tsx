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
import {
  AuthSessionSchema,
  AuthUserSchema,
  LoginSchema,
  SignupSchema,
  ForgotPasswordSchema,
  VerifyEmailSchema,
  ResetPasswordSchema,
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
export function AuthPage({ mode }: { mode: Mode }) {
  const { hash } = useLocation();
  const user = useSession();
  if (mode === 'verify-email' && !new URLSearchParams(hash.slice(1)).get('token')) {
    if (!user) return <Navigate to="/login" replace />;
    return user.emailVerified ? (
      <Navigate to="/dashboard" replace />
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
  } = useForm<Record<string, string>>({
    resolver: zodResolver(schema as z.ZodType<Record<string, string>, Record<string, string>>),
    defaultValues:
      mode === 'verify-email' || mode === 'reset-password'
        ? { token: new URLSearchParams(hash.slice(1)).get('token') ?? '' }
        : {},
  });
  const action = useMutation({
    mutationFn: async (data: Record<string, string>) => {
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
        <div className="sky-caption">
          AI JOBPILOT <span>✦</span> CAREER WORKSPACE
        </div>
        <Flight />
        <div>
          <p className="sky-head">
            Find your next
            <br /> <em>opportunity.</em>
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
        <section className="rounded-2xl border bg-card p-6 shadow-sm sm:p-9">
          <h1 className="mb-5 text-2xl font-semibold tracking-tight">{title}</h1>
          {message ? (
            <p role="status" className="text-emerald-700 dark:text-emerald-300">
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
                    <small>At least 10 characters, up to 72 UTF-8 bytes.</small>
                  )}
                  {errors[name] && (
                    <span className="block text-destructive">{errors[name]?.message}</span>
                  )}
                </label>
              ))}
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
              <Button className="w-full" loading={action.isPending}>
                {action.isPending ? 'Please wait…' : button}
              </Button>
            </form>
          )}
          <div className="mt-5 flex flex-wrap justify-between gap-3 text-sm text-primary">
            {mode === 'login' ? (
              <>
                <Link to="/signup">Create account</Link>
                <Link to="/forgot-password">Forgot password?</Link>
              </>
            ) : (
              <Link to={user ? (user.emailVerified ? '/dashboard' : '/verify-email') : '/login'}>
                {user
                  ? user.emailVerified
                    ? 'Continue to dashboard'
                    : 'Enter verification code'
                  : 'Back to sign in'}
              </Link>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
