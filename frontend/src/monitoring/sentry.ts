/** Loaded on demand, and only when a DSN is configured. */
import { scrubEvent } from '@jobpilot/shared/monitoring';
import {
  captureException,
  dedupeIntegration,
  globalHandlersIntegration,
  init,
  type BrowserOptions,
} from '@sentry/react';

export function startSentry(dsn: string, transport?: BrowserOptions['transport']) {
  init({
    dsn,
    ...(transport ? { transport } : {}),
    // Only uncaught errors and our own reports: no replay, tracing, sessions or breadcrumbs.
    defaultIntegrations: false,
    integrations: [globalHandlersIntegration(), dedupeIntegration()],
    maxBreadcrumbs: 0,
    sendClientReports: false,
    tracesSampleRate: 0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    environment: import.meta.env.MODE,
    // The page path only; scrubEvent removes anything that looks like an identifier from it.
    beforeSend: (event) => scrubEvent({ ...event, request: { url: window.location.pathname } }),
    beforeBreadcrumb: () => null,
  });
  return (error: unknown) => {
    captureException(error);
  };
}
