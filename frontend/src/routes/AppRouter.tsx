import { Loader } from '@/components/ui/Loader';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { restore, useSession } from '@/api/client';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { AuthPage } from '@/pages/AuthPage';
import { PreferencesPage } from '@/pages/PreferencesPage';
import { ProfilePage, SettingsPage } from '@/pages/ProfilePage';

const ProgressPage = lazy(()=>import('@/pages/InterviewProgress'));
const AdminPage = lazy(() => import('@/pages/AdminPage'));
const MatchesPage = lazy(async () => ({
  default: (await import('@/pages/MatchesPage')).MatchesPage,
}));
const JobsPage = lazy(async () => ({ default: (await import('@/pages/JobsPage')).JobsPage }));
const DashboardPage = lazy(async () => ({
  default: (await import('@/pages/DashboardPage')).DashboardPage,
}));
const ResumePage = lazy(async () => ({ default: (await import('@/pages/ResumePage')).ResumePage }));
const Applications = lazy(() => import('@/pages/ApplicationsPage'));
const Billing = lazy(() => import('@/pages/BillingPage'));
const PreparationPage = lazy(() => import('@/pages/PreparationPage'));
const InterviewPage = lazy(() => import('@/pages/InterviewPage'));
const InterviewQuestionsPage = lazy(() => import('@/pages/InterviewQuestionsPage'));
const InterviewJobPrepPage = lazy(() => import('@/pages/InterviewJobPrepPage'));
const InterviewLibraryPage = lazy(() => import('@/pages/InterviewLibraryPage'));
const InterviewProjectsPage = lazy(() => import('@/pages/InterviewProjectsPage'));
const InterviewMockPage = lazy(() => import('@/pages/InterviewMockPage'));
const Automation = lazy(() => import('@/pages/AutomationPage'));

export function ProtectedRoute() {
  return useSession() ? (
    <AppShell>
      <Outlet />
    </AppShell>
  ) : (
    <Navigate to="/login" replace />
  );
}
export function GuestRoute() {
  return useSession() ? <Navigate to="/" replace /> : <Outlet />;
}
export function AppRouter() {
  const user = useSession();
  const [error, setError] = useState(false);
  useEffect(() => {
    void restore().catch(() => setError(true));
  }, []);
  if (error)
    return (
      <div className="flex items-center gap-3 p-8 text-sm" role="alert">
        <span>Session check failed.</span>
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
          Try again
        </Button>
      </div>
    );
  if (user === undefined)
    return (
      <p className="p-8" role="status">
        <Loader label="Checking session…" />
      </p>
    );
  return (
    <Routes>
      <Route element={<GuestRoute />}>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="/forgot-password" element={<AuthPage mode="forgot-password" />} />
      </Route>
      <Route path="/reset-password" element={<AuthPage mode="reset-password" />} />
      <Route path="/verify-email" element={<AuthPage mode="verify-email" />} />
      <Route element={<ProtectedRoute />}>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route
          path="/dashboard"
          element={
            <Suspense fallback={<Loader label="Loading dashboard…" />}>
              <DashboardPage />
            </Suspense>
          }
        />
        <Route
          path="/jobs"
          element={
            <Suspense fallback={<Loader label="Loading jobs…" />}>
              <JobsPage />
            </Suspense>
          }
        />
        <Route path="/preferences" element={<PreferencesPage />} />
        <Route path="/matching" element={<Navigate to="/matches" replace />} />
        <Route
          path="/matches"
          element={
            <Suspense fallback={<Loader label="Loading matches…" />}>
              <MatchesPage />
            </Suspense>
          }
        />
        <Route
          path="/resumes"
          element={
            <Suspense fallback={<Loader label="Loading resumes…" />}>
              <ResumePage />
            </Suspense>
          }
        />
        <Route
          path="/applications"
          element={
            <Suspense fallback={<Loader label="Loading applications…" />}>
              <Applications />
            </Suspense>
          }
        />
        <Route
          path="/automation"
          element={
            <Suspense fallback="Loading automation…">
              <Automation />
            </Suspense>
          }
        />
        {user?.isAdmin === true && (
          <Route
            path="/admin"
            element={
              <Suspense fallback={<Loader label="Loading accounts…" />}>
                <AdminPage />
              </Suspense>
            }
          />
        )}
        <Route path="/profile" element={<ProfilePage />} />
        <Route
          path="/billing"
          element={
            <Suspense fallback={<Loader label="Loading billing…" />}>
              <Billing />
            </Suspense>
          }
        />
        {['analytics','history'].map(section=><Route key={section} path={'/interview/'+section} element={<Suspense fallback={<Loader label="Loading progress…"/>}><ProgressPage/></Suspense>}/>)}
        {['roadmap','companies','coding','system-design'].map(section=><Route key={section} path={'/interview/'+section} element={<Suspense fallback={<Loader label="Loading preparation…"/>}><PreparationPage/></Suspense>}/>)}
        <Route
          path="/interview"
          element={
            <Suspense fallback={<Loader label="Loading interview workspace…" />}>
              <InterviewPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/questions"
          element={
            <Suspense fallback={<Loader label="Loading interview questions…" />}>
              <InterviewQuestionsPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/jobs"
          element={
            <Suspense fallback={<Loader label="Loading job preparation…" />}>
              <InterviewJobPrepPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/jobs/:jobId"
          element={
            <Suspense fallback={<Loader label="Loading job preparation report…" />}>
              <InterviewJobPrepPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/library"
          element={
            <Suspense fallback={<Loader label="Loading learning library…" />}>
              <InterviewLibraryPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/projects"
          element={
            <Suspense fallback={<Loader label="Loading project deep dive…" />}>
              <InterviewProjectsPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/mock"
          element={
            <Suspense fallback={<Loader label="Loading mock interview studio…" />}>
              <InterviewMockPage />
            </Suspense>
          }
        />
        <Route
          path="/interview/mock/:sessionId"
          element={
            <Suspense fallback={<Loader label="Loading mock interview session…" />}>
              <InterviewMockPage />
            </Suspense>
          }
        />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
