import { ErrorState, PageError } from '@/components/ui/States';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  FileText,
  MapPin,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import { z } from 'zod';
import {
  ExperienceLevel,
  JobPreferenceSchema,
  MatchPageSchema,
  MatchRunSchema,
  MatchSortOption,
  OnboardingSchema,
  RemotePreference,
  ResumeDetailSchema,
  ResumeSchema,
  resumeMime,
  type ExperienceLevel as ExperienceLevelValue,
  type MatchRunDto,
  type OnboardingDto,
  type ResumeDetailDto,
  type UpdateJobPreferenceDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { DeterministicNotice } from '@/components/privacy/DeterministicNotice';
import { SourceBadge } from '@/components/discovery/SourceBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/Loader';
import { Field, FieldGroup, PageHeader, Section } from '@/components/ui/PagePrimitives';

const STEPS = [
  { step: 1, label: 'Upload CV', icon: FileText },
  { step: 2, label: 'Roles & city', icon: MapPin },
  { step: 3, label: 'First matches', icon: Sparkles },
] as const;

const EXPERIENCE_LABELS: Record<ExperienceLevelValue, string> = {
  [ExperienceLevel.ENTRY]: 'Entry / Fresher (0–2 yrs)',
  [ExperienceLevel.MID]: 'Mid-level (2–5 yrs)',
  [ExperienceLevel.SENIOR]: 'Senior (5–9 yrs)',
  [ExperienceLevel.LEAD]: 'Lead / Staff (9+ yrs)',
  [ExperienceLevel.EXECUTIVE]: 'Executive / Principal',
};

function inferExperienceLevel(years: number | null | undefined): ExperienceLevelValue {
  if (years == null || Number.isNaN(years)) return ExperienceLevel.MID;
  if (years <= 2) return ExperienceLevel.ENTRY;
  if (years <= 5) return ExperienceLevel.MID;
  if (years <= 9) return ExperienceLevel.SENIOR;
  return ExperienceLevel.LEAD;
}

function splitCommaList(value: string): string[] {
  return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))];
}

// Step 3 starts a match run by itself only once: every run counts against the daily quota.
const autoScoreKey = (id: string) => 'jobpilot:welcome-scored:' + id;
function autoScored(id: string): boolean {
  try {
    return localStorage.getItem(autoScoreKey(id)) === '1';
  } catch {
    return false;
  }
}
function rememberAutoScore(id: string) {
  try {
    localStorage.setItem(autoScoreKey(id), '1');
  } catch {
    /* Storage unavailable: the run is only remembered until the page is left. */
  }
}

/** '' leaves the saved value alone, as does KEEP for several saved levels. */
type ExperienceChoice = ExperienceLevelValue | '' | 'KEEP';

function isSupportedResumeFile(file: File | undefined): boolean {
  if (!file) return false;
  return (
    (/\.pdf$/i.test(file.name) && (!file.type || file.type === resumeMime.PDF)) ||
    (/\.docx$/i.test(file.name) && (!file.type || file.type === resumeMime.DOCX))
  );
}

