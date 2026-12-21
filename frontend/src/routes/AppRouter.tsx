import { lazy, Suspense } from 'react';
import { Loader } from '@/components/ui/Loader';
import { RocketLaunch } from '@/components/RocketLaunch';
import { useEffect, useState } from 'react';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useLocation, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { restore, useSession } from '@/api/client';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { AuthPage } from '@/pages/AuthPage';
import { PreferencesPage } from '@/pages/PreferencesPage';
import { ProfilePage, SettingsPage } from '@/pages/ProfilePage';

const ProgressPage = lazy(() => import('@/pages/InterviewProgress'));
const AdminPage = lazy(() => import('@/pages/AdminPage'));
import { MatchesPage } from '@/pages/MatchesPage';
import { JobsPage } from '@/pages/JobsPage';
const DashboardPage = lazy(async () => ({
  default: (await import('@/pages/DashboardPage')).DashboardPage,
}));
import { PrintResume } from '@/components/resumes/PrintResume';
import { ResumePage } from '@/pages/ResumePage';
import Applications from '@/pages/ApplicationsPage';
import Billing from '@/pages/BillingPage';
const PreparationPage = lazy(() => import('@/pages/PreparationPage'));
const InterviewPage = lazy(() => import('@/pages/InterviewPage'));
const InterviewQuestionsPage = lazy(() => import('@/pages/InterviewQuestionsPage'));
const InterviewJobPrepPage = lazy(() => import('@/pages/InterviewJobPrepPage'));
const InterviewLibraryPage = lazy(() => import('@/pages/InterviewLibraryPage'));
const InterviewProjectsPage = lazy(() => import('@/pages/InterviewProjectsPage'));
const RepositoryPage = lazy(() => import('@/pages/RepositoryPage'));
const InterviewMockPage = lazy(() => import('@/pages/InterviewMockPage'));
const CareerAgentPage = lazy(() => import('@/pages/CareerAgentPage'));
import Automation from '@/pages/AutomationPage';

export function ProtectedRoute() {
  const { pathname } = useLocation();
  const user = useSession();
  if (user && !user.emailVerified) return <Navigate to="/verify-email" replace />;
  return user ? (
    <AppShell>
      <ErrorBoundary key={pathname}>
        <Suspense fallback={<Loader label="Opening workspace…" />}>
          <Outlet />
        </Suspense>
      </ErrorBoundary>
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
    <>
      <RocketLaunch />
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
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/agent" element={<CareerAgentPage />} />
          <Route path="/jobs" element={<JobsPage />} />
          <Route path="/preferences" element={<PreferencesPage />} />
          <Route path="/matching" element={<Navigate to="/matches" replace />} />
          <Route path="/matches" element={<MatchesPage />} />
          <Route path="/resumes/print/:id" element={<PrintResume />} />
          <Route path="/resumes" element={<ResumePage />} />
          <Route path="/applications" element={<Applications />} />
          <Route path="/automation" element={<Automation />} />
          {user?.isAdmin === true && <Route path="/admin" element={<AdminPage />} />}
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/billing" element={<Billing />} />
          {['analytics', 'history'].map((section) => (
            <Route key={section} path={'/interview/' + section} element={<ProgressPage />} />
          ))}
          {['roadmap', 'companies', 'coding', 'system-design'].map((section) => (
            <Route key={section} path={'/interview/' + section} element={<PreparationPage />} />
          ))}
          <Route path="/interview" element={<InterviewPage />} />
          <Route path="/interview/questions" element={<InterviewQuestionsPage />} />
          <Route path="/interview/jobs" element={<InterviewJobPrepPage />} />
          <Route path="/interview/jobs/:jobId" element={<InterviewJobPrepPage />} />
          <Route path="/interview/library" element={<InterviewLibraryPage />} />
          <Route path="/interview/projects" element={<InterviewProjectsPage />} />
          <Route path="/interview/projects/repo/:id" element={<RepositoryPage />} />
          <Route path="/interview/mock" element={<InterviewMockPage />} />
          <Route path="/interview/mock/:sessionId" element={<InterviewMockPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
