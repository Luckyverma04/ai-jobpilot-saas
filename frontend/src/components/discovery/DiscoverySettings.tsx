import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DiscoveryProfileSchema,
  HiddenCompanySchema,
  NotificationPreferenceSchema,
  type NotificationPreferenceDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/PagePrimitives';
import { useWatched } from './JobSignals';

const toggles = [
  ['digestEmail', 'Job digest emails', 'New jobs from your saved searches and closing-soon reminders.'],
  ['followUpEmail', 'Follow-up reminder emails', 'A nudge when an application follow-up date arrives.'],
  [
    'weeklyEmail',
    'Weekly progress summary',
    'Monday recap of applications sent, top matches, interviews, and follow-ups due.',
  ],
] as const;

/** Email preferences and the hidden-company manager. */
export function DiscoverySettings() {
  const user = useSession();
  const client = useQueryClient();
  const prefKey = ['notification-preferences', user?.id];
  const hiddenKey = ['hidden-companies', user?.id];
  const prefs = useQuery({
    queryKey: prefKey,
    enabled: !!user,
    queryFn: async ({ signal }) =>
      NotificationPreferenceSchema.parse(
        await authorized('/notifications/preferences', 'GET', undefined, signal),
      ),
  });
  const hidden = useQuery({
    queryKey: hiddenKey,
    enabled: !!user,
    queryFn: async ({ signal }) =>
      HiddenCompanySchema.array().parse(
        await authorized('/jobs/hidden-companies', 'GET', undefined, signal),
      ),
  });
  const watched = useWatched();
  const profileKey = ['discovery-profile', user?.id];
  const learned = useQuery({
    queryKey: profileKey,
    enabled: !!user,
    queryFn: async ({ signal }) => {
      const parsed = DiscoveryProfileSchema.safeParse(
        await authorized('/jobs/discovery-profile', 'GET', undefined, signal),
      );
      return parsed.success ? parsed.data : null;
    },
  });
  const refreshJobs = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['jobs', user?.id] }),
      client.invalidateQueries({ queryKey: ['matches', user?.id] }),
    ]);
  const unfollow = useMutation({
    mutationFn: async (companyKey: string) =>
      authorized('/jobs/companies/' + encodeURIComponent(companyKey) + '/watch', 'DELETE'),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['company-watches', user?.id] }),
        refreshJobs(),
      ]);
    },
  });
  const reset = useMutation({
    mutationFn: async () => authorized('/jobs/discovery-profile', 'DELETE'),
    onSuccess: async () => {
      await Promise.all([client.invalidateQueries({ queryKey: profileKey }), refreshJobs()]);
    },
  });
  const learnedCount = (learned.data?.liked.length ?? 0) + (learned.data?.disliked.length ?? 0);
  const update = useMutation({
    mutationFn: async (patch: Partial<NotificationPreferenceDto>) =>
      NotificationPreferenceSchema.parse(await authorized('/notifications/preferences', 'PATCH', patch)),
    onSuccess: (data) => client.setQueryData(prefKey, data),
  });
  const unhide = useMutation({
    mutationFn: async (company: string) =>
      authorized('/jobs/hidden-companies', 'DELETE', { company }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: hiddenKey }),
        client.invalidateQueries({ queryKey: ['jobs', user?.id] }),
        client.invalidateQueries({ queryKey: ['matches', user?.id] }),
      ]);
    },
  });
  return (
    <Section
      title="Alerts & hidden companies"
      description="Choose which emails you get and which companies stay out of your results."
    >
      <div className="space-y-5 text-sm">
        <fieldset className="space-y-3" disabled={!prefs.data || update.isPending}>
          <legend className="sr-only">Email notifications</legend>
          {toggles.map(([name, label, hint]) => (
            <label key={name} className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={prefs.data?.[name] ?? false}
                onChange={(e) => update.mutate({ [name]: e.target.checked })}
              />
              <span>
                <span className="block font-medium text-foreground">{label}</span>
                <span className="text-xs text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
          {prefs.isError && (
            <p className="text-xs text-muted-foreground">Email preferences are unavailable right now.</p>
          )}
          {update.isError && <p className="text-xs text-destructive">Could not save. Try again.</p>}
        </fieldset>
        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="font-medium text-foreground">Hidden companies</h3>
          {hidden.data?.length ? (
            <ul className="space-y-2">
              {hidden.data.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 break-words">{c.company}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={'Unhide ' + c.company}
                    disabled={unhide.isPending}
                    onClick={() => unhide.mutate(c.company)}
                  >
                    Unhide
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {hidden.isError
                ? 'Hidden companies are unavailable right now.'
                : 'No hidden companies. Use “Not interested → Hide this company” on a job.'}
            </p>
          )}
        </div>
        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="font-medium text-foreground">
            Followed companies
            {watched.data && watched.data.limit > 0 && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {watched.data.used} of {watched.data.limit}
              </span>
            )}
          </h3>
          {watched.data?.items.length ? (
            <ul className="space-y-2">
              {watched.data.items.map((c) => (
                <li key={c.companyKey} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 break-words">{c.displayName}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={'Unfollow ' + c.displayName}
                    disabled={unfollow.isPending}
                    onClick={() => unfollow.mutate(c.companyKey)}
                  >
                    Unfollow
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {watched.isPending
                ? 'Loading followed companies…'
                : 'No followed companies. Use “Follow” next to a company name to get its new jobs in your digest.'}
            </p>
          )}
          {unfollow.isError && <p className="text-xs text-destructive">Could not unfollow. Try again.</p>}
        </div>
        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="font-medium text-foreground">Recommendations</h3>
          <p className="text-xs text-muted-foreground">
            {learnedCount
              ? 'Your picks are tuned by what you like, save and apply to. Resetting forgets all of it.'
              : 'Like, save or apply to jobs and similar roles will rank higher. Nothing is learned yet.'}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={reset.isPending}
            onClick={() => reset.mutate()}
          >
            Reset recommendations
          </Button>
          {reset.isError && <p className="text-xs text-destructive">Could not reset. Try again.</p>}
          {reset.isSuccess && (
            <p role="status" className="text-xs text-muted-foreground">
              Recommendations reset.
            </p>
          )}
        </div>
      </div>
    </Section>
  );
}
