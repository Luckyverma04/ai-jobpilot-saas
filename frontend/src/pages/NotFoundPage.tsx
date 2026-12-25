import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Brand } from '@/components/Brand';

/**
 * Unknown addresses. The site serves the app shell for every path with status 200, so this page
 * tells search engines not to index it: otherwise every typo would count as a copy of the home page.
 */
export default function NotFoundPage() {
  useEffect(() => {
    const before = document.title;
    document.title = 'Page not found — AI JobPilot';
    // index.html already has a robots tag ("index, follow"): change that one rather than add a
    // second, conflicting tag, and put it back when the visitor moves on.
    const existing = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    const meta = existing ?? document.head.appendChild(document.createElement('meta'));
    const previous = existing?.content;
    meta.name = 'robots';
    meta.content = 'noindex';
    return () => {
      document.title = before;
      if (previous === undefined) meta.remove();
      else meta.content = previous;
    };
  }, []);
  return (
    <div className="fd-public min-h-screen text-foreground">
      <header className="border-b border-border/60">
        <div className="mx-auto flex h-16 max-w-3xl items-center px-4 sm:px-6">
          <Link to="/" className="rounded-lg">
            <Brand />
          </Link>
        </div>
      </header>
      <main id="content" className="mx-auto max-w-3xl px-4 py-16 text-center sm:px-6">
        <h1 className="font-display text-4xl font-bold">Page not found</h1>
        <p className="mt-3 text-muted-foreground">
          This page doesn&apos;t exist or has moved.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground hover:opacity-90"
          >
            Go to home
          </Link>
          <Link
            to="/jobs"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-5 text-sm font-semibold hover:bg-accent"
          >
            Browse jobs
          </Link>
        </div>
      </main>
    </div>
  );
}