export function WelcomePage() {
  const user = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const onboardingQuery = useQuery({
    queryKey: ['onboarding', user?.id],
    enabled: Boolean(user?.id),
    staleTime: 0,
    queryFn: async ({ signal }) =>
      OnboardingSchema.parse(await authorized('/onboarding', 'GET', undefined, signal)),
  });

  const limitsQuery = useQuery({
    queryKey: ['resume-limits'],
    enabled: Boolean(user?.id),
    queryFn: async ({ signal }) =>
      z.object({ maxMB: z.number().positive() }).parse(
        await authorized('/resumes/limits', 'GET', undefined, signal),
      ),
  });

  const resumesQuery = useQuery({
    queryKey: ['resumes', user?.id],
    enabled: Boolean(user?.id),
    queryFn: async ({ signal }) =>
      z.array(ResumeSchema).parse(await authorized('/resumes', 'GET', undefined, signal)),
  });

  const prefsQuery = useQuery({
    queryKey: ['job-preferences', user?.id],
    enabled: Boolean(user?.id),
    queryFn: async ({ signal }) =>
      JobPreferenceSchema.parse(await authorized('/job-preferences', 'GET', undefined, signal)),
  });

  const defaultResumeId = useMemo(() => {
    const list = resumesQuery.data ?? [];
    return list.find((r) => r.isDefault)?.id ?? list[0]?.id ?? null;
  }, [resumesQuery.data]);

  const resumeDetailQuery = useQuery({
    queryKey: ['resume-detail', user?.id, defaultResumeId],
    enabled: Boolean(user?.id && defaultResumeId),
    queryFn: async ({ signal }) =>
      ResumeDetailSchema.parse(
        await authorized(`/resumes/${defaultResumeId}`, 'GET', undefined, signal),
      ),
  });

  const [step, setStep] = useState<number>(1);
  const headingRef = useRef<HTMLSpanElement>(null);
  const focusHeading = useRef(false);
  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    headingRef.current?.focus();
  }, [step]);
  const initializedStepFor = useRef<string | null>(null);

  useEffect(() => {
    if (!user?.id || !onboardingQuery.data) return;
    if (initializedStepFor.current === user.id) return;
    initializedStepFor.current = user.id;
    const saved = onboardingQuery.data.wizard?.step;
    if (saved && saved >= 1 && saved <= 3) setStep(saved);
  }, [user?.id, onboardingQuery.data]);

  // Step 1 state
  const [selectedFile, setSelectedFile] = useState<File | undefined>();
  const [resumeTitle, setResumeTitle] = useState('');
  const [fileError, setFileError] = useState('');

  // Step 2 state
  const [rolesInput, setRolesInput] = useState('');
  const [citiesInput, setCitiesInput] = useState('');
  // null until the user picks: an untouched answer never rewrites the saved preference.
  const [remoteChoice, setRemoteChoice] = useState<boolean | null>(null);
  const [experienceLevel, setExperienceLevel] = useState<ExperienceChoice>('');
  const [step2Error, setStep2Error] = useState('');
  const prefilledFor = useRef<string | null>(null);
  const [uploadedDetail, setUploadedDetail] = useState<ResumeDetailDto | null>(null);

  const activeDetail = uploadedDetail ?? resumeDetailQuery.data ?? null;

  useEffect(() => {
    if (!user?.id || !prefsQuery.data) return;
    const prefs = prefsQuery.data;
    const parsed = activeDetail?.versions?.[0]?.parsedData?.structuredData;
    const prefillKey = `${user.id}:${activeDetail?.id ?? 'none'}`;
    if (prefilledFor.current === prefillKey) return;

    const hasSavedPrefs =
      prefs.jobTitles.length > 0 || prefs.locations.length > 0 || prefs.experienceLevels.length > 0;
    if (hasSavedPrefs) {
      if (prefs.jobTitles.length) setRolesInput(prefs.jobTitles.join(', '));
      if (prefs.locations.length) setCitiesInput(prefs.locations.join(', '));
      setExperienceLevel(
        prefs.experienceLevels.length > 1 ? 'KEEP' : (prefs.experienceLevels[0] ?? ''),
      );
      prefilledFor.current = prefillKey;
      return;
    }

    if (parsed) {
      const candidateTitles = [
        ...(activeDetail?.targetRole ? [activeDetail.targetRole] : []),
        ...parsed.experience.map((item) => item.title).filter(Boolean),
      ];
      const uniqueTitles = [...new Set(candidateTitles)].slice(0, 3);
      if (uniqueTitles.length && !rolesInput.trim()) setRolesInput(uniqueTitles.join(', '));
      if (parsed.basics.location && !citiesInput.trim()) setCitiesInput(parsed.basics.location);
      if (parsed.totalYearsExperience != null) {
        setExperienceLevel(inferExperienceLevel(parsed.totalYearsExperience));
      }
      prefilledFor.current = prefillKey;
    } else if (resumesQuery.isSuccess && !defaultResumeId) {
      prefilledFor.current = prefillKey;
    }
  }, [
    user?.id,
    prefsQuery.data,
    activeDetail,
    resumesQuery.isSuccess,
    defaultResumeId,
    rolesInput,
    citiesInput,
  ]);

  const maxMB = limitsQuery.data?.maxMB ?? 4;
  const saved = prefsQuery.data;
  const savedRoles = saved?.jobTitles ?? [];
  const savedLevels = saved?.experienceLevels ?? [];
  const remoteYes = remoteChoice ?? saved?.remotePreference !== RemotePreference.ONSITE;

  const saveStep = useMutation({
    mutationFn: async (nextStep: number) =>
      OnboardingSchema.parse(
        await authorized('/onboarding/step', 'POST', { step: nextStep }),
      ),
    // Move to the step that was asked for: the server cannot store it while its table is missing.
    onSuccess: (updated: OnboardingDto, nextStep) => {
      queryClient.setQueryData(['onboarding', user?.id], updated);
      focusHeading.current = true;
      setStep(nextStep);
    },
  });

  const completeMutation = useMutation({
    mutationFn: async () =>
      OnboardingSchema.parse(await authorized('/onboarding/complete', 'POST', {})),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['onboarding', user?.id], updated);
      await queryClient.invalidateQueries({ queryKey: ['onboarding', user?.id] });
      navigate('/matches');
    },
  });

  const skipMutation = useMutation({
    mutationFn: async () =>
      OnboardingSchema.parse(await authorized('/onboarding/skip', 'POST', {})),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['onboarding', user?.id], updated);
      await queryClient.invalidateQueries({ queryKey: ['onboarding', user?.id] });
      navigate('/dashboard');
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const data = new FormData();
      const title =
        resumeTitle.trim() || file.name.replace(/\.(pdf|docx)$/i, '').slice(0, 160) || 'My CV';
      data.set('file', file);
      data.set('title', title);
      data.set('isDefault', 'true');
      return ResumeDetailSchema.parse(await authorized('/resumes', 'POST', data));
    },
    onSuccess: async (detail) => {
      setUploadedDetail(detail);
      setSelectedFile(undefined);
      prefilledFor.current = null;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['resumes', user?.id] }),
        queryClient.invalidateQueries({ queryKey: ['onboarding', user?.id] }),
      ]);
      await saveStep.mutateAsync(2);
    },
  });

  const savePrefsMutation = useMutation({
    mutationFn: async (payload: UpdateJobPreferenceDto) => JobPreferenceSchema.parse(await authorized('/job-preferences', 'PUT', payload)),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['job-preferences', user?.id] }),
        queryClient.invalidateQueries({ queryKey: ['onboarding', user?.id] }),
      ]);
      await saveStep.mutateAsync(3);
    },
  });

  // Step 3 match run + top matches
  const [matchRun, setMatchRun] = useState<MatchRunDto | null>(null);
  const autoScoreStarted = useRef(false);

  const scoreMutation = useMutation({
    mutationFn: async () =>
      MatchRunSchema.parse(
        await authorized('/matches/score', 'POST', {
          limit: 30,
          forceRecalculate: false,
        }),
      ),
    onSuccess: async (result) => {
      setMatchRun(result);
      await queryClient.invalidateQueries({ queryKey: ['matches', user?.id] });
    },
  });

  const topMatchesQuery = useQuery({
    queryKey: ['matches', user?.id, 'welcome-preview'],
    enabled: Boolean(user?.id && step === 3 && !scoreMutation.isPending),
    queryFn: async ({ signal }) =>
      MatchPageSchema.parse(
        await authorized(
          `/matches?page=1&limit=5&sort=${MatchSortOption.SCORE_DESC}`,
          'GET',
          undefined,
          signal,
        ),
      ),
  });

  const { mutate: runMatchScore } = scoreMutation;
  const wizardCompleted = Boolean(onboardingQuery.data?.wizard?.completedAt);
  useEffect(() => {
    if (step !== 3 || !user?.id || autoScoreStarted.current) return;
    if (wizardCompleted || autoScored(user.id)) return;
    autoScoreStarted.current = true;
    rememberAutoScore(user.id);
    runMatchScore();
  }, [step, user?.id, wizardCompleted, runMatchScore]);

  function handleSelectFile(file: File | undefined) {
    setFileError('');
    setSelectedFile(undefined);
    if (!file) return;
    if (!isSupportedResumeFile(file)) {
      setFileError('Choose a PDF or DOCX file.');
      return;
    }
    if (!file.size || file.size > maxMB * 1024 * 1024) {
      setFileError(`Upload one PDF or DOCX up to ${maxMB} MB`);
      return;
    }
    setSelectedFile(file);
    if (!resumeTitle.trim()) {
      setResumeTitle(file.name.replace(/\.(pdf|docx)$/i, '').slice(0, 160));
    }
  }

  function handleStep1Next() {
    setFileError('');
    if (selectedFile) {
      uploadMutation.mutate(selectedFile);
      return;
    }
    if ((resumesQuery.data?.length ?? 0) > 0) {
      saveStep.mutate(2);
      return;
    }
    setFileError('Upload a PDF or DOCX file, or select "I’ll do this later".');
  }

  function handleStep2Next(e: React.FormEvent) {
    e.preventDefault();
    setStep2Error('');
    // Send only what differs from the saved preferences; everything else stays as it was.
    const changes: UpdateJobPreferenceDto = {};
    const rolesChanged = rolesInput.trim() !== savedRoles.join(', ');
    const roles = splitCommaList(rolesInput);
    const maxRoles = Math.max(3, savedRoles.length);
    if (roles.length < 1 || (rolesChanged && roles.length > maxRoles)) {
      setStep2Error(`Enter 1 to ${maxRoles} target roles (separated by commas).`);
      return;
    }
    if (rolesChanged) changes.jobTitles = roles;
    if (citiesInput.trim() !== (saved?.locations ?? []).join(', ')) {
      changes.locations = splitCommaList(citiesInput);
    }
    if (remoteChoice === false && saved?.remotePreference !== RemotePreference.ONSITE) {
      changes.remotePreference = RemotePreference.ONSITE;
    } else if (remoteChoice === true && saved?.remotePreference === RemotePreference.ONSITE) {
      // "Include remote" widens the search; REMOTE would rank on-site roles down.
      changes.remotePreference = RemotePreference.ANY;
    }
    if (
      experienceLevel &&
      experienceLevel !== 'KEEP' &&
      !(savedLevels.length === 1 && savedLevels[0] === experienceLevel)
    ) {
      changes.experienceLevels = [experienceLevel];
    }
    if (uploadedDetail && uploadedDetail.id !== saved?.defaultResumeId) {
      changes.defaultResumeId = uploadedDetail.id;
    }
    if (Object.keys(changes).length) savePrefsMutation.mutate(changes);
    else saveStep.mutate(3);
  }

  if (onboardingQuery.isPending) {
    return (
      <div className="mx-auto max-w-3xl py-8" role="status">
        <Loader label="Loading guided setup…" />
      </div>
    );
  }

  if (onboardingQuery.isError) {
    return (
      <PageError
        title="Guided setup unavailable"
        message={onboardingQuery.error.message}
        retrying={onboardingQuery.isFetching}
        onRetry={() => void onboardingQuery.refetch()}
      />
    );
  }

  const failedQueries = [limitsQuery, resumesQuery, prefsQuery].filter((q) => q.isError);
  const busy =
    uploadMutation.isPending ||
    savePrefsMutation.isPending ||
    saveStep.isPending ||
    completeMutation.isPending ||
    skipMutation.isPending;
  const existingResumes = resumesQuery.data ?? [];
  const topMatches = topMatchesQuery.data?.items ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        icon={Sparkles}
        title="Welcome to AI JobPilot"
        subtitle="Set up your CV, job targets and first matches in 3 quick steps."
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => skipMutation.mutate()}
          >
            Skip for now
          </Button>
        }
      />

      {failedQueries.length > 0 && (
        <ErrorState
          title="Could not load your saved setup details"
          error={failedQueries[0]?.error}
          retrying={failedQueries.some((q) => q.isFetching)}
          onRetry={() => {
            for (const failed of failedQueries) void failed.refetch();
          }}
        />
      )}

      <Section
        title={`Step ${step} of 3`}
        description="Your progress is saved automatically so you can leave and resume anytime."
      >
        <div className="space-y-4">
          <div
            role="progressbar"
            aria-label="Onboarding progress"
            aria-valuemin={1}
            aria-valuemax={3}
            aria-valuenow={step}
            aria-valuetext={`Step ${step} of 3`}
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary transition-all duration-200"
              style={{ width: `${Math.round((step / 3) * 100)}%` }}
            />
          </div>

          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Setup steps">
            {STEPS.map((item) => {
              const Icon = item.icon;
              const active = step === item.step;
              const done = step > item.step;
              return (
                <li
                  key={item.step}
                  aria-current={active ? 'step' : undefined}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium ${
                    active
                      ? 'border-primary bg-primary/10 text-primary'
                      : done
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-border bg-background/60 text-muted-foreground'
                  }`}
                >
                  {done ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {item.step}. {item.label}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </Section>

      {step === 1 && (
        <Section
          title={
            <span ref={headingRef} tabIndex={-1}>
              1. Upload your CV
            </span>
          }
          description={`PDF or DOCX up to ${maxMB} MB. We extract skills and roles automatically so matching works right away.`}
        >
          <div className="space-y-4">
            {existingResumes.length > 0 && !selectedFile && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
                <div className="flex items-center gap-2 font-medium text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>CV ready: {existingResumes[0]!.title}</span>
                </div>
                <Badge variant="secondary">Saved</Badge>
              </div>
            )}

            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleSelectFile(e.dataTransfer.files[0]);
              }}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-primary/30 bg-muted/30 p-6 text-center text-sm transition hover:border-primary/60 focus-within:ring-2 focus-within:ring-ring"
            >
              <UploadCloud className="h-6 w-6 text-primary" aria-hidden="true" />
              <span className="max-w-full break-all font-medium text-foreground">
                {selectedFile?.name ?? 'Drop your CV here or browse'}
              </span>
              <span className="text-xs text-muted-foreground">PDF or DOCX · Max {maxMB} MB</span>
              <input
                aria-label="CV file"
                className="sr-only"
                type="file"
                accept=".pdf,.docx"
                onChange={(e) => handleSelectFile(e.target.files?.[0])}
              />
            </label>

            <Field
              label="CV title (optional)"
              htmlFor="welcome-cv-title"
              hint="Helps identify this version in your workspace."
            >
              <input
                id="welcome-cv-title"
                type="text"
                className="field"
                maxLength={160}
                value={resumeTitle}
                onChange={(e) => setResumeTitle(e.target.value)}
                placeholder="e.g. Software Engineer CV"
              />
            </Field>

            {(fileError || uploadMutation.isError || saveStep.isError) && (
              <p role="alert" className="text-sm text-destructive">
                {fileError || uploadMutation.error?.message || saveStep.error?.message}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => saveStep.mutate(2)}
              >
                I’ll do this later
              </Button>
              <Button
                type="button"
                loading={uploadMutation.isPending || saveStep.isPending}
                disabled={busy}
                onClick={handleStep1Next}
              >
                {selectedFile ? 'Upload & continue' : 'Next: Roles & city'}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </Section>
      )}

      {step === 2 && (
        <Section
          title={
            <span ref={headingRef} tabIndex={-1}>
              2. Target roles & city
            </span>
          }
          description={
            activeDetail
              ? 'Prefilled from your CV where available — edit anything before saving.'
              : 'Tell us what roles and locations to prioritize for your first match run.'
          }
        >
          <form className="space-y-4" onSubmit={handleStep2Next}>
            <FieldGroup>
              <Field
                label="Target roles (1–3)"
                htmlFor="welcome-roles"
                hint={
                  savedRoles.length > 3
                    ? `You have ${savedRoles.length} saved roles. All are kept unless you edit this list.`
                    : 'Separate multiple roles with commas.'
                }
                error={step2Error || undefined}
              >
                <input
                  id="welcome-roles"
                  type="text"
                  required
                  className="field"
                  value={rolesInput}
                  onChange={(e) => {
                    setRolesInput(e.target.value);
                    setStep2Error('');
                  }}
                  placeholder="e.g. Backend Engineer, Full Stack Developer"
                />
              </Field>

              <Field
                label="Preferred city or cities"
                htmlFor="welcome-cities"
                hint="Leave blank for any city, or separate with commas."
              >
                <input
                  id="welcome-cities"
                  type="text"
                  className="field"
                  value={citiesInput}
                  onChange={(e) => setCitiesInput(e.target.value)}
                  placeholder="e.g. Bengaluru, Hyderabad"
                />
              </Field>

              <Field label="Experience level" htmlFor="welcome-experience">
                <select
                  id="welcome-experience"
                  aria-label="Experience level"
                  className="field"
                  value={experienceLevel}
                  onChange={(e) => setExperienceLevel(e.target.value as ExperienceChoice)}
                >
                  {savedLevels.length > 1 ? (
                    <option value="KEEP">
                      Keep saved: {savedLevels.map((level) => EXPERIENCE_LABELS[level]).join(', ')}
                    </option>
                  ) : (
                    savedLevels.length === 0 && <option value="">No preference</option>
                  )}
                  {Object.entries(EXPERIENCE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field
                label="Remote roles"
                hint={
                  saved?.remotePreference === RemotePreference.HYBRID && remoteChoice !== false
                    ? 'Your saved Hybrid preference is kept.'
                    : undefined
                }
              >
                <div className="flex gap-2" role="group" aria-label="Open to remote roles">
                  <Button
                    type="button"
                    size="sm"
                    variant={remoteYes ? 'default' : 'outline'}
                    aria-pressed={remoteYes}
                    onClick={() => setRemoteChoice(true)}
                  >
                    Yes, include remote
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={!remoteYes ? 'default' : 'outline'}
                    aria-pressed={!remoteYes}
                    onClick={() => setRemoteChoice(false)}
                  >
                    No, on-site only
                  </Button>
                </div>
              </Field>
            </FieldGroup>

            {(savePrefsMutation.isError || saveStep.isError) && (
              <p role="alert" className="text-sm text-destructive">
                {savePrefsMutation.error?.message || saveStep.error?.message}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => saveStep.mutate(1)}
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </Button>
              <Button
                type="submit"
                loading={savePrefsMutation.isPending || saveStep.isPending}
                disabled={busy}
              >
                Save &amp; find matches
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </form>
        </Section>
      )}

      {step === 3 && (
        <Section
          title={
            <span ref={headingRef} tabIndex={-1}>
              3. Your first job matches
            </span>
          }
          description="Scoring live catalog roles against your CV and preferences."
        >
          <div className="space-y-4">
            {scoreMutation.isPending && (
              <div className="rounded-xl border border-primary/25 bg-primary/10 p-4" role="status">
                <Loader label="Running your first match check…" />
              </div>
            )}

            {scoreMutation.isError && (
              <div role="alert" className="space-y-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4">
                <p className="text-sm text-destructive">{scoreMutation.error.message}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => scoreMutation.mutate()}>
                  Retry matching
                </Button>
              </div>
            )}

            {matchRun && (
              <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-sm">
                <p className="font-medium text-foreground">
                  Evaluated {matchRun.evaluated} {matchRun.evaluated === 1 ? 'job' : 'jobs'} ·{' '}
                  {matchRun.aboveMinimum} strong or relevant{' '}
                  {matchRun.aboveMinimum === 1 ? 'match' : 'matches'}
                </p>
                <DeterministicNotice when={matchRun.privacyReason} />
                {!matchRun.privacyReason && matchRun.aiEvaluated === 0 && (
                  <p role="note" className="text-xs text-muted-foreground">
                    Built-in deterministic matching ranked these roles without external AI.
                  </p>
                )}
                {matchRun.guidance && (
                  <p className="text-xs text-muted-foreground">{matchRun.guidance}</p>
                )}
              </div>
            )}

            {matchRun === null && !scoreMutation.isPending && !scoreMutation.isError && (
              <Button type="button" size="sm" variant="outline" onClick={() => runMatchScore()}>
                Run again
              </Button>
            )}

            {topMatchesQuery.isLoading && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading top matches…
              </p>
            )}

            {topMatchesQuery.isError && (
              <div role="alert" className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm">
                <p className="text-destructive">{topMatchesQuery.error.message}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => void topMatchesQuery.refetch()}>
                  Retry loading matches
                </Button>
              </div>
            )}

            {topMatches.length > 0 ? (
              <ul className="space-y-3" aria-label="Top matched jobs">
                {topMatches.map((m) => (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-background/70 p-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold text-foreground">{m.job.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {m.job.companyName} · {m.job.location || 'Remote'}
                      </p>
                      <SourceBadge job={m.job} />
                      {m.matchedSkills.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {m.matchedSkills.slice(0, 4).map((skill) => (
                            <Badge key={skill} variant="secondary">
                              {skill}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                    <Badge>{m.score}% match</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              !scoreMutation.isPending &&
              !topMatchesQuery.isLoading &&
              !topMatchesQuery.isError && (
                <div className="space-y-3 rounded-xl border border-dashed border-border bg-muted/30 p-5">
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <Briefcase className="h-4 w-4 text-primary" aria-hidden="true" />
                    <span>No matches in your feed yet</span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    The job catalog may not have postings matching these exact filters yet. You can
                    sync or browse jobs directly, or broaden your roles and cities.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm" variant="outline">
                      <Link to="/jobs">Browse &amp; sync jobs</Link>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => saveStep.mutate(2)}
                    >
                      Adjust roles &amp; cities
                    </Button>
                  </div>
                </div>
              )
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => saveStep.mutate(2)}
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </Button>
              <Button
                type="button"
                loading={completeMutation.isPending}
                disabled={busy || scoreMutation.isPending}
                onClick={() => completeMutation.mutate()}
              >
                View all matches
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </Section>
      )}
    </div>
  );
}

export default WelcomePage;
