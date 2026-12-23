import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AuthUserSchema, LEGAL } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';

/** For accounts that have not accepted the current Terms. A reminder only: nothing is blocked. */
export function TermsBanner() {
  const user = useSession();
  const client = useQueryClient();
  const key = ['terms-accepted', user?.id];
  const status = useQuery({
    queryKey: key,
    enabled: !!user,
    staleTime: Infinity,
    queryFn: async () => AuthUserSchema.parse(await authorized('/auth/me')).termsAccepted ?? null,
  });
  const accept = useMutation({
    mutationFn: () => authorized('/profile/accept-terms', 'POST', { termsVersion: LEGAL.version }),
    onSuccess: () => client.setQueryData(key, true),
  });
  if (status.data !== false) return null;
  const link = 'font-medium text-primary underline underline-offset-4';
  return (
    <section
      aria-label="Terms and Privacy Policy"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <p>
        Please review our{' '}
        <Link className={link} to="/terms" target="_blank">
          Terms
        </Link>{' '}
        and{' '}
        <Link className={link} to="/privacy" target="_blank">
          Privacy Policy
        </Link>
        . Accepting also confirms that you are at least {LEGAL.minimumAge} years old.
      </p>
      <Button type="button" size="sm" loading={accept.isPending} onClick={() => accept.mutate()}>
        Review and accept
      </Button>
      {accept.error && (
        <p role="alert" className="w-full text-destructive">
          {accept.error.message}
        </p>
      )}
    </section>
  );
}
