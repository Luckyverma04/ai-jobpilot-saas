import { Component, type ReactNode } from 'react';
import { reportError } from '@/monitoring/report';
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    reportError(error);
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main
        role="alert"
        className="mx-auto mt-20 max-w-md space-y-4 rounded-2xl border border-destructive/30 bg-card p-8 text-foreground shadow-xl"
      >
        <h1 className="text-xl font-bold">This page could not load</h1>
        <p className="text-sm text-muted-foreground">
          Reload the page or return to your dashboard. Check recent activity before repeating an
          action.
        </p>
        <div className="flex gap-4">
          <button
            className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
            onClick={() => window.location.reload()}
          >
            Reload page
          </button>
          <a className="self-center underline" href="/dashboard">
            Dashboard
          </a>
        </div>
      </main>
    );
  }
}
