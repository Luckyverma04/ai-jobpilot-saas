import type { z } from 'zod';
import type { JobListingDto, JobPlatform } from '@jobpilot/shared';
import { Badge } from '@/components/ui/badge';
import { display } from '@/pages/SourcesPanel';

/** Exhaustive on purpose: a new job platform does not compile until it has a name here. */
export const SOURCE_LABELS: Record<z.infer<typeof JobPlatform>, string> = {
  GREENHOUSE: 'Greenhouse',
  LEVER: 'Lever',
  ASHBY: 'Ashby',
  PUBLIC_FEED: 'public feed',
  SMARTRECRUITERS: 'SmartRecruiters',
  WORKABLE: 'Workable',
  RECRUITEE: 'Recruitee',
  REMOTIVE: 'Remotive',
  ARBEITNOW: 'Arbeitnow',
  ADZUNA_IN: 'Adzuna India',
  JOOBLE: 'Jooble',
  JSEARCH: 'JSearch',
  CAREERJET_IN: 'Careerjet India',
  THE_MUSE: 'The Muse',
  HIMALAYAS: 'Himalayas',
  JOBICY: 'Jobicy',
  REMOTEOK: 'Remote OK',
  WEWORKREMOTELY: 'We Work Remotely',
  HN_HIRING: 'Hacker News',
  MANUAL_IMPORT: 'Added by you',
};

export function sourceLabel(platform: z.infer<typeof JobPlatform>) {
  return SOURCE_LABELS[platform] ?? display(platform);
}

export function SourceBadge({ job }: { job: Pick<JobListingDto, 'sourcePlatform' | 'jobUrl'> }) {
  const label = sourceLabel(job.sourcePlatform);
  return (
    <Badge className="source-pill" data-source={job.sourcePlatform} variant="secondary">
      {job.sourcePlatform === 'REMOTIVE' ? (
        // Remotive's terms require a link back to the listing.
        <a href={job.jobUrl} target="_blank" rel="noopener noreferrer" className="underline">
          Via {label}
        </a>
      ) : job.sourcePlatform === 'MANUAL_IMPORT' ? (
        label
      ) : (
        'Via ' + label
      )}
    </Badge>
  );
}
