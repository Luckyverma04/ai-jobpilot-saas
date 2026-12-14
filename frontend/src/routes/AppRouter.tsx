import { Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { DashboardPage } from '@/pages/DashboardPage';
import { UpcomingModulePage } from '@/pages/UpcomingModulePage';

export function AppRouter() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route
          path="/jobs"
          element={
            <UpcomingModulePage
              title="Job Discovery & Matching"
              phase="Phases 5–6"
              description="Greenhouse, Lever, Ashby connectors, deduplication, and hybrid AI job matching will be implemented here."
            />
          }
        />
        <Route
          path="/resumes"
          element={
            <UpcomingModulePage
              title="Resume Management & AI Parser"
              phase="Phase 3"
              description="PDF/DOCX upload, private S3 storage, OpenAI structured extraction, and multi-resume profile editing will be implemented here."
            />
          }
        />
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
        <Route
          path="/settings"
          element={
            <UpcomingModulePage
              title="Account, Profile & Job Preferences"
              phase="Phases 2 & 4"
              description="Authentication, professional profile editor, and job search preference rules will be implemented here."
            />
          }
        />
      </Routes>
    </AppShell>
  );
}
