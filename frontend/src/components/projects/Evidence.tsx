import type { ProjectEvidenceDto, ProjectFactDto } from '@jobpilot/shared';
import { Badge } from '@/components/ui/badge';

const CHIPS = {
  IMPLEMENTED: { label: 'Implemented', variant: 'success' },
  SUGGESTED: { label: 'Suggestion', variant: 'info' },
  ASSUMED: { label: 'Assumption', variant: 'warning' },
} as const;

export function StatusChip({ status }: { status: ProjectFactDto['status'] }) {
  const chip = CHIPS[status];
  return <Badge variant={chip.variant}>{chip.label}</Badge>;
}

export function evidenceUrl(
  repo: { owner: string; name: string; commitSha: string },
  e: Pick<ProjectEvidenceDto, 'path' | 'startLine' | 'endLine'>,
) {
  const path = e.path.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${repo.owner}/${repo.name}/blob/${repo.commitSha}/${path}#L${e.startLine}-L${e.endLine}`;
}

export function EvidenceLinks({
  repo,
  evidence,
}: {
  repo: { owner: string; name: string; commitSha: string };
  evidence: ProjectEvidenceDto[];
}) {
  if (!evidence.length) return null;
  return (
    <ul className="mt-1 space-y-1 text-xs">
      {evidence.map((e) => (
        <li key={`${e.path}:${e.startLine}`}>
          <a
            href={evidenceUrl(repo, e)}
            target="_blank"
            rel="noreferrer noopener"
            className="font-mono text-primary underline-offset-2 hover:underline"
          >
            {e.path}:{e.startLine}
            {e.endLine > e.startLine ? `-${e.endLine}` : ''}
          </a>
          <code className="mt-0.5 block overflow-x-auto whitespace-pre rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
            {e.snippet}
          </code>
        </li>
      ))}
    </ul>
  );
}
