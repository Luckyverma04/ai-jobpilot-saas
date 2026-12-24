import { Sheet } from '@/components/ResultTools';
import { useState } from 'react';
import { Loader } from '@/components/ui/Loader';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { Briefcase, SlidersHorizontal, CalendarClock, Check, Save } from 'lucide-react';
import {
  JobPreferenceSchema,
  ResumeSchema,
  EmploymentType,
  ExperienceLevel,
  RemotePreference,
  SubmissionMode,
  SearchSchedule,
  AutomationState,
  type JobPreferenceDto,
  type ResumeDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { useAutoApplyEnabled } from '@/components/interview/useInterview';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/ui/PagePrimitives';

const base = '/job-preferences';
const labels = {
  jobTitles: 'Job titles',
  locations: 'Locations',
  preferredCountries: 'Preferred countries',
  includedCompanies: 'Include companies',
  excludedCompanies: 'Exclude companies',
  includedKeywords: 'Include keywords',
  excludedKeywords: 'Exclude keywords',
};
const format = (s: string) => s[0] + s.slice(1).toLowerCase().replace(/_/g, ' ');
const split = (v: string | string[]) => [
  ...new Set((Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean)),
];
const number = (v: string | number | null) => (v === '' || v == null ? null : Number(v));
export function PreferencesPage() {
  const user = useSession();
  const preferences = useQuery({
    queryKey: ['job-preferences', user?.id],
    staleTime: 0,
    queryFn: async ({ signal }) =>
      JobPreferenceSchema.parse(await authorized(base, 'GET', undefined, signal)),
  });
  const resumes = useQuery({
    queryKey: ['resumes', user?.id],
    staleTime: 0,
    queryFn: async ({ signal }) =>
      z.array(ResumeSchema).parse(await authorized('/resumes', 'GET', undefined, signal)),
  });
  if (preferences.isError || resumes.isError)
    return (
      <div role="alert" className="space-y-4 rounded-2xl border border-border bg-card p-6">
        <p>Could not load job preferences or resumes.</p>
        <Button
          variant="outline"
          onClick={() => {
            void preferences.refetch();
            void resumes.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (
    !user ||
    !preferences.data ||
    !resumes.data ||
    (!preferences.isFetchedAfterMount && preferences.isFetching) ||
    (!resumes.isFetchedAfterMount && resumes.isFetching)
  )
    return (
      <div role="status" className="space-y-4">
        <Loader label="Loading job preferences…" />
        <Skeleton className="h-52" />
        <Skeleton className="h-44" />
      </div>
    );
  return (
    <PreferencesForm
      key={user?.id}
      userId={user.id}
      initial={preferences.data}
      resumes={resumes.data}
    />
  );
}
function PreferencesForm({
  userId,
  initial,
  resumes,
}: {
  userId: string;
  initial: JobPreferenceDto;
  resumes: ResumeDto[];
}) {
  const client = useQueryClient();
  const {
    register,
    control,
    watch,
    resetField,
    handleSubmit,
    reset,
    formState: { errors, dirtyFields, isDirty },
  } = useForm<z.input<typeof JobPreferenceSchema>, unknown, JobPreferenceDto>({
    resolver: zodResolver(JobPreferenceSchema),
    defaultValues: initial,
  });
  const autoApply = useAutoApplyEnabled();
  const score = watch('minMatchScore');
  const mode = watch('submissionMode');
  const save = useMutation({
    mutationFn: async (values: JobPreferenceDto) => {
      const quick = Object.keys(dirtyFields).every(
        (k) => k === 'automationState' || k === 'submissionMode',
      );
      const body = Object.fromEntries(
        Object.entries(values).filter(([key]) =>
          Object.prototype.hasOwnProperty.call(dirtyFields, key),
        ),
      );
      return JobPreferenceSchema.parse(
        await authorized(quick ? base + '/automation-state' : base, quick ? 'PATCH' : 'PUT', body),
      );
    },
    onSuccess: (data) => {
      client.setQueryData(['job-preferences', userId], data);
      reset(data);
    },
  });
  function error(name: keyof JobPreferenceDto) {
    const issue = errors[name];
    return issue ? (
      <span role="alert" className="mt-1 block text-xs text-destructive">
        {issue.message ?? 'Check the values in this field.'}
      </span>
    ) : null;
  }
  function tags(name: keyof typeof labels, placeholder: string) {
    return (
      <label className="block min-w-0 text-sm font-medium" key={name}>
        {labels[name]}
        <input
          className="field"
          placeholder={placeholder}
          {...register(name, { setValueAs: split })}
        />
        {error(name)}
      </label>
    );
  }
  const [targetingOpen, setTargetingOpen] = useState(false);

  function choices(name: 'employmentTypes' | 'experienceLevels', title: string, values: string[]) {
    return (
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{title}</legend>
        <div className="flex flex-wrap gap-2">
          {values.map((v) => (
            <label key={v} className="cursor-pointer">
              <input className="peer sr-only" type="checkbox" value={v} {...register(name)} />
              <span className="inline-flex rounded-full border border-border bg-card px-3 py-1.5 text-sm text-muted-foreground peer-checked:border-primary/50 peer-checked:bg-primary/15 peer-checked:text-primary peer-focus-visible:ring-2">
                {format(v)}
              </span>
            </label>
          ))}
        </div>
        {error(name)}
      </fieldset>
    );
  }
  return (
    <form
      noValidate
      className="space-y-6 pb-4"
      onChange={() => save.reset()}
      onSubmit={handleSubmit(
        (values) => {
          if (!save.isPending) save.mutate(values);
        },
        (issues) => {
          if (
            [
              'preferredCountries',
              'salaryCurrency',
              'includedCompanies',
              'excludedCompanies',
              'includedKeywords',
              'excludedKeywords',
            ].some((key) => key in issues)
          )
            setTargetingOpen(true);
        },
      )}
    >
      <PageHeader
        title="Job"
        accent="preferences"
        subtitle={
          autoApply
            ? 'Choose roles and locations, then set your daily application limit.'
            : 'Choose roles and locations, then set your daily application goal.'
        }
        icon={SlidersHorizontal}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setTargetingOpen(true)}
            aria-expanded={targetingOpen}
            aria-haspopup="dialog"
            aria-controls="preferences-targeting-sheet"
          >
            <SlidersHorizontal size={15} />
            Company & keyword exclusions
          </Button>
        }
      />
      <fieldset disabled={save.isPending} className="min-w-0 space-y-5">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Briefcase size={18} className="text-primary" />
              Roles & locations
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Separate multiple entries with commas. Leave a list empty for no restriction.
            </p>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              {tags('jobTitles', 'Backend engineer, Platform engineer')}
              {tags('locations', 'Bengaluru, Pune')}
              <label className="text-sm font-medium">
                Work arrangement
                <select className="field" {...register('remotePreference')}>
                  {Object.values(RemotePreference).map((v) => (
                    <option key={v} value={v}>
                      {format(v)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {choices('employmentTypes', 'Employment types', Object.values(EmploymentType))}
            {choices('experienceLevels', 'Experience levels', Object.values(ExperienceLevel))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <SlidersHorizontal className="text-primary" size={18} />
              Salary & score threshold
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium">
                Minimum salary
                <input
                  type="number"
                  min="0"
                  placeholder="No minimum"
                  className="field"
                  {...register('salaryMin', { setValueAs: number })}
                />
                {error('salaryMin')}
              </label>
              <label className="text-sm font-medium">
                Maximum salary
                <input
                  type="number"
                  min="0"
                  placeholder="No maximum"
                  className="field"
                  {...register('salaryMax', { setValueAs: number })}
                />
                {error('salaryMax')}
              </label>
              <label className="text-sm font-medium">
                Minimum CTC (LPA)
                <input
                  type="number"
                  min="0"
                  max="10000"
                  placeholder="No minimum"
                  className="field min-h-[44px] sm:min-h-0"
                  {...register('minCtcLpa', { setValueAs: number })}
                />
                {error('minCtcLpa')}
              </label>
              <label className="text-sm font-medium">
                Maximum notice period (days)
                <input
                  type="number"
                  min="0"
                  max="365"
                  placeholder="Any notice"
                  className="field min-h-[44px] sm:min-h-0"
                  {...register('noticePeriodDays', { setValueAs: number })}
                />
                {error('noticePeriodDays')}
              </label>
            </div>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-medium text-foreground sm:min-h-0">
              <input type="checkbox" className="size-4 accent-primary" {...register('fresherOnly')} />
              Fresher-friendly roles only
            </label>
            <div className="rounded-lg border border-border bg-muted/40 p-4">
              <div className="flex justify-between gap-2 text-sm font-medium">
                <label htmlFor="score">Minimum match score</label>
                <output className="font-bold text-primary">{score}%</output>
              </div>
              <input
                id="score"
                type="range"
                min={0}
                max={100}
                className="mt-3 w-full accent-primary"
                {...register('minMatchScore', { valueAsNumber: true })}
              />
              {error('minMatchScore')}
            </div>
          </CardContent>
        </Card>
        <Sheet
          id="preferences-targeting-sheet"
          title="Targeting filters & exclusions"
          open={targetingOpen}
          close={() => setTargetingOpen(false)}
        >
          <p className="text-sm">Changes are saved when you save preferences.</p>
          {tags('preferredCountries', 'India, Singapore')}
          <label className="text-sm font-medium">
            Currency
            <input
              className="field uppercase"
              maxLength={3}
              placeholder="INR"
              {...register('salaryCurrency', {
                setValueAs: (v) => v?.trim() || null,
              })}
            />
            {error('salaryCurrency')}
          </label>
          {tags('includedCompanies', 'Preferred employers')}
          {tags('excludedCompanies', 'Employers to skip')}
          {tags('includedKeywords', 'TypeScript, PostgreSQL')}
          {tags('excludedKeywords', 'Night shift, Travel')}
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => {
              for (const field of [
                'preferredCountries',
                'salaryCurrency',
                'includedCompanies',
                'excludedCompanies',
                'includedKeywords',
                'excludedKeywords',
              ] as const)
                resetField(field);
            }}
          >
            Restore saved filters
          </Button>
          <Button type="button" onClick={() => setTargetingOpen(false)}>
            Done
          </Button>
        </Sheet>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarClock className="text-primary" size={18} />
              {autoApply ? 'Automation settings' : 'Search settings'}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {autoApply
                ? 'These controls apply to browser runs you start in Applications.'
                : 'These settings control scheduled matching and background tasks.'}
            </p>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium">
                {autoApply
                  ? 'Daily application cap'
                  : 'Daily application goal (for your own planning)'}
                <input
                  className="field"
                  type="number"
                  min={1}
                  {...register('maxApplicationsPerDay', {
                    valueAsNumber: true,
                  })}
                />
                {error('maxApplicationsPerDay')}
              </label>
              <label className="text-sm font-medium">
                Search schedule
                <select className="field" {...register('searchSchedule')}>
                  {Object.values(SearchSchedule).map((v) => (
                    <option key={v} value={v}>
                      {format(v)}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <label className="text-sm font-medium">
                  Default resume
                  <select
                    className="field"
                    disabled={!resumes.length}
                    {...register('defaultResumeId', {
                      setValueAs: (v) => v || null,
                    })}
                  >
                    <option value="">No selection</option>
                    {resumes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                        {r.targetRole ? ' · ' + r.targetRole : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {!resumes.length && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    No resumes yet.{' '}
                    <Link className="text-primary underline" to="/resumes">
                      Upload a resume
                    </Link>
                  </p>
                )}
                {error('defaultResumeId')}
              </div>
              {autoApply && (
                <label className="text-sm font-medium">
                  Submission mode
                  <select className="field" {...register('submissionMode')}>
                    {Object.values(SubmissionMode).map((v) => (
                      <option key={v} value={v}>
                        {format(v)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {autoApply && mode === SubmissionMode.AUTO_SUBMIT && (
              <p className="text-sm text-amber-800 dark:text-amber-300">
                Auto submit can send a real application when you start a run.
              </p>
            )}
            <fieldset>
              <legend className="mb-2 text-sm font-medium">
                {autoApply ? 'Automation state' : 'Background tasks'}
              </legend>
              <Controller
                control={control}
                name="automationState"
                render={({ field }) => (
                  <div className="flex flex-wrap gap-2">
                    {Object.values(AutomationState).map((v) => (
                      <Button
                        key={v}
                        size="sm"
                        type="button"
                        variant={field.value === v ? 'default' : 'outline'}
                        aria-pressed={field.value === v}
                        onClick={() => {
                          save.reset();
                          field.onChange(v);
                        }}
                      >
                        {field.value === v && <Check size={14} />}
                        {format(v)}
                      </Button>
                    ))}
                  </div>
                )}
              />
            </fieldset>
          </CardContent>
        </Card>
      </fieldset>
      <div className="save-strip sticky bottom-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-md">
        <div className="text-sm">
          {save.error ? (
            <p role="alert" className="text-destructive">
              {save.error.message}
            </p>
          ) : save.isSuccess ? (
            <p role="status" className="text-emerald-700 dark:text-emerald-300">
              Preferences saved
            </p>
          ) : isDirty ? (
            'Unsaved changes'
          ) : (
            'Settings up to date'
          )}
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!isDirty || save.isPending}
            onClick={() => {
              reset();
              save.reset();
            }}
          >
            Discard
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!isDirty || save.isPending}>
            <Save size={16} />
            {save.isPending ? 'Saving…' : 'Save preferences'}
          </Button>
        </div>
      </div>
    </form>
  );
}
