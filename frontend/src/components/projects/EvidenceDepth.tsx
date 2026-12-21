import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import {
  ConsistencySchema,
  KnowledgeGapsSchema,
  GitHubChoicesSchema,
  GitHubStartSchema,
  GuideRepositorySchema,
  type InterviewProjectGuideDto,
  type ConsistencyDto,
  type ProjectRepositoryListDto,
} from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';
import { EvidenceLinks } from './Evidence';
import { useRepositories, useRepository } from './useRepositories';

const card = 'space-y-3 rounded-xl border border-border bg-card p-4 text-sm break-words min-w-0';
const label = 'text-xs font-semibold text-primary';
const error = 'text-sm text-destructive';
const base = '/projects/github';
const guideKey = ['interview', 'projects'];
export function GuideEvidence({ guide }: { guide: InterviewProjectGuideDto }) {
  const qc = useQueryClient();
  const repos = useRepositories(true);
  const id = guide.projectRepositoryId ?? undefined;
  const detail = useRepository(id);
  const link = useMutation({
    mutationFn: async (value: string) =>
      GuideRepositorySchema.parse(
        await authorized('/interview/projects/' + guide.id + '/repository', 'PATCH', {
          projectRepositoryId: value || null,
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: guideKey }),
  });
  const repo = detail.data;
  const implemented =
    repo?.analysis.facts.filter((f) => f.status === 'IMPLEMENTED' && f.evidence.length) ?? [];
  const ideas = repo?.analysis.facts.filter((f) => f.status === 'SUGGESTED') ?? [];
  return (
    <section className={card}>
      <label className="block font-semibold">
        Repository for this guide
        <select
          className="mt-2 block w-full rounded-lg border bg-background p-2"
          value={id ?? ''}
          disabled={repos.isPending || link.isPending}
          onChange={(e) => link.mutate(e.target.value)}
        >
          <option value="">No linked repository</option>
          {repos.data?.repositories.map((r) => (
            <option key={r.id} value={r.id}>
              {r.displayName}
            </option>
          ))}
        </select>
      </label>
      {link.isPending && <p role="status">Saving link…</p>}
      {link.isError && (
        <p role="alert" className={error}>
          Could not save. Please select the repository again.
        </p>
      )}
      <h3 className={label}>{guide.isManual ? 'From your project notes' : 'From your resume'}</h3>
      <p>
        {guide.projectTitle} · {guide.technicalStack.join(', ')}
      </p>
      {id && detail.isPending && <p role="status">Loading code evidence…</p>}
      {id && detail.isError && (
        <Button onClick={() => void detail.refetch()}>Retry code evidence</Button>
      )}
      {repo && (
        <>
          <h3 className={label}>From your code (implemented)</h3>
          {!implemented.length && <p>No cited implementation found.</p>}
          {implemented.slice(0, 6).map((f) => (
            <div key={f.id}>
              <strong>{f.label}</strong> · {f.detail}
              <EvidenceLinks repo={repo} evidence={f.evidence.slice(0, 1)} />
            </div>
          ))}
          <a className="text-primary underline" href={'/interview/projects/repo/' + repo.id}>
            Open all evidence
          </a>
          <h3 className={label}>Suggestions</h3>
          {ideas.slice(0, 3).map((f) => (
            <p key={f.id}>Suggestion · {f.detail}</p>
          ))}
          {!ideas.length && (
            <p>Suggestion · Practice explaining how you verified the behavior of this code.</p>
          )}
        </>
      )}
    </section>
  );
}
function Sources({ item }: { item: Pick<ConsistencyDto['items'][number], 'claims' | 'proofs'> }) {
  return (
    <>
      {item.claims.length > 0 && (
        <p className="text-xs text-muted-foreground">{item.claims.join(' · ')}</p>
      )}
      {item.proofs.map((p) => (
        <div key={p.repositoryId} className="mt-1 text-xs">
          Implemented · {p.owner}/{p.name}
          <EvidenceLinks repo={p} evidence={[p.evidence]} />
        </div>
      ))}
    </>
  );
}
export function EvidenceReports() {
  const { hash } = useLocation();
  const [panel, select] = useState(hash === '#knowledge-gaps' ? 'knowledge-gaps' : '');
  useEffect(() => {
    if (hash === '#knowledge-gaps') {
      select('knowledge-gaps');
      document.getElementById('knowledge-gaps')?.scrollIntoView?.();
    }
  }, [hash]);
  const report = useQuery({
    queryKey: ['projects', 'reports', panel],
    enabled: !!panel,
    queryFn: async ({ signal }) => {
      const data = await authorized('/projects/' + panel, 'GET', undefined, signal);
      return panel === 'consistency'
        ? { comparison: ConsistencySchema.parse(data) }
        : { gaps: KnowledgeGapsSchema.parse(data) };
    },
  });
  const comparison = report.data?.comparison,
    gaps = report.data?.gaps;
  return (
    <section className={card + ' scroll-mt-24'} id="knowledge-gaps">
      <div className="flex flex-wrap gap-2">
        {[
          ['consistency', 'Resume vs code'],
          ['knowledge-gaps', 'Knowledge gaps'],
        ].map(([key, title]) => (
          <Button
            key={key}
            variant={panel === key ? 'default' : 'outline'}
            aria-expanded={panel === key}
            onClick={() => select(panel === key ? '' : key!)}
          >
            {title}
          </Button>
        ))}
      </div>
      {panel && report.isPending && <p role="status">Comparing evidence…</p>}
      {panel && report.isError && (
        <Button onClick={() => void report.refetch()}>Retry report</Button>
      )}
      {comparison && (
        <>
          <p>
            Compared active resume versions and profile skills with {comparison.repositories}{' '}
            connected repositories. A missing reference does not disprove a skill. A dependency or
            build file shows a technology is present, not who wrote it.
          </p>
          {!comparison.items.length && <p>Add skills or connect a repository to start.</p>}
          <div className="grid gap-3 md:grid-cols-2">
            {comparison.items.map((item) => (
              <div className={card} key={item.skill}>
                <strong>{item.skill}</strong>
                <p className={label}>
                  {item.status === 'SUPPORTED'
                    ? 'Supported'
                    : item.status === 'UNSUPPORTED_CLAIM'
                      ? 'Not found in connected repositories'
                      : 'Unclaimed strength'}
                </p>
                <Sources item={item} />
                {item.status === 'UNCLAIMED_STRENGTH' && (
                  <p>Suggestion · Add this only if you confirm your own contribution.</p>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {gaps && (
        <>
          <p>{gaps.jobs} distinct jobs from your saved jobs, applications and top matches.</p>
          {!gaps.jobs ? (
            <p>Save jobs or run matching to see skill demand.</p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-3">
                <h3 className="font-semibold">Knowledge gaps</h3>
                {!gaps.gaps.length && <p>No gaps found in the listed skills.</p>}
                {gaps.gaps.map((g) => (
                  <div key={g.skill} className={card}>
                    <strong>
                      {g.skill} · {g.count} jobs
                    </strong>
                    {g.actions.map((a) => (
                      <p key={a}>{a}</p>
                    ))}
                    <p>
                      <span className={label}>Suggestion · </span>
                      {g.suggestion}
                    </p>
                  </div>
                ))}
              </div>
              <div className="space-y-3">
                <h3 className="font-semibold">Strengths and sources</h3>
                {!gaps.strengths.length && <p>No matching evidence yet.</p>}
                {gaps.strengths.map((g) => (
                  <div key={g.skill} className={card}>
                    <strong>
                      {g.skill} · {g.count} jobs
                    </strong>
                    <Sources item={g} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
export function PrivateAccess({ github }: { github: ProjectRepositoryListDto['github'] }) {
  const qc = useQueryClient();
  const [offset, setOffset] = useState({ installation: 1, page: 1 });
  const [open, setOpen] = useState(false);
  const handled = useRef(false);
  const mutation = useMutation({
    mutationFn: async (
      input:
        | { kind: 'callback'; code: string; state: string }
        | { kind: 'start' | 'disconnect' }
        | { kind: 'connect'; fullName: string },
    ) => {
      if (input.kind === 'start') {
        const { url } = GitHubStartSchema.parse(await authorized(base + '/start', 'POST'));
        if (new URL(url).origin !== 'https://github.com') throw Error();
        window.location.assign(url);
        return;
      }
      if (input.kind === 'callback')
        await authorized(base + '/callback', 'POST', { code: input.code, state: input.state });
      if (input.kind === 'connect')
        await authorized(base + '/repositories', 'POST', { fullName: input.fullName });
      if (input.kind === 'disconnect') {
        await authorized(base, 'DELETE');
        await qc.cancelQueries({ queryKey: ['projects'] });
        qc.removeQueries({ queryKey: ['projects'], type: 'inactive' });
        await qc.resetQueries({ queryKey: ['projects', 'reports'] });
        qc.removeQueries({ queryKey: ['interview', 'library'] });
      }
      setOpen(input.kind === 'callback');
      setOffset({ installation: 1, page: 1 });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['projects'] }),
        qc.invalidateQueries({ queryKey: ['interview'] }),
      ]);
    },
  });
  const { mutate } = mutation;
  useEffect(() => {
    if (!github || handled.current) return;
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code'),
      state = url.searchParams.get('state');
    if (!code || !state) return;
    handled.current = true;
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    window.history.replaceState(window.history.state, '', url);
    mutate({ kind: 'callback', code, state });
  }, [github, mutate]);
  const choices = useQuery({
    queryKey: ['projects', 'choices', offset],
    enabled: !!github?.connected && open && !github.needsReauth,
    queryFn: async ({ signal }) =>
      GitHubChoicesSchema.parse(
        await authorized(
          base + '/repositories?installation=' + offset.installation + '&page=' + offset.page,
          'GET',
          undefined,
          signal,
        ),
      ),
  });
  if (!github) return null;
  const busy = mutation.isPending;
  return (
    <section className={card}>
      <h3 className="font-semibold">Private repositories</h3>
      <p>
        Install the read-only GitHub App for selected repositories, then authorize access. Only
        selected snapshots are stored.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <a
          href={github.installUrl}
          target="_blank"
          rel="noreferrer"
          className="text-primary underline"
        >
          Install or manage GitHub App
        </a>
        <Button disabled={busy} onClick={() => mutation.mutate({ kind: 'start' })}>
          {github.connected ? 'Reauthorize GitHub' : 'Connect private repositories'}
        </Button>
        {github.connected && (
          <>
            {!github.needsReauth && (
              <Button variant="outline" disabled={busy} onClick={() => setOpen(!open)}>
                {open ? 'Close repository list' : 'Choose private repository'}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    'Disconnect GitHub and permanently delete your private repository data?',
                  )
                )
                  mutation.mutate({ kind: 'disconnect' });
              }}
            >
              Disconnect GitHub
            </Button>
          </>
        )}
      </div>
      {busy && <p role="status">Updating GitHub access…</p>}
      {github.needsReauth && <p>Reauthorize GitHub to restore access.</p>}
      {mutation.isError && (
        <p role="alert" className={error}>
          {mutation.error.message}
        </p>
      )}
      {open && github.connected && !github.needsReauth && (
        <>
          {choices.isPending && <p role="status">Loading repositories…</p>}
          {choices.isError && (
            <Button onClick={() => void choices.refetch()}>Retry GitHub list</Button>
          )}
          {choices.data && !choices.data.repositories.length && (
            <p>No private repositories on this page.</p>
          )}
          {choices.data?.repositories.map((fullName) => (
            <button
              type="button"
              disabled={busy}
              className="block break-all text-left text-primary underline"
              key={fullName}
              onClick={() => mutation.mutate({ kind: 'connect', fullName })}
            >
              Connect {fullName}
            </button>
          ))}
          {choices.data?.more && (
            <Button
              disabled={busy}
              onClick={() =>
                setOffset(
                  choices.data.nextInstallation
                    ? { installation: offset.installation + 1, page: 1 }
                    : { ...offset, page: offset.page + 1 },
                )
              }
            >
              Next page
            </Button>
          )}
        </>
      )}
    </section>
  );
}
