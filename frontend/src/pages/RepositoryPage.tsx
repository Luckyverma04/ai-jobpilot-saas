import { ErrorState } from '@/components/ui/States';
import { useId, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { ProjectFactDto, ProjectRepositoryDetailDto } from '@jobpilot/shared';
import { FolderGit2, Sparkles } from 'lucide-react';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { EvidenceLinks, StatusChip } from '@/components/projects/Evidence';
import {
  repositoryErrorMessage,
  useAskRepository,
  useRepositorySummary,
  useRepository,
} from '@/components/projects/useRepositories';
import { PageHeader } from '@/components/ui/PagePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import { Skeleton } from '@/components/ui/skeleton';

const TABS = ['Overview', 'Architecture', 'Questions', 'Ask', 'Evidence'] as const;
type Tab = (typeof TABS)[number];
type Repo = ProjectRepositoryDetailDto;

function FactItem({ fact, repo }: { fact: ProjectFactDto; repo: Repo }) {
  return (
    <li className="space-y-1 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{fact.label}</span>
        <StatusChip status={fact.status} />
      </div>
      <p className="text-xs text-muted-foreground">{fact.detail}</p>
      {fact.reason ? <p className="text-xs italic text-muted-foreground">Why: {fact.reason}</p> : null}
      <EvidenceLinks repo={repo} evidence={fact.evidence} />
    </li>
  );
}

function FactList({ ids, repo }: { ids: string[]; repo: Repo }) {
  const facts = ids.flatMap((id) => repo.analysis.facts.find((f) => f.id === id) ?? []);
  if (!facts.length) return null;
  return (
    <ul className="space-y-2">
      {facts.map((fact) => (
        <FactItem key={fact.id} fact={fact} repo={repo} />
      ))}
    </ul>
  );
}

function Section({ title, summary, factIds, repo }: { title: string; summary: string; factIds: string[]; repo: Repo }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{summary}</CardDescription>
      </CardHeader>
      <CardContent>
        <FactList ids={factIds} repo={repo} />
      </CardContent>
    </Card>
  );
}

