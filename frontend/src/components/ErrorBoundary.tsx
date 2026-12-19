import { Component, type ReactNode } from 'react';
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main
        role="alert"
        className="mx-auto mt-20 max-w-md space-y-4 rounded-2xl border border-rose-200 bg-white p-8 shadow-xl"
      >
        <h1 className="text-xl font-bold">This page could not load</h1>
        <p>
          Reload the page or return to your dashboard. Check recent activity before repeating an
          action.
        </p>
        <div className="flex gap-4">
          <button
            className="rounded-lg bg-primary px-4 py-2 text-white"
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
