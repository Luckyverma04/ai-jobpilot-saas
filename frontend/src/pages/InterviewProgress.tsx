import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { z } from 'zod';
import { authorized, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Loader } from '@/components/ui/Loader';
const metric = z.number().int().min(0).max(100);
const points = z.array(z.object({ name: z.string(), score: metric }));
const evidence = z.object({
  score: metric.nullable(),
  count: z.number(),
  limited: z.number(),
  dimensions: z.array(
    z.object({ name: z.string(), score: metric, weight: z.number(), count: z.number() }),
  ),
});
const counters = z.record(z.string(), z.number());
const schema = z.object({
  version: z.string(),
  completed: z.number(),
  practiced: z.number(),
  answered: z.number(),
  average: metric.nullable(),
  topics: points,
  trend: points,
  active: z.string().nullable(),
  readiness: evidence,
  jobs: z.array(evidence.extend({ id: z.uuid() })),
  learning: z.object({
    total: z.number(),
    done: z.number(),
    next: z.object({ topic: z.string(), date: z.string() }).nullable(),
  }),
  meter: z.object({ name: z.string(), used: counters, limits: counters }),
  history: z.array(
    z.object({ id: z.uuid(), createdAt: z.string(), status: z.string(), targetRole: z.string() }),
  ),
  practice: z.array(z.object({ exerciseId: z.string(), createdAt: z.string() })),
});
const card = 'space-y-3 rounded-2xl border border-indigo-100 bg-white p-5 shadow-sm';
const link = 'font-semibold text-indigo-700 underline underline-offset-4';
const insufficient = 'Complete more practice sessions to calculate readiness.';
function Bars({ items }: { items: z.infer<typeof points> }) {
  return items.length ? (
    <ul className="space-y-3">
      {items.map(({ name, score }) => (
        <li key={name}>
          <div className="flex justify-between gap-2">
            <span className="break-all">{name}</span>
            <b>{score}%</b>
          </div>
          <progress
            aria-label={name}
            className={'w-full ' + (score < 60 ? 'accent-amber-600' : 'accent-teal-600')}
            value={score}
            max={100}
          />
        </li>
      ))}
    </ul>
  ) : (
    <p>No assessments yet.</p>
  );
}
export default function InterviewProgress({ compact = false }: { compact?: boolean }) {
  const history = useLocation().pathname.endsWith('/history');
  const user = useSession(),
    features = useInterviewFeatures();
  const enabled = !!(user?.emailVerified && features.data?.prepEnabled);
  const query = useQuery({
    queryKey: ['practice-progress', user?.id],
    enabled,
    retry: false,
    queryFn: async () => schema.parse(await authorized('/interview/analytics')),
  });
  if (!enabled)
    return compact ? null : features.isLoading ? (
      <Loader label="Loading practice…" />
    ) : (
      <p>Verified account and Interview Prep access required.</p>
    );
  const d = query.data;
  if (!d)
    return query.isError ? (
      <button disabled={query.isFetching} onClick={() => void query.refetch()}>
        Retry loading progress
      </button>
    ) : (
      <Loader label="Loading progress…" />
    );
  const { meter, learning, readiness: r } = d;
  const weak = d.topics.find((t) => t.score < 60);
  const next = (
    <section className="space-y-2 rounded-2xl bg-gradient-to-r from-indigo-800 to-violet-700 p-5 text-white">
      <h2 className="text-xl font-bold">Interview preparation</h2>
      <p>
        {learning.done} of {learning.total} study tasks complete
      </p>
      {learning.next && (
        <p>
          Next · {learning.next.date} · {learning.next.topic}
        </p>
      )}
      {weak && <p className="text-amber-100">Review {weak.name} with a worked example.</p>}
      <div className="flex flex-wrap gap-4 underline">
        <Link to={d.active ? '/interview/mock/' + d.active : '/interview/roadmap'}>
          {d.active ? 'Resume interview' : 'Open study plan'}
        </Link>
        <Link to="/interview/analytics">Review progress</Link>
      </div>
    </section>
  );
  if (compact) return next;
  const report = JSON.stringify(
    {
      method: d.version,
      readiness: r,
      completed: d.completed,
      average: d.average,
      trend: d.trend,
      completedTasks: learning.done,
    },
    null,
    2,
  );
  const labels: Record<string, string> = {
    questions: 'Generated practice questions',
    mocks: 'Standard mocks',
    weeklyAiMocks: 'AI mocks this week',
    documents: 'Stored documents',
    batches: 'AI batches',
    evaluations: 'AI evaluations',
  };
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-4 text-slate-900">
      <InterviewSubNav />
      <h1 className="text-3xl font-bold">{history ? 'Practice history' : 'Interview progress'}</h1>
      {history ? (
        <>
          <section className={card}>
            <h2 className="text-xl font-bold">Recent interviews</h2>
            {!d.history.length && (
              <Link className={link} to="/interview/mock">
                Start your first mock
              </Link>
            )}
            {d.history.map((x) => (
              <Link
                key={x.id}
                className="flex flex-wrap justify-between gap-2 border-t py-3 text-indigo-800 hover:underline"
                to={'/interview/mock/' + x.id}
              >
                {x.targetRole}
                <span>
                  {x.status} · {x.createdAt.slice(0, 10)}
                </span>
              </Link>
            ))}
          </section>
          <section className={card}>
            <h2 className="font-bold">Coding and design activity</h2>
            {!d.practice.length && <p>No attempts saved.</p>}
            {d.practice.map((x, i) => (
              <p key={i}>
                {x.exerciseId} · {x.createdAt.slice(0, 10)}
              </p>
            ))}
          </section>
        </>
      ) : (
        <>
          {next}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ['Completed mocks', d.completed],
              ['Bank questions practiced', d.practiced],
              ['Answers submitted', d.answered],
              ['Average assessment', d.average === null ? '—' : d.average + '%'],
            ].map(([name, value]) => (
              <div key={name} className={card}>
                {name}
                <strong className="block text-3xl text-indigo-700">{value}</strong>
              </div>
            ))}
          </div>
          <section className={card}>
            <h2 className="text-xl font-bold">Practice readiness</h2>
            <p className="font-semibold text-indigo-800">
              {r.score === null ? insufficient : r.score + '%'}
            </p>
            <p>
              {r.count} distinct assessments · {r.limited} limited estimates. This measures
              practice, not hiring probability.
            </p>
            <Bars items={r.dimensions} />
            <details>
              <summary className="cursor-pointer">How scores work · {d.version}</summary>Latest
              score per question or turn in the 300 most recent bank and completed mock assessments.
              Requires three items across two dimensions. Coding and technical dimensions for
              engineers and system design for senior roles carry double weight. Trend and average
              include retries. Limited feedback cannot verify code correctness.
            </details>
            {d.jobs.map((j, i) => (
              <p key={j.id}>
                <Link className={link} to={'/interview/jobs/' + j.id}>
                  Job {i + 1}
                </Link>{' '}
                · {j.score === null ? insufficient : j.score + '%'}
              </p>
            ))}
            <a
              className={link}
              download="practice-summary.json"
              href={'data:application/json;charset=utf-8,' + encodeURIComponent(report)}
            >
              Download anonymous summary
            </a>
          </section>
          <div className="grid gap-4 md:grid-cols-2">
            <section className={card}>
              <h2 className="font-bold">Topics · weakest to strongest</h2>
              <Bars items={d.topics} />
            </section>
            <section className={card}>
              <h2 className="font-bold">Recent practice days</h2>
              <Bars items={d.trend} />
            </section>
          </div>
          <section className={card}>
            <h2 className="font-bold">{meter.name} usage · daily unless stated · UTC</h2>
            {Object.entries(meter.used).map(([k, v]) => (
              <p key={k} className={v >= meter.limits[k]! ? 'text-amber-800' : ''}>
                {labels[k]} · {v} / {meter.limits[k]} {v >= meter.limits[k]! && ' · Limit reached'}
              </p>
            ))}
            <p>Recent session history · {meter.limits.history} sessions</p>
            <Link className={link} to="/billing">
              Compare plans and credits
            </Link>
          </section>
        </>
      )}
    </main>
  );
}
