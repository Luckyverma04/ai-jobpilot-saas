/**
 * Optional error monitoring. Without VITE_SENTRY_DSN nothing is loaded: the Sentry chunk is not
 * even part of the build. This file is all that the main bundle carries.
 */
type Report = (error: unknown) => void;
let loading: Promise<Report> | null = null;

export function startMonitoring(load: () => Promise<Report>): void {
  try {
    loading = load();
    loading.catch(() => {});
  } catch {
    loading = null;
  }
}

/** Does nothing when monitoring is off. Never throws. */
export function reportError(error: unknown): void {
  void loading?.then((report) => report(error)).catch(() => {});
}
