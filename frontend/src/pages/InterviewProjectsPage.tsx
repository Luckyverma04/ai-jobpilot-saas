import { EmptyState, ErrorState, PageError, PageLoading } from '@/components/ui/States';
import { FallbackText } from '@/components/privacy/DeterministicNotice';
import { GuideEvidence, EvidenceReports } from '@/components/projects/EvidenceDepth';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ExplainProjectLanguageStyle } from '@jobpilot/shared';
import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  HelpCircle,
  Languages,
  Layers,
  MessageSquare,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ApiClientError, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { ConnectRepository } from '@/components/projects/ConnectRepository';
import { PageHeader } from '@/components/ui/PagePrimitives';
import {
  useDeleteProjectDeepDive,
  useGenerateProjectDeepDive,
  useInterviewFeatures,
  useProjectDeepDives,
} from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import { Skeleton } from '@/components/ui/skeleton';

const STYLE_LABELS: Record<ExplainProjectLanguageStyle, string> = {
  SIMPLE_ENGLISH: 'Simple English',
  TECHNICAL_ENGLISH: 'Technical English',
  HINGLISH: 'Hinglish',
};

type PitchFormat =
  'intro30Seconds' | 'intro60Seconds' | 'explanation2Minutes' | 'detailedArchitecture';

const PITCH_TABS: Array<{ key: PitchFormat; label: string }> = [
  { key: 'intro30Seconds', label: '30s Intro' },
  { key: 'intro60Seconds', label: '60s Intro' },
  { key: 'explanation2Minutes', label: '2m Technical' },
  { key: 'detailedArchitecture', label: 'Detailed Architecture' },
];

