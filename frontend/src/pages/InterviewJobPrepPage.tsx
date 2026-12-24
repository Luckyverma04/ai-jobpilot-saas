import { ErrorState, PageError, PageLoading } from '@/components/ui/States';
import { FallbackText } from '@/components/privacy/DeterministicNotice';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { InterviewDifficulty, JobPrepSkillItemDto } from '@jobpilot/shared';
import {
  AlertTriangle,
  Bookmark,
  BookOpen,
  BriefcaseBusiness,
  CheckCircle2,
  ClipboardList,
  Compass,
  Eye,
  EyeOff,
  FileText,
  FolderGit2,
  HelpCircle,
  Info,
  MapPin,
  Sparkles,
} from 'lucide-react';
import { ApiClientError, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { PageHeader } from '@/components/ui/PagePrimitives';
import {
  useCompanyPrep,
  useCreateManualJobPrep,
  useGenerateJobPrep,
  useInterviewDashboard,
  useInterviewFeatures,
  useJobPrepReport,
  useUpdateInterviewQuestionState,
} from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import { Skeleton } from '@/components/ui/skeleton';

function SkillBucketCard({
  title,
  subtitle,
  items,
  tone,
}: {
  title: string;
  subtitle: string;
  items: JobPrepSkillItemDto[];
  tone: 'emerald' | 'amber' | 'indigo' | 'rose';
}) {
  const styles = {
    emerald: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100',
    amber: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    indigo: 'border-primary/35 bg-primary/10 text-foreground',
    rose: 'border-border bg-muted/50 text-foreground',
  }[tone];

  const badgeTone = {
    emerald: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    amber: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    indigo: 'border-primary/35 bg-primary/10 text-foreground',
    rose: 'border-border bg-card text-foreground',
  }[tone];

  return (
    <Card className={styles}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between text-sm font-semibold">
          <span>{title}</span>
          <Badge variant="outline" className={badgeTone}>
            {items.length}
          </Badge>
        </CardTitle>
        <CardDescription className="text-xs">{subtitle}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5 text-xs">
        {items.length === 0 ? (
          <p className="text-muted-foreground">None detected for this job description.</p>
        ) : (
          items.map((item) => (
            <div
              key={item.canonicalKey}
              className="rounded-lg border border-white/80 bg-card p-2.5 shadow-xs"
            >
              <p className="font-semibold text-foreground">{item.name}</p>
              <p className="mt-0.5 text-muted-foreground">{item.evidence}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{item.note}</p>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

export default function InterviewJobPrepPage() {
  const user = useSession();
  const navigate = useNavigate();
  const { jobId } = useParams<{ jobId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const resumeIdParam = searchParams.get('resumeId') || undefined;

  const {
    data: features,
    isLoading: featuresLoading,
    isError: featuresError,
    refetch: refetchFeatures,
    isFetching: featuresFetching,
  } = useInterviewFeatures();

  const canLoad = Boolean(user?.emailVerified && features?.prepEnabled);
  const {
    data: dashboard,
    isError: dashboardError,
    refetch: refetchDashboard,
    isFetching: dashboardFetching,
  } = useInterviewDashboard(canLoad);
  const {
    data: report,
    isLoading: reportLoading,
    isError: reportError,
    error: reportErrObj,
    refetch: refetchReport,
    isFetching: reportFetching,
  } = useJobPrepReport(canLoad, jobId, resumeIdParam);

  const generatePrep = useGenerateJobPrep(jobId);
  const createManual = useCreateManualJobPrep();
  const questionState = useUpdateInterviewQuestionState();
  const companyPrep = useCompanyPrep(jobId, canLoad && Boolean(jobId));

  const [difficulty, setDifficulty] = useState<InterviewDifficulty>('INTERMEDIATE');
  const [count, setCount] = useState<number>(5);
  const [useAi, setUseAi] = useState<boolean>(false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Manual JD input form state (when on /interview/jobs)
  const [manualTitle, setManualTitle] = useState('');
  const [manualCompany, setManualCompany] = useState('');
  const [manualLocation, setManualLocation] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualDesc, setManualDesc] = useState('');
  const [manualResumeId, setManualResumeId] = useState('');
  const [manualDifficulty, setManualDifficulty] = useState<InterviewDifficulty>('INTERMEDIATE');
  const [manualUseAi, setManualUseAi] = useState(false);

  if (featuresLoading) {
    return <PageLoading label="Loading job preparation" />;
  }

  if (featuresError || !features) {
    return (
      <PageError
        title="Interview Preparation unavailable"
        message="Could not load interview feature configuration."
        retrying={featuresFetching}
        onRetry={() => void refetchFeatures()}
      />
    );
  }

  if (!features.prepEnabled) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardHeader>
            <CardTitle>Interview Preparation disabled</CardTitle>
            <CardDescription>
              Job-specific interview preparation is currently disabled by administrator feature
              settings.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (!user?.emailVerified) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardHeader>
            <CardTitle>Verify your email to continue</CardTitle>
            <CardDescription>
              Please complete email verification before preparing private job reports.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link to="/verify-email">Verify email</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  async function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    if (createManual.isPending) return;
    setActionError(null);
    setBanner(null);
    try {
      const res = await createManual.mutateAsync({
        title: manualTitle.trim(),
        companyName: manualCompany.trim(),
        ...(manualLocation.trim() ? { location: manualLocation.trim() } : {}),
        ...(manualUrl.trim() ? { applyUrl: manualUrl.trim() } : {}),
        description: manualDesc.trim(),
        ...(manualResumeId ? { resumeId: manualResumeId } : {}),
        difficulty: manualDifficulty,
        count: Math.min(5, features?.maxQuestions ?? 5),
        useAi: manualUseAi,
      });
      navigate(
        `/interview/jobs/${res.jobId}${manualResumeId ? `?resumeId=${encodeURIComponent(manualResumeId)}` : ''}`,
      );
    } catch (err) {
      setActionError(
        err instanceof ApiClientError
          ? err.message
          : 'Check the job title, company, URL, and description.',
      );
    }
  }

  async function handleGenerateJobQuestions(forceRegenerate: boolean) {
    if (generatePrep.isPending || !jobId) return;
    setActionError(null);
    setBanner(null);
    try {
      const res = await generatePrep.mutateAsync({
        ...(resumeIdParam ? { resumeId: resumeIdParam } : {}),
        difficulty,
        count: Math.min(count, features?.maxQuestions ?? 5),
        useAi,
        forceRegenerate,
      });
      if (res.fallbackReason) {
        setBanner(res.fallbackReason);
      } else if (res.cached) {
        setBanner(
          `Loaded existing preparation question set (${res.report.potentialQuestions.length} questions, 0 credits used).`,
        );
      } else {
        setBanner(
          res.aiPersonalized
            ? `Generated ${res.report.potentialQuestions.length} AI-personalized questions (${res.creditCharged} credit used).`
            : `Generated ${res.report.potentialQuestions.length} job-targeted questions (0 credits used).`,
        );
      }
    } catch (err) {
      setActionError(
        err instanceof ApiClientError ? err.message : 'Could not generate job-specific questions.',
      );
    }
  }

  // Landing view: /interview/jobs (select matched/recent job OR submit private manual JD)
  if (!jobId) {
    const resumes = dashboard?.resumes ?? [];
    const jobSets = (dashboard?.recentQuestionSets ?? []).filter((s) => Boolean(s.jobId));

    return (
      <div className="space-y-6">
        <InterviewSubNav />
        <PageHeader
          title="Job & Skill Gap"
          accent="Preparation"
          subtitle="Compare any job description against your resume evidence, inspect skill gaps, and build a targeted prep plan."
          icon={BriefcaseBusiness}
        />

        <div className="grid gap-6 ">
          <Card className="border-border shadow-sm ">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileText className="h-4 w-4 text-primary" />
                Prepare from a Manual Job Description
              </CardTitle>
              <CardDescription>
                Stored privately in your workspace. Never exposed to other accounts.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={handleManualSubmit}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Job title</span>
                    <input
                      aria-label="Job title"
                      required
                      minLength={2}
                      maxLength={160}
                      placeholder="e.g. Backend Software Engineer"
                      value={manualTitle}
                      onChange={(e) => setManualTitle(e.target.value)}
                      className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Company</span>
                    <input
                      aria-label="Company"
                      required
                      maxLength={160}
                      placeholder="e.g. Razorpay"
                      value={manualCompany}
                      onChange={(e) => setManualCompany(e.target.value)}
                      className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Location (optional)</span>
                    <input
                      aria-label="Job location"
                      maxLength={160}
                      placeholder="e.g. Bengaluru / Remote"
                      value={manualLocation}
                      onChange={(e) => setManualLocation(e.target.value)}
                      className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Posting URL (optional HTTPS)</span>
                    <input
                      aria-label="Posting URL"
                      type="url"
                      maxLength={2048}
                      placeholder="https://company.com/careers/..."
                      value={manualUrl}
                      onChange={(e) => setManualUrl(e.target.value)}
                      className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Compare with resume</span>
                    <select
                      aria-label="Manual prep resume"
                      value={manualResumeId}
                      onChange={(e) => setManualResumeId(e.target.value)}
                      className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                    >
                      <option value="">Default / latest resume</option>
                      {resumes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Question difficulty</span>
                    <select
                      aria-label="Manual prep difficulty"
                      value={manualDifficulty}
                      onChange={(e) => setManualDifficulty(e.target.value as InterviewDifficulty)}
                      className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                    >
                      <option value="BEGINNER">Beginner</option>
                      <option value="INTERMEDIATE">Intermediate</option>
                      <option value="ADVANCED">Advanced</option>
                    </select>
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Job description</span>
                  <textarea
                    aria-label="Job description"
                    required
                    minLength={20}
                    maxLength={50000}
                    rows={6}
                    placeholder="Paste requirements, skills, and role responsibilities…"
                    value={manualDesc}
                    onChange={(e) => setManualDesc(e.target.value)}
                    className="w-full rounded-lg border border-border p-3 text-sm"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={manualUseAi}
                      disabled={!features.aiEnabled}
                      onChange={(e) => setManualUseAi(e.target.checked)}
                    />
                    <span>
                      Use AI question personalization (1 credit)
                      {!features.aiEnabled ? ' — disabled' : ''}
                    </span>
                  </label>

                  <Button variant="ai"
                    type="submit"
                    disabled={createManual.isPending}
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {createManual.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
                    Analyze JD & prepare
                  </Button>
                </div>

                {actionError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {actionError}
                  </p>
                )}
              </form>
            </CardContent>
          </Card>

          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Compass className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                  Pick from Jobs or Matches
                </CardTitle>
                <CardDescription>
                  Click “Prepare for Interview” on any job listing or scored match card.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link to="/matches">Open Matches</Link>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link to="/jobs">Browse Jobs</Link>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Recent job prep sets</CardTitle>
                <CardDescription>
                  Resume previous job-specific preparation reports.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {dashboardError ? (
                  <ErrorState
                    title="Could not load your recent prep sets"
                    retrying={dashboardFetching}
                    onRetry={() => void refetchDashboard()}
                  />
                ) : jobSets.length === 0 ? (
                  <p className="text-muted-foreground">No job preparation reports yet.</p>
                ) : (
                  jobSets.map((set) => (
                    <Link
                      key={set.id}
                      to={`/interview/jobs/${set.jobId}`}
                      className="block rounded-lg border border-border p-2.5 transition hover:border-primary/35 hover:bg-primary/10"
                    >
                      <p className="font-semibold text-foreground">{set.title}</p>
                      <p className="text-muted-foreground">
                        {set.questionCount} questions · {set.difficulty}
                      </p>
                    </Link>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  // Specific Job Preparation Report: /interview/jobs/:jobId
  return (
    <div className="space-y-6">
      <InterviewSubNav />
      <PageHeader
        title="Job Interview"
        accent="Preparation"
        subtitle="Evidence-grounded skill gaps, project alignment, study sequence, and tailored practice questions."
        icon={BriefcaseBusiness}
      />

      {reportLoading ? (
        <div role="status" className="space-y-4">
          <span className="sr-only">Loading job preparation report</span>
          <Skeleton aria-hidden="true" className="h-36 w-full" />
          <Skeleton aria-hidden="true" className="h-48 w-full" />
        </div>
      ) : reportError || !report ? (
        <div className="space-y-3">
          <ErrorState
            title="Could not load job preparation report"
            error={
              new Error(
                reportErrObj instanceof ApiClientError
                  ? reportErrObj.message
                  : 'The job listing may be private, removed, or temporarily unreachable.',
              )
            }
            retrying={reportFetching}
            onRetry={() => void refetchReport()}
          />
          <Button asChild variant="outline">
            <Link to="/interview/jobs">Paste another JD</Link>
          </Button>
        </div>
      ) : (
        <>
          {/* Header summary & Match score */}
          <Card className="border-primary/25 bg-primary/5 shadow-sm">
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="border-primary/35 bg-card text-primary">
                      {report.job.isPrivateImport ? 'Private manual JD' : report.job.sourcePlatform}
                    </Badge>
                    {report.job.experienceLabel && (
                      <Badge variant="secondary">{report.job.experienceLabel}</Badge>
                    )}
                    {report.job.isExpired && <Badge variant="destructive">Expired posting</Badge>}
                  </div>
                  <h2 className="text-xl font-bold text-foreground">{report.job.title}</h2>
                  <p className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                    {report.job.companyName && (
                      <span className="inline-flex items-center gap-1 font-medium text-foreground">
                        <BriefcaseBusiness className="h-3.5 w-3.5 text-primary" />
                        {report.job.companyName}
                      </span>
                    )}
                    {report.job.location && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                        {report.job.location}
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="rounded-xl border border-primary/35 bg-card px-4 py-2 text-center shadow-xs">
                    <p className="text-[11px] font-medium uppercase text-muted-foreground">Match Score</p>
                    <p className="text-2xl font-bold tabular-nums text-primary">
                      {report.matchSummary.score}%
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Skills {report.matchSummary.skillMatchPct}%
                    </p>
                  </div>
                </div>
              </div>

              {report.matchSummary.whyMatched.length > 0 && (
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {report.matchSummary.whyMatched.map((reason) => (
                    <span
                      key={reason}
                      className="rounded-full border border-border bg-card px-2.5 py-1 text-muted-foreground"
                    >
                      {reason}
                    </span>
                  ))}
                </div>
              )}

              {/* Resume selector & Question Generator toolbar */}
              <div className="flex flex-wrap items-end gap-3 border-t border-border pt-4">
                <label className="min-w-[200px] space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Selected resume</span>
                  <select
                    aria-label="Select resume for job prep"
                    value={report.selectedResume?.id ?? ''}
                    onChange={(e) => {
                      const next = new URLSearchParams(searchParams);
                      if (e.target.value) next.set('resumeId', e.target.value);
                      else next.delete('resumeId');
                      setSearchParams(next);
                    }}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  >
                    {report.availableResumes.length === 0 ? (
                      <option value="">No uploaded resumes yet</option>
                    ) : (
                      report.availableResumes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Difficulty</span>
                  <select
                    aria-label="Job prep difficulty"
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as InterviewDifficulty)}
                    className="rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  >
                    <option value="BEGINNER">Beginner</option>
                    <option value="INTERMEDIATE">Intermediate</option>
                    <option value="ADVANCED">Advanced</option>
                  </select>
                </label>

                <label className="w-20 space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Questions</span>
                  <input
                    type="number"
                    aria-label="Job prep question count"
                    min={1}
                    max={features.maxQuestions}
                    value={count}
                    onChange={(e) => setCount(Number(e.target.value) || 5)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>

                <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={useAi}
                    disabled={!features.aiEnabled}
                    onChange={(e) => setUseAi(e.target.checked)}
                  />
                  <span>AI personalization (1 cr)</span>
                </label>

                <div className="flex flex-wrap gap-2 sm:ml-auto">
                  <Button variant="ai"
                    type="button"
                    disabled={generatePrep.isPending}
                    onClick={() => void handleGenerateJobQuestions(false)}
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {generatePrep.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
                    Generate targeted questions
                  </Button>
                </div>
              </div>

              {!report.selectedResume && (
                <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                  Upload or parse a resume first for project- and skill-level gap evidence.{' '}
                  <Link to="/resumes" className="font-semibold underline">
                    Go to Resumes
                  </Link>
                </p>
              )}

              {banner && (
                <p
                  role="status"
                  className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300"
                >
                  <FallbackText text={banner} />
                </p>
              )}
              {actionError && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {actionError}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Logistics & Eligibility separated from technical readiness */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <Info className="h-4 w-4 text-muted-foreground" />
                Job Logistics &amp; Compensation Alignment (Separate from Technical Competency)
              </CardTitle>
              <CardDescription className="text-xs">
                Location, salary, and tenure constraints do not reduce your ability to prepare for
                the technical interviews.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3">
              {report.logisticsNotes.map((note) => (
                <div
                  key={note.dimension}
                  className="rounded-xl border border-border bg-muted/50 p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-foreground">{note.dimension}</span>
                    <Badge
                      variant={
                        note.status === 'ALIGNED'
                          ? 'success'
                          : note.status === 'NOT_ALIGNED'
                            ? 'warning'
                            : 'outline'
                      }
                    >
                      {note.status.replace('_', ' ')}
                    </Badge>
                  </div>
                  <p className="mt-1.5 text-muted-foreground">{note.summary}</p>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* 4-column Skill Evidence Breakdown */}
          <section className="grid gap-4 md:grid-cols-2">
            <SkillBucketCard
              title="Strong evidence"
              subtitle="Demonstrated in projects or work experience on your resume."
              items={report.strongEvidence}
              tone="emerald"
            />
            <SkillBucketCard
              title="Needs revision"
              subtitle="Learning-level or partial topics to sharpen before technical rounds."
              items={report.needsRevision}
              tone="amber"
            />
            <SkillBucketCard
              title="Skills requiring clarification"
              subtitle="Listed on your resume/profile without detailed project proof yet."
              items={report.requiresClarification}
              tone="indigo"
            />
            <SkillBucketCard
              title="Missing evidence"
              subtitle="Not evidenced on your resume yet (does not claim inability)."
              items={report.missingEvidence}
              tone="rose"
            />
          </section>

          {/* Preparation Order & Study Resources */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ClipboardList className="h-4 w-4 text-primary" />
                  Recommended Preparation Order
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <ol className="list-decimal space-y-2 pl-4 text-muted-foreground">
                  {report.recommendedPreparationOrder.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>

                {report.likelyTechnicalTopics.length > 0 && (
                  <div className="border-t pt-3">
                    <p className="mb-1.5 font-semibold text-foreground">Likely technical topics</p>
                    <div className="flex flex-wrap gap-1.5">
                      {report.likelyTechnicalTopics.map((topic) => (
                        <Badge key={topic} variant="secondary">
                          {topic}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BookOpen className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                  Suggested Study Checklist
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {report.suggestedStudyResources.length === 0 ? (
                  <p className="text-muted-foreground">All listed skills are strongly evidenced.</p>
                ) : (
                  report.suggestedStudyResources.map((res) => (
                    <div key={res.topic} className="rounded-lg border border-border p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">{res.topic}</span>
                        <Badge variant={res.priority === 'HIGH' ? 'warning' : 'outline'}>
                          {res.priority}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-muted-foreground">{res.reason}</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                        {res.focusPoints.map((fp, idx) => (
                          <li key={idx}>{fp}</li>
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* Relevant Projects & Extracted Requirements */}
          {(report.relevantProjects.length > 0 || report.jobRequirements.length > 0) && (
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <FolderGit2 className="h-4 w-4 text-primary" />
                    Relevant Resume Projects
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  {report.relevantProjects.length === 0 ? (
                    <p className="text-muted-foreground">
                      Run Resume Intelligence on your profile to match specific projects to this
                      job.
                    </p>
                  ) : (
                    report.relevantProjects.map((proj) => (
                      <div key={proj.id} className="rounded-lg border border-border p-3">
                        <p className="font-semibold text-foreground">{proj.title}</p>
                        <p className="mt-0.5 text-muted-foreground">{proj.purpose}</p>
                        {proj.matchedTechnologies.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {proj.matchedTechnologies.map((t) => (
                              <Badge key={t} variant="secondary">
                                {t}
                              </Badge>
                            ))}
                          </div>
                        )}
                        {proj.talkingPoints.length > 0 && (
                          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-muted-foreground">
                            {proj.talkingPoints.map((tp, idx) => (
                              <li key={idx}>{tp}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    Extracted Job Requirements
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-xs">
                  {report.jobRequirements.length === 0 ? (
                    <p className="text-muted-foreground">
                      No explicit requirement bullets parsed from description.
                    </p>
                  ) : (
                    <ul className="list-disc space-y-1.5 pl-4 text-muted-foreground">
                      {report.jobRequirements.map((req, idx) => (
                        <li key={idx}>{req}</li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {companyPrep.data && (
            <Card className="border-border">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BriefcaseBusiness className="h-4 w-4 text-primary" />
                  Company-Specific Prep Pack · {companyPrep.data.job.companyName ?? 'Target Role'}
                </CardTitle>
                <CardDescription>{companyPrep.data.groundingNotice}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5 rounded-xl border border-border bg-muted/35 p-3">
                    <p className="font-semibold text-foreground">
                      Verified Evidence ({companyPrep.data.matchedEvidence.length})
                    </p>
                    {companyPrep.data.matchedEvidence.length === 0 ? (
                      <p className="text-muted-foreground">
                        Analyze your resume or connect a public repository to link direct evidence.
                      </p>
                    ) : (
                      <ul className="space-y-1 text-muted-foreground">
                        {companyPrep.data.matchedEvidence.slice(0, 6).map((item, idx) => (
                          <li key={idx}>
                            <strong className="text-foreground">{item.skill}:</strong> {item.evidence}
                            {item.citation ? ` (${item.citation})` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="space-y-1.5 rounded-xl border border-border bg-muted/35 p-3">
                    <p className="font-semibold text-foreground">Your Saved Notes &amp; Gaps</p>
                    {companyPrep.data.userNotes.map((n, idx) => (
                      <p key={idx} className="text-foreground">
                        <strong>{n.label}:</strong> {n.note}
                      </p>
                    ))}
                    {companyPrep.data.missingEvidence.length > 0 && (
                      <p className="text-muted-foreground">
                        Unmatched job keywords: {companyPrep.data.missingEvidence.join(', ')}
                      </p>
                    )}
                    <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {companyPrep.data.generalAdvice.map((tip, idx) => (
                        <li key={idx}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {report.companyResearchChecklist?.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ClipboardList className="h-4 w-4 text-primary" />
                  Company &amp; Role Research Checklist
                </CardTitle>
                <CardDescription>
                  Grounded strictly in the job posting details (no invented company claims).
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2 text-xs">
                {report.companyResearchChecklist.map((item) => (
                  <div key={item.id} className="rounded-xl border border-border bg-muted/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{item.title}</span>
                      <Badge variant="outline">{item.source}</Badge>
                    </div>
                    <p className="mt-1 text-muted-foreground">{item.detail}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {report.skillQuestionPrompts?.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <HelpCircle className="h-4 w-4 text-primary" />
                  Likely Questions per Required Skill
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2 text-xs">
                {report.skillQuestionPrompts.map((grp) => (
                  <div key={grp.skill} className="rounded-xl border border-border p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-sm text-foreground">{grp.skill}</strong>
                      <Badge variant="secondary">{grp.status.replace('_', ' ')}</Badge>
                    </div>
                    <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                      {grp.questions.map((q, idx) => (
                        <li key={idx}>{q}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4 text-primary" />
                3 STAR Prompts Mapped to Your CV Bullets
              </CardTitle>
              <CardDescription>
                Structured prompts tied strictly to your real resume lines — never fabricated metrics.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {!report.starPrompts || report.starPrompts.length === 0 ? (
                <p className="text-muted-foreground">
                  Upload or parse a resume with work/project bullets to unlock CV-mapped STAR prompts.
                </p>
              ) : (
                report.starPrompts.map((star) => (
                  <div key={star.id} className="rounded-xl border border-border bg-muted/35 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{star.sourceLabel}</span>
                      <Badge variant="secondary">{star.skillFocus}</Badge>
                    </div>
                    <p className="rounded-lg border border-border bg-card px-2.5 py-1.5 italic text-foreground">
                      “{star.cvBullet}”
                    </p>
                    <ul className="space-y-1 text-muted-foreground">
                      <li>{star.situationTaskPrompt}</li>
                      <li>{star.actionPrompt}</li>
                      <li>{star.resultPrompt}</li>
                    </ul>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {report.sevenDayPlan?.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <CheckCircle2 className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                  7-Day Interview Prep Plan
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                {report.sevenDayPlan.map((step) => (
                  <div key={step.day} className="rounded-xl border border-border p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        Day {step.day} · {step.title}
                      </span>
                    </div>
                    {step.focusSkills.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {step.focusSkills.map((sk) => (
                          <Badge key={sk} variant="outline">
                            {sk}
                          </Badge>
                        ))}
                      </div>
                    )}
                    <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                      {step.tasks.map((t, idx) => (
                        <li key={idx}>{t}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Targeted Practice Questions */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <HelpCircle className="h-4 w-4 text-primary" />
                Job-Specific Practice Questions
              </CardTitle>
              <CardDescription>
                {report.linkedQuestionSet
                  ? `${report.linkedQuestionSet.title} (${report.linkedQuestionSet.generationMode})`
                  : 'Generate a targeted practice set using the controls above.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {report.potentialQuestions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                  No question set generated for this job yet. Click “Generate targeted questions”
                  above to build one using deterministic rules (0 credits).
                </div>
              ) : (
                report.potentialQuestions.map((q) => {
                  const revealed = Boolean(revealedIds[q.id]);
                  return (
                    <div key={q.id} className="space-y-2 rounded-xl border border-border p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap gap-1.5">
                            <Badge variant="outline">{q.category}</Badge>
                            <Badge variant="secondary">{q.topic}</Badge>
                            <Badge variant="outline">{q.difficulty}</Badge>
                          </div>
                          <p className="text-sm font-semibold text-foreground">{q.questionText}</p>
                        </div>
                        <div className="flex gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant={q.isBookmarked ? 'default' : 'outline'}
                            aria-label={q.isBookmarked ? 'Remove bookmark' : 'Bookmark question'}
                            disabled={questionState.isPending}
                            onClick={() =>
                              void questionState.mutateAsync({
                                questionId: q.id,
                                payload: { isBookmarked: !q.isBookmarked },
                              })
                            }
                          >
                            <Bookmark className="mr-1 h-3.5 w-3.5" />
                            {q.isBookmarked ? 'Saved' : 'Save'}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={q.practicedAt ? 'secondary' : 'outline'}
                            disabled={questionState.isPending}
                            onClick={() =>
                              void questionState.mutateAsync({
                                questionId: q.id,
                                payload: { practiced: !q.practicedAt },
                              })
                            }
                          >
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-teal-700 dark:text-teal-300" />
                            {q.practicedAt ? `Practiced (${q.practiceCount})` : 'Mark as practiced'}
                          </Button>
                        </div>
                      </div>

                      <div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setRevealedIds((p) => ({ ...p, [q.id]: !p[q.id] }))}
                        >
                          {revealed ? (
                            <>
                              <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                              Hide guidance
                            </>
                          ) : (
                            <>
                              <Eye className="mr-1.5 h-3.5 w-3.5" />
                              Show guidance
                            </>
                          )}
                        </Button>
                        {revealed && q.answerGuidance.length > 0 && (
                          <ul className="mt-2 list-disc space-y-1 rounded-lg bg-primary/10 p-3 pl-6 text-xs text-muted-foreground">
                            {q.answerGuidance.map((tip, idx) => (
                              <li key={idx}>{tip}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
