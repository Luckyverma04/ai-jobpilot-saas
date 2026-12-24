import { track } from '@/utils/track';
import { forwardRef, useEffect, useState, type ComponentPropsWithoutRef } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BadgeCheck,
  Compass,
  FileCheck2,
  FileSearch,
  Globe2,
  MessagesSquare,
  Search,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { BASE_PLAN_CATALOG, INR_AMOUNTS_PAISE, TRIAL_CREDITS } from '@jobpilot/shared';
import { Brand } from '@/components/Brand';
import { LegalLinks } from '@/components/LegalLinks';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/Loader';
import { loadAuthPage } from '@/routes/preload';
import { SceneArt } from '@/components/layout/PageBackground';
import { sample } from '@/demo/fixtures';
import { cn } from '@/utils/cn';

const guides: ReadonlyArray<readonly [string, string]> = [
  [
    'Where do I start?',
    'Complete your profile, upload your resume and set your job preferences. Open Jobs to run your first search.',
  ],
  [
    'How do I compare roles?',
    'Open Matches and choose a role. Check the skills that support your score and review any gaps before applying.',
  ],
  [
    'How do I prepare for an interview?',
    'In Interview, choose a saved job or practice with the question library. Prepare one concrete example for each skill.',
  ],
  [
    'Can I try this without an account?',
    'Yes. The demo uses fictional data. You can explore four views without uploading a resume.',
  ],
  [
    'Will I be charged?',
    'Live payments are disabled. Prices describe the plans and no payment is collected here.',
  ],
];

export type FaqItem = { q: string; a: string };

export const FAQ: readonly FaqItem[] = [
  {
    q: 'What is free?',
    // source: packages/shared/src/billing.ts (BASE_PLAN_CATALOG.FREE) & frontend/src/pages/legal/TermsPage.tsx (Payments)
    a: `The Free plan includes job browsing, plan-based match runs (${BASE_PLAN_CATALOG.FREE.quickSearchesPerDay} quick searches and ${BASE_PLAN_CATALOG.FREE.matchRunsPerDay} match runs per day, up to ${BASE_PLAN_CATALOG.FREE.maxJobsPerMatchRun} jobs per run), ${BASE_PLAN_CATALOG.FREE.maxResumes} stored CV, up to ${BASE_PLAN_CATALOG.FREE.maxSavedJobs} saved jobs and ${BASE_PLAN_CATALOG.FREE.monthlyAiCredits} monthly AI credits. Pro and Scale tiers are shown as a preview; live payments are not enabled.`,
  },
  {
    q: 'Where do the jobs come from?',
    // source: backend/src/modules/job-sources/connectors.ts & frontend/src/pages/JobsPage.tsx
    a: 'Listings are fetched from supported public job APIs and public company career boards (for example Greenhouse, Lever, Ashby and Remotive). Every job card names its source, and Apply opens the original external listing.',
  },
  {
    q: 'Does JobPilot apply for me?',
    // source: frontend/src/pages/legal/TermsPage.tsx ("The service") & backend/src/modules/automation/killSwitch.ts
    a: 'No. JobPilot does not apply for you — automatic applying is off, and you decide whether to submit on the employer’s original page.',
  },
  {
    q: 'How is the match score worked out?',
    // source: packages/shared/src/matching.ts (ScoreBreakdownSchema) & backend/src/modules/matching/engine.ts
    a: 'Built-in matching scores six dimensions from your CV and preferences: skills, role title fit, experience level, location, salary alignment and listing recency. Optional AI evidence review only runs if you grant AI consent and an approved provider is configured.',
  },
  {
    q: 'What happens to my CV with AI?',
    // source: frontend/src/components/privacy/AiPrivacySettings.tsx
    a: 'Your CV, profile and derived skills count as personal data. Free-tier AI services are never used for personal data; it is sent only to an administrator-approved provider with recorded data-handling terms while your AI consent switch in Settings is on, with contact details stripped first, but the rest can still identify you. You can withdraw consent at any time. Without consent, features use built-in rules.',
  },
  {
    q: 'How do I download or delete my data?',
    // source: frontend/src/pages/legal/PrivacyPage.tsx ("Your choices and rights") & frontend/src/pages/ProfilePage.tsx
    a: 'Open Settings to use “Download my data” for a JSON export of your account records, or “Delete account” to erase your personal data and uploaded files. Billing and audit records are kept.',
  },
  {
    q: 'Is it for India?',
    // source: packages/shared/src/billing.ts (INR_AMOUNTS_PAISE) & backend/src/modules/jobs/priority.ts (ranking()) & backend/src/modules/matching/engine.ts (location preference)
    a: 'Yes. Plan prices are shown in INR, job search ranks roles in Indian cities higher, and remote roles open to India are tagged. You can also set India or Indian cities as your location preference.',
  },
  {
    q: 'What are trial credits?',
    // source: packages/shared/src/billing.ts (TRIAL_CREDITS) & backend/src/modules/billing/ledger.ts
    a: `New accounts get ${TRIAL_CREDITS.amount} trial AI credits when they verify their email (accounts that existed before this launch are not eligible). They can be spent on AI actions such as CV tailoring, match reviews and interview practice, which need your AI consent. Unused trial credits expire ${TRIAL_CREDITS.days} days after they are granted.`,
  },
  {
    q: 'Is JobPilot still in early access?',
    // source: frontend/src/pages/legal/TermsPage.tsx (The service, Payments) & frontend/src/pages/legal/ContactPage.tsx
    a: 'Yes. JobPilot is in early access, so features and allowances may change. Paid plans are only a preview and no payment is collected. Use the Contact page to reach us.',
  },
];

