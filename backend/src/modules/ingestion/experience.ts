import { experienceInfo } from '../jobs/priority.js';

/** Only what the email or career page states. A level guessed from the title is left out. */
export function statedExperience(job: {
  title: string;
  requirements: string[];
  description: string;
}) {
  const written = job.requirements.find((line) => line.startsWith('Experience: '));
  if (written) return written.slice(12);
  return experienceInfo(job)?.label.split(' · ')[1] ?? null;
}
