import { JobsPage } from '@/pages/JobsPage';
import { PreferencesPage } from '@/pages/PreferencesPage';
import { ResumePage } from '@/pages/ResumePage';
import { useEffect, useState } from 'react';
import { restore, useSession } from '@/api/client';
import { ProfilePage, SettingsPage } from '@/pages/ProfilePage';
import { AuthPage } from '@/pages/AuthPage';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { DashboardPage } from '@/pages/DashboardPage';
import { UpcomingModulePage } from '@/pages/UpcomingModulePage';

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
        Checking session…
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
        <Route path="/" element={<DashboardPage />} />
        <Route path="/jobs" element={<JobsPage />} />
        <Route path="/preferences" element={<PreferencesPage />} />
        <Route
          path="/matching"
          element={
            <UpcomingModulePage
              title="Job matching"
              phase="Phase 6"
              description="AI matching is planned for Phase 6. Use the job feed to filter listings by your preferences."
            />
          }
        />
        <Route path="/resumes" element={<ResumePage />} />
        <Route
          path="/applications"
          element={
            <UpcomingModulePage
              title="Application Tracker"
              phase="Phases 7 & 10"
              description="Full application status pipeline, AI screening answer review, confirmation records, and failure logs will be implemented here."
            />
          }
        />
        <Route
          path="/automation"
          element={
            <UpcomingModulePage
              title="Playwright Auto-Apply & Scheduler"
              phase="Phases 8–9"
              description="Redis/BullMQ automation controls, daily limits, pause/resume controls, and Playwright execution logs will be implemented here."
            />
          }
        />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