function Answers({ search = false }) {
  const [term, setTerm] = useState('');
  const allEntries: ReadonlyArray<readonly [string, string]> = search
    ? [...guides, ...FAQ.map((item) => [item.q, item.a] as const)]
    : FAQ.map((item) => [item.q, item.a] as const);
  const results = allEntries.filter((pair) =>
    pair.join(' ').toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <section id="faq" className="mx-auto max-w-3xl">
      <h2 className="font-display text-3xl font-bold sm:text-4xl">
        {search ? 'Search the guides' : 'Frequently asked questions'}
      </h2>
      {search && (
        <label className="mt-6 block text-sm font-medium">
          Search help
          <span className="relative mt-1.5 block">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              className="field !mt-0 h-12 rounded-xl pl-10 text-base"
              type="search"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
          </span>
        </label>
      )}
      {!results.length && (
        <p role="status" className="mt-6 text-muted-foreground">
          No guides found. Try “resume” or “interview”.
        </p>
      )}
      <div className="mt-6 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card/80 shadow-[var(--panel-shadow)]">
        {results.map(([q, a]) => (
          <details key={q} className="group px-5 py-1 open:bg-accent/40">
            <summary className="flex min-h-[3.25rem] cursor-pointer list-none items-center justify-between gap-4 font-semibold [&::-webkit-details-marker]:hidden">
              {q}
              <span
                aria-hidden="true"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-border text-muted-foreground transition-transform duration-200 group-open:rotate-45"
              >
                +
              </span>
            </summary>
            <p className="max-w-[68ch] pb-4 leading-relaxed text-muted-foreground">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Tour() {
  const [index, set] = useState(0);
  const item = sample[index]!;
  return (
    <section className="mx-auto max-w-4xl">
      <p className="inline-flex items-center gap-2 rounded-full border border-beacon/40 bg-beacon/10 px-3 py-1 text-sm font-medium text-foreground">
        <span className="h-2 w-2 rounded-full bg-beacon" aria-hidden="true" />
        Read-only · All people and companies are fictional
      </p>
      <h1 className="fd-hero-title mt-5 !text-[clamp(2.5rem,6vw,4.5rem)]">Explore JobPilot</h1>
      <p className="mt-3 text-lg text-muted-foreground">
        Demo data –{' '}
        <AuthLink to="/signup" className="font-semibold text-primary underline-offset-4 hover:underline">
          sign up to use your own
        </AuthLink>
      </p>
      <div className="my-8 flex flex-wrap gap-2" role="group" aria-label="Demo views">
        {sample.map((s, i) => (
          <Button
            key={s.name}
            aria-pressed={index === i}
            variant={index === i ? 'default' : 'outline'}
            onClick={() => set(i)}
          >
            {s.name}
          </Button>
        ))}
      </div>
      <article
        aria-live="polite"
        className="fd-beam fd-surface overflow-hidden p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-bold sm:text-3xl">{item.title}</h2>
            <p className="mt-1 text-muted-foreground">{item.detail}</p>
          </div>
          <strong className="font-display text-5xl font-bold tracking-tight text-primary">
            {item.metric}
          </strong>
        </div>
        <ul className="mt-6 grid gap-2">
          {item.rows.map((r) => (
            <li
              key={r}
              className="flex items-start gap-3 rounded-xl border border-border bg-background/60 px-4 py-3"
            >
              <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-runway" aria-hidden="true" />
              {r}
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
}

/** Composed product preview — every value here is a labelled, fictional example. */
function HeroPreview() {
  return (
    <div className="relative mx-auto w-full max-w-[34rem] lg:mx-0" aria-label="Fictional product preview" role="img">
      <div className="fd-beam fd-glass relative rounded-3xl p-5 shadow-[var(--lift-shadow)] sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">Paper Kite Labs · Remote</p>
            <p className="font-display text-xl font-bold">Frontend developer</p>
          </div>
          <div className="fd-ring h-20 w-20" data-tone="strong" style={{ ['--value' as string]: 86 }}>
            <span className="font-display text-sm font-bold">Strong</span>
          </div>
        </div>
        <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-runway/12 px-2.5 py-1 text-xs font-semibold text-runway ring-1 ring-runway/30">
          <span className="h-1.5 w-1.5 rounded-full bg-runway" /> Strong match
        </span>
        <div className="mt-5 space-y-3">
          {(
            [
              ['React', 92, 'strong'],
              ['TypeScript', 84, 'strong'],
              ['Browser testing', 38, 'weak'],
            ] as const
          ).map(([skill, v, tone]) => (
            <div key={skill}>
              <div className="flex justify-between text-sm">
                <span className="font-medium">{skill}</span>
                <span className="text-muted-foreground">{tone === 'weak' ? 'Gap to review' : 'Evidence found'}</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn('h-full rounded-full', tone === 'weak' ? 'bg-beacon' : 'bg-gradient-to-r from-primary to-runway')}
                  style={{ width: `${v}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="fd-float fd-glass absolute -bottom-10 -left-4 hidden w-60 rounded-2xl p-4 shadow-[var(--lift-shadow)] sm:block lg:-left-14">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <FileSearch className="h-4 w-4 text-primary" aria-hidden="true" /> Resume evidence
        </p>
        <p className="mt-2 text-sm text-muted-foreground">“Built an accessible job-search form in React and TypeScript.”</p>
      </div>
      <div className="fd-float-slow fd-glass absolute -right-3 -top-8 hidden rounded-2xl px-4 py-3 shadow-[var(--lift-shadow)] sm:block lg:-right-10">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <MessagesSquare className="h-4 w-4 text-aurora" aria-hidden="true" /> Next practice question
        </p>
        <span className="fd-thinking mt-2 !py-1.5" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      </div>
      <p className="mt-14 text-center text-xs text-muted-foreground sm:mt-16 lg:text-left">
        Fictional example
      </p>
    </div>
  );
}

const HOW_STEPS = [
  {
    title: 'Upload your CV',
    detail: 'Add a PDF or DOCX resume to extract your skills and work history.',
  },
  {
    title: 'Set target roles and city',
    detail: 'Pick your target titles, preferred cities, remote choice and experience level.',
  },
  {
    title: 'See your matches, then tailor and prepare',
    detail: 'Review ranked matches, tailor your CV to a job, and practise relevant questions.',
  },
] as const;

const FEATURES = [
  {
    icon: Compass,
    title: 'Matches with skill evidence',
    detail: 'Compare job requirements against your CV to see which skills you can prove and which gaps to close.',
    span: 'lg:col-span-2',
  },
  {
    icon: Globe2,
    title: 'Source shown on every job',
    detail: 'Every listing names the public job API or company board it came from and opens the original post.',
    span: '',
  },
  {
    icon: FileCheck2,
    title: 'Tailor your CV for each job',
    detail: 'Check missing keywords and refine resume bullets grounded in your real experience.',
    span: '',
  },
  {
    icon: MessagesSquare,
    title: 'Practise for a specific job',
    detail: 'Rehearse role-specific questions and structured mock turns tied to your CV and projects.',
    span: 'lg:col-span-2',
  },
] as const;

const NON_FEATURES = [
  'It never applies for you: automatic applying is off, and you submit each application yourself on the employer’s site.',
  'No guarantee of interviews, callbacks or job offers.',
  'No free-tier AI on your personal data; AI on your CV or answers runs only with your explicit consent.',
  'Payments are not live yet — plans shown below are a preview and no money is collected.',
] as const;

function Cover() {
  return (
    <>
      <section className="grid items-center gap-16 pb-10 pt-4 lg:grid-cols-[1.1fr_1fr] lg:gap-10 lg:pt-10">
        <div className="fd-enter">
          <p className="inline-flex items-center gap-2 rounded-full border border-border bg-card/70 px-3 py-1 text-sm font-medium text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5 text-aurora" aria-hidden="true" />
            AI career workspace
          </p>
          <h1 className="fd-hero-title fd-ink-gradient mt-6">
            Find the fit.
            <br />
            Make your case.
          </h1>
          <p className="mt-6 max-w-[46ch] text-lg leading-relaxed text-muted-foreground">
            JobPilot compares roles with your CV, shows the skills you can prove and the ones
            you’re missing, then helps you tailor your CV and prepare.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild size="lg" variant="ai" className="h-12 rounded-2xl px-6 text-base">
              <AuthLink to="/signup">
                Get started free <ArrowRight size={18} />
              </AuthLink>
            </Button>
            <Button asChild variant="outline" size="lg" className="h-12 rounded-2xl px-6 text-base">
              <Link to="/demo">Explore demo</Link>
            </Button>
          </div>
          <p className="mt-5 text-sm text-muted-foreground">
            Free plan, no card needed. Verified new accounts get {TRIAL_CREDITS.amount} trial AI
            credits for {TRIAL_CREDITS.days} days.
          </p>
        </div>
        <HeroPreview />
      </section>

      <section aria-labelledby="how" className="relative">
        <h2 id="how" className="font-display text-3xl font-bold sm:text-4xl">
          How it works
        </h2>
        <ol className="relative mt-10 grid gap-6 md:grid-cols-3">
          <svg
            aria-hidden="true"
            className="absolute left-0 right-0 top-6 hidden h-6 w-full md:block"
            viewBox="0 0 100 10"
            preserveAspectRatio="none"
          >
            <path d="M 8 5 C 30 0, 40 10, 50 5 S 75 0, 92 5" fill="none" stroke="var(--primary)" strokeOpacity=".4" strokeDasharray="0.6 1.6" vectorEffect="non-scaling-stroke" strokeWidth="1.5" className="fd-route" />
          </svg>
          {HOW_STEPS.map(({ title, detail }, i) => (
            <li key={title} className="relative">
              <span className="relative z-10 grid h-12 w-12 place-items-center rounded-2xl bg-card font-display text-lg font-bold text-primary shadow-[var(--panel-shadow)] ring-1 ring-border">
                {i + 1}
              </span>
              <p className="mt-4 font-display text-xl font-semibold">{title}</p>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{detail}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="features-title" className="grid gap-4 lg:grid-cols-3">
        <h2 id="features-title" className="sr-only">
          Features
        </h2>
        {FEATURES.map(({ icon: Icon, title, detail, span }) => (
          <article key={title} className={cn('fd-surface fd-lift relative overflow-hidden p-6 sm:p-7', span)}>
            <span className="fd-icon-tile grid h-11 w-11 place-items-center rounded-xl">
              <Icon className="h-5 w-5" aria-hidden="true" />
            </span>
            <h3 className="mt-5 font-display text-xl font-bold">{title}</h3>
            <p className="mt-2 max-w-[48ch] leading-relaxed text-muted-foreground">{detail}</p>
          </article>
        ))}
      </section>

      <section
        aria-labelledby="does-not-do"
        className="fd-surface rounded-3xl border border-border p-6 sm:p-8"
      >
        <div className="flex items-center gap-3">
          <span className="fd-icon-tile grid h-10 w-10 place-items-center rounded-xl">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
          <h2 id="does-not-do" className="font-display text-2xl font-bold sm:text-3xl">
            What JobPilot does not do
          </h2>
        </div>
        <ul className="mt-5 grid gap-3 sm:grid-cols-2">
          {NON_FEATURES.map((item) => (
            <li
              key={item}
              className="rounded-xl border border-border bg-background/60 px-4 py-3 text-sm leading-relaxed text-muted-foreground"
            >
              {item}
            </li>
          ))}
        </ul>
      </section>

      <section id="pricing" aria-labelledby="pricing-title">
        <h2 id="pricing-title" className="font-display text-3xl font-bold sm:text-4xl">
          Monthly plans
        </h2>
        <p className="mt-2 text-muted-foreground">Preview only. Live payments are disabled.</p>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {(['FREE', 'PRO', 'SCALE'] as const).map((planKey) => {
            const tier = BASE_PLAN_CATALOG[planKey];
            const inrMonthly = planKey === 'FREE' ? 0 : INR_AMOUNTS_PAISE[planKey] / 100;
            return (
              <article
                key={planKey}
                className={cn(
                  'fd-surface flex flex-col p-6 sm:p-7',
                  planKey === 'PRO' && 'fd-beam md:-translate-y-2',
                )}
              >
                <h3>
                  <span className="block text-sm font-semibold text-primary">{tier.name}</span>{' '}
                  <span className="mt-1 block font-display text-3xl font-bold">
                    ₹{inrMonthly.toLocaleString('en-IN')} / month
                  </span>
                </h3>
                <p className="mt-2 text-sm text-muted-foreground">{tier.tagline}</p>
                <ul className="mt-5 space-y-2 text-sm text-muted-foreground">
                  {tier.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-runway" aria-hidden="true" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </section>

      <Answers />

      <section
        aria-labelledby="closing-cta"
        className="fd-surface rounded-3xl border border-border p-6 text-center sm:p-10"
      >
        <h2 id="closing-cta" className="font-display text-3xl font-bold sm:text-4xl">
          Ready to check your fit?
        </h2>
        <p className="mx-auto mt-3 max-w-[52ch] text-muted-foreground">
          Upload your CV to see job matches with skill evidence, or try the read-only demo first.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button asChild size="lg" variant="ai" className="h-12 rounded-2xl px-6 text-base">
            <AuthLink to="/signup">
              Get started free <ArrowRight size={18} />
            </AuthLink>
          </Button>
          <Button asChild variant="outline" size="lg" className="h-12 rounded-2xl px-6 text-base">
            <Link to="/demo">Explore demo</Link>
          </Button>
        </div>
      </section>
    </>
  );
}

const preloadAuth = () => void loadAuthPage().catch(() => {});
/** Sign-in / sign-up link: fetches the page on hover or focus and shows a spinner the moment it is
 * clicked, so the visitor always sees a response even on a slow connection. */
const AuthLink = forwardRef<HTMLAnchorElement, ComponentPropsWithoutRef<typeof Link>>(
  function AuthLink({ children, onClick, ...props }, ref) {
    const [pending, setPending] = useState(false);
    return (
      <Link
        ref={ref}
        {...props}
        aria-busy={pending || undefined}
        onPointerEnter={preloadAuth}
        onFocus={preloadAuth}
        onTouchStart={preloadAuth}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey)
            setPending(true);
        }}
      >
        {pending && <Spinner />}
        {children}
      </Link>
    );
  },
);

export default function Public({ page }: { page: 'landing' | 'help' | 'demo' }) {
  useEffect(() => track('view', { page }), [page]);
  // Fetch the sign-in page while the visitor reads, so the click opens it at once.
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 1200));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const id = idle(preloadAuth);
    return () => cancel(id);
  }, []);
  return (
    <div className="fd-public text-foreground">
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[56rem] overflow-hidden">
        <div className="fd-theme-art absolute inset-0" />
        <div className="fd-dot-grid absolute inset-0" />
        <SceneArt variant="landing" className="absolute inset-0 h-full w-full" />
        <div className="absolute inset-x-0 bottom-0 h-48 bg-gradient-to-b from-transparent to-background" />
      </div>
      <a href="#content" className="sr-only focus:not-sr-only">
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/70">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/" className="rounded-lg">
            <Brand />
          </Link>
          <nav aria-label="Public" className="flex items-center gap-1 text-sm font-medium sm:gap-2">
            <Link to="/help" className="inline-flex min-h-[44px] items-center rounded-lg px-3 hover:bg-accent">
              Help
            </Link>
            <AuthLink to="/login" className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 hover:bg-accent">
              Sign in
            </AuthLink>
          </nav>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="mx-auto max-w-6xl space-y-24 px-4 py-12 sm:px-6 sm:py-16 lg:space-y-32">
        {page === 'landing' ? (
          <Cover />
        ) : page === 'demo' ? (
          <Tour />
        ) : (
          <div className="mx-auto max-w-3xl">
            <h1 className="fd-hero-title mb-10 !text-[clamp(2.5rem,6vw,4.5rem)]">Help center</h1>
            <Answers search />
          </div>
        )}
      </main>
      <footer className="border-t border-border/70">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-8 text-sm sm:px-6">
          <span className="font-semibold">AI JobPilot</span>
          <div className="flex gap-1">
            <Link to="/demo" className="inline-flex min-h-[44px] items-center rounded-lg px-3 hover:bg-accent">
              Demo
            </Link>
            <Link to="/help" className="inline-flex min-h-[44px] items-center rounded-lg px-3 hover:bg-accent">
              Help center
            </Link>
          </div>
          <LegalLinks className="w-full" />
        </div>
      </footer>
    </div>
  );
}
