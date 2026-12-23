import { PageError, PageLoading } from '@/components/ui/States';
import { usePracticeDefaults } from '@/components/interview/PracticePreferences';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  exercises,
  planWorkspace,
  practiceAttempt,
  studyPlan,
  type PlanRequest,
  type PlanUpdate,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Loader } from '@/components/ui/Loader';
import { Button } from '@/components/ui/button';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { useInterviewDashboard, useInterviewFeatures } from '@/components/interview/useInterview';
import { PageHeader } from '@/components/ui/PagePrimitives';

const panel = 'rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-sm space-y-4';
const field = 'field';
const link = 'font-semibold text-primary hover:underline underline-offset-4';
function Failure({
  error,
  retry,
  label = 'Retry',
}: {
  error: Error;
  retry?: () => void;
  label?: string;
}) {
  return (
    <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive">
      {error.message}{' '}
      {retry && (
        <button className={link} onClick={retry}>
          {label}
        </button>
      )}
    </div>
  );
}
function Roadmap() {
  const user = useSession();
  const qc = useQueryClient();
  const dashboard = useInterviewDashboard(true);
  const key = ['study-plan', user?.id];
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      planWorkspace.parse(await authorized('/interview/roadmap', 'GET', undefined, signal)),
  });
  const [days, setDays] = useState('7');
  const { value } = usePracticeDefaults();
  const [minutes, setMinutes] = useState<number>(value.minutes);
  const [profile, setProfile] = useState('');
  const [job, setJob] = useState('');
  const [date, setDate] = useState('');
  const [show, setShow] = useState(false);
  const [remind, setRemind] = useState<boolean>(value.reminders);
  const [filter, setFilter] = useState(false);
  const plan = query.data?.plan;
  const save = useMutation({
    mutationFn: async (input: PlanRequest | PlanUpdate) =>
      studyPlan.parse(
        await authorized('/interview/roadmap', 'profileId' in input ? 'POST' : 'PATCH', input),
      ),
    onSuccess: (result) => {
      qc.setQueryData(key, { ...query.data, plan: result });
      setShow(false);
      setFilter(false);
      void qc.invalidateQueries({ queryKey: ['study-reminder', user?.id] });
    },
  });
  const refresh = () => {
    save.reset();
    void query.refetch();
    void dashboard.refetch();
  };
  if (query.isLoading || dashboard.isLoading)
    return <Loader label="Building your study workspace…" />;
  if (query.error || dashboard.error)
    return <Failure error={(query.error ?? dashboard.error)!} retry={refresh} />;
  const profiles = dashboard.data?.profiles ?? [];
  if (!profiles.length)
    return (
      <p className={panel}>
        Start with your target role.{' '}
        <Link className={link} to="/interview">
          Create a preparation profile
        </Link>
      </p>
    );
  const finished = plan?.tasks.filter((t) => t.done).length ?? 0;
  const active = plan?.tasks.find((t) => !t.done);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <>
      {save.error && <Failure error={save.error} retry={refresh} label="Refresh" />}
      {(!plan || show) && (
        <form
          className={panel}
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending)
              save.mutate({
                profileId: profile || profiles[0]!.id,
                jobId: job || undefined,
                timezone,
                minutes,
                reminders: remind,
                version: plan?.version ?? 0,
                ...(days === 'custom'
                  ? { targetDate: date }
                  : { days: Number(days) as 3 | 7 | 14 | 30 }),
              });
          }}
        >
          <h2 className="font-bold text-lg">Plan around your interview</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              Preparation profile
              <select
                className={field}
                value={profile || profiles[0]!.id}
                onChange={(e) => setProfile(e.target.value)}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.targetRole} · {p.preferredDifficulty}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Target job
              <select className={field} value={job} onChange={(e) => setJob(e.target.value)}>
                <option value="">Use profile only</option>
                {query.data?.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.title} · {j.company}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Study period
              <select className={field} value={days} onChange={(e) => setDays(e.target.value)}>
                {[3, 7, 14, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} days
                  </option>
                ))}
                <option value="custom">Interview date</option>
              </select>
            </label>
            {days === 'custom' && (
              <label>
                Interview date (next 90 days)
                <input
                  required
                  type="date"
                  className={field}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
            )}
            <label>
              Daily minutes
              <input
                className={field}
                type="number"
                min={10}
                max={180}
                required
                value={minutes || ''}
                onChange={(e) => setMinutes(Number(e.target.value))}
              />
            </label>
          </div>
          <label className="block">
            <input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} />{' '}
            Remind me in the app when I visit Interview Prep and tasks are due.
          </label>
          <p className="text-sm text-muted-foreground">
            Uses recent feedback and job gaps. Replanning replaces this schedule and uses completed
            topics for revision.
          </p>
          <Button disabled={save.isPending}>
            {save.isPending ? 'Planning…' : plan ? 'Replace plan' : 'Build my plan'}
          </Button>
          {plan && (
            <button type="button" className={link + ' ml-4'} onClick={() => setShow(false)}>
              Cancel
            </button>
          )}
        </form>
      )}
      {plan && !show && (
        <>
          <section className={panel}>
            <div className="flex flex-wrap justify-between gap-3">
              <strong>
                {finished} of {plan.tasks.length} sessions done
              </strong>
              <span>
                Target {plan.targetDate} · {plan.timezone}
              </span>
            </div>
            <progress
              aria-label="Study progress"
              className="w-full accent-teal-600"
              value={finished}
              max={plan.tasks.length}
            />
            {active ? (
              <Link className={link + ' block'} to={active.resource}>
                Continue with {active.topic} →
              </Link>
            ) : (
              <p>Plan complete. Review any topic below.</p>
            )}
            <div className="flex flex-wrap items-center gap-4 border-t border-border/60 pt-3 text-sm">
              <button
                className={link}
                disabled={save.isPending}
                onClick={() => {
                  setRemind(plan.reminders);
                  setProfile(plan.profileId);
                  setShow(true);
                }}
              >
                Replan
              </button>
              <label className="inline-flex items-center gap-1.5 text-foreground">
                <input
                  type="checkbox"
                  disabled={save.isPending}
                  checked={plan.reminders}
                  onChange={(e) =>
                    save.mutate({
                      version: plan.version,
                      reminders: e.target.checked,
                    })
                  }
                />
                Daily in-app reminders on visit
              </label>
              <label className="inline-flex items-center gap-1.5 text-foreground">
                <input
                  type="checkbox"
                  checked={filter}
                  onChange={(e) => setFilter(e.target.checked)}
                />
                Priority topics only
              </label>
            </div>
            {save.isPending && <Loader label="Saving changes…" />}
          </section>
          {plan.tasks
            .filter((t) => !filter || t.priority === 'High')
            .map((t) => (
              <article key={t.id} className={panel}>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="rounded-full bg-primary/10 px-3 py-1 text-primary">
                    {t.date} · {t.minutes} min
                  </span>
                  {t.priority === 'High' && (
                    <span className="text-amber-800 dark:text-amber-300">High priority</span>
                  )}
                  <strong>{t.done ? 'Completed' : t.topic}</strong>
                </div>
                {t.done && <h3>{t.topic}</h3>}
                <p>{t.objective}</p>
                <p className="rounded-lg border border-border bg-muted/40 p-3">{t.question}</p>
                <div className="flex flex-wrap items-center gap-4">
                  <Link className={link} to={t.resource}>
                    Practice resources
                  </Link>
                  <Button
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate({
                        version: plan.version,
                        taskId: t.id,
                        done: !t.done,
                      })
                    }
                  >
                    {t.done ? 'Revisit' : 'Mark complete'}
                  </Button>
                  {!t.done && (
                    <form
                      className="flex flex-wrap gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        save.mutate({
                          version: plan.version,
                          taskId: t.id,
                          date: String(new FormData(e.currentTarget).get('date')),
                        });
                      }}
                    >
                      <input
                        aria-label={'New date for ' + t.topic}
                        key={t.date}
                        name="date"
                        required
                        type="date"
                        defaultValue={t.date}
                        className="border rounded p-1"
                      />
                      <button disabled={save.isPending} className={link}>
                        Reschedule
                      </button>
                    </form>
                  )}
                </div>
              </article>
            ))}
        </>
      )}
    </>
  );
}

