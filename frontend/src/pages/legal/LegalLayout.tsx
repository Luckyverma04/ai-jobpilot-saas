import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { LegalDetails } from '@jobpilot/shared';
import { Brand } from '@/components/Brand';
import { LegalLinks } from '@/components/LegalLinks';
import { SITE_URL } from '@/config/site';

export function LegalLayout({
  title,
  legal,
  children,
}: {
  title: string;
  legal: LegalDetails;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  // Each legal page is its own canonical URL, not a copy of the home page.
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) return;
    const before = link.href;
    link.href = SITE_URL + pathname;
    return () => {
      link.href = before;
    };
  }, [pathname]);
  useEffect(() => {
    const before = document.title;
    document.title = title + ' — ' + legal.productName;
    document.documentElement.scrollTop = 0;
    return () => {
      document.title = before;
    };
  }, [title, legal.productName]);
  return (
    <div className="fd-public min-h-screen text-foreground">
      <a href="#content" className="sr-only focus:not-sr-only">
        Skip to content
      </a>
      <header className="border-b border-border/60">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/" className="rounded-lg">
            <Brand />
          </Link>
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-medium hover:bg-accent"
          >
            Back to JobPilot
          </Link>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        {legal.reviewStatus !== 'APPROVED' && (
          <p
            role="note"
            className="mb-6 rounded-xl border border-beacon/40 bg-beacon/10 px-4 py-3 text-sm font-medium"
          >
            This policy is a draft pending legal review.
          </p>
        )}
        <h1 className="font-display text-4xl font-bold">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Last updated {legal.lastUpdated} · Version {legal.version}
        </p>
        <div className="mt-8 space-y-8 leading-relaxed">{children}</div>
      </main>
      <footer className="border-t border-border/70">
        <LegalLinks className="mx-auto max-w-3xl px-4 py-6 sm:px-6" />
      </footer>
    </div>
  );
}

export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="font-display text-2xl font-bold">{title}</h2>
      {children}
    </section>
  );
}

export function Points({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

export function Mail({ address }: { address: string }) {
  return (
    <a className="text-primary underline underline-offset-4" href={'mailto:' + address}>
      {address}
    </a>
  );
}
