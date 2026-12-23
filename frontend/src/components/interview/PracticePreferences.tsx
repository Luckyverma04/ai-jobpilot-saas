import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { authorized, useSession } from '@/api/client';
import { useInterviewFeatures } from './useInterview';
import { InterviewDifficultySchema, InterviewLanguageSchema } from '@jobpilot/shared';
const defaults = {
  language: 'ENGLISH',
  difficulty: 'INTERMEDIATE',
  minutes: 30,
  reminders: false,
} as const;
const prefs = z.object({
  language: InterviewLanguageSchema,
  difficulty: InterviewDifficultySchema,
  minutes: z.coerce.number().int().min(10).max(180),
  reminders: z.boolean(),
});
export function usePracticeDefaults() {
  const key = 'practice:' + useSession()?.id;
  try {
    return { key, value: prefs.parse(JSON.parse(localStorage.getItem(key) ?? 'null')) };
  } catch {
    return { key, value: defaults };
  }
}
export function PrepLink({ href, label }: { href: string; label: string }) {
  const flags = useInterviewFeatures(),
    user = useSession();
  return user?.emailVerified && flags.data?.prepEnabled ? (
    <a className="text-sm font-semibold text-primary underline" href={href}>
      {label}
    </a>
  ) : null;
}
export function PracticePreferences() {
  const flags = useInterviewFeatures(),
    user = useSession(),
    qc = useQueryClient();
  const { key, value } = usePracticeDefaults();
  const [notice, set] = useState('');
  const clear = useMutation({
    mutationFn: (before: string) =>
      authorized('/interview/practice-history?before=' + before, 'DELETE'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['practice-progress'] });
      void qc.invalidateQueries({ queryKey: ['practice-attempts'] });
    },
  });
  if (!user?.emailVerified || !flags.data?.prepEnabled) return null;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-foreground">
      <h2 className="font-semibold">Interview preferences</h2>
      <p>
        Defaults for new profiles and plans on this browser. Change reminders for an existing plan
        in{' '}
        <a className="underline" href="/interview/roadmap">
          Study plan
        </a>
        .
      </p>
      <form
        className="flex flex-wrap items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          try {
            localStorage.setItem(
              key,
              JSON.stringify(
                prefs.parse({ ...Object.fromEntries(data), reminders: data.has('reminders') }),
              ),
            );
            set('Preferences saved.');
          } catch {
            set('Could not save browser preferences.');
          }
        }}
      >
        <label>
          Language{' '}
          <select name="language" defaultValue={value.language}>
            {InterviewLanguageSchema.options.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label>
          Difficulty{' '}
          <select name="difficulty" defaultValue={value.difficulty}>
            {InterviewDifficultySchema.options.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label>
          Daily minutes{' '}
          <input
            name="minutes"
            defaultValue={value.minutes}
            required
            type="number"
            min={10}
            max={180}
          />
        </label>
        <label>
          <input name="reminders" defaultChecked={value.reminders} type="checkbox" /> Study
          reminders
        </label>
        <button className="text-indigo-700 underline dark:text-indigo-300">Save defaults</button>
      </form>
      <p role="status">{notice}</p>
      <form
        className="flex flex-wrap gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            !clear.isPending &&
            confirm('Permanently delete coding and design attempts before this date?')
          )
            clear.mutate(String(new FormData(e.currentTarget).get('before')));
        }}
      >
        <label>
          Remove coding and design attempts before (UTC){' '}
          <input required name="before" type="date" />
        </label>
        <button className="text-red-700 underline dark:text-red-300" disabled={clear.isPending}>
          {clear.isPending ? 'Deleting…' : 'Delete older attempts'}
        </button>
      </form>
      {clear.isSuccess && <p>Older attempts deleted.</p>}
      {clear.isError && <p role="alert">Deletion failed. Please retry.</p>}
    </section>
  );
}
