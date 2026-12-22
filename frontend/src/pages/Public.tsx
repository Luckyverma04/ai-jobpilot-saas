import { track } from '@/utils/track';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Compass, FileSearch, MessagesSquare, MapPinned } from 'lucide-react';
import { INR_AMOUNTS_PAISE } from '@jobpilot/shared';
import { Brand } from '@/components/Brand';
import { Button } from '@/components/ui/button';
import { sample } from '@/demo/fixtures';

const guides = [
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
function Answers({ search = false }) {
  const [term, setTerm] = useState('');
  const results = guides.filter((pair) =>
    pair.join(' ').toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <section className="guide">
      <h2>{search ? 'Search the guides' : 'Common questions'}</h2>
      {search && (
        <label>
          Search help
          <input
            className="field"
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </label>
      )}
      {!results.length && <p role="status">No guides found. Try “resume” or “interview”.</p>}
      {results.map(([q, a]) => (
        <details key={q}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </section>
  );
}
function Tour() {
  const [index, set] = useState(0);
  const item = sample[index]!;
  return (
    <section>
      <p className="stamp">Read-only · All people and companies are fictional</p>
      <h1>Explore JobPilot</h1>
      <p>
        Demo data – <Link to="/signup">sign up to use your own</Link>
      </p>
      <div className="my-6 flex flex-wrap gap-2">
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
      <article aria-live="polite">
        <strong className="metric">{item.metric}</strong>
        <h2>{item.title}</h2>
        <p>{item.detail}</p>
        <ul>
          {item.rows.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </article>
    </section>
  );
}
function Cover() {
  return (
    <>
      <section className="cover">
        <div>
          <p className="stamp">AI JobPilot / Career workspace</p>
          <h1>
            Find the fit.
            <br />
            <em>Make your case.</em>
          </h1>
          <p>
            Compare openings with your resume, see which skills you can prove and rehearse the
            questions that matter.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link to="/signup">
                Get started free <ArrowRight size={18} />
              </Link>
            </Button>
            <Button asChild variant="outline" size="lg">
              <Link to="/demo">Explore demo</Link>
            </Button>
          </div>
        </div>
        <article className="ticket">
          <span className="stamp">Sample match / 01</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 320 128"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M0 106H320M0 66H320M0 26H320" opacity=".15" />
            <path strokeDasharray="5 5" d="M15 104C78 104 70 30 145 64S231 26 293 19" />
            <circle cx="15" cy="104" r="6" />
            <circle cx="145" cy="64" r="6" />
            <path fill="var(--marker)" d="M267 17 309 9 290 47 286 26Z" />
          </svg>
          <strong className="metric">86%</strong>
          <h2>Frontend developer</h2>
          <p>Paper Kite Labs · Fictional example</p>
          <ul>
            <li>Matched · React, TypeScript</li>
            <li>Review · Browser testing</li>
          </ul>
        </article>
      </section>
      <section>
        <h2>How it works</h2>
        <ol className="tiles">
          {['Upload your resume', 'Compare job matches', 'Practice your interview'].map((s, i) => (
            <li key={s}>
              <span className="stamp">0{i + 1} / </span>
              {s}
            </li>
          ))}
        </ol>
      </section>
      <section className="tiles features">
        {(
          [
            [Compass, 'Job matching', 'Compare requirements against the skills in your resume.'],
            [
              FileSearch,
              'Resume intelligence',
              'Trace each skill back to evidence from your work.',
            ],
            [MessagesSquare, 'Interview prep', 'Rehearse questions tied to a specific role.'],
            [MapPinned, 'Career agent', 'Plan your next step across jobs and applications.'],
          ] as const
        ).map(([Icon, title, detail]) => (
          <article key={title}>
            <Icon aria-hidden="true" />
            <h3>{title}</h3>
            <p>{detail}</p>
          </article>
        ))}
      </section>
      <section id="pricing">
        <h2>Monthly plans</h2>
        <p>Preview only. Live payments are disabled.</p>
        <div className="tiles mt-6">
          {(['FREE', 'PRO', 'SCALE'] as const).map((plan) => (
            <article key={plan}>
              <span className="stamp">{plan}</span>
              <h3>
                ₹{(plan === 'FREE' ? 0 : INR_AMOUNTS_PAISE[plan] / 100).toLocaleString('en-IN')} /
                month
              </h3>
            </article>
          ))}
        </div>
      </section>
      <Answers />
    </>
  );
}
export default function Public({ page }: { page: 'landing' | 'help' | 'demo' }) {
  useEffect(() => track('view', { page }), [page]);
  return (
    <div className="field-guide">
      <a href="#content" className="sr-only focus:not-sr-only">
        Skip to content
      </a>
      <header>
        <Link to="/">
          <Brand />
        </Link>
        <nav aria-label="Public">
          <Link to="/help">Help</Link>
          <Link to="/login">Sign in</Link>
        </nav>
      </header>
      <main id="content" tabIndex={-1}>
        {page === 'landing' ? (
          <Cover />
        ) : page === 'demo' ? (
          <Tour />
        ) : (
          <>
            <h1>Help center</h1>
            <Answers search />
          </>
        )}
      </main>
      <footer>
        AI JobPilot<Link to="/demo">Demo</Link>
        <Link to="/help">Help center</Link>
      </footer>
    </div>
  );
}
