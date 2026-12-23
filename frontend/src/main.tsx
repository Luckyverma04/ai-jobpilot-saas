import { ErrorBoundary } from './components/ErrorBoundary';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import './workspace.css';
import './styles/flightdeck.css';
import { canonicalSite } from './api/site';
import { startMonitoring } from './monitoring/report';

// Resolve production deployment aliases before any session or email request.
const site = canonicalSite(window.location.origin, import.meta.env.VITE_JOBPILOT_PRODUCTION === 'yes');
if (site) {
  const { pathname, search, hash } = window.location;
  window.location.replace(site + pathname + search + hash);
} else {
  const rootElement = document.getElementById('root');
  if (!rootElement) {
    throw new Error('Root element #root not found');
  }

  // Written inline so that a build without a DSN drops the Sentry chunk altogether.
  if (import.meta.env.VITE_SENTRY_DSN) {
    startMonitoring(async () =>
      (await import('./monitoring/sentry')).startSentry(import.meta.env.VITE_SENTRY_DSN!),
    );
  }

  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
