import { EmptyState, PageError, PageLoading } from '@/components/ui/States';
import { FallbackText } from '@/components/privacy/DeterministicNotice';
import { ToolDrawer } from '@/components/ToolDrawer';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type {
  InterviewDifficulty,
  InterviewQuestionCategory,
  InterviewQuestionDto,
  InterviewQuestionGroup,
} from '@jobpilot/shared';
import {
  Bookmark,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  HelpCircle,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { PracticeAnswer } from '@/components/interview/PracticeAnswer';
import { useQuery as usePromptQuery } from '@tanstack/react-query';
import { authorized, ApiClientError, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { PageHeader } from '@/components/ui/PagePrimitives';
import {
  useGenerateInterviewQuestions,
  useInterviewDashboard,
  useInterviewFeatures,
  useInterviewQuestions,
  useUpdateInterviewQuestionState,
} from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import { Skeleton } from '@/components/ui/skeleton';

const QUESTION_GROUPS: Array<{ value: InterviewQuestionGroup; label: string }> = [
  { value: 'RESUME_INTRODUCTION', label: 'Resume introduction' },
  { value: 'TECHNICAL_FUNDAMENTALS', label: 'Technical fundamentals' },
  { value: 'PROJECT_IMPLEMENTATION', label: 'Project implementation' },
  { value: 'ARCHITECTURE_DECISIONS', label: 'Architecture decisions' },
  { value: 'DEBUGGING', label: 'Debugging' },
  { value: 'DATABASE_DESIGN', label: 'Database design' },
  { value: 'SECURITY', label: 'Security' },
  { value: 'SYSTEM_DESIGN', label: 'System design' },
  { value: 'BEHAVIORAL', label: 'Behavioral' },
  { value: 'HR', label: 'HR' },
];

export default function InterviewQuestionsPage() {
  const [searchParams, setParams] = useSearchParams();
  const user = useSession();
  const {
    data: features,
    isLoading: featuresLoading,
    isError: featuresError,
    refetch: refetchFeatures,
    isFetching: featuresFetching,
  } = useInterviewFeatures();

  const canLoad = Boolean(user?.emailVerified && features?.prepEnabled);
  const prompts = usePromptQuery({
    queryKey: ['interview', 'prompts', user?.id],
    enabled: canLoad,
    retry: false,
    queryFn: async () => {
      const value = await authorized('/interview/prompts');
      return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    },
  });
  const { data: dashboard } = useInterviewDashboard(canLoad);

  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [genCategory, setGenCategory] = useState<InterviewQuestionCategory>('TECHNICAL');
  const [genGroup, setGenGroup] = useState<InterviewQuestionGroup | ''>('');
  const [genDifficulty, setGenDifficulty] = useState<InterviewDifficulty>('INTERMEDIATE');
  const [genCount, setGenCount] = useState<number>(5);
  const [useAi, setUseAi] = useState<boolean>(false);

  const [search, setSearch] = useState('');
  const topicFilter = searchParams.get('topic') ?? '';
  function changeFilter(key: string, value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const [categoryFilter, setCategoryFilter] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState('');
  const bookmarkedOnly = ['1', 'true'].includes(searchParams.get('bookmarked') ?? '');
  const [unansweredOnly, setUnansweredOnly] = useState(false);
  const [groupByResume, setGroupByResume] = useState(false);
  const [resumeFilter, setResumeFilter] = useState('');
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  const generateStart = useRef<HTMLSelectElement>(null);

  const [banner, setBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const {
    data: questionsPage,
    isLoading: questionsLoading,
    isError: questionsError,
    refetch: refetchQuestions,
    isFetching: questionsFetching,
  } = useInterviewQuestions(canLoad, {
    search,
    topic: topicFilter,
    category: categoryFilter,
    difficulty: difficultyFilter,
    bookmarkedOnly,
    unansweredOnly,
    resumeId: resumeFilter,
  });

  const generateMutation = useGenerateInterviewQuestions();
  const stateMutation = useUpdateInterviewQuestionState();

  if (featuresLoading) {
    return <PageLoading label="Loading question bank" />;
  }

  if (featuresError || (canLoad && questionsError)) {
    return (
      <PageError
        title="Question bank unavailable"
        message="Could not load your interview questions."
        retryLabel="Try again"
        retrying={featuresFetching || questionsFetching}
        onRetry={() => {
          void refetchFeatures();
          if (canLoad) void refetchQuestions();
        }}
      />
    );
  }

  if (features && !features.prepEnabled) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardHeader>
            <CardTitle>Interview Questions</CardTitle>
            <CardDescription>Interview Preparation is currently disabled.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link to="/dashboard">Return to Dashboard</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const profiles = dashboard?.profiles ?? [];
  const activeProfile = profiles.find((p) => p.id === selectedProfileId) ?? profiles[0] ?? null;
  const availableProjects = activeProfile?.intelligence?.projects ?? [];

  async function runGenerate(forceRegenerate: boolean) {
    setErrorMsg(null);
    setBanner(null);
    try {
      const res = await generateMutation.mutateAsync({
        ...(activeProfile ? { interviewProfileId: activeProfile.id } : {}),
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        category: genCategory,
        ...(genGroup ? { questionGroups: [genGroup] } : {}),
        difficulty: genDifficulty,
        count: Math.min(genCount, features?.maxQuestions ?? 5),
        useAi,
        forceRegenerate,
      });
      if (res.fallbackReason) {
        setBanner(res.fallbackReason);
      } else if (res.cached) {
        setBanner(
          `Reused cached question set (${res.questions.length} questions, 0 credits used).`,
        );
      } else {
        setBanner(
          res.aiPersonalized
            ? `Generated ${res.questions.length} AI-personalized questions (${res.creditCharged} credit used).`
            : `Generated ${res.questions.length} grounded questions (0 credits used).`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Could not generate questions.');
    }
  }

  function handleGenerateSubmit(e: FormEvent) {
    e.preventDefault();
    if (generateMutation.isPending) return;
    void runGenerate(false);
  }

  const items = questionsPage?.items ?? [];

  const groupedByResume: Array<[string, InterviewQuestionDto[]]> = groupByResume
    ? Object.entries(
        items.reduce<Record<string, InterviewQuestionDto[]>>((acc, item) => {
          const label = item.resumeTitle || 'General / Role-only Practice';
          (acc[label] ??= []).push(item);
          return acc;
        }, {}),
      )
    : [['All questions', items]];

  function toggleReveal(id: string) {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <InterviewSubNav
        resetFilters={() => {
          setSearch('');
          setCategoryFilter('');
          setDifficultyFilter('');
          setUnansweredOnly(false);
          setResumeFilter('');
        }}
        hasFilters={
          !!(search || categoryFilter || difficultyFilter || unansweredOnly || resumeFilter)
        }
      />
      <PageHeader
        title="Interview"
        accent="Question Bank"
        subtitle="Generate evidence-grounded practice questions, review guidance, and track answered items."
        icon={HelpCircle}
        actions={
          prompts.data?.length ? (
            <ToolDrawer title="Shared practice questions" label={<>Shared practice questions</>}>
              <ol className="list-decimal space-y-2 pl-6">
                {prompts.data.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ol>
            </ToolDrawer>
          ) : undefined
        }
      />

      <div className="question-panes space-y-4 xl:space-y-0">
        {/* Generator Card */}
        <Card className="border-border shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" />
              Generate personalized practice set
            </CardTitle>
            <CardDescription>
              Deterministic generation uses 0 AI credits. Cache hits avoid duplicate upstream
              requests.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={handleGenerateSubmit}>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Preparation profile</span>
                  <select
                    ref={generateStart}
                    aria-label="Preparation profile"
                    value={activeProfile?.id ?? ''}
                    onChange={(e) => {
                      setSelectedProfileId(e.target.value);
                      setSelectedProjectId('');
                    }}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  >
                    {profiles.length === 0 ? (
                      <option value="">Default role-based</option>
                    ) : (
                      profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.targetRole}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Project focus (optional)</span>
                  <select
                    aria-label="Project focus"
                    value={selectedProjectId}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  >
                    <option value="">All resume evidence</option>
                    {availableProjects.map((proj) => (
                      <option key={proj.id} value={proj.id}>
                        {proj.title}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Category</span>
                  <select
                    aria-label="Generation category"
                    value={genCategory}
                    onChange={(e) => setGenCategory(e.target.value as InterviewQuestionCategory)}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  >
                    <option value="TECHNICAL">Technical</option>
                    <option value="PROJECT">Project</option>
                    <option value="RESUME">Resume</option>
                    <option value="SYSTEM_DESIGN">System design</option>
                    <option value="BEHAVIORAL">Behavioral</option>
                    <option value="HR">HR</option>
                  </select>
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Question group</span>
                  <select
                    aria-label="Question group"
                    value={genGroup}
                    onChange={(e) => setGenGroup(e.target.value as InterviewQuestionGroup | '')}
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                  >
                    <option value="">Auto mix for category</option>
                    {QUESTION_GROUPS.map((g) => (
                      <option key={g.value} value={g.value}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Difficulty</span>
                    <select
                      aria-label="Generation difficulty"
                      value={genDifficulty}
                      onChange={(e) => setGenDifficulty(e.target.value as InterviewDifficulty)}
                      className="w-full rounded-lg border border-border bg-card px-2 py-2 text-sm"
                    >
                      <option value="BEGINNER">Beginner</option>
                      <option value="INTERMEDIATE">Intermediate</option>
                      <option value="ADVANCED">Advanced</option>
                    </select>
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Count</span>
                    <input
                      type="number"
                      aria-label="Question count"
                      min={1}
                      max={features?.maxQuestions ?? 5}
                      value={genCount}
                      onChange={(e) => setGenCount(Number(e.target.value) || 5)}
                      className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                    />
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={useAi}
                    disabled={!features?.aiEnabled}
                    onChange={(e) => setUseAi(e.target.checked)}
                  />
                  <span>
                    Use AI personalization (1 credit)
                    {!features?.aiEnabled ? ' — disabled by environment' : ''}
                  </span>
                </label>

                <div className="flex flex-wrap gap-2">
                  <Button variant="ai"
                    type="submit"
                    disabled={generateMutation.isPending}
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {generateMutation.isPending ? (
                      <Spinner />
                    ) : (
                      <Sparkles className="mr-1.5 h-4 w-4" />
                    )}
                    Generate questions
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={generateMutation.isPending}
                    onClick={() => void runGenerate(true)}
                  >
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    Generate another permitted set
                  </Button>
                </div>
              </div>

              {banner && (
                <p
                  className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300"
                  role="status"
                >
                  <FallbackText text={banner} />
                </p>
              )}
              {errorMsg && (
                <p
                  className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  role="alert"
                >
                  {errorMsg}
                </p>
              )}
            </form>
          </CardContent>
        </Card>

        {/* Search & Filters */}
        <ToolDrawer title="Search and filter questions">
          <Button
            variant="outline"
            type="button"
            onClick={() => {
              setSearch('');
              setCategoryFilter('');
              setDifficultyFilter('');
              setUnansweredOnly(false);
              setResumeFilter('');
              const next = new URLSearchParams(searchParams);
              next.delete('topic');
              next.delete('bookmarked');
              setParams(next, { replace: true });
            }}
          >
            Clear question filters
          </Button>{' '}
          <Card>
            <CardContent className="space-y-3 p-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <label className="relative block sm:col-span-2">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <input
                    type="search"
                    aria-label="Search questions"
                    placeholder="Search questions or topics…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full rounded-lg border border-border py-2 pl-9 pr-3 text-sm"
                  />
                </label>

                <select
                  aria-label="Filter by topic"
                  value={topicFilter}
                  onChange={(e) => changeFilter('topic', e.target.value)}
                  className="rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                >
                  <option value="">All topics</option>
                  {(questionsPage?.topics ?? []).map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by category"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                >
                  <option value="">All categories</option>
                  <option value="RESUME">Resume</option>
                  <option value="PROJECT">Project</option>
                  <option value="TECHNICAL">Technical</option>
                  <option value="SYSTEM_DESIGN">System design</option>
                  <option value="BEHAVIORAL">Behavioral</option>
                  <option value="HR">HR</option>
                  <option value="JOB_SPECIFIC">Job-specific</option>
                </select>

                <select
                  aria-label="Filter by difficulty"
                  value={difficultyFilter}
                  onChange={(e) => setDifficultyFilter(e.target.value)}
                  className="rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                >
                  <option value="">All difficulties</option>
                  <option value="BEGINNER">Beginner</option>
                  <option value="INTERMEDIATE">Intermediate</option>
                  <option value="ADVANCED">Advanced</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <select
                  aria-label="Filter by resume"
                  value={resumeFilter}
                  onChange={(e) => setResumeFilter(e.target.value)}
                  className="rounded-lg border border-border bg-card px-2.5 py-1.5"
                >
                  <option value="">All resumes</option>
                  {(questionsPage?.resumes ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </select>

                <Button
                  type="button"
                  size="sm"
                  variant={bookmarkedOnly ? 'default' : 'outline'}
                  onClick={() => changeFilter('bookmarked', bookmarkedOnly ? '' : '1')}
                >
                  <Bookmark className="mr-1.5 h-3.5 w-3.5" />
                  Bookmarked only
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant={unansweredOnly ? 'default' : 'outline'}
                  onClick={() => setUnansweredOnly((v) => !v)}
                >
                  <HelpCircle className="mr-1.5 h-3.5 w-3.5" />
                  Practice unanswered
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant={groupByResume ? 'default' : 'outline'}
                  onClick={() => setGroupByResume((v) => !v)}
                >
                  Group by resume
                </Button>
              </div>
            </CardContent>
          </Card>
        </ToolDrawer>
      </div>

      {/* Question List */}
      {questionsLoading ? (
        <div role="status">
          <span className="sr-only">Loading questions</span>
          <Skeleton aria-hidden="true" className="h-48 w-full" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          className="py-8"
          title="No matching interview questions yet. Generate a set above to start practicing."
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                generateStart.current?.scrollIntoView?.({ block: 'center' });
                generateStart.current?.focus({ preventScroll: true });
              }}
            >
              Go to the question generator
            </Button>
          }
        />
      ) : (
        <div className="space-y-6">
          {groupedByResume.map(([groupLabel, groupItems]) => (
            <section key={groupLabel} className="space-y-3">
              {groupByResume && (
                <h2 className="text-sm font-semibold uppercase tracking-wide text-primary">
                  Resume group: {groupLabel} ({groupItems.length})
                </h2>
              )}
              {groupItems.map((q) => {
                const isRevealed = Boolean(revealedIds[q.id]);
                return (
                  <Card key={q.id} className="border-border shadow-sm">
                    <CardContent className="space-y-3 p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant="outline"
                              className="border-primary/35 bg-primary/10 text-primary"
                            >
                              {q.category}
                            </Badge>
                            <Badge variant="outline">{q.difficulty}</Badge>
                            <Badge variant="secondary">{q.topic}</Badge>
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <Clock className="h-3 w-3" />
                              {q.estimatedAnswerSeconds}s
                            </span>
                            {q.resumeTitle && (
                              <Badge variant="outline" className="text-[11px]">
                                {q.resumeTitle}
                              </Badge>
                            )}
                          </div>
                          <h3 className="text-base font-semibold text-foreground">
                            {q.questionText}
                          </h3>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant={q.isBookmarked ? 'default' : 'outline'}
                            aria-pressed={q.isBookmarked}
                            aria-label={q.isBookmarked ? 'Remove bookmark' : 'Bookmark question'}
                            disabled={stateMutation.isPending}
                            onClick={() =>
                              void stateMutation.mutateAsync({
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
                            disabled={stateMutation.isPending}
                            onClick={() =>
                              void stateMutation.mutateAsync({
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

                      {q.expectedConcepts.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-medium text-muted-foreground">Expected concepts:</span>
                          {q.expectedConcepts.map((c) => (
                            <span
                              key={c}
                              className="rounded-md bg-muted/50 px-2 py-0.5 text-muted-foreground"
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      )}

                      {q.evidenceReferences && q.evidenceReferences.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                          <strong>Resume evidence:</strong>{' '}
                          {q.evidenceReferences.map((e) => e.label).join(' · ')}
                        </p>
                      )}

                      <div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => toggleReveal(q.id)}
                          aria-expanded={isRevealed}
                        >
                          {isRevealed ? (
                            <>
                              <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                              Hide answer guidance
                            </>
                          ) : (
                            <>
                              <Eye className="mr-1.5 h-3.5 w-3.5" />
                              Show answer guidance
                            </>
                          )}
                        </Button>

                        {isRevealed && (
                          <div className="mt-2 space-y-2 rounded-xl border border-border bg-primary/10 p-3 text-xs text-muted-foreground">
                            {q.answerGuidance.length > 0 && (
                              <div>
                                <p className="font-semibold text-foreground">Answer guidance:</p>
                                <ul className="mt-1 list-disc space-y-1 pl-4">
                                  {q.answerGuidance.map((tip, i) => (
                                    <li key={i}>{tip}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {q.followUpQuestions.length > 0 && (
                              <div>
                                <p className="font-semibold text-foreground">Likely follow-ups:</p>
                                <ul className="mt-1 list-disc space-y-1 pl-4">
                                  {q.followUpQuestions.map((fu, i) => (
                                    <li key={i}>{fu}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      <PracticeAnswer
                        id={q.id}
                        ai={!!features?.aiEnabled}
                        max={features?.maxAnswerLength ?? 4000}
                      />
                    </CardContent>
                  </Card>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
