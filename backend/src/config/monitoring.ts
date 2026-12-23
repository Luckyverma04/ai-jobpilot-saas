/**
 * Optional error monitoring (Sentry). Nothing is loaded or sent unless SENTRY_DSN is set.
 *
 * A private client is used instead of Sentry.init(): no default integrations, no HTTP or
 * console instrumentation, no breadcrumbs, no sessions and no global handlers.
 */
import { scrubEvent } from '@jobpilot/shared/monitoring';
import type { NodeClient, Scope } from '@sentry/node';
import { minimizeText } from '../modules/ai/minimize.js';
import { env } from './env.js';
import { logger } from './logger.js';

type Options = ConstructorParameters<typeof NodeClient>[0];
type Monitor = { client: NodeClient; scope: Scope };

let monitor: Promise<Monitor | null> | null = null;
let reporting = false;

async function load(dsn: string, transport: Options['transport'] | undefined): Promise<Monitor> {
  const Sentry = await import('@sentry/node');
  const client = new Sentry.NodeClient({
    dsn,
    transport: transport ?? Sentry.makeNodeTransport,
    stackParser: Sentry.defaultStackParser,
    integrations: [],
    enableRuntimeChannelInjection: false,
    includeServerName: false,
    sendClientReports: false,
    tracesSampleRate: 0,
    maxBreadcrumbs: 0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    environment: env.NODE_ENV,
    beforeSend: (event) => scrubEvent(event, minimizeText),
    beforeBreadcrumb: () => null,
  });
  const scope = new Sentry.Scope();
  scope.setClient(client);
  client.init();
  return { client, scope };
}

/** Safe to call more than once. Never throws and never delays startup. */
export function initMonitoring(
  overrides: { dsn?: string; transport?: Options['transport'] } = {},
): Promise<unknown> {
  const dsn = overrides.dsn ?? env.SENTRY_DSN;
  // Tests may only report through a transport they supply themselves.
  if (!dsn || (env.NODE_ENV === 'test' && !overrides.transport)) return Promise.resolve(null);
  monitor ??= load(dsn, overrides.transport).catch(() => {
    logger.warn('Error monitoring could not start');
    return null;
  });
  return monitor;
}

/** Keeps a serverless function alive until background work ends, without delaying the response. */
export function keepAlive(work: Promise<unknown>): void {
  const settled = work.catch(() => {});
  try {
    const context = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as
      | { get?: () => { waitUntil?: (promise: Promise<unknown>) => void } | undefined }
      | undefined;
    context?.get?.()?.waitUntil?.(settled);
  } catch {
    /* Not running on Vercel. */
  }
}

/** Reports an unexpected error. Never throws, and a failure here is never itself reported. */
export function captureError(
  error: unknown,
  details: { requestId?: string; method?: string; path?: string; route?: string } = {},
): void {
  if (!monitor || reporting) return;
  keepAlive(
    monitor.then(async (loaded) => {
      if (!loaded) return;
      reporting = true;
      try {
        const scope = loaded.scope.clone();
        if (details.requestId) scope.setTag('requestId', details.requestId);
        if (details.route) scope.setTag('route', details.route);
        if (details.path)
          scope.addEventProcessor((event) => ({
            ...event,
            request: { method: details.method, url: details.path },
          }));
        scope.captureException(error);
      } finally {
        reporting = false;
      }
      await loaded.client.flush(2000);
    }),
  );
}

export async function closeMonitoring(): Promise<void> {
  const current = monitor;
  monitor = null;
  await current?.then((loaded) => loaded?.client.close(2000)).catch(() => {});
}
