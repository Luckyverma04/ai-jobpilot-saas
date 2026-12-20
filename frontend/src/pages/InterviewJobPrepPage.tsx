import { ToolDrawer } from '@/components/ToolDrawer';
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
import {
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
    emerald: 'border-emerald-200 bg-emerald-50/40 text-emerald-950',
    amber: 'border-amber-200 bg-amber-50/40 text-amber-950',
    indigo: 'border-indigo-200 bg-indigo-50/40 text-indigo-950',
    rose: 'border-slate-200 bg-slate-50/70 text-slate-900',
  }[tone];

  const badgeTone = {
    emerald: 'border-emerald-200 bg-emerald-100/80 text-emerald-900',
    amber: 'border-amber-200 bg-amber-100/80 text-amber-900',
    indigo: 'border-indigo-200 bg-indigo-100/80 text-indigo-900',
    rose: 'border-slate-300 bg-white text-slate-800',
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
          <p className="text-slate-500">None detected for this job description.</p>
        ) : (
          items.map((item) => (
            <div
              key={item.canonicalKey}
              className="rounded-lg border border-white/80 bg-white p-2.5 shadow-xs"
            >
              <p className="font-semibold text-slate-900">{item.name}</p>
              <p className="mt-0.5 text-slate-600">{item.evidence}</p>
              <p className="mt-1 text-[11px] text-slate-500">{item.note}</p>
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
  } = useInterviewFeatures();

  const canLoad = Boolean(user?.emailVerified && features?.prepEnabled);
  const { data: dashboard } = useInterviewDashboard(canLoad);
  const {
    data: report,
    isLoading: reportLoading,
    isError: reportError,
    error: reportErrObj,
    refetch: refetchReport,
  } = useJobPrepReport(canLoad, jobId, resumeIdParam);

  const generatePrep = useGenerateJobPrep(jobId);
  const createManual = useCreateManualJobPrep();
  const questionState = useUpdateInterviewQuestionState();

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
    return (
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (featuresError || !features) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardHeader>
            <CardTitle>Interview Preparation unavailable</CardTitle>
            <CardDescription>Could not load interview feature configuration.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => void refetchFeatures()}>Retry</Button>
          </CardContent>
        </Card>
      </div>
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
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
        <InterviewSubNav />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Job & Skill Gap Preparation
            </h1>
            <p className="text-sm text-slate-600">
              Compare any job description against your resume evidence, inspect skill gaps, and
              build a targeted prep plan.
            </p>
          </div>
        </div>

        <div className="grid gap-6 ">
          <Card className="border-indigo-100 shadow-sm ">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileText className="h-4 w-4 text-indigo-600" />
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
                    <span className="font-medium text-slate-700">Job title</span>
                    <input
                      aria-label="Job title"
                      required
                      minLength={2}
                      maxLength={160}
                      placeholder="e.g. Backend Software Engineer"
                      value={manualTitle}
                      onChange={(e) => setManualTitle(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-slate-700">Company</span>
                    <input
                      aria-label="Company"
                      required
                      maxLength={160}
                      placeholder="e.g. Razorpay"
                      value={manualCompany}
                      onChange={(e) => setManualCompany(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-slate-700">Location (optional)</span>
                    <input
                      aria-label="Job location"
                      maxLength={160}
                      placeholder="e.g. Bengaluru / Remote"
                      value={manualLocation}
                      onChange={(e) => setManualLocation(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-slate-700">Posting URL (optional HTTPS)</span>
                    <input
                      aria-label="Posting URL"
                      type="url"
                      maxLength={2048}
                      placeholder="https://company.com/careers/..."
                      value={manualUrl}
                      onChange={(e) => setManualUrl(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-slate-700">Compare with resume</span>
                    <select
                      aria-label="Manual prep resume"
                      value={manualResumeId}
                      onChange={(e) => setManualResumeId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm"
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
                    <span className="font-medium text-slate-700">Question difficulty</span>
                    <select
                      aria-label="Manual prep difficulty"
                      value={manualDifficulty}
                      onChange={(e) => setManualDifficulty(e.target.value as InterviewDifficulty)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm"
                    >
                      <option value="BEGINNER">Beginner</option>
                      <option value="INTERMEDIATE">Intermediate</option>
                      <option value="ADVANCED">Advanced</option>
                    </select>
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Job description</span>
                  <textarea
                    aria-label="Job description"
                    required
                    minLength={20}
                    maxLength={50000}
                    rows={6}
                    placeholder="Paste requirements, skills, and role responsibilities…"
                    value={manualDesc}
                    onChange={(e) => setManualDesc(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 p-3 text-sm"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700">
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

                  <Button
                    type="submit"
                    disabled={createManual.isPending}
                    className="bg-indigo-600 text-white hover:bg-indigo-700"
                  >
                    {createManual.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
                    Analyze JD & prepare
                  </Button>
                </div>

                {actionError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
                  >
                    {actionError}
                  </p>
                )}
              </form>
            </CardContent>
          </Card>

          <ToolDrawer title="Job shortcuts and recent sets">
            {' '}
            <div className="space-y-4 ">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Compass className="h-4 w-4 text-teal-600" />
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
                  {jobSets.length === 0 ? (
                    <p className="text-slate-500">No job preparation reports yet.</p>
                  ) : (
                    jobSets.map((set) => (
                      <Link
                        key={set.id}
                        to={`/interview/jobs/${set.jobId}`}
                        className="block rounded-lg border border-slate-200 p-2.5 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                      >
                        <p className="font-semibold text-slate-900">{set.title}</p>
                        <p className="text-slate-500">
                          {set.questionCount} questions · {set.difficulty}
                        </p>
                      </Link>
                    ))
                  )}
                </CardContent>
              </Card>
            </div>
          </ToolDrawer>
        </div>
      </div>
    );
  }

  // Specific Job Preparation Report: /interview/jobs/:jobId
  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <InterviewSubNav />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Job Interview Preparation
          </h1>
          <p className="text-sm text-slate-600">
            Evidence-grounded skill gaps, project alignment, study sequence, and tailored practice
            questions.
          </p>
        </div>
      </div>

      {reportLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : reportError || !report ? (
        <Card>
          <CardHeader>
            <CardTitle>Could not load job preparation report</CardTitle>
            <CardDescription>
              {reportErrObj instanceof ApiClientError
                ? reportErrObj.message
                : 'The job listing may be private, removed, or temporarily unreachable.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button onClick={() => void refetchReport()}>Retry</Button>
            <Button asChild variant="outline">
              <Link to="/interview/jobs">Paste another JD</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Header summary & Match score */}
          <Card className="border-indigo-200 bg-gradient-to-r from-indigo-50/60 via-white to-violet-50/50 shadow-sm">
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="border-indigo-200 bg-white text-indigo-800">
                      {report.job.isPrivateImport ? 'Private manual JD' : report.job.sourcePlatform}
                    </Badge>
                    {report.job.experienceLabel && (
                      <Badge variant="secondary">{report.job.experienceLabel}</Badge>
                    )}
                    {report.job.isExpired && <Badge variant="destructive">Expired posting</Badge>}
                  </div>
                  <h2 className="text-xl font-bold text-slate-900">{report.job.title}</h2>
                  <p className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
                    {report.job.companyName && (
                      <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                        <BriefcaseBusiness className="h-3.5 w-3.5 text-indigo-600" />
                        {report.job.companyName}
                      </span>
                    )}
                    {report.job.location && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-slate-400" />
                        {report.job.location}
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="rounded-xl border border-indigo-200 bg-white px-4 py-2 text-center shadow-xs">
                    <p className="text-[11px] font-medium uppercase text-slate-500">Match Score</p>
                    <p className="text-2xl font-bold tabular-nums text-indigo-700">
                      {report.matchSummary.score}%
                    </p>
                    <p className="text-[11px] text-slate-500">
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
                      className="rounded-full border border-indigo-100 bg-white px-2.5 py-1 text-slate-700"
                    >
                      {reason}
                    </span>
                  ))}
                </div>
              )}

              {/* Resume selector & Question Generator toolbar */}
              <div className="flex flex-wrap items-end gap-3 border-t border-indigo-100 pt-4">
                <label className="min-w-[200px] space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Selected resume</span>
                  <select
                    aria-label="Select resume for job prep"
                    value={report.selectedResume?.id ?? ''}
                    onChange={(e) => {
                      const next = new URLSearchParams(searchParams);
                      if (e.target.value) next.set('resumeId', e.target.value);
                      else next.delete('resumeId');
                      setSearchParams(next);
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm"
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
                  <span className="font-medium text-slate-700">Difficulty</span>
                  <select
                    aria-label="Job prep difficulty"
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as InterviewDifficulty)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm"
                  >
                    <option value="BEGINNER">Beginner</option>
                    <option value="INTERMEDIATE">Intermediate</option>
                    <option value="ADVANCED">Advanced</option>
                  </select>
                </label>

                <label className="w-20 space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Questions</span>
                  <input
                    type="number"
                    aria-label="Job prep question count"
                    min={1}
                    max={features.maxQuestions}
                    value={count}
                    onChange={(e) => setCount(Number(e.target.value) || 5)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm"
                  />
                </label>

                <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={useAi}
                    disabled={!features.aiEnabled}
                    onChange={(e) => setUseAi(e.target.checked)}
                  />
                  <span>AI personalization (1 cr)</span>
                </label>

                <div className="flex flex-wrap gap-2 sm:ml-auto">
                  <Button
                    type="button"
                    disabled={generatePrep.isPending}
                    onClick={() => void handleGenerateJobQuestions(false)}
                    className="bg-indigo-600 text-white hover:bg-indigo-700"
                  >
                    {generatePrep.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
                    Generate targeted questions
                  </Button>
                </div>
              </div>

              {!report.selectedResume && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Upload or parse a resume first for project- and skill-level gap evidence.{' '}
                  <Link to="/resumes" className="font-semibold underline">
                    Go to Resumes
                  </Link>
                </p>
              )}

              {banner && (
                <p
                  role="status"
                  className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-800"
                >
                  {banner}
                </p>
              )}
              {actionError && (
                <p
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
                >
                  {actionError}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Logistics & Eligibility separated from technical readiness */}
          <ToolDrawer title="Logistics and compensation">
            {' '}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                  <Info className="h-4 w-4 text-slate-500" />
                  Job Logistics & Compensation Alignment (Separate from Technical Competency)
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
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">{note.dimension}</span>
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
                    <p className="mt-1.5 text-slate-600">{note.summary}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          </ToolDrawer>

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
                  <ClipboardList className="h-4 w-4 text-indigo-600" />
                  Recommended Preparation Order
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <ol className="list-decimal space-y-2 pl-4 text-slate-700">
                  {report.recommendedPreparationOrder.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>

                {report.likelyTechnicalTopics.length > 0 && (
                  <div className="border-t pt-3">
                    <p className="mb-1.5 font-semibold text-slate-800">Likely technical topics</p>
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
                  <BookOpen className="h-4 w-4 text-teal-600" />
                  Suggested Study Checklist
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {report.suggestedStudyResources.length === 0 ? (
                  <p className="text-slate-500">All listed skills are strongly evidenced.</p>
                ) : (
                  report.suggestedStudyResources.map((res) => (
                    <div key={res.topic} className="rounded-lg border border-slate-200 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{res.topic}</span>
                        <Badge variant={res.priority === 'HIGH' ? 'warning' : 'outline'}>
                          {res.priority}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-slate-600">{res.reason}</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-500">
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
                    <FolderGit2 className="h-4 w-4 text-indigo-600" />
                    Relevant Resume Projects
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  {report.relevantProjects.length === 0 ? (
                    <p className="text-slate-500">
                      Run Resume Intelligence on your profile to match specific projects to this
                      job.
                    </p>
                  ) : (
                    report.relevantProjects.map((proj) => (
                      <div key={proj.id} className="rounded-lg border border-slate-200 p-3">
                        <p className="font-semibold text-slate-900">{proj.title}</p>
                        <p className="mt-0.5 text-slate-600">{proj.purpose}</p>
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
                          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-slate-600">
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
                    <p className="text-slate-500">
                      No explicit requirement bullets parsed from description.
                    </p>
                  ) : (
                    <ul className="list-disc space-y-1.5 pl-4 text-slate-700">
                      {report.jobRequirements.map((req, idx) => (
                        <li key={idx}>{req}</li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {/* Targeted Practice Questions */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <HelpCircle className="h-4 w-4 text-indigo-600" />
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
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-600">
                  No question set generated for this job yet. Click “Generate targeted questions”
                  above to build one using deterministic rules (0 credits).
                </div>
              ) : (
                report.potentialQuestions.map((q) => {
                  const revealed = Boolean(revealedIds[q.id]);
                  return (
                    <div key={q.id} className="space-y-2 rounded-xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap gap-1.5">
                            <Badge variant="outline">{q.category}</Badge>
                            <Badge variant="secondary">{q.topic}</Badge>
                            <Badge variant="outline">{q.difficulty}</Badge>
                          </div>
                          <p className="text-sm font-semibold text-slate-900">{q.questionText}</p>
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
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-teal-600" />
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
                          <ul className="mt-2 list-disc space-y-1 rounded-lg bg-indigo-50/50 p-3 pl-6 text-xs text-slate-700">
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
