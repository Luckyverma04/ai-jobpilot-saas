import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  HiddenCompanySchema,
  NotificationPreferenceSchema,
  type NotificationPreferenceDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/PagePrimitives';

const toggles = [
  ['digestEmail', 'Job digest emails', 'New jobs from your saved searches and closing-soon reminders.'],
  ['followUpEmail', 'Follow-up reminder emails', 'A nudge when an application follow-up date arrives.'],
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
      </div>
    </Section>
  );
}
