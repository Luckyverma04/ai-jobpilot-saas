import { lazy, Suspense } from 'react';
import { Loader } from '@/components/ui/Loader';
import { RocketLaunch } from '@/components/RocketLaunch';
import { ConsentAnalytics } from '@/components/analytics/ConsentAnalytics';
import { useEffect, useState } from 'react';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useLocation, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { restore, useSession } from '@/api/client';
import { useMfaChallenge } from '@/api/mfaChallenge';
import { PostAuthDestination } from '@/components/onboarding/PostAuthDestination';
const AdminMfaPrompt = lazy(() => import('@/components/mfa/AdminMfaPrompt'));
const AppShell = lazy(async () => ({
  default: (await import('@/components/layout/AppShell')).AppShell,
}));
import { Button } from '@/components/ui/button';
import { loadAuthPage } from '@/routes/preload';
import { useCanonical } from '@/hooks/useCanonical';
const AuthPage = lazy(async () => ({
  default: (await loadAuthPage()).AuthPage,
}));
const PreferencesPage = lazy(async () => ({
  default: (await import('@/pages/PreferencesPage')).PreferencesPage,
}));
const ProfilePage = lazy(async () => ({
  default: (await import('@/pages/ProfilePage')).ProfilePage,
}));
const SettingsPage = lazy(async () => ({
  default: (await import('@/pages/ProfilePage')).SettingsPage,
}));

const ProgressPage = lazy(() => import('@/pages/InterviewProgress'));
const AdminPage = lazy(() => import('@/pages/AdminPage'));
const IngestionPage = lazy(() => import('@/pages/ingestion/IngestionPage'));
const MatchesPage = lazy(async () => ({
  default: (await import('@/pages/MatchesPage')).MatchesPage,
}));
const JobsPage = lazy(async () => ({
  default: (await import('@/pages/JobsPage')).JobsPage,
}));
const DashboardPage = lazy(async () => ({
  default: (await import('@/pages/DashboardPage')).DashboardPage,
}));
const WelcomePage = lazy(() => import('@/pages/WelcomePage'));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage'));
const PrintResume = lazy(async () => ({
  default: (await import('@/components/resumes/PrintResume')).PrintResume,
}));
const ResumePage = lazy(async () => ({
  default: (await import('@/pages/ResumePage')).ResumePage,
}));
const Applications = lazy(() => import('@/pages/ApplicationsPage'));
const Billing = lazy(() => import('@/pages/BillingPage'));
const ReferralsPage = lazy(() => import('@/pages/ReferralsPage'));
const CampusPage = lazy(() => import('@/pages/CampusPage'));
const PreparationPage = lazy(() => import('@/pages/PreparationPage'));
const InterviewPage = lazy(() => import('@/pages/InterviewPage'));
const InterviewQuestionsPage = lazy(() => import('@/pages/InterviewQuestionsPage'));
const InterviewJobPrepPage = lazy(() => import('@/pages/InterviewJobPrepPage'));
const InterviewLibraryPage = lazy(() => import('@/pages/InterviewLibraryPage'));
const InterviewProjectsPage = lazy(() => import('@/pages/InterviewProjectsPage'));
const RepositoryPage = lazy(() => import('@/pages/RepositoryPage'));
const InterviewMockPage = lazy(() => import('@/pages/InterviewMockPage'));
const CareerAgentPage = lazy(() => import('@/pages/CareerAgentPage'));
const Automation = lazy(() => import('@/pages/AutomationRoute'));

/** Outside the page's own boundary, so it stays put while the page's requests wait for a code. */
export function AdminMfaGate() {
  const challenge = useMfaChallenge();
  return challenge ? (
    <Suspense fallback={null}>
      <AdminMfaPrompt challenge={challenge} />
    </Suspense>
  ) : null;
}

export function ProtectedRoute() {
  const { pathname } = useLocation();
  const user = useSession();
  if (user && !user.emailVerified) return <Navigate to="/verify-email" replace />;
  return user ? (
    <AppShell>
      <AdminMfaGate />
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
const Public = lazy(() => import('@/pages/Public'));
const Legal = lazy(() => import('@/pages/legal'));
/** Public for everyone, signed in or not, with no session check. */
const LEGAL_PATHS = new Set(['/privacy', '/terms', '/refunds', '/contact']);

/** Public pages besides `/` and the legal ones that are their own canonical URL. */
const CANONICAL_PATHS = new Set(['/help', '/demo', '/login']);

export function AppRouter() {
  const { pathname } = useLocation();
  const path = pathname.toLowerCase().replace(/\/+$/, '');
  useCanonical(CANONICAL_PATHS.has(path) ? path : null);
  return (
    <Suspense fallback={<Loader label="Opening workspace…" />}>
      {LEGAL_PATHS.has(path) ? (
        <Legal path={path} />
      ) : path === '/demo' || path === '/help' ? (
        <Public page={path === '/demo' ? 'demo' : 'help'} />
      ) : (
        <SessionRoutes />
      )}
      <ConsentAnalytics />
    </Suspense>
  );
}
const GUEST_PATHS = new Set(['', '/login', '/signup', '/forgot-password']);
function SessionRoutes() {
  const user = useSession();
  const { pathname } = useLocation();
  const [error, setError] = useState(false);
  useEffect(() => {
    void restore().catch(() => setError(true));
  }, []);
  if (error) {
    const alert = (
      <div className="flex items-center gap-3 p-8 text-sm" role="alert">
        <span>Session check failed.</span>
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
          Try again
        </Button>
      </div>
    );
    // Visitors still get the public landing page when the session service is unreachable.
    return pathname.replace(/\/+$/, '') === '' ? (
      <>
        {alert}
        <Public page="landing" />
      </>
    ) : (
      alert
    );
  }
  // Visitors see the landing and sign-in pages at once; a restored session redirects as soon as
  // the check finishes. Only private pages wait for it.
  if (user === undefined && !GUEST_PATHS.has(pathname.toLowerCase().replace(/\/+$/, '')))
    return (
      <p className="p-8" role="status">
        <Loader label="Checking session…" />
      </p>
    );
  return (
    <>
      <RocketLaunch />
      <Routes>
        <Route
          path="/"
          element={user ? <PostAuthDestination /> : <Public page="landing" />}
        />
        <Route element={<GuestRoute />}>
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/signup" element={<AuthPage mode="signup" />} />
          <Route path="/forgot-password" element={<AuthPage mode="forgot-password" />} />
        </Route>
        <Route path="/reset-password" element={<AuthPage mode="reset-password" />} />
        <Route path="/verify-email" element={<AuthPage mode="verify-email" />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/welcome" element={<WelcomePage />} />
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
          {user?.isAdmin === true && (
            <Route path="/admin/ingestion" element={<IngestionPage />} />
          )}
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/billing" element={<Billing />} />
          <Route path="/referrals" element={<ReferralsPage />} />
          <Route path="/campus" element={<CampusPage />} />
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
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}
