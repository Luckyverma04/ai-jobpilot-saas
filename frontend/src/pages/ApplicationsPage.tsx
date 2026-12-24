import { EmptyState, ErrorState } from '@/components/ui/States';
import { DeterministicNotice } from '@/components/privacy/DeterministicNotice';
import { Distribution } from '@/components/WorkspaceTools';
import { Results, Pick, Sheet } from '@/components/ResultTools';
import { PrepLink } from '@/components/interview/PracticePreferences';
import { Loader } from '@/components/ui/Loader';
import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { SlidersHorizontal, Send } from 'lucide-react';
import { PageHeader } from '@/components/ui/PagePrimitives';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  applicationDefaults,
  applicationPageSize,
  maxCustomQuestions,
  ApplicationSchema,
  ApplicationPageSchema,
  ResumeSchema,
  CoverLetterTone,
  ManualStatusSchema,
  type ApplicationDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge, applicationStatusTone } from '@/components/ui/badge';
import { display } from './SourcesPanel';
import { Timeline, useActivity } from './AutomationPage';
import { useAutoApplyEnabled } from '@/components/interview/useInterview';
import {
  ApplicationBoard,
  TrackingPanel,
  downloadPrivate,
  type BoardStatus,
} from './ApplicationBoard';
const base = '/applications';
const viewKey = 'jobpilot:applications:view';
const readView = (): 'list' | 'board' => {
  try {
    return localStorage.getItem(viewKey) === 'board' ? 'board' : 'list';
  } catch {
    return 'list';
  }
};
type Command = { path: string; method?: string; body?: unknown };
function Preview({ url, onReady }: { url: string; onReady: () => void }) {
  const [src, set] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let local = '';
    authorized(url, 'GET', undefined, controller.signal, true)
      .then((blob) => {
        if (!controller.signal.aborted && blob instanceof Blob) {
          local = URL.createObjectURL(blob);
          set(local);
        }
      })
      .catch(() => set('error'));
    return () => {
      controller.abort();
      if (local) URL.revokeObjectURL(local);
    };
  }, [url]);
  return src === 'error' ? (
    <p>Preview unavailable. Run review again.</p>
  ) : src ? (
    <img
      onLoad={onReady}
      alt="Private application preview"
      className="w-full rounded border"
      src={src}
    />
  ) : (
    <Loader label="Loading preview…" />
  );
}
function Studio({
  row,
  send,
  busy,
  resumes,
}: {
  row: ApplicationDto;
  send: (v: Command) => void;
  busy: boolean;
  resumes: { id: string; title: string }[];
}) {
  const [cover, setCover] = useState(row.coverLetter ?? '');
  const [summary, setSummary] = useState(row.tailoredSummary ?? '');
  const [resume, setResume] = useState(row.resume?.id ?? '');
  const [answers, setAnswers] = useState(row.answers);
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState('FILL_ONLY');
  const activity = useActivity(1);
  const autoApply = useAutoApplyEnabled();
  const settings = activity.data;
  const path = base + '/' + row.id;
  const draft = !row.appliedAt && row.status !== 'IN_PROGRESS';
  const custom = [
    ...new Set(
      answers
        .map((a) => a.question.trim())
        .filter((q) => !applicationDefaults.some((d) => d === q)),
    ),
  ];
  const changes = answers
    .filter((a, i) => a.answer !== row.answers[i]?.answer)
    .map(({ id, question, answer }) => ({ id, question, answer }));
  const dirty =
    cover !== (row.coverLetter ?? '') ||
    summary !== (row.tailoredSummary ?? '') ||
    resume !== (row.resume?.id ?? '') ||
    !!changes.length ||
    !!question.trim();
  const levels = ['SEARCH_ONLY', 'FILL_ONLY', 'REVIEW_BEFORE_SUBMIT', 'AUTO_SUBMIT'];
  const allowed =
    settings?.automationState === 'ACTIVE' ? levels.indexOf(settings.submissionMode) : 0;
  const [loaded, setLoaded] = useState('');
  const [seen, setSeen] = useState(false);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={applicationStatusTone(row.status)}>{display(row.status)}</Badge>
        <a
          className="text-sm underline"
          href={'/resumes?job=' + row.jobId + '&application=' + row.id}
        >
          Choose a tailored version
        </a>
        <Badge variant="outline">
          {row.engineMode === 'AI_STRUCTURED' ? 'AI assisted' : 'Template'}
        </Badge>
        {row.confirmationCode && <strong>Confirmation {row.confirmationCode}</strong>}
      </div>
      <DeterministicNotice when={row.privacyReason} />
      {row.errorMessage && (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300">
          <p>{row.errorMessage}</p>
          {row.canResumeFromCheckpoint && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => send({ path: path + '/resume', body: {} })}
            >
              Resume from last saved step
            </Button>
          )}
        </div>
      )}
      {!row.errorMessage && row.canResumeFromCheckpoint && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
          <span className="text-muted-foreground">
            Saved checkpoint ({row.resumableCheckpoint?.failedStep ?? 'AI_HIGHLIGHTS'}) ready to
            resume without re-submitting.
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => send({ path: path + '/resume', body: {} })}
          >
            Resume from last saved step
          </Button>
        </div>
      )}
      <fieldset disabled={busy || !draft} className="space-y-4">
        <label className="block">
          Resume
          <select className="field" value={resume} onChange={(e) => setResume(e.target.value)}>
            <option value="" disabled>
              No resume selected
            </option>
            {resumes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          Cover letter
          <textarea
            rows={8}
            className="field min-h-44"
            value={cover}
            onChange={(e) => setCover(e.target.value)}
          />
        </label>
        <label className="block">
          Tailored summary
          <textarea
            className="field min-h-24"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        <h3 className="text-lg font-semibold">Screening answers</h3>
        <p className="text-muted-foreground">
          Blank answers need your input. Check each answer before{' '}
          {autoApply ? 'running the browser' : 'you apply'}.
        </p>
        {answers.map((a, i) => (
          <label key={a.id} className="block">
            {a.question} {a.editedByUser && <Badge variant="secondary">Edited by you</Badge>}
            <textarea
              className="field min-h-16"
              value={a.answer}
              onChange={(e) =>
                setAnswers(answers.map((v, j) => (i === j ? { ...v, answer: e.target.value } : v)))
              }
            />
          </label>
        ))}
        {draft && (
          <>
            <input
              className="field"
              maxLength={500}
              placeholder="Add a screening question"
              aria-label="New question"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!dirty}
                onClick={() =>
                  send({
                    path,
                    method: 'PUT',
                    body: {
                      coverLetter: cover,
                      tailoredSummary: summary,
                      ...(resume ? { resumeId: resume } : {}),
                      answers: [...changes, ...(question.trim() ? [{ question, answer: '' }] : [])],
                    },
                  })
                }
              >
                Save draft
              </Button>
              {custom.length > maxCustomQuestions && (
                <p role="alert">
                  Regeneration supports up to {maxCustomQuestions} custom questions. Your saved
                  draft is unchanged.
                </p>
              )}
              <Button
                disabled={busy || custom.length > maxCustomQuestions}
                variant="outline"
                onClick={() => {
                  if (
                    confirm(
                      'Replace this draft and edited answers? AI generation can use one credit.',
                    )
                  )
                    send({
                      path: base + '/generate',
                      body: {
                        jobId: row.jobId,
                        resumeId: resume || undefined,
                        regenerate: true,
                        customQuestions: custom,
                      },
                    });
                }}
              >
                Regenerate
              </Button>
            </div>
          </>
        )}
      </fieldset>
      {row.screenshotUrl && (
        <Preview
          onReady={() => setLoaded(row.screenshotUrl ?? '')}
          key={row.screenshotUrl}
          url={row.screenshotUrl}
        />
      )}
      {draft && autoApply && (
        <fieldset disabled={busy || dirty} className="rounded-lg border bg-muted/30 p-4 space-y-3">
          <h3 className="font-semibold">Browser autofill</h3>
          <p>
            Review the{' '}
            <a
              className="underline"
              href={row.job.applyUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              employer form
            </a>{' '}
            first. Filling exposes your details to the employer page.{' '}
            <Link to="/automation" className="underline">
              Automation settings
            </Link>
          </p>
          {dirty && <p>Save your changes first.</p>}
          {!allowed && <p>Enable automation and choose a browser mode to run.</p>}
          <select
            aria-label="Run mode"
            className="field"
            value={mode}
            onChange={(e) => setMode(e.target.value)}
          >
            {levels.slice(1).map((m, i) => (
              <option value={m} key={m} disabled={i >= allowed}>
                {display(m)}
              </option>
            ))}
          </select>
          <Button
            disabled={levels.indexOf(mode) > allowed}
            onClick={() => {
              if (mode !== 'AUTO_SUBMIT' || confirm('Submit a real application now?'))
                send({ path: path + '/automate', body: { modeOverride: mode } });
            }}
          >
            {mode === 'AUTO_SUBMIT' ? 'Auto submit application' : 'Run browser autofill'}
          </Button>
          {row.awaitingApproval && (
            <>
              <label className="block">
                <input
                  type="checkbox"
                  disabled={loaded !== row.screenshotUrl}
                  checked={seen}
                  onChange={(e) => setSeen(e.target.checked)}
                />{' '}
                I reviewed this preview and authorize submission.
              </label>
              <Button
                disabled={!seen || allowed < 2 || loaded !== row.screenshotUrl}
                onClick={() => send({ path: path + '/approve-submit' })}
              >
                Approve &amp; Submit
              </Button>
            </>
          )}
        </fieldset>
      )}
      <div className="flex flex-wrap gap-3">
        <select
          className="field max-w-xs"
          aria-label="Update tracking status"
          value=""
          disabled={busy || dirty || row.status === 'IN_PROGRESS'}
          onChange={(e) =>
            send({ path: path + '/status', method: 'PATCH', body: { status: e.target.value } })
          }
        >
          <option value="" disabled>
            Update tracking status
          </option>
          {ManualStatusSchema.shape.status.options
            .filter((s) => s !== 'SAVED' || draft)
            .map((s) => (
              <option key={s} value={s}>
                {display(s)}
              </option>
            ))}
        </select>
        {draft && (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => {
              if (confirm('Delete this draft and screenshot?')) send({ path, method: 'DELETE' });
            }}
          >
            Delete draft
          </Button>
        )}
      </div>
      <TrackingPanel
        row={row}
        busy={busy}
        save={(body) => send({ path: path + '/tracking', method: 'PATCH', body })}
      />
      <h3 className="font-semibold">Execution timeline</h3>
      <Timeline items={row.automationLogs} />
    </div>
  );
}
export default function ApplicationsPage() {
  const user = useSession(),
    client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const job = params.get('job'),
    id = params.get('id');
  const [status, setStatus] = useState(''),
    [search, setSearch] = useState(''),
    [page, setPage] = useState(1),
    [statusSheetOpen, setStatusSheetOpen] = useState(false);
  const [tone, setTone] = useState('PROFESSIONAL'),
    [questions, setQuestions] = useState(''),
    [resume, setResume] = useState('');
  const [view, setViewState] = useState(readView);
  const board = view === 'board';
  const setView = (next: 'list' | 'board') => {
    setViewState(next);
    setPage(1);
    try {
      localStorage.setItem(viewKey, next);
    } catch {
      /* Storage unavailable: the choice lasts for this visit. */
    }
  };
  const key = ['applications', user?.id];
  const query = new URLSearchParams({
    page: String(page),
    limit: board ? '50' : String(applicationPageSize),
    search,
    ...(status ? { status } : {}),
  });
  const list = useQuery({
    queryKey: [...key, query.toString()],
    queryFn: async () => ApplicationPageSchema.parse(await authorized(base + '?' + query)),
  });
  const resumes = useQuery({
    queryKey: ['resumes', user?.id],
    queryFn: async () => ResumeSchema.array().parse(await authorized('/resumes')),
  });
  const detail = useQuery({
    queryKey: [...key, id],
    enabled: !!id,
    queryFn: async () => ApplicationSchema.parse(await authorized(base + '/' + id)),
  });
  const action = useMutation({
    mutationFn: async ({ path, method = 'POST', body }: Command) => {
      const result = await authorized(path, method, body ?? {});
      return method === 'DELETE' ? null : ApplicationSchema.parse(result);
    },
    onSuccess: async (row) => {
      if (row) client.setQueryData([...key, row.id], row);
      setParams(row ? { id: row.id } : {});
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['automation', user?.id] }),
        client.invalidateQueries({ queryKey: ['matches', user?.id] }),
      ]);
    },
  });
  // Board moves reuse the status endpoint but must not open the draft studio.
  const move = useMutation({
    mutationFn: async ({ row, status }: { row: ApplicationDto; status: BoardStatus }) =>
      authorized(base + '/' + row.id + '/status', 'PATCH', { status }),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['matches', user?.id] }),
      ]);
    },
  });
  const [calendarError, setCalendarError] = useState(false);
  const data = list.data;
  const error = action.error ?? detail.error ?? list.error ?? resumes.error;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Applications"
        subtitle="Check your resume, answers and cover letter before applying."
        icon={Send}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Applications view" className="flex gap-1">
              {(['list', 'board'] as const).map((v) => (
                <Button
                  key={v}
                  size="sm"
                  variant={view === v ? 'default' : 'outline'}
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                >
                  {v === 'list' ? 'List' : 'Board'}
                </Button>
              ))}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCalendarError(false);
                downloadPrivate(base + '/calendar.ics', 'interviews.ics').catch(() =>
                  setCalendarError(true),
                );
              }}
            >
              Interview calendar
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-haspopup="dialog"
              aria-expanded={statusSheetOpen}
              onClick={() => setStatusSheetOpen(true)}
            >
              <SlidersHorizontal size={14} />
              Search & filters {status ? ' · ' + display(status) : ''}{' '}
              {search ? ' · ' + search.slice(0, 16) : ''}
            </Button>
          </div>
        }
      />
      {statusSheetOpen && (
        <Sheet title="Search & filter applications" close={() => setStatusSheetOpen(false)}>
          <Button
            type="button"
            variant="outline"
            loading={list.isFetching}
            disabled={list.isFetching}
            onClick={() => void list.refetch()}
          >
            Refresh results
          </Button>{' '}
          <input
            type="search"
            className="field"
            placeholder="Search jobs or companies"
            aria-label="Search applications"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          {data && (
            <Distribution
              label="Applications by status"
              rows={Object.entries(data.counts)
                .filter(([, n]) => n > 0)
                .map(([key, n]) => [display(key), n])}
            />
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setSearch('');
              setStatus('');
              setPage(1);
            }}
          >
            Clear filters
          </Button>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              '',
              'PENDING',
              'SAVED',
              'IN_PROGRESS',
              'NEEDS_MANUAL_ACTION',
              'SUBMITTED',
              'INTERVIEW',
              'REJECTED',
              'OFFER',
              'FAILED',
            ].map((s) => (
              <Button
                key={s || 'ALL'}
                size="sm"
                variant={s === status ? 'default' : 'outline'}
                className="justify-between"
                onClick={() => {
                  setStatus(s);
                  setPage(1);
                  setStatusSheetOpen(false);
                }}
              >
                <span>{s ? display(s) : 'All statuses'}</span>
                <Badge variant="secondary">
                  {s
                    ? (data?.counts[s] ?? 0)
                    : Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0)}
                </Badge>
              </Button>
            ))}
          </div>
        </Sheet>
      )}
      {job && (
        <section className="rounded-xl border bg-card p-5 space-y-3">
          <h2 className="text-xl font-semibold">Prepare application</h2>
          <p>
            Existing drafts reopen unchanged. A new AI package costs one credit. Templates are free.
          </p>
          <select
            className="field"
            aria-label="Tone"
            value={tone}
            onChange={(e) => setTone(e.target.value)}
          >
            {Object.values(CoverLetterTone).map((t) => (
              <option key={t} value={t}>
                {display(t)}
              </option>
            ))}
          </select>
          <select
            className="field"
            aria-label="Select resume"
            value={resume}
            onChange={(e) => setResume(e.target.value)}
          >
            <option value="">Default resume</option>
            {resumes.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
          <textarea
            className="field min-h-24"
            aria-label="Custom questions"
            placeholder="Optional questions, one per line"
            value={questions}
            onChange={(e) => setQuestions(e.target.value)}
          />
          <Button
            disabled={action.isPending}
            onClick={() =>
              action.mutate({
                path: base + '/generate',
                body: {
                  jobId: job,
                  tone,
                  resumeId: resume || undefined,
                  customQuestions: questions
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean),
                },
              })
            }
          >
            Prepare Application
          </Button>
        </section>
      )}
      {!id && (list.error || resumes.error) && (
        <ErrorState
          title="Could not load applications"
          error={list.error ?? resumes.error}
          retrying={list.isFetching || resumes.isFetching}
          onRetry={() => {
            void list.refetch();
            void resumes.refetch();
          }}
        />
      )}
      {!id && (action.error ?? detail.error) && (
        <p role="alert">{(action.error ?? detail.error)!.message}</p>
      )}
      {move.error && <p role="alert">{move.error.message}</p>}
      {calendarError && <p role="status">Calendar download failed. Try again.</p>}
      {list.isLoading && <Loader label="Loading applications…" />}
      {data && !data.total && (
        <EmptyState
          title="No applications found."
          action={
            <Button asChild size="sm" variant="outline">
              <Link to="/jobs">Find a job</Link>
            </Button>
          }
        />
      )}
      {board && data && (
        <>
          <ApplicationBoard
            items={data.items}
            busy={move.isPending}
            onMove={(row, status) => move.mutate({ row, status })}
            onOpen={(row) => {
              action.reset();
              setParams({ id: row.id });
            }}
          />
          {data.total > data.items.length && (
            <p className="text-xs text-muted-foreground">
              Showing your {data.items.length} most recently updated of {data.total}. Use search to
              narrow the board.
            </p>
          )}
        </>
      )}
      {!board && (
        <Results
          key={JSON.stringify(data?.items.map((x) => x.id))}
          name="applications"
          columns={['Title', 'Company', 'Status', 'Updated']}
          rows={(data?.items ?? []).map((r) => ({
            id: r.id,
            values: [r.job.title, r.job.companyName, display(r.status), r.updatedAt],
          }))}
        >
          {data?.items.map((r) => (
            <div className="application-row space-y-2 rounded-xl border bg-card p-5 shadow-sm hover:border-primary" key={r.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Pick id={r.id} label={r.job.title} />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={applicationStatusTone(r.status)}>{display(r.status)}</Badge>
                  {r.outcomeSource === 'USER_TAP' && (
                    <Badge variant="secondary">Outcome via tap</Badge>
                  )}
                  {r.outcomeSource === 'MANUAL' && (
                    <Badge variant="outline">Outcome updated</Badge>
                  )}
                  {r.outcomeAskedAt && !r.outcomeUpdatedAt && r.status === 'SUBMITTED' && (
                    <Badge variant="outline">Any update?</Badge>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  aria-haspopup="dialog"
                  aria-expanded={id === r.id}
                  className="min-w-0 flex-1 text-left"
                  onClick={() => {
                    action.reset();
                    setParams({ id: r.id });
                  }}
                >
                  <strong className="block">{r.job.title}</strong>
                  <span className="text-sm text-muted-foreground">{r.job.companyName}</span>
                  <small className="mt-1 block text-xs text-muted-foreground">
                    {new Date(r.updatedAt).toLocaleDateString()}
                  </small>
                </button>
                {r.status !== 'IN_PROGRESS' && (
                  <select
                    aria-label={`Update outcome for ${r.job.title}`}
                    className="field min-h-11 w-full text-xs sm:w-auto"
                    value=""
                    disabled={move.isPending}
                    onChange={(e) => {
                      const next = e.target.value as BoardStatus;
                      if (next) move.mutate({ row: r, status: next });
                    }}
                  >
                    <option value="" disabled>
                      Update outcome
                    </option>
                    <option value="INTERVIEW">Interview</option>
                    <option value="OFFER">Offer</option>
                    <option value="REJECTED">Rejected</option>
                    <option value="SUBMITTED">Submitted (no reply yet)</option>
                  </select>
                )}
              </div>
            </div>
          ))}
        </Results>
      )}
      {!board && data && (page > 1 || data.total > applicationPageSize) && (
        <div className="flex gap-3">
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <Button
            disabled={page * applicationPageSize >= data.total}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
      {id && (
        <Sheet
          title="Draft studio"
          busy={action.isPending}
          close={() => {
            action.reset();
            setParams({});
          }}
        >
          <h2 className="text-xl font-semibold">{detail.data?.job.title ?? 'Draft studio'}</h2>
          {detail.data && (
            <PrepLink href={'/interview/jobs/' + detail.data.jobId} label="Prepare for interview" />
          )}
          {error && <p role="alert">{error.message}</p>}
          {action.isPending && <Loader label="Working…" />}
          {detail.isError && (
            <Button disabled={detail.isFetching} onClick={() => void detail.refetch()}>
              Retry draft
            </Button>
          )}
          {detail.isLoading && <Loader label="Loading draft…" />}
          {detail.data && (
            <Studio
              key={detail.data.updatedAt + id}
              row={detail.data}
              busy={action.isPending}
              send={action.mutate}
              resumes={resumes.data ?? []}
            />
          )}
        </Sheet>
      )}{' '}
    </div>
  );
}
