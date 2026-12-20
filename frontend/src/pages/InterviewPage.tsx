import { ToolDrawer } from '@/components/ToolDrawer';
import { Flight } from '@/components/Flight';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { InterviewProfileDto } from '@jobpilot/shared';
import {
  CalendarCheck2,
  CheckCircle2,
  FileUp,
  FolderGit2,
  GraduationCap,
  HelpCircle,
  History,
  Layers,
  MessageSquare,
  Sparkles,
} from 'lucide-react';
import { ApiClientError, useSession } from '@/api/client';
import { InterviewProfileForm } from '@/components/interview/InterviewProfileForm';
import { InterviewProfileList } from '@/components/interview/InterviewProfileList';
import { InterviewIntelligencePanel } from '@/components/interview/InterviewIntelligencePanel';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import {
  useAnalyzeInterviewProfile,
  useCreateInterviewProfile,
  useDeleteInterviewProfile,
  useInterviewDashboard,
  useInterviewFeatures,
  useSaveInterviewCorrections,
  useUpdateInterviewProfile,
} from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

export default function InterviewPage() {
  const user = useSession();
  const {
    data: features,
    isLoading: featuresLoading,
    isError: featuresError,
    refetch: refetchFeatures,
  } = useInterviewFeatures();

  const canLoadDashboard = Boolean(user?.emailVerified && features?.prepEnabled);
  const {
    data: dashboard,
    isLoading: dashboardLoading,
    isError: dashboardError,
    refetch: refetchDashboard,
  } = useInterviewDashboard(canLoadDashboard);

  const createProfile = useCreateInterviewProfile();
  const updateProfile = useUpdateInterviewProfile();
  const deleteProfile = useDeleteInterviewProfile();
  const analyzeProfile = useAnalyzeInterviewProfile();
  const saveCorrections = useSaveInterviewCorrections();

  const [editing, setEditing] = useState<InterviewProfileDto | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [cacheStatus, setCacheStatus] = useState<'cached' | 'fresh' | null>(null);
  const [intelError, setIntelError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  if (featuresLoading || (canLoadDashboard && dashboardLoading)) {
    return (
      <div
        className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6"
        aria-busy="true"
        aria-label="Loading interview workspace"
      >
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 sm:grid-cols-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (featuresError || (canLoadDashboard && dashboardError)) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card className="border-rose-200">
          <CardHeader>
            <CardTitle>Interview workspace unavailable</CardTitle>
            <CardDescription>Could not load interview preparation details.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void refetchFeatures();
                if (canLoadDashboard) void refetchDashboard();
              }}
            >
              Try again
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (features && !features.prepEnabled) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card className="border-slate-200">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <GraduationCap className="h-5 w-5 text-indigo-600" />
              Interview Preparation
            </CardTitle>
            <CardDescription>
              Interview Copilot is currently disabled in this environment.
            </CardDescription>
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

  if (!user?.emailVerified) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card className="border-amber-200 bg-amber-50/40">
          <CardHeader>
            <CardTitle>Verify your email first</CardTitle>
            <CardDescription>
              Email verification is required before creating interview preparation profiles.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link to="/profile">Go to Profile</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!dashboard) return null;

  const isMutating = createProfile.isPending || updateProfile.isPending;
  const activeProfile =
    dashboard.profiles.find((p) => p.id === selectedProfileId) ?? dashboard.profiles[0] ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      <InterviewSubNav />
      <header className="flight-banner relative overflow-hidden rounded-2xl border border-indigo-200/70 bg-gradient-to-br from-indigo-700 via-indigo-600 to-violet-700 p-6 text-white shadow-md">
        <Flight small />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-medium text-indigo-100 backdrop-blur-sm">
              <Sparkles className="h-3.5 w-3.5" />
              Interview Studio
            </div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Interview Preparation</h1>
            <p className="max-w-2xl text-sm text-indigo-100">
              Organize target roles, resume links, interview languages, and preparation history from
              one studio.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              asChild
              size="sm"
              className="bg-white font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50"
            >
              <Link to="/interview/mock">
                <MessageSquare className="mr-1.5 h-4 w-4" />
                Start Mock Interview
              </Link>
            </Button>
            <Button
              asChild
              size="sm"
              variant="outline"
              className="border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white"
            >
              <Link to="/interview/roadmap">
                <CalendarCheck2 className="mr-1.5 h-4 w-4" />
                Study Plan
              </Link>
            </Button>
          </div>
        </div>
      </header>

      {dashboard.resumes.length === 0 && (
        <Card className="border-indigo-200 bg-indigo-50/40">
          <CardContent className="flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <FileUp className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" />
              <div className="space-y-1">
                <p className="font-semibold text-slate-900">No resumes uploaded yet</p>
                <p className="text-sm text-slate-600">
                  Upload a PDF or DOCX resume to tailor interview preparation around your real
                  experience.
                </p>
              </div>
            </div>
            <Button asChild className="bg-indigo-600 text-white hover:bg-indigo-700">
              <Link to="/resumes">Upload resume</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      <ToolDrawer title="Workspace counts" label={<>Workspace counts</>}>
        <section
          aria-label="Interview workspace counts"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <Card className="border-indigo-100/80 shadow-sm transition-shadow hover:shadow-md">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground">Preparation profiles</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
                  {dashboard.stats.profileCount}
                </p>
              </div>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-indigo-50 text-indigo-600">
                <GraduationCap className="h-5 w-5" />
              </span>
            </CardContent>
          </Card>
          <Card className="border-indigo-100/80 shadow-sm transition-shadow hover:shadow-md">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground">Question sets</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
                  {dashboard.stats.questionSetCount}
                </p>
              </div>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-violet-50 text-violet-600">
                <HelpCircle className="h-5 w-5" />
              </span>
            </CardContent>
          </Card>
          <Card className="border-indigo-100/80 shadow-sm transition-shadow hover:shadow-md">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground">Mock sessions</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
                  {dashboard.stats.sessionCount}
                </p>
              </div>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-50 text-sky-600">
                <MessageSquare className="h-5 w-5" />
              </span>
            </CardContent>
          </Card>
          <Card className="border-teal-100/80 shadow-sm transition-shadow hover:shadow-md">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground">Completed sessions</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-teal-700">
                  {dashboard.stats.completedSessionCount}
                </p>
              </div>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-teal-50 text-teal-600">
                <CheckCircle2 className="h-5 w-5" />
              </span>
            </CardContent>
          </Card>
        </section>
      </ToolDrawer>

      <ToolDrawer title="Quick launch">
        <section aria-label="Quick launch modules" className="grid gap-3 sm:grid-cols-3">
          <Link
            to="/interview/questions"
            className="group flex items-center justify-between rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm transition hover:border-indigo-300 hover:shadow-md"
          >
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
                Question Bank
              </p>
              <p className="text-xs text-slate-500">Role-targeted technical & behavioral sets</p>
            </div>
            <HelpCircle className="h-5 w-5 text-indigo-500 transition-transform group-hover:scale-110" />
          </Link>
          <Link
            to="/interview/projects"
            className="group flex items-center justify-between rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm transition hover:border-indigo-300 hover:shadow-md"
          >
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
                Project Deep Dive
              </p>
              <p className="text-xs text-slate-500">15-section architecture & 3-language scripts</p>
            </div>
            <FolderGit2 className="h-5 w-5 text-violet-500 transition-transform group-hover:scale-110" />
          </Link>
          <Link
            to="/interview/analytics"
            className="group flex items-center justify-between rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm transition hover:border-indigo-300 hover:shadow-md"
          >
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
                Readiness & Progress
              </p>
              <p className="text-xs text-slate-500">Topic scores, trends & practice analytics</p>
            </div>
            <Sparkles className="h-5 w-5 text-teal-600 transition-transform group-hover:scale-110" />
          </Link>
        </section>
      </ToolDrawer>

      <div className="studio-panes">
        <InterviewProfileForm
          key={editing?.id ?? 'new'}
          resumes={dashboard.resumes}
          editingProfile={editing}
          pending={isMutating}
          serverError={formError}
          onCancelEdit={() => {
            setEditing(null);
            setFormError(null);
          }}
          onCreate={async (payload) => {
            setFormError(null);
            try {
              await createProfile.mutateAsync(payload);
            } catch (err) {
              setFormError(
                err instanceof ApiClientError
                  ? err.message
                  : 'Could not create preparation profile.',
              );
            }
          }}
          onUpdate={async (profileId, payload) => {
            setFormError(null);
            try {
              await updateProfile.mutateAsync({ profileId, payload });
              setEditing(null);
            } catch (err) {
              setFormError(
                err instanceof ApiClientError
                  ? err.message
                  : 'Could not update preparation profile.',
              );
            }
          }}
        />

        <InterviewProfileList
          profiles={dashboard.profiles}
          selectedProfileId={activeProfile?.id ?? null}
          deletingId={deletingId}
          onSelect={(profile) => {
            setSelectedProfileId(profile.id);
            setCacheStatus(null);
            setIntelError(null);
          }}
          onEdit={(profile) => {
            setFormError(null);
            setEditing(profile);
          }}
          onDelete={async (profileId) => {
            setDeletingId(profileId);
            try {
              await deleteProfile.mutateAsync(profileId);
              if (editing?.id === profileId) setEditing(null);
              if (selectedProfileId === profileId) setSelectedProfileId(null);
            } finally {
              setDeletingId(null);
            }
          }}
        />
      </div>

      {activeProfile && (
        <InterviewIntelligencePanel
          key={activeProfile.id}
          profile={activeProfile}
          analyzing={analyzeProfile.isPending}
          savingCorrections={saveCorrections.isPending}
          cacheStatus={cacheStatus}
          error={intelError}
          onAnalyze={async (forceRefresh) => {
            setIntelError(null);
            try {
              const res = await analyzeProfile.mutateAsync({
                profileId: activeProfile.id,
                forceRefresh,
              });
              setCacheStatus(res.cached ? 'cached' : 'fresh');
            } catch (err) {
              setIntelError(
                err instanceof ApiClientError
                  ? err.message
                  : 'Failed to analyze resume intelligence.',
              );
            }
          }}
          onSaveCorrections={async (payload) => {
            setIntelError(null);
            try {
              await saveCorrections.mutateAsync({
                profileId: activeProfile.id,
                payload,
              });
            } catch (err) {
              setIntelError(
                err instanceof ApiClientError ? err.message : 'Failed to save corrections.',
              );
            }
          }}
        />
      )}

      <ToolDrawer title="Recent questions and sessions">
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Layers className="h-4 w-4 text-indigo-600" />
                Recent question sets
              </CardTitle>
              <CardDescription>
                Stored preparation question sets linked to your profiles.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {dashboard.recentQuestionSets.length === 0 ? (
                <p className="text-sm text-muted-foreground">No question sets saved yet.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {dashboard.recentQuestionSets.map((set) => (
                    <li
                      key={set.id}
                      className="flex items-center justify-between rounded-lg border p-3"
                    >
                      <span className="font-medium text-slate-900">{set.title}</span>
                      <Badge variant="outline">{set.questionCount} Qs</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-violet-600" />
                Session history
              </CardTitle>
              <CardDescription>Your recent mock interview practice sessions.</CardDescription>
            </CardHeader>
            <CardContent>
              {dashboard.recentSessions.length === 0 ? (
                <p className="text-sm text-muted-foreground">No interview sessions recorded yet.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {dashboard.recentSessions.map((session) => (
                    <li
                      key={session.id}
                      className="flex items-center justify-between rounded-lg border p-3"
                    >
                      <div>
                        <p className="font-medium text-slate-900">{session.interviewType}</p>
                        <p className="text-xs text-muted-foreground">
                          {session.language} · {session.difficulty} · {session.turnCount} turns
                        </p>
                      </div>
                      <Badge variant="secondary">{session.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </ToolDrawer>
    </div>
  );
}
