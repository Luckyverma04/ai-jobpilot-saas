import { useQuery } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { OnboardingSchema } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Loader } from '@/components/ui/Loader';

/**
 * Sends newly verified accounts without completed setup to `/welcome`, while existing users who
 * already have a CV and preferences (or fallback/error states) go straight to `/dashboard`.
 */
export function PostAuthDestination() {
  const user = useSession();
  const query = useQuery({
    queryKey: ['onboarding', user?.id, 'route-check'],
    enabled: Boolean(user?.id && user.emailVerified),
    retry: false,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const raw = await authorized('/onboarding', 'GET', undefined, signal);
      return OnboardingSchema.safeParse(raw);
    },
  });

  if (!user) return <Navigate to="/login" replace />;
  if (!user.emailVerified) return <Navigate to="/verify-email" replace />;
  if (query.isPending) {
    return (
      <div className="p-8" role="status">
        <Loader label="Preparing your workspace…" />
      </div>
    );
  }
  const needsOnboarding =
    query.data?.success === true && query.data.data.wizard?.needsOnboarding === true;
  return <Navigate to={needsOnboarding ? '/welcome' : '/dashboard'} replace />;
}