export default function InterviewProjectsPage() {
  const user = useSession();
  const {
    data: features,
    isLoading: featuresLoading,
    isError: featuresError,
    refetch: refetchFeatures,
    isFetching: featuresFetching,
  } = useInterviewFeatures();

  const canLoad = Boolean(user?.emailVerified && features?.prepEnabled);
  const {
    data: projectData,
    isLoading: listLoading,
    isError: listError,
    refetch: refetchList,
    isFetching: listFetching,
  } = useProjectDeepDives(canLoad);

  const generateMutation = useGenerateProjectDeepDive();
  const deleteMutation = useDeleteProjectDeepDive();

  const [selectedGuideId, setSelectedGuideId] = useState<string>('');
  const [selectedExtracted, setSelectedExtracted] = useState<string>('');
  const [useAi, setUseAi] = useState<boolean>(false);
  const [languageStyle, setLanguageStyle] = useState<ExplainProjectLanguageStyle>('SIMPLE_ENGLISH');
  const [pitchFormat, setPitchFormat] = useState<PitchFormat>('intro60Seconds');

  // Manual project entry form
  const [showManualForm, setShowManualForm] = useState(false);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [stackCsv, setStackCsv] = useState('');
  const [contribution, setContribution] = useState('');
  const [archNotes, setArchNotes] = useState('');
  const [dbNotes, setDbNotes] = useState('');
  const [apiNotes, setApiNotes] = useState('');
  const [securityNotes, setSecurityNotes] = useState('');
  const [perfNotes, setPerfNotes] = useState('');
  const [deployNotes, setDeployNotes] = useState('');
  const [challengesNotes, setChallengesNotes] = useState('');
  const [repoUrl, setRepoUrl] = useState('');

  const [banner, setBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (featuresLoading) {
    return <PageLoading label="Loading project deep dives" />;
  }

  if (featuresError || !features) {
    return (
      <PageError
        title="Project Deep Dive unavailable"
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
              Enable Interview Preparation to generate project deep dives and walkthrough scripts.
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
              Complete email verification before saving private project deep dives.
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

  const extractedProjects = projectData?.extractedProjects ?? [];
  const guides = projectData?.guides ?? [];
  const activeGuide = guides.find((g) => g.id === selectedGuideId) ?? guides[0] ?? null;
  const activeScriptSet =
    activeGuide?.explainScripts.find((s) => s.style === languageStyle) ??
    activeGuide?.explainScripts[0] ??
    null;

  async function handleGenerateFromExtracted(e: FormEvent) {
    e.preventDefault();
    if (generateMutation.isPending) return;
    const chosenKey =
      selectedExtracted ||
      (extractedProjects[0]
        ? `${extractedProjects[0].profileId}::${extractedProjects[0].project.id}`
        : '');
    if (!chosenKey) return;
    const [profileId, projectId] = chosenKey.split('::');
    if (!profileId || !projectId) return;

    setErrorMsg(null);
    setBanner(null);
    try {
      const res = await generateMutation.mutateAsync({
        interviewProfileId: profileId,
        extractedProjectId: projectId,
        useAi,
        forceRegenerate: false,
      });
      setSelectedGuideId(res.guide.id);
      if (res.fallbackReason) {
        setBanner(res.fallbackReason);
      } else if (res.cached) {
        setBanner(`Loaded cached deep dive for "${res.guide.projectTitle}" (0 credits used).`);
      } else {
        setBanner(
          res.aiPersonalized
            ? `Generated AI-enriched deep dive for "${res.guide.projectTitle}" (${res.creditCharged} credit used).`
            : `Generated grounded 15-section deep dive for "${res.guide.projectTitle}" (0 credits used).`,
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Could not build project deep dive.',
      );
    }
  }

  async function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    if (generateMutation.isPending) return;
    const technicalStack = stackCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!technicalStack.length) {
      setErrorMsg('List at least one technology in Technical stack.');
      return;
    }

    setErrorMsg(null);
    setBanner(null);
    try {
      const res = await generateMutation.mutateAsync({
        manualProject: {
          title: title.trim(),
          purpose: purpose.trim(),
          technicalStack,
          ...(contribution.trim() ? { candidateContribution: contribution.trim() } : {}),
          ...(archNotes.trim() ? { architectureNotes: archNotes.trim() } : {}),
          ...(dbNotes.trim() ? { databaseNotes: dbNotes.trim() } : {}),
          ...(apiNotes.trim() ? { apiNotes: apiNotes.trim() } : {}),
          ...(securityNotes.trim() ? { authAndSecurityNotes: securityNotes.trim() } : {}),
          ...(perfNotes.trim() ? { performanceNotes: perfNotes.trim() } : {}),
          ...(deployNotes.trim() ? { deploymentNotes: deployNotes.trim() } : {}),
          ...(challengesNotes.trim() ? { challengesNotes: challengesNotes.trim() } : {}),
          ...(repoUrl.trim() ? { repositoryUrl: repoUrl.trim() } : {}),
        },
        useAi,
        forceRegenerate: true,
      });
      setSelectedGuideId(res.guide.id);
      setShowManualForm(false);
      setBanner(
        res.fallbackReason ||
          `Saved "${res.guide.projectTitle}" deep dive (${res.creditCharged} credits used).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Check your project inputs and GitHub URL.',
      );
    }
  }

  return (
    <div className="space-y-6">
      <InterviewSubNav />
      <PageHeader
        title="Project Deep Dive & Explain My Project"
        subtitle="Prepare 15-section architecture defense notes, timed explanations (Simple / Technical / Hinglish), and trade-off follow-ups grounded in real project facts."
        icon={FolderGit2}
      />

      <ConnectRepository />
      <EvidenceReports />

      {/* Selector & Manual Toggle */}
      <Card className="border-border shadow-sm">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <FolderGit2 className="h-4 w-4 text-primary" />
                Select Resume Project or Add Project Details
              </CardTitle>
              <CardDescription>
                Grounded strictly in your extracted projects or manual documentation. Proposed
                improvements never claim unbuilt features.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowManualForm((v) => !v)}
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {showManualForm ? 'Hide manual form' : 'Add manual project'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <form className="flex flex-wrap items-end gap-3" onSubmit={handleGenerateFromExtracted}>
            <label className="min-w-[260px] flex-1 space-y-1 text-xs">
              <span className="font-medium text-muted-foreground">Extracted resume project</span>
              <select
                aria-label="Extracted resume project"
                value={
                  selectedExtracted ||
                  (extractedProjects[0]
                    ? `${extractedProjects[0].profileId}::${extractedProjects[0].project.id}`
                    : '')
                }
                onChange={(e) => setSelectedExtracted(e.target.value)}
                className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
              >
                {extractedProjects.length === 0 ? (
                  <option value="">
                    No analyzed resume projects yet — add one manually or analyze resume
                  </option>
                ) : (
                  extractedProjects.map((item) => (
                    <option
                      key={`${item.profileId}::${item.project.id}`}
                      value={`${item.profileId}::${item.project.id}`}
                    >
                      {item.project.title}
                      {item.resumeTitle ? ` (${item.resumeTitle})` : ''}
                    </option>
                  ))
                )}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={useAi}
                disabled={!features.aiEnabled}
                onChange={(e) => setUseAi(e.target.checked)}
              />
              <span>AI polish (1 cr){!features.aiEnabled ? ' — off' : ''}</span>
            </label>

            <Button variant="ai"
              type="submit"
              disabled={generateMutation.isPending || extractedProjects.length === 0}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {generateMutation.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
              Generate deep dive
            </Button>
          </form>

          {showManualForm && (
            <form
              className="space-y-3 rounded-xl border border-border bg-primary/10 p-4"
              onSubmit={handleManualSubmit}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Project title</span>
                  <input
                    aria-label="Manual project title"
                    required
                    minLength={2}
                    placeholder="e.g. PulseQueue Webhook Router"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">
                    Technical stack (comma-separated)
                  </span>
                  <input
                    aria-label="Manual project stack"
                    required
                    placeholder="Node.js, PostgreSQL, Redis, TypeScript"
                    value={stackCsv}
                    onChange={(e) => setStackCsv(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-muted-foreground">Problem & purpose</span>
                <textarea
                  aria-label="Manual project purpose"
                  required
                  minLength={10}
                  rows={2}
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  className="w-full rounded-lg border border-border bg-card p-2 text-sm"
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">
                    Your personal contribution
                  </span>
                  <textarea
                    aria-label="Personal contribution"
                    rows={2}
                    value={contribution}
                    onChange={(e) => setContribution(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card p-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">
                    Architecture & data flow
                  </span>
                  <textarea
                    aria-label="Architecture notes"
                    rows={2}
                    value={archNotes}
                    onChange={(e) => setArchNotes(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card p-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Database & schema notes</span>
                  <input
                    aria-label="Database notes"
                    value={dbNotes}
                    onChange={(e) => setDbNotes(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">API & contract notes</span>
                  <input
                    aria-label="API notes"
                    value={apiNotes}
                    onChange={(e) => setApiNotes(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Auth & security notes</span>
                  <input
                    aria-label="Auth and security notes"
                    value={securityNotes}
                    onChange={(e) => setSecurityNotes(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Performance & outcomes</span>
                  <input
                    aria-label="Performance notes"
                    value={perfNotes}
                    onChange={(e) => setPerfNotes(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Deployment setup</span>
                  <input
                    aria-label="Deployment notes"
                    value={deployNotes}
                    onChange={(e) => setDeployNotes(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">
                    Public GitHub URL (optional)
                  </span>
                  <input
                    aria-label="Public GitHub repository URL"
                    type="url"
                    placeholder="https://github.com/owner/repo"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-muted-foreground">
                  Technical challenges overcome
                </span>
                <input
                  aria-label="Technical challenges"
                  value={challengesNotes}
                  onChange={(e) => setChallengesNotes(e.target.value)}
                  className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                />
              </label>

              <Button
                type="submit"
                disabled={generateMutation.isPending}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {generateMutation.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
                Save & generate deep dive
              </Button>
            </form>
          )}

          {banner && (
            <p
              role="status"
              className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300"
            >
              <FallbackText text={banner} />
            </p>
          )}
          {errorMsg && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {errorMsg}
            </p>
          )}
        </CardContent>
      </Card>

      {listLoading ? (
        <div role="status">
          <span className="sr-only">Loading project guides</span>
          <Skeleton aria-hidden="true" className="h-56 w-full" />
        </div>
      ) : listError ? (
        <ErrorState
          title="Could not load your project guides"
          retryLabel="Retry loading guides"
          retrying={listFetching}
          onRetry={() => void refetchList()}
        />
      ) : guides.length === 0 ? (
        <EmptyState
          className="py-8"
          title="No project deep-dive guides saved yet. Choose an analyzed resume project above or click “Add manual project”."
          action={
            <Button type="button" size="sm" variant="outline" onClick={() => setShowManualForm(true)}>
              Describe a project yourself
            </Button>
          }
        />
      ) : (
        <>
          {/* Saved Guide Selector */}
          <div className="flex flex-wrap items-center gap-2">
            {guides.map((g) => (
              <div key={g.id} className="inline-flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant={activeGuide?.id === g.id ? 'default' : 'outline'}
                  onClick={() => setSelectedGuideId(g.id)}
                >
                  {g.projectTitle}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${g.projectTitle}`}
                  disabled={deleteMutation.isPending}
                  onClick={() => void deleteMutation.mutateAsync(g.id)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              </div>
            ))}
          </div>

          {activeGuide && (
            <div className="space-y-6">
              <GuideEvidence guide={activeGuide} key={activeGuide.id} />
              {/* Explain My Project */}
              <Card className="border-primary/25 bg-primary/5 shadow-sm">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="flex items-center gap-2 text-base">
                        <MessageSquare className="h-4 w-4 text-primary" />
                        Explain My Project — {activeGuide.projectTitle}
                      </CardTitle>
                      <CardDescription>
                        Switch style (Simple English, Technical English, Hinglish) and length
                        cleanly.
                      </CardDescription>
                    </div>
                    <div
                      className="flex flex-wrap gap-1.5"
                      role="group"
                      aria-label="Explanation language style"
                    >
                      {(Object.keys(STYLE_LABELS) as ExplainProjectLanguageStyle[]).map((style) => (
                        <Button
                          key={style}
                          type="button"
                          size="sm"
                          variant={languageStyle === style ? 'default' : 'outline'}
                          onClick={() => setLanguageStyle(style)}
                        >
                          <Languages className="mr-1 h-3.5 w-3.5" />
                          {STYLE_LABELS[style]}
                        </Button>
                      ))}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap gap-1.5">
                    {PITCH_TABS.map((t) => (
                      <Button
                        key={t.key}
                        type="button"
                        size="sm"
                        variant={pitchFormat === t.key ? 'secondary' : 'outline'}
                        onClick={() => setPitchFormat(t.key)}
                      >
                        {t.label}
                      </Button>
                    ))}
                  </div>

                  {activeScriptSet && (
                    <div className="rounded-xl border border-border bg-card p-4 text-sm leading-relaxed text-foreground whitespace-pre-line">
                      {activeScriptSet[pitchFormat]}
                    </div>
                  )}

                  {activeGuide.frequentlyAskedQuestions.length > 0 && (
                    <div className="space-y-2 border-t border-border pt-3 text-xs">
                      <p className="font-semibold text-foreground">
                        Frequently asked project questions
                      </p>
                      <div className="grid gap-2 md:grid-cols-3">
                        {activeGuide.frequentlyAskedQuestions.map((faq, i) => (
                          <div key={i} className="rounded-lg border border-border bg-card p-2.5">
                            <p className="font-semibold text-foreground">{faq.question}</p>
                            <p className="mt-1 text-muted-foreground">{faq.suggestedStructure}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* 15 Structured Deep Dive Sections */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Layers className="h-4 w-4 text-primary" />
                    15-Section Deep Dive
                  </CardTitle>
                  <CardDescription>{activeGuide.futureImprovementsNote}</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 md:grid-cols-2">
                  {activeGuide.sections.map((sec) => (
                    <div
                      key={sec.key}
                      className={
                        sec.isFutureProposal
                          ? 'rounded-xl border border-amber-300 bg-amber-500/10 p-3.5 text-xs md:col-span-2'
                          : 'rounded-xl border border-border bg-card p-3.5 text-xs'
                      }
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-foreground">{sec.title}</h3>
                        {sec.isFutureProposal ? (
                          <Badge variant="warning" className="gap-1">
                            <AlertTriangle className="h-3 w-3" />
                            Proposed — Not Built
                          </Badge>
                        ) : sec.groundedInSource ? (
                          <Badge variant="success" className="gap-1">
                            <CheckCircle2 className="h-3 w-3" />
                            Grounded
                          </Badge>
                        ) : (
                          <Badge variant="outline">Verify factual detail</Badge>
                        )}
                      </div>
                      <p className="mt-1.5 text-muted-foreground">{sec.content}</p>
                      {sec.bulletPoints.length > 0 && (
                        <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
                          {sec.bulletPoints.map((b, i) => (
                            <li key={i}>{b}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>

              {/* Defense Questions */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <HelpCircle className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                    Trade-off &amp; Architecture Defense Questions (
                    {activeGuide.defenseQuestions.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="grid gap-3 md:grid-cols-2">
                  {activeGuide.defenseQuestions.map((dq, i) => (
                    <div key={i} className="rounded-xl border border-border p-3.5 text-xs">
                      <Badge variant="secondary">{dq.angle.replace(/_/g, ' ')}</Badge>
                      <p className="mt-1.5 text-sm font-semibold text-foreground">{dq.question}</p>
                      <p className="mt-1 text-muted-foreground">{dq.whyAsked}</p>
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
                        {dq.answerApproach.map((a, idx) => (
                          <li key={idx}>{a}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