function Overview({ repo }: { repo: Repo }) {
  const { views, stats } = repo.analysis;
  const summary = useRepositorySummary(repo.id);
  const sections = summary.data?.sections ?? repo.aiSummary?.sections ?? null;
  return (
    <div className="space-y-4">
      <Section
        title="Overview"
        summary={views.overview.summary}
        factIds={views.overview.factIds.slice(0, 12)}
        repo={repo}
      />
      <p className="text-xs text-muted-foreground">
        Analysed {stats.fileCount} files ({stats.skippedCount} skipped) at commit{' '}
        <span className="font-mono">{repo.commitSha.slice(0, 7)}</span> on {repo.defaultBranch}.
      </p>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Improvement suggestions</CardTitle>
          <CardDescription>
            Derived from what was not found. These are not implemented in your code.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {views.risks.length ? (
            <FactList ids={views.risks.map((r) => r.factId)} repo={repo} />
          ) : (
            <p className="text-sm text-muted-foreground">
              No suggestions: common basics were detected.
            </p>
          )}
        </CardContent>
      </Card>
      {repo.visibility === 'PRIVATE' ? (
        <p className="text-sm text-muted-foreground">
          Private repository · Local analysis only. External AI write-ups are disabled.
        </p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">AI write-up</CardTitle>
            <CardDescription>
              Optional narrative built only from the facts above. Uses 1 AI credit; if the AI is
              unavailable or cannot be verified you get the deterministic overview and no charge.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button variant="ai" type="button" disabled={summary.isPending} onClick={() => summary.mutate()}>
              {summary.isPending ? <Spinner /> : <Sparkles className="mr-1.5 h-4 w-4" />}
              Generate AI write-up
            </Button>
            {summary.isError ? (
              <p role="alert" className="text-sm text-rose-600">
                {repositoryErrorMessage(summary.error)}
              </p>
            ) : null}
            {summary.data ? (
              <p role="status" className="text-xs text-muted-foreground">
                {summary.data.mode === 'AI'
                  ? summary.data.cached
                    ? 'Showing the saved AI write-up for this commit (no credit used).'
                    : `AI write-up generated (${summary.data.creditsCharged} credit used).`
                  : 'AI was unavailable, so this is the deterministic overview (no credit used).'}
              </p>
            ) : null}
            {sections?.map((s) => (
              <div key={s.title} className="space-y-1 rounded-lg border border-border p-3">
                <h4 className="text-sm font-medium">{s.title}</h4>
                <p className="text-sm">{s.body}</p>
                <FactList ids={s.factIds} repo={repo} />
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Architecture({ repo }: { repo: Repo }) {
  const { views } = repo.analysis;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Request lifecycle</CardTitle>
          <CardDescription>Entry point → middleware → routes → data, in the order they appear in the code.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-3">
            {views.requestLifecycle.map((step) => (
              <li key={step.step} className="space-y-1">
                <p className="text-sm font-medium">{step.step}. {step.title}</p>
                <p className="text-xs text-muted-foreground">{step.detail}</p>
                <FactList ids={step.factIds.slice(0, 4)} repo={repo} />
              </li>
            ))}
          </ol>
          {!views.requestLifecycle.length ? <p className="text-sm text-muted-foreground">No request flow was detected.</p> : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Data model</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {views.dataModel.models.length ? (
            <>
              <ul className="space-y-1 text-sm">
                {views.dataModel.models.map((m) => (
                  <li key={m.factId}><span className="font-medium">{m.name}</span>: {m.fields.join(', ') || 'fields not detected'}</li>
                ))}
              </ul>
              <FactList ids={views.dataModel.relations.map((r) => r.factId)} repo={repo} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No data models were detected.</p>
          )}
        </CardContent>
      </Card>
      <Section {...views.auth} repo={repo} />
      <Section {...views.cachingAndQueues} repo={repo} />
      <Section {...views.docker} repo={repo} />
      <Section {...views.deployment} repo={repo} />
    </div>
  );
}

function Questions({ repo }: { repo: Repo }) {
  const { questions, facts } = repo.analysis;
  if (!questions.length) return <p className="text-sm text-muted-foreground">No questions could be generated from the detected facts.</p>;
  return (
    <ul className="space-y-3">
      {questions.map((q) => (
        <li key={q.id} className="space-y-2 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip status={q.kind === 'IMPLEMENTED' ? 'IMPLEMENTED' : 'SUGGESTED'} />
            <Badge variant="outline">{q.difficulty.toLowerCase()}</Badge>
            <Badge variant="outline">{q.category}</Badge>
          </div>
          <p className="text-sm font-medium">{q.question}</p>
          <details className="text-sm">
            <summary className="cursor-pointer text-primary">Answer outline</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
              {q.answerOutline.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </details>
          <EvidenceLinks
            repo={repo}
            evidence={q.evidenceRefs.flatMap((id) => facts.find((f) => f.id === id)?.evidence.slice(0, 1) ?? [])}
          />
        </li>
      ))}
    </ul>
  );
}

function Ask({ repo }: { repo: Repo }) {
  const ask = useAskRepository(repo.id);
  const [question, setQuestion] = useState('');
  const inputId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (question.trim().length >= 3 && !ask.isPending) ask.mutate(question.trim());
  };
  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
        <div className="min-w-[260px] flex-1 space-y-1">
          <label htmlFor={inputId} className="text-xs font-medium text-muted-foreground">Ask about this repository</label>
          <input
            id={inputId}
            value={question}
            maxLength={500}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="How is authentication implemented?"
            className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
          />
        </div>
        <Button type="submit" disabled={ask.isPending || question.trim().length < 3}>
          {ask.isPending ? <Spinner /> : null}
          Ask
        </Button>
      </form>
      <div aria-live="polite" className="space-y-3">
        {ask.isError ? <p role="alert" className="text-sm text-rose-600">{repositoryErrorMessage(ask.error)}</p> : null}
        {ask.data?.status === 'NOT_FOUND' ? (
          <p className="rounded-lg border border-border p-3 text-sm">{ask.data.answer}</p>
        ) : ask.data ? (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <p className="text-sm">{ask.data.answer}</p>
            <EvidenceLinks repo={repo} evidence={ask.data.citations} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Evidence({ repo }: { repo: Repo }) {
  const categories = [...new Set(repo.analysis.facts.map((f) => f.category))];
  return (
    <div className="space-y-4">
      {categories.map((category) => (
        <Card key={category}>
          <CardHeader><CardTitle className="text-base capitalize">{category}</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {repo.analysis.facts.filter((f) => f.category === category).map((fact) => (
                <FactItem key={fact.id} fact={fact} repo={repo} />
              ))}
            </ul>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default function RepositoryPage() {
  const { id } = useParams();
  const { data: repo, isLoading, isError, isFetching, refetch } = useRepository(id);
  const [tab, setTab] = useState<Tab>('Overview');
  const panelId = useId();

  return (
    <div className="space-y-6">
      <InterviewSubNav />
      <PageHeader
        title={repo?.displayName ?? 'Repository'}
        subtitle="Every claim below is tied to a file and line in your repository, or is clearly marked as a suggestion or assumption."
        icon={FolderGit2}
        actions={<Button asChild variant="outline" size="sm"><Link to="/interview/projects">All projects</Link></Button>}
      />
      {isLoading ? (
        <div role="status">
          <span className="sr-only">Loading repository</span>
          <Skeleton aria-hidden="true" className="h-64 w-full" />
        </div>
      ) : null}
      {isError ? (
        <ErrorState
          title="Repository unavailable"
          error={new Error('It may have been deleted, or could not be loaded.')}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : null}
      {repo ? (
        <>
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Repository sections">
            {TABS.map((name) => (
              <Button
                key={name}
                type="button"
                role="tab"
                id={`${panelId}-${name}`}
                aria-selected={tab === name}
                aria-controls={panelId}
                size="sm"
                variant={tab === name ? 'default' : 'secondary'}
                onClick={() => setTab(name)}
              >
                {name}
              </Button>
            ))}
          </div>
          <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`}>
            {tab === 'Overview' ? <Overview repo={repo} /> : null}
            {tab === 'Architecture' ? <Architecture repo={repo} /> : null}
            {tab === 'Questions' ? <Questions repo={repo} /> : null}
            {tab === 'Ask' ? <Ask repo={repo} /> : null}
            {tab === 'Evidence' ? <Evidence repo={repo} /> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