const focuses: Record<string, string> = {
  Amazon: 'handling an unexpected spike in customer orders',
  Microsoft: 'keeping shared documents consistent across devices',
  Google: 'ranking search results with a tight latency budget',
  TCS: 'migrating a legacy client workflow safely',
  Infosys: 'modernizing a reporting service',
  Accenture: 'integrating two enterprise systems',
  Wipro: 'recovering a service after an outage',
  Deloitte: 'protecting data in a shared analytics dashboard',
  Startup: 'launching a small MVP under a tight deadline',
  'Product company': 'measuring whether a feature improves retention',
  Custom: 'shipping a product change safely',
};
function Companies() {
  const [choice, pick] = useState('Amazon');
  const [custom, setCustom] = useState('');
  const [role, setRole] = useState('Backend Developer');
  const [topic, setTopic] = useState('');
  const [note, setNote] = useState('');
  const company = choice === 'Custom' ? custom.trim() : choice;
  const goal = topic.trim() || focuses[choice];
  const target = role.trim() || 'your target role';
  const rounds = [
    [
      'HR',
      'What attracts you to ' +
        (company || 'this company') +
        ' and which experience prepares you for ' +
        target +
        '?',
      'Use a specific example from your resume.',
    ],
    [
      'Technical',
      'How would you approach ' + goal + ' as a ' + target + '?',
      'Compare two solutions and name a measurable constraint.',
    ],
    [
      'Coding',
      'Given a stream of events, find duplicate IDs within a moving time window.',
      'Discuss a queue, lookup costs and boundary tests.',
    ],
    [
      'System design',
      'Sketch an API and a data model for ' + goal + '.',
      'Explain the failure path and how to monitor it.',
    ],
    [
      'Managerial',
      'Your deadline for ' + goal + ' moves forward. What scope would you cut?',
      'Explain how you would communicate risks.',
    ],
    [
      'Behavioral',
      'Describe a disagreement about quality on a project. What did you learn?',
      'Use situation, task, action and result.',
    ],
    [
      'Role fundamentals',
      'Which ' + target + ' skill would most reduce risk while ' + goal + '?',
      'Explain a practical example, a limitation and an alternative.',
    ],
  ];
  return (
    <>
      <section className={panel}>
        <p className="font-semibold text-primary">Generated practice · Original scenarios</p>
        <p className="text-sm text-muted-foreground">
          These exercises do not describe verified past questions or hiring rounds. No company
          reports have been verified here.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label>
            Company
            <select
              className={field}
              value={choice}
              onChange={(e) => {
                pick(e.target.value);
                setNote('');
                setTopic('');
              }}
            >
              {Object.keys(focuses).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          {choice === 'Custom' && (
            <label>
              Company name
              <input
                maxLength={160}
                className={field}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            </label>
          )}
          <label>
            Role
            <input
              maxLength={120}
              className={field}
              value={role}
              onChange={(e) => setRole(e.target.value)}
            />
          </label>
          <label>
            Scenario override
            <input
              maxLength={180}
              className={field}
              placeholder={focuses[choice]}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
            />
          </label>
        </div>
        <label className="block">
          Candidate-reported experience · Unverified, temporary notes
          <textarea
            className={field}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {company && role.trim() && (
          <Link
            className={link}
            to={'/interview/mock?' + new URLSearchParams({ company, role: role.trim() })}
          >
            Start a mock for {company} →
          </Link>
        )}
      </section>
      <div className="grid gap-4 md:grid-cols-2">
        {rounds.map(([name, question, tip]) => (
          <article key={name} className={panel}>
            <h2 className="font-bold text-foreground">{name}</h2>
            <p>{question}</p>
            <details className="rounded-xl border border-border/70 bg-muted/40 p-3 text-sm">
              <summary className="cursor-pointer font-medium text-foreground">
                Answer guidance
              </summary>
              <p className="mt-2 text-muted-foreground">{tip}</p>
            </details>
          </article>
        ))}
      </div>
    </>
  );
}
function Exercise({ id, max }: { id: string; max: number }) {
  const item = exercises.find((x) => x.id === id)!;
  const user = useSession();
  const key = ['practice-attempts', user?.id, id];
  const path = '/interview/practice/' + id;
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      practiceAttempt.array().parse(await authorized(path, 'GET', undefined, signal)),
  });
  const [text, edit] = useState('');
  const [requestId, setId] = useState(() => crypto.randomUUID());
  const [layers, setLayers] = useState<string[]>([]);
  const review = useMutation({
    mutationFn: async () =>
      practiceAttempt.parse(
        await authorized(path, 'POST', {
          answer: text,
          requestId,
          exerciseId: id,
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  function change(value: string) {
    edit(value);
    setId(crypto.randomUUID());
    review.reset();
  }
  return (
    <>
      <article className={panel}>
        <h2 className="font-bold text-xl">{item.prompt}</h2>
        <p className="rounded-xl border border-primary/20 bg-primary/10 p-3 text-foreground">{item.example}</p>
        <p>{item.constraint}</p>
        <details className="rounded-xl border border-border/70 bg-muted/40 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-foreground">Hint</summary>
          <p className="mt-2 text-muted-foreground">{item.hint}</p>
        </details>
        {item.kind === 'SYSTEM_DESIGN' && (
          <section className="space-y-3 rounded-lg border border-border bg-muted/40 p-4">
            <h3>Sketch a request path</h3>
            <div className="flex flex-wrap gap-2">
              {['Gateway', 'Service', 'Queue', 'Worker', 'Cache', 'Database', 'Storage'].map(
                (x) => (
                  <button
                    key={x}
                    aria-pressed={layers.includes(x)}
                    className="rounded border border-border bg-card px-3 py-1 text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                    onClick={() =>
                      setLayers((old) =>
                        old.includes(x) ? old.filter((y) => y !== x) : [...old, x],
                      )
                    }
                  >
                    {x}
                  </button>
                ),
              )}
            </div>
            <p aria-live="polite">{['Client', ...layers].join(' → ')}</p>
            <button
              disabled={review.isPending || !layers.length}
              className={link}
              onClick={() =>
                change((text + '\n' + ['Client', ...layers].join(' → ')).trim().slice(0, max))
              }
            >
              Add path to answer
            </button>
          </section>
        )}
        <label className="block">
          {item.kind === 'CODING' ? 'Solution and complexity' : 'Architecture and trade-offs'}
          <textarea
            rows={9}
            className={field + ' font-mono'}
            maxLength={max}
            disabled={review.isPending}
            value={text}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <p className="text-sm text-muted-foreground">
          Private saved attempts. Local rubric feedback only. Code is never executed. Do not include
          secrets.
        </p>
        <Button
          disabled={review.isPending || !text.trim() || review.isSuccess}
          onClick={() => review.mutate()}
        >
          {review.isPending ? 'Reviewing…' : review.isSuccess ? 'Saved' : 'Review and save'}
        </Button>
        {review.error && <Failure error={review.error} />}
        <details className="rounded-xl border border-border/70 bg-muted/40 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-foreground">
            Solution and trade-offs
          </summary>
          <div className="mt-2 space-y-2 text-muted-foreground">
            <p>{item.solution}</p>
            <p className="font-medium text-foreground">{item.complexity}</p>
          </div>
        </details>
      </article>
      <section className={panel}>
        <h2 className="font-bold">Recent attempts · last 10</h2>
        {history.isLoading && <Loader label="Loading attempts…" />}
        {history.error && <Failure error={history.error} retry={() => void history.refetch()} />}
        {!history.data?.length && !history.isLoading && <p>No saved attempts yet.</p>}
        {history.data?.map((a) => (
          <details
            key={a.requestId}
            className="rounded-xl border border-border bg-muted/30 p-3 text-sm"
          >
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-medium text-foreground">
              <span>
                {new Date(a.createdAt).toLocaleString()} · Rubric {a.review.score}/100
              </span>
              <button
                type="button"
                className={link}
                disabled={review.isPending}
                onClick={(e) => {
                  e.preventDefault();
                  change(a.answer.slice(0, max));
                }}
              >
                Retry this answer
              </button>
            </summary>
            <div className="mt-3 space-y-2 text-xs text-muted-foreground">
              <p>
                Limited feedback based on written evidence. This does not verify correctness.
              </p>
              <pre className="whitespace-pre-wrap break-words rounded border border-border bg-card p-3 text-foreground">
                {a.answer}
              </pre>
              <div className="flex flex-wrap gap-2 py-1">
                {a.review.dimensions.map((d) => (
                  <span
                    key={d.name}
                    className={
                      'rounded-full px-2 py-0.5 text-xs ' +
                      (d.covered
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-800 dark:text-amber-300')
                    }
                  >
                    {d.name} · {d.covered ? 'mentioned' : 'review'}
                  </span>
                ))}
              </div>
              {a.review.missingConcepts.length > 0 && (
                <p>Check concepts: {a.review.missingConcepts.join(', ')}</p>
              )}
              {[
                ...a.review.strengths,
                ...a.review.incorrectClaims,
                ...a.review.suggestedImprovements,
              ].map((line, k) => (
                <p key={k}>{line}</p>
              ))}
            </div>
          </details>
        ))}
      </section>
    </>
  );
}
function Practice({ design, max }: { design: boolean; max: number }) {
  const options = exercises.filter((x) => x.kind === (design ? 'SYSTEM_DESIGN' : 'CODING'));
  const [id, pick] = useState<string>(options[0]!.id);
  return (
    <>
      <section className={panel}>
        <label className="block font-bold">
          Practice topic
          <select value={id} onChange={(e) => pick(e.target.value)} className={field}>
            {options.map((e) => (
              <option key={e.id} value={e.id}>
                {e.topic}
              </option>
            ))}
          </select>
        </label>
      </section>
      <div className="studio-panes">
        <Exercise key={id} id={id} max={max} />
      </div>
    </>
  );
}
const titles: Record<string, string> = {
  roadmap: 'Study plan',
  companies: 'Company practice',
  coding: 'Coding practice',
  'system-design': 'System design',
};
export default function PreparationPage() {
  const user = useSession();
  const mode = useLocation().pathname.split('/').filter(Boolean).at(-1)!;
  const flags = useInterviewFeatures();
  const practice = mode === 'coding' || mode === 'system-design';
  if (flags.isLoading) return <PageLoading label="Loading practice tools…" />;
  if (flags.error)
    return (
      <PageError
        title="Practice tools unavailable"
        message={flags.error.message}
        retrying={flags.isFetching}
        onRetry={() => void flags.refetch()}
      />
    );
  if (!flags.data?.prepEnabled || !user?.emailVerified || (practice && !flags.data.codingEnabled))
    return (
      <p className={panel}>
        This tool is unavailable for your account.{' '}
        <Link className={link} to="/interview">
          Back to overview
        </Link>
      </p>
    );
  return (
    <div className="space-y-6 pb-10 text-foreground">
      <InterviewSubNav />
      <PageHeader
        title={titles[mode] ?? 'Interview Preparation'}
        subtitle="Interview Copilot practice module grounded in your profile and saved history."
      />
      {practice ? (
        <Practice key={mode} design={mode === 'system-design'} max={flags.data.maxAnswerLength} />
      ) : mode === 'companies' ? (
        <Companies />
      ) : (
        <Roadmap />
      )}
    </div>
  );
}
