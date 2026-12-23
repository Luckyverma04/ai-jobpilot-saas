import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AiPrivacyStatusSchema } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Section } from '@/components/ui/PagePrimitives';
import { ErrorState } from '@/components/ui/States';

export function AiPrivacySettings() {
  const user = useSession();
  const client = useQueryClient();
  const { hash } = useLocation();
  const anchor = useRef<HTMLDivElement>(null);
  const key = ['ai-privacy', user?.id];
  const status = useQuery({
    queryKey: key,
    queryFn: async () => AiPrivacyStatusSchema.parse(await authorized('/profile/ai-privacy')),
  });
  const save = useMutation({
    mutationFn: async (consent: boolean) =>
      AiPrivacyStatusSchema.parse(await authorized('/profile/ai-privacy', 'PUT', { consent })),
    onSuccess: (next) => {
      client.setQueryData(key, next);
      // AI availability shown elsewhere depends on this choice.
      void client.invalidateQueries();
    },
  });
  useEffect(() => {
    if (hash === '#ai-privacy') anchor.current?.scrollIntoView?.();
  }, [hash]);

  return (
    <div ref={anchor} className="lg:col-span-2">
      <Section id="ai-privacy" title="AI and your personal data">
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            Some features can use an external AI service: CV extraction and tailoring, match
            reviews, application drafts, the career coach and agent, and interview practice. They
            would send the relevant parts of your CV, profile, job history, messages and answers.
          </p>
          <p>
            Your CV, the skills and target roles taken from it or from your profile, and anything
            else derived from your own data count as personal data. Free-tier AI services are never
            used for it. It is only sent to a provider an administrator has approved, with recorded
            data-handling terms, and only while you allow it. Contact details are removed first, but
            the rest can still identify you.
          </p>
          <p>
            Free AI is used only for public information, such as facts about your public GitHub
            repositories.
          </p>
          <p>
            You can withdraw at any time and it applies immediately. Without consent these features
            use built-in rules.
          </p>
          <label className="flex items-center gap-3 font-medium text-foreground">
            <input
              type="checkbox"
              role="switch"
              checked={status.data?.consented ?? false}
              disabled={!status.data || save.isPending}
              onChange={(e) => save.mutate(e.target.checked)}
            />
            Allow approved AI providers to process my personal data
          </label>
          {status.data && !status.data.personalAiAvailable && (
            <p role="status">
              No AI provider is currently approved for personal data. Your CV and profile are
              processed with built-in rules.
            </p>
          )}
          {status.isError && (
            <ErrorState
              title="Could not load your AI privacy setting. Please try again."
              retrying={status.isFetching}
              onRetry={() => void status.refetch()}
            />
          )}
          {save.isError && (
            <p role="alert" className="text-destructive">
              Could not save your choice. Please try again.
            </p>
          )}
        </div>
      </Section>
    </div>
  );
}
