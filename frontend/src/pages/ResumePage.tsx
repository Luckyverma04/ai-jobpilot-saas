import { EmptyState } from '@/components/ui/States';
import { DeterministicNotice } from '@/components/privacy/DeterministicNotice';
import { Studio } from '@/components/resumes/Studio';
import { Sheet } from '@/components/ResultTools';
import { PrepLink } from '@/components/interview/PracticePreferences';
import { Loader } from '@/components/ui/Loader';
import { useState, useRef, useEffect } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { FileText, UploadCloud, Download, Trash2, Star, SlidersHorizontal } from 'lucide-react';
import { z } from 'zod';
import {
  resumeMime,
  ResumeDetailSchema,
  ResumeSchema,
  type ResumeDto,
  type ResumeVersionDto,
} from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ResumeEditor } from './ResumeEditor';
import { PageHeader } from '@/components/ui/PagePrimitives';
import { UpgradeUnlockPrompt } from '@/components/billing/UpgradeUnlockPrompt';

type UploadTarget = ResumeDto | 'new';
function UploadDialog({
  target,
  limit,
  onClose,
  onUpload,
  busy,
  error,
}: {
  target: UploadTarget;
  limit: number;
  onClose: () => void;
  onUpload: (data: FormData) => void;
  busy: boolean;
  error?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File>();
  const [warning, setWarning] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  function select(value?: File) {
    setWarning('');
    setFile(undefined);
    if (
      !value ||
      !(
        (/\.pdf$/i.test(value.name) && value.type === resumeMime.PDF) ||
        (/\.docx$/i.test(value.name) && value.type === resumeMime.DOCX)
      )
    )
      return setWarning('Choose a PDF or DOCX file.');
    if (!value.size || value.size > limit * 1024 * 1024)
      // Same wording as the server's rejection.
      return setWarning('Upload one PDF or DOCX up to ' + limit + ' MB');
    setFile(value);
  }
  return (
    <dialog
      ref={dialog}
      aria-label="Upload resume"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-[94vw] max-w-lg rounded-2xl border border-border bg-card p-6 text-foreground shadow-xl backdrop:bg-slate-950/50"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!file) return setWarning('Choose a PDF or DOCX file.');
          const data = new FormData(e.currentTarget);
          if (target === 'new' && !String(data.get('title')).trim())
            return setWarning('Enter a title.');
          data.set('file', file);
          onUpload(data);
        }}
      >
        <h2 className="text-xl font-semibold">
          {target === 'new' ? 'Upload resume' : 'New version · ' + target.title}
        </h2>
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            select(e.dataTransfer.files[0]);
          }}
          className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-blue-200 bg-blue-50/50 p-6 text-center text-sm focus-within:ring-2"
        >
          <UploadCloud className="text-primary" />
          <span className="max-w-full break-all font-medium">
            {file?.name ?? 'Drop a file or browse'}
          </span>
          <span>PDF or DOCX · Up to {limit} MB</span>
          <input
            aria-label="Resume file"
            className="sr-only"
            type="file"
            accept=".pdf,.docx"
            onChange={(e) => select(e.target.files?.[0])}
          />
        </label>
        {target === 'new' && (
          <>
            <label className="block text-sm font-medium">
              Resume title
              <input
                required
                className="field"
                name="title"
                maxLength={160}
                placeholder="Backend engineer"
              />
            </label>
            <label className="block text-sm font-medium">
              Target role (optional)
              <input className="field" name="targetRole" maxLength={160} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="isDefault" value="true" />
              Set as default
            </label>
          </>
        )}
        <p className="text-xs text-muted-foreground">
          Your original stays private. When AI parsing is configured, extracted text is sent to the
          configured AI provider. Review the results before syncing.
        </p>
        {(warning || error) && (
          <p role="alert" className="text-sm text-destructive">
            {warning || error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy}>{busy ? 'Uploading and parsing…' : 'Upload'}</Button>
        </div>
      </form>
    </dialog>
  );
}
function Status({ status }: { status: string }) {
  return (
    <Badge
      variant={status === 'COMPLETED' ? 'success' : status === 'FAILED' ? 'destructive' : 'warning'}
    >
      {status}
    </Badge>
  );
}
async function download(path: string, name: string) {
  const link = z
    .object({ url: z.string(), local: z.boolean() })
    .parse(await authorized(path + '/download-url'));
  const a = document.createElement('a');
  if (link.local) {
    if (!link.url.startsWith('/api/v1' + path + '/download?')) throw Error('Invalid download link');
    const blob = await authorized(
      link.url.slice('/api/v1'.length),
      'GET',
      undefined,
      undefined,
      true,
    );
    if (!(blob instanceof Blob)) throw Error('Download unavailable');
    a.href = URL.createObjectURL(blob);
  } else {
    if (new URL(link.url).protocol !== 'https:') throw Error('Unsafe download URL');
    a.href = link.url;
  }
  a.download = name;
  a.rel = 'noreferrer';
  a.click();
  if (link.local) setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function Sync({
  version,
  busy,
  submit,
}: {
  version: ResumeVersionDto;
  busy: boolean;
  submit: (data: FormData) => void;
}) {
  return (
    <details className="rounded-xl border border-border/70 bg-muted/35 p-3 text-sm">
      <summary className="cursor-pointer font-medium text-foreground">
        Sync to professional profile
      </summary>
      <form
        className="mt-3 space-y-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          submit(new FormData(e.currentTarget));
        }}
      >
        <p className="text-muted-foreground">
          Choose saved sections to copy. Account email stays unchanged. Entries needing more precise
          dates will be skipped.
        </p>
        <div className="flex flex-wrap gap-4">
          {['basics', 'skills', 'experience', 'education'].map((s) => (
            <label key={s} className="flex items-center gap-2 capitalize">
              <input type="checkbox" name="sections" value={s} />
              {s}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="overwrite" />
          Overwrite existing values on matching records
        </label>
        <Button disabled={busy || !version.parsedData}>Sync selected sections</Button>
      </form>
    </details>
  );
}
export function ResumePage() {
  const user = useSession();
  const client = useQueryClient();
  const key = ['resumes', user?.id];
  const [target, setTarget] = useState<UploadTarget>();
  const [selected, setSelected] = useState<string>();
  const [versionId, setVersion] = useState<string>();
  const initialJob = new URLSearchParams(window.location.search).get('job') ?? '';
  const [preview, setPreview] = useState(initialJob ? 2 : 0);
  const autoOpened = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [actionsFor, setActionsFor] = useState<ResumeDto | null>(null);
  const [versionToolsOpen, setVersionToolsOpen] = useState(false);
  const limits = useQuery({
    queryKey: ['resume-limits', user?.id],
    queryFn: async () => z.object({ maxMB: z.number() }).parse(await authorized('/resumes/limits')),
  });
  const list = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      z.array(ResumeSchema).parse(await authorized('/resumes', 'GET', undefined, signal)),
    refetchInterval: (q) =>
      q.state.data?.some((r) =>
        ['PENDING', 'PROCESSING'].includes(r.activeVersion?.parseStatus ?? ''),
      )
        ? 5000
        : false,
  });
  useEffect(() => {
    if (initialJob && !autoOpened.current && list.data?.length) {
      autoOpened.current = true;
      setSelected((list.data.find((r) => r.isDefault) ?? list.data[0])?.id);
    }
  }, [initialJob, list.data]);
  const detail = useQuery({
    queryKey: [...key, selected],
    enabled: !!selected,
    queryFn: async ({ signal }) =>
      ResumeDetailSchema.parse(await authorized('/resumes/' + selected, 'GET', undefined, signal)),
    refetchInterval: (q) =>
      q.state.data?.versions.some((v) => ['PENDING', 'PROCESSING'].includes(v.parseStatus))
        ? 5000
        : false,
  });
  const version = detail.data?.versions.find(
    (v) => v.id === (versionId ?? detail.data.activeVersionId),
  );
  const path = '/resumes/' + selected + '/versions/' + version?.id;
  const action = useMutation({
    mutationFn: async (fn: () => Promise<string>) => fn(),
  });
  const busy = action.isPending;
  const refresh = () => client.invalidateQueries({ queryKey: key });
  function discard() {
    return !dirty || window.confirm('Discard unsaved corrections?');
  }
  function open(id?: string, v?: string) {
    setSelected(id);
    setVersion(v);
    setPreview(initialJob ? 2 : 0);
    setDirty(false);
  }
  function upload(data: FormData) {
    action.mutate(async () => {
      if (!target) throw Error('Choose a resume');
      const result = ResumeDetailSchema.parse(
        await authorized(
          target === 'new' ? '/resumes' : '/resumes/' + target.id + '/versions',
          'POST',
          data,
        ),
      );
      client.setQueryData([...key, result.id], result);
      setTarget(undefined);
      open(result.id);
      await refresh();
      return 'Private file saved.';
    });
  }
  function getFile(url: string, name: string) {
    action.mutate(async () => {
      await download(url, name);
      return 'Download requested.';
    });
  }
  function sync(data: FormData) {
    const sections = data.getAll('sections');
    const overwrite = data.has('overwrite');
    if (
      sections.length &&
      !window.confirm(
        'Sync ' +
          sections.join(', ') +
          (overwrite ? ' and overwrite matching values?' : ' while preserving existing values?'),
      )
    )
      return;
    action.mutate(async () => {
      if (!sections.length) throw Error('Select at least one section.');
      const result = z.object({ applied: z.number(), skipped: z.number() }).parse(
        await authorized(path + '/apply-to-profile', 'POST', {
          sections,
          overwrite,
        }),
      );
      await client.invalidateQueries({ queryKey: ['profile', user?.id] });
      return result.applied + ' updates applied · ' + result.skipped + ' skipped';
    });
  }
  return (
    <div className="space-y-6">
      <PageHeader
        title="Resumes"
        subtitle="Keep private originals, review AI extractions and manage versions."
        icon={FileText}
        actions={
          <Button
            disabled={busy || !limits.data}
            onClick={() => {
              if (discard()) {
                action.reset();
                setTarget('new');
              }
            }}
          >
            <UploadCloud size={17} />
            Upload resume
          </Button>
        }
      />
      {target && (
        <UploadDialog
          target={target}
          limit={limits.data?.maxMB ?? 4}
          busy={busy}
          error={action.error?.message}
          onClose={() => {
            action.reset();
            setTarget(undefined);
          }}
          onUpload={upload}
        />
      )}
      {!target && (busy || action.error || action.data) && (
        <div
          className={
            'sticky top-2 z-10 rounded-xl border border-border bg-card p-3 text-sm shadow-sm ' +
            (action.error ? 'text-destructive' : 'text-primary')
          }
          role={action.error ? 'alert' : 'status'}
        >
          {busy ? <Loader label="Working…" /> : (action.error?.message ?? action.data)}
        </div>
      )}
      <UpgradeUnlockPrompt limitKey="resumes" error={action.error} />
      {(list.isError || limits.isError) && (
        <p role="alert">
          Could not load resumes.{' '}
          <Button
            variant="secondary"
            onClick={() => {
              void list.refetch();
              void limits.refetch();
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {limits.isLoading && <Loader label="Checking upload limits…" />}
      {list.isLoading && <Loader label="Loading resumes…" />}
      {list.data?.length === 0 && (
        <EmptyState
          className="rounded-2xl bg-card px-6 py-16"
          icon={
            <svg aria-hidden="true" viewBox="0 0 120 96" className="mx-auto mb-3 h-24 w-32">
            <rect x="30" y="10" width="62" height="80" rx="8" fill="var(--card)" stroke="var(--border)" transform="rotate(-8 61 50)" />
            <rect x="34" y="6" width="62" height="80" rx="8" fill="var(--card)" stroke="var(--primary)" strokeOpacity=".35" />
            <rect x="44" y="18" width="28" height="6" rx="3" fill="var(--primary)" fillOpacity=".5" />
            {[32, 42, 52, 62].map((y) => (
              <rect key={y} x="44" y={y} width={y === 62 ? 26 : 42} height="4" rx="2" fill="var(--foreground)" fillOpacity=".12" />
            ))}
            <circle cx="92" cy="76" r="13" fill="var(--primary)" />
            <path d="M92 70v12M86 76l6-6 6 6" stroke="var(--primary-foreground)" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          }
          title={<h2 className="font-display text-xl font-bold text-foreground">No resumes yet</h2>}
          action={
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !limits.data}
              onClick={() => {
                if (discard()) {
                  action.reset();
                  setTarget('new');
                }
              }}
            >
              Add your first resume
            </Button>
          }
        >
          Upload your first PDF or DOCX to start a version history.
        </EmptyState>
      )}
      <div
        className={
          selected
            ? 'grid items-start gap-5 xl:grid-cols-[320px_minmax(0,1fr)]'
            : 'grid gap-4 md:grid-cols-2'
        }
      >
        <div className={selected ? 'space-y-3' : 'contents'}>
          {list.data?.map((r) => {
            const v = r.activeVersion;
            return (
              <article
                key={r.id}
                className={
                  'min-w-0 space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm ' +
                  (selected === r.id ? 'border-primary ring-1 ring-primary' : '')
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  {r.isDefault && <Badge>Default</Badge>}
                  {v && <Status status={v.parseStatus} />}
                </div>
                <h2 className="break-words text-lg font-semibold">{r.title}</h2>
                <p className="break-words text-sm text-muted-foreground">
                  {r.targetRole || 'No target role'} · {r.versionCount} version
                  {r.versionCount === 1 ? '' : 's'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      if (discard()) {
                        action.reset();
                        open(r.id);
                      }
                    }}
                  >
                    Review
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      if (discard()) {
                        action.reset();
                        setTarget(r);
                      }
                    }}
                  >
                    New version
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-haspopup="dialog"
                    aria-expanded={actionsFor?.id === r.id}
                    onClick={() => {
                      action.reset();
                      setActionsFor(r);
                    }}
                  >
                    <SlidersHorizontal size={14} />
                    More actions
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
        {selected && (
          <section className="min-w-0 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="break-all text-lg font-semibold">{detail.data?.title}</h2>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (discard()) open();
                }}
              >
                Close
              </Button>
            </div>
            {detail.isLoading && <Loader label="Loading version history…" />}
            {detail.isError && (
              <Button onClick={() => void detail.refetch()}>Retry loading details</Button>
            )}
            {version && (
              <>
                <select
                  aria-label="Version history"
                  className="field"
                  disabled={busy}
                  value={version.id}
                  onChange={(e) => {
                    if (discard()) {
                      action.reset();
                      open(selected, e.target.value);
                    }
                  }}
                >
                  {detail.data?.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} · {v.originalFileName} ·{' '}
                      {new Date(v.createdAt).toLocaleDateString()}
                    </option>
                  ))}
                </select>
                <div className="flex flex-wrap items-center gap-2">
                  <Status status={version.parseStatus} />
                  {version.parsedData?.userEdited && <Badge variant="outline">Edited</Badge>}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-haspopup="dialog"
                    aria-expanded={versionToolsOpen}
                    onClick={() => {
                      action.reset();
                      setVersionToolsOpen(true);
                    }}
                  >
                    <SlidersHorizontal size={14} />
                    Version tools
                  </Button>
                </div>
                {versionToolsOpen && (
                  <Sheet
                    title="Resume version tools"
                    busy={busy}
                    close={() => setVersionToolsOpen(false)}
                  >
                    <div className="space-y-3 text-sm">
                      {action.error && <p role="alert">{action.error.message} Try again.</p>}
                      {action.data && !busy && <p role="status">{action.data}</p>}
                      <p className="text-muted-foreground">
                        Download the raw uploaded file or re-run extraction on this version.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            getFile(path, version.originalFileName);
                          }}
                        >
                          <Download size={14} />
                          Download original
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            if (
                              discard() &&
                              window.confirm(
                                'Extract resume details again? A successful result replaces saved corrections.',
                              )
                            ) {
                              action.mutate(async () => {
                                const result = ResumeDetailSchema.parse(
                                  await authorized(path + '/reparse', 'POST'),
                                );
                                setDirty(false);
                                client.setQueryData([...key, selected], result);
                                await refresh();
                                return 'Parsing finished. Review the status below.';
                              });
                            }
                          }}
                        >
                          Re-parse
                        </Button>
                      </div>
                    </div>
                  </Sheet>
                )}
                {version.aiModel === 'DETERMINISTIC_FALLBACK' && (
                  <p className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-foreground">
                    Local extraction only reads labeled skills. Check your details and add missing
                    experience before syncing.
                    <DeterministicNotice when={detail.data?.privacyReason} />
                  </p>
                )}
                {version.parseError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300"
                  >
                    {version.parseError}. You can still review the original text and enter
                    corrections manually.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {['Structured editor', 'Extracted text', 'Intelligence'].map((title, i) => (
                    <Button
                      key={title}
                      size="sm"
                      variant={preview === i ? 'default' : 'secondary'}
                      aria-pressed={preview === i}
                      onClick={() => setPreview(i)}
                    >
                      {title}
                    </Button>
                  ))}
                </div>
                {preview === 2 && (
                  <Studio
                    key={version.id}
                    resumeId={selected}
                    version={version}
                    versions={detail.data?.versions ?? []}
                    initialJob={initialJob}
                  />
                )}
                {preview === 1 && (
                  <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-card p-5 font-sans text-sm leading-6 text-foreground">
                    {version.extractedText}
                  </pre>
                )}
                <div hidden={preview !== 0}>
                  <ResumeEditor
                    key={version.id + version.updatedAt}
                    version={version}
                    busy={busy}
                    dirty={() => {
                      setDirty(true);
                      action.reset();
                    }}
                    save={(structuredData) =>
                      action.mutate(async () => {
                        const result = ResumeDetailSchema.parse(
                          await authorized(path + '/parsed-data', 'PUT', {
                            structuredData,
                          }),
                        );
                        setDirty(false);
                        client.setQueryData([...key, selected], result);
                        await refresh();
                        return 'Corrections saved.';
                      })
                    }
                  />
                </div>
                {preview !== 2 && (
                  <Sync key={version.id} version={version} busy={busy || dirty} submit={sync} />
                )}
              </>
            )}
          </section>
        )}
      </div>
      {actionsFor && (
        <Sheet
          title={actionsFor.title + ' · Actions'}
          busy={busy}
          close={() => setActionsFor(null)}
        >
          <div className="space-y-3 text-sm">
            {action.error && <p role="alert">{action.error.message} Try again.</p>}
            {action.data && !busy && <p role="status">{action.data}</p>}
            <PrepLink
              href={'/interview?resumeId=' + actionsFor.id}
              label="Prepare using this resume"
            />
            <div className="flex flex-wrap gap-2">
              {!actionsFor.isDefault && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const targetId = actionsFor.id;
                    setActionsFor(null);
                    action.mutate(async () => {
                      await authorized('/resumes/' + targetId + '/default', 'PATCH', {
                        isDefault: true,
                      });
                      await refresh();
                      return 'Default resume updated.';
                    });
                  }}
                >
                  <Star size={14} />
                  Set default
                </Button>
              )}
              {actionsFor.activeVersion && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const v = actionsFor.activeVersion!;
                    const targetId = actionsFor.id;
                    getFile('/resumes/' + targetId + '/versions/' + v.id, v.originalFileName);
                  }}
                >
                  <Download size={14} />
                  Download
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="text-destructive"
                disabled={busy}
                onClick={() => {
                  const targetResume = actionsFor;
                  if (
                    window.confirm(
                      'Permanently delete ' + targetResume.title + ' and all versions?',
                    )
                  ) {
                    setActionsFor(null);
                    action.mutate(async () => {
                      await authorized('/resumes/' + targetResume.id, 'DELETE');
                      if (selected === targetResume.id) open();
                      client.removeQueries({
                        queryKey: [...key, targetResume.id],
                      });
                      await refresh();
                      return 'Resume deleted.';
                    });
                  }
                }}
              >
                <Trash2 size={14} />
                Delete
              </Button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}
