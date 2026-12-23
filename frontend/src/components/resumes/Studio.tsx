import { ErrorState } from '@/components/ui/States';
import { DeterministicNotice } from '@/components/privacy/DeterministicNotice';
import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
  AtsSchema,
  DraftSchema,
  type StudioList,
  type StudioDiff,
  type BulletResult,
  type ResumeVersionDto,
  StudioListSchema,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { ReviewDraft } from './ReviewDraft';
import './studio.css';

function GapReport({ path, jobId, versionId }: { path: string; jobId: string; versionId: string }) {
  const user = useSession();
  const key = ['ats', user?.id, path, versionId, jobId];
  const report = useQuery({
    queryKey: key,
    queryFn: async () =>
      AtsSchema.parse(
        await authorized(
          path + '/versions/' + versionId + '/analysis',
          'POST',
          jobId ? { jobId } : {},
        ),
      ),
    staleTime: 60000,
  });
  const [show, setShow] = useState(false);
  const plan = useQuery({
    queryKey: ['plan', ...key],
    enabled: show,
    queryFn: () =>
      authorized(
        path + '/improvement-plan?versionId=' + versionId + (jobId ? '&jobId=' + jobId : ''),
      ) as Promise<string[]>,
  });
  const data = report.data;
  if (report.isError)
    return (
      <div role="alert">
        {report.error.message} <Button onClick={() => void report.refetch()}>Retry analysis</Button>
      </div>
    );
  if (!data) return <p role="status">Checking resume evidence…</p>;
  return (
    <section className="cv-panel space-y-3">
      <div className="cv-flow">
        <strong className="text-3xl text-primary">{data.score}/100</strong>
        <h3>ATS readiness</h3>
      </div>
      <p className="text-sm">
        Average of applicable checks. Keywords need a job with identifiable skills. This is an
        estimate.
      </p>
      <div className="cv-pair">
        {Object.entries(data.subScores).map(([label, value]) => (
          <label key={label} className="capitalize">
            {label} · {value ?? 'N/A'}
            {value !== null && (
              <progress className="block w-full accent-indigo-500" value={value} max={100} />
            )}
          </label>
        ))}
      </div>
      {data.issues.length ? (
        <ul className="space-y-2">
          {data.issues.map((i) => (
            <li key={i.id}>
              <strong>{i.message}</strong> · {i.category} −{i.points} {i.location}
              <p>{i.suggestion}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p>All applicable checks passed.</p>
      )}
      {jobId && (
        <>
          <h3>Keyword evidence</h3>
          {!data.keywords.length && <p>No identifiable skills in this job.</p>}
          {data.keywords.map((k) => (
            <div className="border-t pt-2" key={k.skill}>
              <strong>{k.skill}</strong> · {k.priority} · {k.status}
              {k.status === 'weak' && ' · Show how you used it in a bullet.'}
              {k.status === 'missing' && !k.evidence && ' · Learn or skip'}
              {k.evidence && (
                <p>
                  {k.evidence.sourceType} · {k.evidence.quote}{' '}
                  {k.evidence.sourceType === 'REPOSITORY' && (
                    <a
                      className="underline"
                      href={'/interview/projects/repo/' + k.evidence.sourceId}
                    >
                      {k.evidence.citation}
                    </a>
                  )}
                </p>
              )}
            </div>
          ))}
        </>
      )}
      <Button variant="outline" aria-expanded={show} onClick={() => setShow(!show)}>
        Improvement plan
      </Button>
      {show &&
        (plan.error ? (
          <Button onClick={() => void plan.refetch()}>Retry plan</Button>
        ) : plan.data ? (
          <ol className="list-decimal pl-5">
            {plan.data.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ol>
        ) : (
          <p role="status">Prioritizing actions…</p>
        ))}
    </section>
  );
}
function Versions({
  data,
  versions,
  refresh,
  versionId,
}: {
  data: StudioList;
  versions: ResumeVersionDto[];
  refresh: () => void;
  versionId: string;
}) {
  const params = new URLSearchParams(window.location.search);
  const applicationId = params.get('application');
  const link = useMutation({
    mutationFn: (id: string) =>
      authorized('/resumes/derived/' + id + '/application', 'POST', { applicationId }),
  });
  const [a, setA] = useState('version:' + versionId);
  const [b, setB] = useState('');
  const user = useSession();
  const diff = useQuery({
    queryKey: ['compare', user?.id, a, b],
    enabled: !!b && a !== b,
    queryFn: () => authorized('/resumes/compare?a=' + a + '&b=' + b) as Promise<StudioDiff>,
  });
  const change = useMutation({
    mutationFn: ({ row, remove }: { row: StudioList['versions'][number]; remove: boolean }) =>
      authorized(
        '/resumes/derived/' + row.id,
        remove ? 'DELETE' : 'PATCH',
        remove ? undefined : { templateId: row.templateId === 'classic' ? 'compact' : 'classic' },
      ),
    onSuccess: () => {
      setA('version:' + versionId);
      setB('');
      refresh();
    },
  });
  const options = (
    <>
      {versions.map((v) => (
        <option key={v.id} value={'version:' + v.id}>
          Upload v{v.versionNumber}
        </option>
      ))}
      {data.versions.map((v) => (
        <option key={v.id} value={'derived:' + v.id}>
          {v.label}
        </option>
      ))}
    </>
  );
  return (
    <section className="cv-panel space-y-3">
      <h3>
        Versions · {data.used} / {data.limit ?? 'unlimited'} saved across resumes
      </h3>
      {data.limit !== null && data.used >= data.limit && (
        <p>
          Delete a draft or{' '}
          <a className="underline" href="/billing">
            upgrade
          </a>{' '}
          to save more.
        </p>
      )}
      {!data.versions.length && <p>Saved versions will appear here for export.</p>}
      {data.versions.map((row) => (
        <div key={row.id} className="space-y-2 border-t pt-3">
          <strong>{row.label}</strong> · {row.atsScore}/100 · {row.templateId}
          <div className="cv-flow">
            <a className="underline" href={'/resumes/print/' + row.id}>
              Preview &amp; export PDF
            </a>
            {applicationId && (!row.jobId || row.jobId === params.get('job')) && (
              <Button
                size="sm"
                disabled={link.isPending}
                loading={link.isPending && link.variables === row.id}
                onClick={() => link.mutate(row.id)}
              >
                Link to application
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              loading={change.isPending && change.variables.row.id === row.id}
              disabled={change.isPending}
              onClick={() => change.mutate({ row, remove: false })}
            >
              Switch template
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={change.isPending}
              onClick={() => {
                if (window.confirm('Delete this derived version and unlink it from applications?'))
                  change.mutate({ row, remove: true });
              }}
            >
              Delete
            </Button>
          </div>
        </div>
      ))}
      {link.isSuccess && (
        <p role="status">
          Linked for tracking only.{' '}
          <a className="underline" href={'/applications?id=' + applicationId}>
            Return to application
          </a>
        </p>
      )}
      {link.error && <p role="alert">{link.error.message}</p>}
      {change.error && <p role="alert">{change.error.message}</p>}
      <div className="cv-pair">
        <label>
          Compare from
          <select className="field" value={a} onChange={(e) => setA(e.target.value)}>
            {options}
          </select>
        </label>
        <label>
          Compare to
          <select className="field" value={b} onChange={(e) => setB(e.target.value)}>
            <option value="">Choose a version</option>
            {options}
          </select>
        </label>
      </div>
      {a === b && <p>Choose two different versions.</p>}
      {diff.isLoading && <p role="status">Comparing…</p>}
      {diff.error && <Button onClick={() => void diff.refetch()}>Retry comparison</Button>}
      {diff.data && a !== b && (
        <>
          <h3>
            ATS {diff.data.before} → {diff.data.after} ({diff.data.delta > 0 ? '+' : ''}
            {diff.data.delta})
          </h3>
          {diff.data.sections.map((s) => (
            <details key={s.name} open={s.change !== 'same'}>
              <summary>
                {s.name} · {s.change}
              </summary>
              {s.lines.map((l, i) => (
                <p key={i} data-change={l.change}>
                  {l.change !== 'same' && l.change + ' · '}
                  {l.text}
                </p>
              ))}
            </details>
          ))}
        </>
      )}
    </section>
  );
}
type Job = { id: string; title: string; companyName: string };
export function Studio({
  resumeId,
  version,
  versions,
  initialJob,
}: {
  resumeId: string;
  version: ResumeVersionDto & { extractedText: string };
  versions: ResumeVersionDto[];
  initialJob: string;
}) {
  const user = useSession();
  const [jobId, setJob] = useState(initialJob);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [text, setText] = useState('');
  const [useAi, setAI] = useState(false);
  const path = '/resumes/' + resumeId;
  const list = useQuery({
    queryKey: ['studio', user?.id, path],
    queryFn: async () => StudioListSchema.parse(await authorized(path + '/derived')),
  });
  const jobs = useQuery({
    queryKey: ['studio-jobs', user?.id, q],
    queryFn: () =>
      authorized('/jobs?limit=50' + (q ? '&q=' + encodeURIComponent(q) : '')) as Promise<{
        items: Job[];
      }>,
  });
  const tailor = useMutation({
    mutationFn: async () =>
      DraftSchema.parse(
        await authorized(path + '/versions/' + version.id + '/tailor', 'POST', { jobId, useAi }),
      ),
  });
  const improve = useMutation({
    mutationFn: () =>
      authorized('/resumes/bullets/improve', 'POST', {
        versionId: version.id,
        text,
        useAi,
      }) as Promise<BulletResult>,
  });
  const busy = tailor.isPending || improve.isPending;
  const job = jobs.data?.items.find((j) => j.id === jobId);
  const lines = version.extractedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l.length <= 2000);
  return (
    <div className="space-y-4 text-sm">
      <section className="cv-panel space-y-3">
        <h3>Target a job</h3>
        <form
          className="cv-flow"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(search.trim());
          }}
        >
          <input
            className="field flex-1 min-w-0"
            aria-label="Search jobs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Role or skill"
          />
          <Button loading={jobs.isFetching} variant="outline">
            Search
          </Button>
        </form>
        {jobs.error && (
          <ErrorState
            title="Could not load jobs"
            error={jobs.error}
            retryLabel="Retry jobs"
            retrying={jobs.isFetching}
            onRetry={() => void jobs.refetch()}
          />
        )}
        <label className="block">
          Target job
          <select
            className="field"
            disabled={busy}
            value={jobId}
            onChange={(e) => {
              setJob(e.target.value);
              tailor.reset();
            }}
          >
            <option value="">General ATS check</option>
            {jobId && !job && <option value={jobId}>Selected job</option>}
            {jobs.data?.items.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title} · {j.companyName}
              </option>
            ))}
          </select>
        </label>
        {jobs.data && !jobs.data.items.length && (
          <p>No matching jobs. Try a different search or import a job.</p>
        )}
        <DeterministicNotice when={list.data?.privacyReason} />
        {list.data?.aiAvailable && (
          <label className="cv-flow">
            <input
              type="checkbox"
              disabled={busy}
              checked={useAi}
              onChange={(e) => setAI(e.target.checked)}
            />
            AI reword · {list.data.cost} credit per successful edit. One eligible bullet per action.
          </label>
        )}
        <Button variant="ai"
          loading={tailor.isPending}
          disabled={!jobId || busy}
          onClick={() => tailor.mutate()}
        >
          Tailor for this job
        </Button>
        {tailor.error && <p role="alert">{tailor.error.message}</p>}
      </section>
      {tailor.data && (
        <ReviewDraft
          key={tailor.submittedAt}
          draft={tailor.data}
          jobId={jobId}
          baseVersionId={version.id}
          path={path}
          initialLabel={
            job ? [job.title, job.companyName].filter(Boolean).join(' – ') : 'Tailored resume'
          }
          onSaved={() => {
            tailor.reset();
            void list.refetch();
          }}
        />
      )}
      <GapReport path={path} versionId={version.id} jobId={jobId} />
      <section className="cv-panel space-y-2">
        <label>
          Bullet coach
          <select
            className="field"
            disabled={busy}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              improve.reset();
            }}
          >
            <option value="">Choose an original line</option>
            {lines.map((l, i) => (
              <option key={i} value={l}>
                {l.slice(0, 100)}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="outline"
          disabled={!text || busy}
          loading={improve.isPending}
          onClick={() => improve.mutate()}
        >
          Improve bullet
        </Button>
        {improve.error && <p role="alert">{improve.error.message}</p>}
        {improve.data && (
          <>
            <p>{improve.data.issues.join(' · ') || 'No issues detected'}</p>
            <strong>{improve.data.aiUsed ? 'AI edit' : 'Template · no credit charged'}</strong>
            <p>{improve.data.suggestion}</p>
          </>
        )}
      </section>
      {list.error ? (
        <ErrorState
          title="Could not load saved versions"
          error={list.error}
          retryLabel="Retry versions"
          retrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      ) : list.data ? (
        <Versions
          data={list.data}
          versions={versions}
          versionId={version.id}
          refresh={() => void list.refetch()}
        />
      ) : (
        <p role="status">Loading versions…</p>
      )}
    </div>
  );
}
