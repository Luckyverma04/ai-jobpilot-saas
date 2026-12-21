import { PrivateAccess } from './EvidenceDepth';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Github, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import {
  repositoryErrorMessage,
  useConnectRepository,
  useDeleteRepository,
  useRefreshRepository,
  useRepositories,
} from './useRepositories';

export function ConnectRepository() {
  const list = useRepositories(true);
  const connect = useConnectRepository();
  const refresh = useRefreshRepository();
  const remove = useDeleteRepository();
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function run<T>(action: () => Promise<T>, done: (value: T) => string) {
    setMessage(null);
    try {
      setMessage({ text: done(await action()), error: false });
    } catch (error) {
      setMessage({ text: repositoryErrorMessage(error), error: true });
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (connect.isPending || !url.trim()) return;
    void run(() => connect.mutateAsync(url.trim()), (repo) => {
      setUrl('');
      return `Connected ${repo.displayName}.`;
    });
  };

  const repositories = list.data?.repositories ?? [];
  return (
    <Card className="border-border shadow-sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Github className="h-4 w-4 text-primary" />
          Connect GitHub repository
        </CardTitle>
        <CardDescription>
          Analyse a public repository to get evidence-backed architecture notes and interview
          questions. For public URLs, only public code is read; secrets are redacted and nothing is
          executed.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <PrivateAccess github={list.data?.github} />
        <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
          <label className="min-w-[260px] flex-1 space-y-1 text-xs">
            <span className="font-medium text-muted-foreground">Repository URL</span>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/name"
              inputMode="url"
              autoComplete="off"
              className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
            />
          </label>
          <Button type="submit" disabled={connect.isPending || !url.trim()}>
            {connect.isPending ? <Spinner /> : null}
            Connect repository
          </Button>
        </form>
        <div aria-live="polite">
          {message ? (
            <p
              role={message.error ? 'alert' : 'status'}
              className={message.error ? 'text-sm text-rose-600' : 'text-sm text-emerald-700'}
            >
              {message.text}
            </p>
          ) : null}
        </div>

        {list.isError ? (
          <p className="text-sm text-muted-foreground">Could not load connected repositories.</p>
        ) : repositories.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {repositories.map((repo) => (
              <li key={repo.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 space-y-0.5">
                  <Link
                    to={`/interview/projects/repo/${repo.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {repo.displayName}
                    {repo.visibility === 'PRIVATE' ? ' (Private)' : null}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    <span className="font-mono">{repo.commitSha.slice(0, 7)}</span> ·{' '}
                    {repo.fileCount} files · analysed {new Date(repo.analyzedAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`Refresh ${repo.displayName}`}
                    disabled={refresh.isPending}
                    onClick={() =>
                      void run(
                        () => refresh.mutateAsync(repo.id),
                        (r) =>
                          r.unchanged
                            ? `${repo.displayName} is already up to date.`
                            : `Re-analysed ${repo.displayName}.`,
                      )
                    }
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Refresh
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`Delete ${repo.displayName}`}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (!window.confirm(`Delete ${repo.displayName} and its stored analysis?`))
                        return;
                      void run(
                        () => remove.mutateAsync(repo.id),
                        () => `Deleted ${repo.displayName}.`,
                      );
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : list.isSuccess ? (
          <p className="text-sm text-muted-foreground">
            No repositories connected yet{list.data ? ` (limit ${list.data.limit}).` : '.'}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
