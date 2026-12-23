import { EmptyState, ErrorState, PageError, PageLoading } from '@/components/ui/States';
import { FallbackText } from '@/components/privacy/DeterministicNotice';
import { ToolDrawer } from '@/components/ToolDrawer';
import { Flight } from '@/components/Flight';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type {
  InterviewDifficulty,
  InterviewEvaluationDto,
  InterviewLanguage,
  InterviewPersona,
  InterviewTurnDto,
  InterviewType,
} from '@jobpilot/shared';
import {
  AlertTriangle,
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  GitCompare,
  MessageSquare,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { ApiClientError, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { PageHeader, Section } from '@/components/ui/PagePrimitives';
import {
  useCreateMockSession,
  useDeleteMockSession,
  useEndMockSession,
  useEvaluateMockTurn,
  useInterviewDashboard,
  useInterviewFeatures,
  useMockSessionDetail,
  useMockSessions,
  usePauseMockSession,
  useResumeMockSession,
  useSubmitMockAnswer,
} from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import { Skeleton } from '@/components/ui/skeleton';

const INTERVIEW_TYPES: Array<{ value: InterviewType; label: string }> = [
  { value: 'MIXED', label: 'Mixed (Resume + Technical + Behavioral)' },
  { value: 'TECHNICAL', label: 'Technical Fundamentals' },
  { value: 'PROJECT_BASED', label: 'Project Deep Dive' },
  { value: 'RESUME_BASED', label: 'Resume Walkthrough' },
  { value: 'SYSTEM_DESIGN', label: 'System Design' },
  { value: 'BEHAVIORAL', label: 'Behavioral' },
  { value: 'HR', label: 'HR & Culture' },
  { value: 'JOB_SPECIFIC', label: 'Job Specific' },
];

const DIFFICULTIES: Array<{ value: InterviewDifficulty; label: string }> = [
  { value: 'BEGINNER', label: 'Beginner' },
  { value: 'INTERMEDIATE', label: 'Intermediate' },
  { value: 'ADVANCED', label: 'Advanced' },
];

const LANGUAGES: Array<{ value: InterviewLanguage; label: string }> = [
  { value: 'ENGLISH', label: 'English' },
  { value: 'HINGLISH', label: 'Hinglish' },
  { value: 'HINDI', label: 'Hindi' },
];

const STATUS_BADGE: Record<string, string> = {
  CREATED: 'border-primary/30 bg-primary/10 text-primary',
  IN_PROGRESS: 'border-teal-500/30 bg-teal-500/15 text-teal-700 dark:text-teal-300',
  PAUSED: 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300',
  COMPLETED: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  ABANDONED: 'border-border bg-muted text-muted-foreground',
  FAILED: 'border-destructive/35 bg-destructive/10 text-destructive',
};

function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

import { VoicePractice } from '@/components/interview/VoicePractice';
function makeTurnKey(sessionId: string, turnId: string) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${sessionId}-${turnId}-${crypto.randomUUID()}`;
  }
  return `${sessionId}-${turnId}-${Date.now()}`;
}

export function InterviewMockPage() {
  const { sessionId } = useParams<{ sessionId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const user = useSession();

  const {
    data: features,
    isLoading: featuresLoading,
    isError: featuresError,
    refetch: refetchFeatures,
    isFetching: featuresFetching,
  } = useInterviewFeatures();
  const enabled = Boolean(features?.prepEnabled && user?.emailVerified);

  const dashboard = useInterviewDashboard(enabled);
  const sessionsQuery = useMockSessions(enabled && !sessionId);
  const sessionQuery = useMockSessionDetail(sessionId, enabled && Boolean(sessionId));

  const createSession = useCreateMockSession();
  const deleteSession = useDeleteMockSession();

  const activeSession = sessionQuery.data;
  const activeSessionId = activeSession?.id ?? sessionId ?? '';
  const submitAnswer = useSubmitMockAnswer(activeSessionId);
  const pauseSession = usePauseMockSession(activeSessionId);
  const resumeSession = useResumeMockSession(activeSessionId);
  const endSession = useEndMockSession(activeSessionId);

  // Setup state
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [selectedResumeId, setSelectedResumeId] = useState<string>(
    searchParams.get('resumeId') ?? '',
  );
  const [jobIdInput, setJobIdInput] = useState<string>(searchParams.get('jobId') ?? '');
  const [targetRole, setTargetRole] = useState<string>(searchParams.get('role') ?? '');
  const [companyName, setCompanyName] = useState<string>(searchParams.get('company') ?? '');
  const [interviewType, setInterviewType] = useState<InterviewType>(
    searchParams.get('jobId') ? 'JOB_SPECIFIC' : 'MIXED',
  );
  const [difficulty, setDifficulty] = useState<InterviewDifficulty>('INTERMEDIATE');
  const [persona, setPersona] = useState<InterviewPersona>('neutral');
  const [language, setLanguage] = useState<InterviewLanguage>('ENGLISH');
  const [questionCount, setQuestionCount] = useState<number>(5);
  const [durationMinutes, setDurationMinutes] = useState<number>(20);
  const [useAi, setUseAi] = useState<boolean>(false);

  // Active room state
  const [answerText, setAnswerText] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [retryDrafts, setRetryDrafts] = useState<Record<string, string>>({});
  const [retryOpenForTurn, setRetryOpenForTurn] = useState<Record<string, boolean>>({});
  const [compareOpenForTurn, setCompareOpenForTurn] = useState<Record<string, boolean>>({});
  const [useAiEval, setUseAiEval] = useState<boolean>(false);

  const evaluateTurn = useEvaluateMockTurn(activeSessionId);

  const maxQuestionCap = features?.maxQuestions ?? 5;
  const maxAnswerLength = features?.maxAnswerLength ?? 4000;
  const maxDurationCap = features?.maxSessionMinutes ?? 30;

  useEffect(() => {
    setQuestionCount((prev) => Math.min(prev, maxQuestionCap));
    setDurationMinutes((prev) => Math.min(prev, maxDurationCap));
  }, [maxQuestionCap, maxDurationCap]);

  // Sync profile defaults when dashboard finishes loading
  useEffect(() => {
    if (!selectedProfileId && dashboard.data?.profiles.length) {
      const first = dashboard.data.profiles[0]!;
      setSelectedProfileId(first.id);
      if (!selectedResumeId && first.resumeId) setSelectedResumeId(first.resumeId);
      if (!targetRole && first.targetRole) setTargetRole(first.targetRole);
      setDifficulty(first.preferredDifficulty);
      setLanguage(first.preferredLanguage);
    }
  }, [dashboard.data, selectedProfileId, selectedResumeId, targetRole]);

  // Elapsed practice timer during active IN_PROGRESS mock session
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'IN_PROGRESS') return;
    const baseMs = activeSession.startedAt
      ? Math.max(0, Date.now() - new Date(activeSession.startedAt).getTime())
      : 0;
    setElapsedSeconds(Math.floor(baseMs / 1000));
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeSession?.id, activeSession?.status, activeSession?.startedAt]);

  async function handleStartSession(e: FormEvent) {
    e.preventDefault();
    setErrorBanner(null);
    setStatusNotice(null);
    try {
      const trimmedJobId = jobIdInput.trim();
      const res = await createSession.mutateAsync({
        interviewProfileId: selectedProfileId || undefined,
        resumeId: selectedResumeId || undefined,
        jobId: trimmedJobId || undefined,
        targetRole: targetRole.trim() || undefined,
        companyName: companyName.trim() || undefined,
        interviewType,
        difficulty,
        persona,
        language,
        questionCount,
        durationMinutes,
        useAi,
      });
      if (res.fallbackReason) {
        setStatusNotice(res.fallbackReason);
      }
      navigate(`/interview/mock/${res.session.id}`);
    } catch (err) {
      setErrorBanner(
        err instanceof ApiClientError ? err.message : 'Unable to start mock interview session.',
      );
    }
  }

  async function handleSubmitTurn(skip: boolean) {
    if (!activeSession?.activeTurn) return;
    setErrorBanner(null);
    setStatusNotice(null);
    try {
      const res = await submitAnswer.mutateAsync({
        turnId: activeSession.activeTurn.id,
        answer: skip ? undefined : answerText.trim(),
        skip,
        expectedSessionVersion: activeSession.sessionVersion,
        idempotencyKey: makeTurnKey(activeSession.id, activeSession.activeTurn.id),
      });
      setAnswerText('');
      if (res.followUpTriggered) {
        setStatusNotice(
          'Your answer was brief or missed key concepts — added one follow-up prompt before advancing.',
        );
      } else if (res.completed) {
        setStatusNotice('Mock interview completed and saved to your history.');
      } else if (skip) {
        setStatusNotice('Question skipped cleanly. Moving to the next topic.');
      }
    } catch (err) {
      setErrorBanner(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to submit answer. Your text is preserved.',
      );
    }
  }

  if (featuresLoading) {
    return <PageLoading label="Loading mock interview" />;
  }

  if (featuresError) {
    return (
      <PageError
        title="Mock Interview unavailable"
        message="Could not load interview feature configuration."
        retrying={featuresFetching}
        onRetry={() => void refetchFeatures()}
      />
    );
  }

  if (!features?.prepEnabled) {
    return (
      <Card className="border-amber-500/35 bg-amber-500/10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-5 w-5" />
            Interview Preparation is currently disabled
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            Ask an administrator to enable <code>ENABLE_INTERVIEW_PREP</code> before starting mock
            interviews.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (!user?.emailVerified) {
    return (
      <Card className="border-amber-500/35 bg-amber-500/10">
        <CardHeader>
          <CardTitle className="text-amber-800 dark:text-amber-300">
            Verify your email to use Mock Interview
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            Email verification is required before launching interactive mock interview sessions.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  // Active Mock Session View (/interview/mock/:sessionId)
  if (sessionId) {
    const activeTurn = activeSession?.activeTurn ?? null;
    const isFinished =
      activeSession?.status === 'COMPLETED' ||
      activeSession?.status === 'ABANDONED' ||
      activeSession?.status === 'FAILED';
    const isPaused = activeSession?.status === 'PAUSED';
    const primaryCount = activeSession
      ? activeSession.turns.filter((t) => t.turnKind === 'PRIMARY').length
      : 0;
    const latestEvaluatedTurn = activeSession
      ? [...activeSession.turns].reverse().find((t) => Boolean(t.latestEvaluation))
      : undefined;
    const latestRubricEval = latestEvaluatedTurn?.latestEvaluation ?? null;

    return (
      <div className="space-y-6">
        <InterviewSubNav />

        <PageHeader
          title="Interactive"
          accent="Mock Interview"
          subtitle="Server-authoritative session state with automatic save, pause/resume recovery, and adaptive follow-ups."
          icon={MessageSquare}
          actions={
            <Button asChild variant="secondary" size="sm">
              <Link to="/interview/mock">
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                All Sessions / New Setup
              </Link>
            </Button>
          }
        />

        {sessionQuery.isLoading ? (
          <div role="status">
            <span className="sr-only">Loading mock session</span>
            <Skeleton aria-hidden="true" className="h-64 w-full" />
          </div>
        ) : sessionQuery.isError ? (
          <div className="space-y-3">
            <ErrorState
              title="Mock session could not be loaded"
              error={new Error('It may have been deleted or belongs to another account.')}
              onRetry={() => void sessionQuery.refetch()}
              retrying={sessionQuery.isFetching}
            />
            <Button asChild variant="secondary" size="sm">
              <Link to="/interview/mock">Return to Mock Interview Setup</Link>
            </Button>
          </div>
        ) : !activeSession ? (
          <Card className="border-destructive/35 bg-destructive/10">
            <CardHeader>
              <CardTitle className="text-destructive">Mock session could not be loaded</CardTitle>
              <CardDescription className="text-muted-foreground">
                It may have been deleted or belongs to another account.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild variant="secondary" size="sm">
                <Link to="/interview/mock">Return to Mock Interview Setup</Link>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            {errorBanner ? (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {errorBanner}
              </div>
            ) : null}

            {statusNotice ? (
              <div
                role="status"
                className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-foreground"
              >
                <Sparkles className="h-4 w-4 shrink-0 text-primary" />
                <FallbackText text={statusNotice} />
              </div>
            ) : null}

            {/* Session Header Bar */}
            <Card className="border-border">
              <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-5">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">
                      {activeSession.targetRole ?? 'General Software Role'}
                    </span>
                    {activeSession.companyName ? (
                      <Badge variant="outline">{activeSession.companyName}</Badge>
                    ) : null}
                    <Badge
                      variant="outline"
                      className={
                        STATUS_BADGE[activeSession.status] ?? 'bg-muted text-muted-foreground'
                      }
                    >
                      {activeSession.status.replace('_', ' ')}
                    </Badge>
                    <Badge variant="secondary">
                      {activeSession.interviewType.replace('_', ' ')}
                    </Badge>
                    <Badge variant="outline">{activeSession.language}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Topic{' '}
                    {Math.min(primaryCount, activeSession.targetQuestionCount ?? primaryCount)} of{' '}
                    {activeSession.targetQuestionCount ?? primaryCount} ·{' '}
                    {activeSession.turns.length} turn(s) recorded · Saved v
                    {activeSession.sessionVersion}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-xs font-medium text-foreground"
                    aria-label="Session timer"
                  >
                    <Clock className="h-3.5 w-3.5 text-primary" />
                    {formatDuration(elapsedSeconds)} / {activeSession.durationMinutes ?? 20}m
                  </span>

                  {activeSession.status === 'IN_PROGRESS' ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pauseSession.isPending}
                      onClick={async () => {
                        setErrorBanner(null);
                        try {
                          await pauseSession.mutateAsync();
                          setStatusNotice(
                            'Session paused. You can resume later without losing answers.',
                          );
                        } catch (err) {
                          setErrorBanner(
                            err instanceof ApiClientError
                              ? err.message
                              : 'Unable to pause session.',
                          );
                        }
                      }}
                    >
                      <Pause className="mr-1.5 h-3.5 w-3.5" />
                      Pause
                    </Button>
                  ) : null}

                  {isPaused ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={resumeSession.isPending}
                      onClick={async () => {
                        setErrorBanner(null);
                        try {
                          await resumeSession.mutateAsync();
                          setStatusNotice('Session resumed.');
                        } catch (err) {
                          setErrorBanner(
                            err instanceof ApiClientError
                              ? err.message
                              : 'Unable to resume session.',
                          );
                        }
                      }}
                    >
                      <Play className="mr-1.5 h-3.5 w-3.5" />
                      Resume
                    </Button>
                  ) : null}

                  {!isFinished ? (
                    confirmEnd ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={endSession.isPending}
                          onClick={async () => {
                            setErrorBanner(null);
                            try {
                              await endSession.mutateAsync();
                              setConfirmEnd(false);
                              setStatusNotice('Session ended and summary saved.');
                            } catch (err) {
                              setErrorBanner(
                                err instanceof ApiClientError
                                  ? err.message
                                  : 'Unable to end session.',
                              );
                            }
                          }}
                        >
                          <Square className="mr-1.5 h-3.5 w-3.5" />
                          Confirm End
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmEnd(false)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setConfirmEnd(true)}
                      >
                        <Square className="mr-1.5 h-3.5 w-3.5" />
                        End Interview
                      </Button>
                    )
                  ) : null}
                </div>
              </CardContent>
            </Card>

            {/* Two-column Interview Workbench: Question/Chat Left, Rubric & Feedback Right */}
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.95fr)]">
              <div className="min-w-0 space-y-6">
                {isFinished ? (
                  <Card className="border-emerald-500/35 bg-emerald-500/10">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="h-5 w-5" />
                        Interview Summary ({activeSession.status})
                      </CardTitle>
                      <CardDescription className="text-foreground">
                        {activeSession.summaryFeedback ??
                          'Session finished. Review your recorded answers below.'}
                      </CardDescription>
                      {activeSession.difficultyPath && activeSession.difficultyPath.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-2 text-xs">
                          <span className="font-semibold text-foreground">Difficulty path:</span>
                          {activeSession.difficultyPath.map((step) => (
                            <Badge key={step.turnNumber} variant="outline">
                              Turn #{step.turnNumber}: {step.from} → {step.to} ({step.score}/100)
                            </Badge>
                          ))}
                        </div>
                      )}
                      {activeSession.missedConceptsSummary &&
                        activeSession.missedConceptsSummary.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-2 text-xs">
                            <span className="font-semibold text-amber-800 dark:text-amber-300">
                              Missed concepts:
                            </span>
                            {activeSession.missedConceptsSummary.map((concept) => (
                              <Badge key={concept} variant="secondary">
                                {concept}
                              </Badge>
                            ))}
                          </div>
                        )}
                    </CardHeader>
                    <CardContent className="flex flex-wrap gap-3">
                      <Button asChild size="sm">
                        <Link to="/interview/mock">Start Another Mock Interview</Link>
                      </Button>
                      <Button asChild size="sm" variant="secondary">
                        <Link to="/interview">Back to Overview</Link>
                      </Button>
                    </CardContent>
                  </Card>
                ) : isPaused ? (
                  <Card className="border-amber-500/35 bg-amber-500/10">
                    <CardHeader>
                      <CardTitle className="text-amber-800 dark:text-amber-300">
                        Mock interview paused
                      </CardTitle>
                      <CardDescription className="text-muted-foreground">
                        Click Resume whenever you are ready to answer Turn #
                        {activeTurn?.turnNumber ?? 1}.
                      </CardDescription>
                    </CardHeader>
                  </Card>
                ) : activeTurn ? (
                  <Card className="border-primary/30 shadow-sm">
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge>Turn #{activeTurn.turnNumber}</Badge>
                          {activeTurn.difficulty ? (
                            <Badge variant="outline">{activeTurn.difficulty}</Badge>
                          ) : null}
                          {activeTurn.turnKind === 'FOLLOW_UP' ? (
                            <Badge variant="warning">Adaptive Follow-up</Badge>
                          ) : null}
                          {activeTurn.topic ? (
                            <Badge variant="outline">{activeTurn.topic}</Badge>
                          ) : null}
                        </div>
                      </div>
                      <CardTitle className="pt-2 text-lg leading-snug text-foreground">
                        {activeTurn.questionText ?? 'Explain your approach to this topic.'}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="mock-answer-input"
                          className="flex items-center justify-between text-xs font-medium text-muted-foreground"
                        >
                          <span>Your answer (specific examples and trade-offs work best)</span>
                          <span>
                            {answerText.length} / {maxAnswerLength}
                          </span>
                        </label>
                        {features.voiceEnabled && activeSession && (
                          <VoicePractice
                            key={activeTurn.id}
                            language={activeSession.language}
                            question={
                              activeTurn.questionText ?? 'Explain your approach to this topic.'
                            }
                            remaining={maxAnswerLength - answerText.length - (answerText ? 1 : 0)}
                            append={(text) =>
                              setAnswerText((prev) => (prev ? prev + ' ' + text : text))
                            }
                          />
                        )}
                        <textarea
                          id="mock-answer-input"
                          rows={6}
                          maxLength={maxAnswerLength}
                          value={answerText}
                          onChange={(e) => setAnswerText(e.target.value)}
                          placeholder="Structure your answer clearly: problem, trade-offs you considered, and concrete steps or outcome..."
                          className="field min-h-[140px]"
                        />
                      </div>

                      <div className="save-strip flex flex-wrap items-center justify-between gap-3">
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={submitAnswer.isPending}
                          onClick={() => void handleSubmitTurn(true)}
                        >
                          <SkipForward className="mr-1.5 h-4 w-4" />
                          Skip Question
                        </Button>
                        <Button
                          type="button"
                          disabled={submitAnswer.isPending || answerText.trim().length === 0}
                          onClick={() => void handleSubmitTurn(false)}
                        >
                          {submitAnswer.isPending ? (
                            <span className="inline-flex items-center gap-2">
                              <Spinner />
                              Submitting…
                            </span>
                          ) : (
                            'Submit Answer'
                          )}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ) : null}

                {/* Saved Turn History */}
                <ToolDrawer title="Transcript and progress">
                  {' '}
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">Conversation Transcript & Progress</CardTitle>
                      <CardDescription>
                        Every submitted turn and follow-up prompt is persisted server-side for
                        refresh recovery.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {activeSession.turns.map((turn) => (
                        <div
                          key={turn.id}
                          className="rounded-lg border border-border bg-muted/40 p-3.5 text-sm"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-foreground">
                                Turn #{turn.turnNumber}
                              </span>
                              {turn.turnKind === 'FOLLOW_UP' ? (
                                <Badge variant="warning">Follow-up</Badge>
                              ) : null}
                              {turn.topic ? <Badge variant="secondary">{turn.topic}</Badge> : null}
                              {turn.isSkipped ? <Badge variant="outline">Skipped</Badge> : null}
                            </div>
                            <span className="text-xs text-muted-foreground">
                              {turn.submittedAt
                                ? `Submitted ${new Date(turn.submittedAt).toLocaleTimeString()}`
                                : 'Awaiting response'}
                            </span>
                          </div>
                          <p className="mt-2 font-medium text-foreground">{turn.questionText}</p>
                          {turn.candidateAnswer ? (
                            <p className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-card p-2.5 text-xs text-foreground">
                              {turn.candidateAnswer}
                            </p>
                          ) : null}
                          {turn.feedbackSummary ? (
                            <p className="mt-2 text-xs text-teal-700 dark:text-teal-300">
                              {turn.feedbackSummary}
                            </p>
                          ) : null}

                      {/* Phase 8: Answer Evaluation, Retry & Previous Attempt Comparison */}
                      {turn.submittedAt ? (
                        <TurnEvaluationBlock
                          turn={turn}
                          aiEnabled={Boolean(features?.aiEnabled)}
                          useAiEval={useAiEval}
                          onToggleAiEval={setUseAiEval}
                          maxAnswerLength={maxAnswerLength}
                          retryOpen={Boolean(retryOpenForTurn[turn.id])}
                          retryDraft={retryDrafts[turn.id] ?? ''}
                          compareOpen={Boolean(compareOpenForTurn[turn.id])}
                          isPending={evaluateTurn.isPending}
                          onToggleRetry={() =>
                            setRetryOpenForTurn((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }))
                          }
                          onChangeRetryDraft={(val) =>
                            setRetryDrafts((prev) => ({ ...prev, [turn.id]: val }))
                          }
                          onToggleCompare={() =>
                            setCompareOpenForTurn((prev) => ({
                              ...prev,
                              [turn.id]: !prev[turn.id],
                            }))
                          }
                          onEvaluate={async (customAnswer) => {
                            setErrorBanner(null);
                            setStatusNotice(null);
                            try {
                              const res = await evaluateTurn.mutateAsync({
                                turnId: turn.id,
                                payload: {
                                  ...(customAnswer ? { answer: customAnswer } : {}),
                                  useAi: useAiEval,
                                  // AI retries without an explicit key use the server's stable answer digest.
                                  ...(!useAiEval
                                    ? { idempotencyKey: makeTurnKey(activeSession.id, turn.id) }
                                    : {}),
                                },
                              });
                              if (customAnswer) {
                                setRetryDrafts((prev) => ({ ...prev, [turn.id]: '' }));
                                setRetryOpenForTurn((prev) => ({ ...prev, [turn.id]: false }));
                              }
                              if (res.fallbackReason) {
                                setStatusNotice(res.fallbackReason);
                              } else {
                                setStatusNotice(
                                  `Saved evaluation (Attempt #${res.evaluation.attemptNumber}: ${res.evaluation.score}/100).`,
                                );
                              }
                            } catch (err) {
                              setErrorBanner(
                                err instanceof ApiClientError
                                  ? err.message
                                  : 'Could not evaluate this answer.',
                              );
                            }
                          }}
                        />
                      ) : null}
                    </div>
                  ))}
                </CardContent>
              </Card>
            </ToolDrawer>
              </div>

              <aside className="min-w-0 space-y-4 lg:sticky lg:top-24">
                <Section
                  title="Rubric & live feedback"
                  description="Dimension breakdown, covered strengths, missing concepts, and actionable coaching."
                >
                  {latestRubricEval ? (
                    <div className="space-y-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          Rubric rating · {latestRubricEval.score} / 100
                        </span>
                        <Badge variant="outline">
                          Turn #{latestEvaluatedTurn?.turnNumber} · Attempt #
                          {latestRubricEval.attemptNumber}
                        </Badge>
                      </div>
                      <div className="space-y-2">
                        {latestRubricEval.dimensionScores.map((dim) => (
                          <div
                            key={dim.dimension}
                            className="rounded-lg border border-border bg-muted/40 p-2.5"
                          >
                            <div className="flex items-center justify-between font-medium text-foreground">
                              <span>
                                {dim.dimension} ({dim.weightPct}%)
                              </span>
                              <span>{dim.score}/100</span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              {dim.rationale}
                            </p>
                          </div>
                        ))}
                      </div>
                      {latestRubricEval.strengths.length > 0 && (
                        <div>
                          <p className="font-semibold text-emerald-700 dark:text-emerald-300">
                            Strengths
                          </p>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                            {latestRubricEval.strengths.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {latestRubricEval.missingConcepts.length > 0 && (
                        <div>
                          <p className="font-semibold text-amber-800 dark:text-amber-300">
                            Concepts to reinforce
                          </p>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                            {latestRubricEval.missingConcepts.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <CoachingInsightsBlock evaluation={latestRubricEval} />
                    </div>
                  ) : (
                    <div className="space-y-3 text-xs text-muted-foreground">
                      <p>
                        Submit an answer on the left and trigger evaluation in{' '}
                        <strong className="text-foreground">Transcript and progress</strong> to see
                        rubric scoring and concept coverage here.
                      </p>
                      <ul className="list-disc space-y-1 pl-4">
                        <li>State concrete scope, constraints, and real project trade-offs.</li>
                        <li>Address failure modes, latency/scalability, and security bounds.</li>
                        <li>Never cite unverified metrics or production ownership.</li>
                      </ul>
                    </div>
                  )}
                </Section>
              </aside>
            </div>
          </>
        )}
      </div>
    );
  }

  // Setup & History View (/interview/mock)
  const sessions = sessionsQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <InterviewSubNav />

      <PageHeader
        title="Interactive"
        accent="AI Mock Interview"
        subtitle="Practice one question at a time with adaptive follow-up prompts, pause/resume recovery, and deterministic zero-cost operation."
        icon={MessageSquare}
        badge={<Flight small />}
      />

      {errorBanner ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {errorBanner}
        </div>
      ) : null}

      <div className="grid gap-6">
        <Card className="border-border">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <MessageSquare className="h-5 w-5 text-primary" />
              Configure Mock Session
            </CardTitle>
            <CardDescription>
              Pre-generates a grounded question set upfront (0 AI credits in deterministic mode; 0
              extra external calls per answer turn).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form id="mock-setup" onSubmit={handleStartSession} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Interview Profile (optional)</span>
                  <select
                    aria-label="Interview Profile"
                    value={selectedProfileId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedProfileId(val);
                      const matched = dashboard.data?.profiles.find((p) => p.id === val);
                      if (matched) {
                        if (matched.resumeId) setSelectedResumeId(matched.resumeId);
                        if (matched.targetRole) setTargetRole(matched.targetRole);
                        setDifficulty(matched.preferredDifficulty);
                        setLanguage(matched.preferredLanguage);
                      }
                    }}
                    className="field"
                  >
                    <option value="">No saved profile</option>
                    {(dashboard.data?.profiles ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.targetRole} ({p.preferredDifficulty})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Resume</span>
                  <select
                    aria-label="Resume"
                    value={selectedResumeId}
                    onChange={(e) => setSelectedResumeId(e.target.value)}
                    className="field"
                  >
                    <option value="">General / No specific resume</option>
                    {(dashboard.data?.resumes ?? []).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Target Role</span>
                  <input
                    type="text"
                    aria-label="Target Role"
                    value={targetRole}
                    onChange={(e) => setTargetRole(e.target.value)}
                    placeholder="e.g. Backend Engineer"
                    className="field"
                  />
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Company (optional)</span>
                  <input
                    type="text"
                    aria-label="Company"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="e.g. Razorpay"
                    className="field"
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Interview Type</span>
                  <select
                    aria-label="Interview Type"
                    value={interviewType}
                    onChange={(e) => setInterviewType(e.target.value as InterviewType)}
                    className="field"
                  >
                    {INTERVIEW_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Starting Difficulty</span>
                  <select
                    aria-label="Difficulty"
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as InterviewDifficulty)}
                    className="field"
                  >
                    {DIFFICULTIES.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Interviewer Persona</span>
                  <select
                    aria-label="Interviewer Persona"
                    value={persona}
                    onChange={(e) => setPersona(e.target.value as InterviewPersona)}
                    className="field"
                  >
                    <option value="neutral">Neutral (Standard)</option>
                    <option value="friendly">Friendly (Supportive)</option>
                    <option value="tough">Tough (Probing)</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Language</span>
                  <select
                    aria-label="Language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as InterviewLanguage)}
                    className="field"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Number of Questions (1–{maxQuestionCap})</span>
                  <input
                    type="number"
                    min={1}
                    max={maxQuestionCap}
                    aria-label="Number of Questions"
                    value={questionCount}
                    onChange={(e) =>
                      setQuestionCount(
                        Math.max(1, Math.min(maxQuestionCap, Number(e.target.value) || 1)),
                      )
                    }
                    className="field"
                  />
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Practice Duration (mins, max {maxDurationCap})</span>
                  <input
                    type="number"
                    min={5}
                    max={maxDurationCap}
                    aria-label="Practice Duration"
                    value={durationMinutes}
                    onChange={(e) =>
                      setDurationMinutes(
                        Math.max(5, Math.min(maxDurationCap, Number(e.target.value) || 5)),
                      )
                    }
                    className="field"
                  />
                </label>

                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Job ID (optional UUID)</span>
                  <input
                    type="text"
                    aria-label="Job ID"
                    value={jobIdInput}
                    onChange={(e) => setJobIdInput(e.target.value)}
                    placeholder="From Job Prep link"
                    className="field"
                  />
                </label>
              </div>

              {features.aiEnabled ? (
                <label className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={useAi}
                    onChange={(e) => setUseAi(e.target.checked)}
                    className="rounded accent-primary"
                  />
                  <span>
                    Personalize upfront question set with AI (1 AI credit if successful; automatic
                    deterministic fallback on failure).
                  </span>
                </label>
              ) : null}

              <Button variant="ai" type="submit" disabled={createSession.isPending} className="w-full sm:w-auto">
                {createSession.isPending ? (
                  <span className="inline-flex items-center gap-2">
                    <Spinner />
                    Starting Mock Interview…
                  </span>
                ) : (
                  'Start Mock Interview'
                )}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Session History */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Recent Mock Sessions</CardTitle>
            <CardDescription>
              Resume paused sessions or review completed interview transcripts.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {sessionsQuery.isLoading ? (
              <div role="status" className="space-y-2">
                <span className="sr-only">Loading mock sessions</span>
                <Skeleton aria-hidden="true" className="h-16 w-full" />
                <Skeleton aria-hidden="true" className="h-16 w-full" />
              </div>
            ) : sessionsQuery.isError ? (
              <ErrorState
                title="Could not load your mock sessions"
                error={sessionsQuery.error}
                onRetry={() => void sessionsQuery.refetch()}
                retrying={sessionsQuery.isFetching}
              />
            ) : sessions.length === 0 ? (
              <EmptyState
                title="No mock interview sessions recorded yet. Configure your role and click Start Mock Interview."
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      document.querySelector<HTMLElement>('#mock-setup select, #mock-setup input')?.focus()
                    }
                  >
                    Set up a session
                  </Button>
                }
              />
            ) : (
              sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-muted/35 p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-foreground">
                        {s.targetRole ?? 'Interview Session'}
                        {s.companyName ? ` @ ${s.companyName}` : ''}
                      </p>
                      <p className="text-muted-foreground">
                        {s.interviewType.replace('_', ' ')} · {s.difficulty} · {s.language} ·{' '}
                        {s.turnCount} turn(s)
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={STATUS_BADGE[s.status] ?? 'bg-muted text-muted-foreground'}
                    >
                      {s.status.replace('_', ' ')}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <Button asChild size="sm" variant="secondary">
                      <Link to={`/interview/mock/${s.id}`}>
                        {s.status === 'PAUSED' || s.status === 'IN_PROGRESS'
                          ? 'Resume'
                          : 'Review'}
                      </Link>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete session ${s.targetRole ?? s.id}`}
                      disabled={deleteSession.isPending}
                      onClick={() => void deleteSession.mutateAsync(s.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default InterviewMockPage;

function TurnEvaluationBlock({
  turn,
  aiEnabled,
  useAiEval,
  onToggleAiEval,
  maxAnswerLength,
  retryOpen,
  retryDraft,
  compareOpen,
  isPending,
  onToggleRetry,
  onChangeRetryDraft,
  onToggleCompare,
  onEvaluate,
}: {
  turn: InterviewTurnDto;
  aiEnabled: boolean;
  useAiEval: boolean;
  onToggleAiEval: (v: boolean) => void;
  maxAnswerLength: number;
  retryOpen: boolean;
  retryDraft: string;
  compareOpen: boolean;
  isPending: boolean;
  onToggleRetry: () => void;
  onChangeRetryDraft: (v: string) => void;
  onToggleCompare: () => void;
  onEvaluate: (customAnswer?: string) => Promise<void>;
}) {
  const latest = turn.latestEvaluation ?? null;
  const attempts = turn.evaluationAttempts ?? (latest ? [latest] : []);
  const previous = attempts.length >= 2 ? attempts[attempts.length - 2]! : null;
  const canEvaluateExisting = Boolean(turn.candidateAnswer?.trim());

  return (
    <div className="mt-3 space-y-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {canEvaluateExisting && !latest ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={isPending}
              onClick={() => void onEvaluate()}
            >
              <Award className="mr-1.5 h-3.5 w-3.5" />
              Evaluate Answer
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={isPending}
            onClick={onToggleRetry}
          >
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
            {retryOpen ? 'Cancel Retry' : 'Retry Answer'}
          </Button>
          {previous ? (
            <Button type="button" size="sm" variant="ghost" onClick={onToggleCompare}>
              <GitCompare className="mr-1.5 h-3.5 w-3.5" />
              {compareOpen ? 'Hide Comparison' : 'Compare Previous Attempt'}
            </Button>
          ) : null}
        </div>

        {aiEnabled ? (
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={useAiEval}
              onChange={(e) => onToggleAiEval(e.target.checked)}
              className="rounded accent-primary"
            />
            <span>AI grade (1 credit if used)</span>
          </label>
        ) : null}
      </div>

      {retryOpen ? (
        <div className="space-y-2 rounded-lg border border-primary/25 bg-card p-3">
          <label
            htmlFor={`retry-input-${turn.id}`}
            className="flex items-center justify-between text-xs font-medium text-foreground"
          >
            <span>Improved response attempt (Turn #{turn.turnNumber})</span>
            <span>
              {retryDraft.length} / {maxAnswerLength}
            </span>
          </label>
          <textarea
            id={`retry-input-${turn.id}`}
            rows={4}
            maxLength={maxAnswerLength}
            value={retryDraft}
            onChange={(e) => onChangeRetryDraft(e.target.value)}
            placeholder="Incorporate missing concepts, trade-offs, and failure handling..."
            className="field text-xs"
          />
          <Button
            type="button"
            size="sm"
            disabled={isPending || retryDraft.trim().length < 3}
            onClick={() => void onEvaluate(retryDraft.trim())}
          >
            {isPending ? 'Evaluating…' : 'Submit Retry for Evaluation'}
          </Button>
        </div>
      ) : null}

      {latest ? (
        <div className="space-y-3 rounded-lg border border-border bg-card p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>Score {latest.score}/100</Badge>
              <Badge variant="outline">Attempt #{latest.attemptNumber}</Badge>
              <Badge variant="secondary">{latest.rubricType.replace('_', ' ')} Rubric</Badge>
              <Badge
                variant="outline"
                className={
                  latest.evaluationMode === 'AI_ASSISTED'
                    ? 'border-teal-500/30 bg-teal-500/15 text-teal-700 dark:text-teal-300'
                    : 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                }
              >
                {latest.evaluationMode === 'AI_ASSISTED'
                  ? 'AI Assisted'
                  : 'Limited Deterministic Feedback'}
              </Badge>
              {latest.scoreDelta !== null && latest.scoreDelta !== undefined ? (
                <Badge
                  variant="outline"
                  className={
                    latest.scoreDelta >= 0
                      ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-destructive/35 bg-destructive/10 text-destructive'
                  }
                >
                  {latest.scoreDelta >= 0 ? `+${latest.scoreDelta}` : latest.scoreDelta} pts vs prev
                </Badge>
              ) : null}
            </div>
          </div>

          {latest.uncertaintyNote ? (
            <p className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              {latest.uncertaintyNote}
            </p>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2">
            {latest.dimensionScores.map((dim) => (
              <div
                key={dim.dimension}
                className="rounded border border-border bg-muted/40 p-2"
              >
                <div className="flex items-center justify-between font-medium text-foreground">
                  <span>
                    {dim.dimension} ({dim.weightPct}%)
                  </span>
                  <span>{dim.score}/100</span>
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{dim.rationale}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="font-semibold text-emerald-700 dark:text-emerald-300">What was correct</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {latest.strengths.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-semibold text-amber-800 dark:text-amber-300">What was missing</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {latest.missingConcepts.length ? (
                  latest.missingConcepts.map((m) => <li key={m}>{m}</li>)
                ) : (
                  <li>All tracked concepts were touched.</li>
                )}
              </ul>
            </div>
          </div>

          {latest.incorrectClaims.length > 0 ? (
            <div className="rounded border border-destructive/35 bg-destructive/10 p-2.5">
              <p className="font-semibold text-destructive">Incorrect or inaccurate claims</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-destructive">
                {latest.incorrectClaims.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {latest.deductionReasons.length > 0 ? (
            <div>
              <p className="font-semibold text-foreground">Deduction reasons</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {latest.deductionReasons.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="rounded border border-primary/25 bg-primary/10 p-2.5">
            <p className="font-semibold text-foreground">Suggested answer structure</p>
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{latest.improvedAnswer}</p>
          </div>

          <CoachingInsightsBlock evaluation={latest} />

          {latest.recommendedResources.length > 0 ? (
            <div>
              <p className="flex items-center gap-1 font-semibold text-foreground">
                <BookOpen className="h-3.5 w-3.5 text-primary" />
                Recommended learning resources
              </p>
              <ul className="mt-1 space-y-1">
                {latest.recommendedResources.map((r, i) => (
                  <li key={`${r.title}-${i}`} className="text-muted-foreground">
                    <span className="font-medium text-foreground">{r.title}</span>
                    {r.pageNumber ? ` · Page ${r.pageNumber}` : ''}
                    {r.timestampLabel ? ` · ${r.timestampLabel}` : ''} — {r.note}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {compareOpen && previous ? (
            <div className="rounded-lg border border-border bg-muted/40 p-3">
              <p className="font-semibold text-foreground">
                Previous Attempt Comparison (Attempt #{previous.attemptNumber}: {previous.score}/100
                vs Attempt #{latest.attemptNumber}: {latest.score}/100)
              </p>
              <p className="mt-1 text-muted-foreground">Previous answer:</p>
              <p className="mt-1 whitespace-pre-wrap rounded border border-border bg-card p-2 text-foreground">
                {previous.answerSnapshot}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CoachingInsightsBlock({ evaluation }: { evaluation: InterviewEvaluationDto }) {
  const star = evaluation.starAnalysis;
  const depth = evaluation.depthAnalysis;
  if (!star && !depth) return null;

  return (
    <div className="space-y-2.5">
      {star && (
        <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              STAR Behavioral Coaching · {star.score}/100
            </span>
            <Badge variant="outline">
              Ownership: {star.ownershipPronoun.replace('_', ' ')} (I:{star.iCount} / We:{star.weCount})
            </Badge>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {(
              [
                ['Situation', star.situation],
                ['Task', star.task],
                ['Action', star.action],
                ['Result', star.result],
              ] as const
            ).map(([label, part]) => (
              <div key={label} className="rounded border border-border bg-card p-1.5">
                <p className="font-medium text-foreground">{label}</p>
                <p className="text-[11px] text-muted-foreground">{part.quality}</p>
              </div>
            ))}
          </div>
          {star.placeholders.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-amber-800 dark:text-amber-300">
              {star.placeholders.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {depth && (
        <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              Technical Depth · Level {depth.levelIndex}/4 ({depth.levelReached.replace('_', ' ')})
            </span>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {depth.levels.map((lvl) => (
              <div
                key={lvl.level}
                className={`rounded border p-1.5 ${
                  lvl.reached
                    ? 'border-emerald-500/35 bg-emerald-500/10'
                    : 'border-border bg-card'
                }`}
              >
                <p className="font-medium text-foreground">
                  {lvl.reached ? '✓ ' : '○ '}
                  {lvl.label}
                </p>
                <p className="text-[11px] text-muted-foreground">{lvl.evidence}</p>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-primary">{depth.nextStepPrompt}</p>
          {depth.projectConnections.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
              {depth.projectConnections.map((conn, i) => (
                <li key={i}>{conn.suggestion}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
