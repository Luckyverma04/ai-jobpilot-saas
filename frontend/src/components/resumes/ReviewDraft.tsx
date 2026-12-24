import { useMemo, useState } from 'react';
import type { StudioDiff, StudioDraft, StudioLine, StudioVersion } from '@jobpilot/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import {
  AtsComparisonCard,
  ChangeBadge,
  ShareScorecardCard,
  SideBySideSectionsDiff,
} from './DiffAndScorecard';

export function ReviewDraft({
  draft,
  jobId,
  path,
  baseVersionId,
  onSaved,
  initialLabel,
  jobTitle,
  companyName,
}: {
  draft: StudioDraft;
  jobId: string;
  path: string;
  baseVersionId: string;
  onSaved: () => void;
  initialLabel: string;
  jobTitle?: string | null;
  companyName?: string | null;
}) {
  const session = useSession();
  const [label, setLabel] = useState(initialLabel.slice(0, 100));
  const [templateId, setTemplate] = useState('classic');
  const [reject, setReject] = useState(new Set<string>());
  const [showShare, setShowShare] = useState(false);
  const [showFullDiff, setShowFullDiff] = useState(false);
  const old = new Map(draft.original.map((l, i) => [l.id, { line: l, index: i }]));
  const originals = draft.lines.filter((l) => old.has(l.id));
  const positions = new Map(originals.map((l, i) => [l.id, i]));
  const before = [...new Set(draft.original.map((l) => l.section))];
  const after = [...new Set(originals.map((l) => l.section))];
  const reordered = before.join('\n') !== after.join('\n');
  const accepted: StudioLine[] = [];
  const sections = [...new Set(draft.lines.map((l) => l.section))];
  const order = reject.has('order')
    ? sections.map((s) => (originals.some((l) => l.section === s) ? before.shift()! : s))
    : sections;
  for (const section of order) {
    const rows = draft.lines.filter((l) => l.section === section);
    const source = draft.original.filter((l) => l.section === section);
    const queue = rows.filter((l) => old.has(l.id) && !reject.has(l.id));
    let pos = 0;
    for (const l of rows) {
      if (!old.has(l.id)) {
        if (!reject.has(l.id)) accepted.push(l);
        continue;
      }
      const prev = source[pos++]!;
      accepted.push(reject.has(prev.id) ? prev : queue.shift()!);
    }
  }
  const acceptedKey = useMemo(
    () => accepted.map((l) => `${l.id}:${l.section}`).join('|'),
    [accepted],
  );
  const liveCompare = useQuery({
    queryKey: ['studio-compare-draft', baseVersionId, jobId, acceptedKey],
    enabled: accepted.length > 0,
    queryFn: async () => {
      const data = await authorized(path + '/versions/' + baseVersionId + '/compare-draft', 'POST', {
        jobId: jobId || undefined,
        acceptedLines: accepted,
      });
      if (
        data &&
        typeof data === 'object' &&
        'before' in data &&
        'after' in data &&
        'sections' in data
      ) {
        return data as StudioDiff;
      }
      return null;
    },
  });
  const save = useMutation({
    mutationFn: async () =>
      (await authorized(path + '/derived', 'POST', {
        jobId,
        baseVersionId,
        label,
        templateId,
        acceptedLines: accepted,
      })) as StudioVersion,
    onSuccess: onSaved,
  });
  function choice(id: string) {
    return (
      <label className="cv-flow font-medium text-sm">
        <input
          type="checkbox"
          checked={!reject.has(id)}
          onChange={() => {
            const next = new Set(reject);
            if (!next.delete(id)) next.add(id);
            setReject(next);
          }}
        />
        {reject.has(id) ? 'Rejected · restore change' : 'Accept change'}
      </label>
    );
  }
  return (
    <section className="cv-panel space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3>Review changes</h3>
          <p>
            {draft.aiUsed
              ? 'AI wording checked against your source.'
              : 'Deterministic draft · no AI credit charged.'}{' '}
            Uncheck to keep the original. Review every quote before saving.
          </p>
        </div>
        {liveCompare.data && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowFullDiff((prev) => !prev)}
          >
            {showFullDiff ? 'Hide full section diff' : 'Full side-by-side diff'}
          </Button>
        )}
      </div>
      {liveCompare.data && (
        <AtsComparisonCard
          comparison={liveCompare.data}
          onOpenShare={() => setShowShare((s) => !s)}
        />
      )}
      {showShare && liveCompare.data && (
        <ShareScorecardCard
          jobTitle={liveCompare.data.jobTitle || jobTitle || initialLabel}
          companyName={liveCompare.data.companyName || companyName || 'Target Company'}
          before={liveCompare.data.before}
          after={liveCompare.data.after}
          matchedSkills={liveCompare.data.matchedSkillsTop3 ?? []}
          candidateName={session?.fullName}
          onClose={() => setShowShare(false)}
        />
      )}
      {showFullDiff && liveCompare.data && (
        <SideBySideSectionsDiff sections={liveCompare.data.sections} />
      )}
      {reordered && (
        <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Section order · {after.join(' → ')}</p>
            <ChangeBadge change="moved" />
          </div>
          {choice('order')}
        </div>
      )}
      {draft.lines.map((l) => {
        const previous = old.get(l.id);
        const moved = previous && previous.index !== positions.get(l.id);
        const changed = !previous || previous.line.text !== l.text || moved;
        const changeKind = !previous
          ? 'added'
          : previous.line.text !== l.text
            ? 'changed'
            : moved
              ? 'moved'
              : 'same';
        const tip = [
          l.provenance.sourceType,
          l.provenance.citation ?? l.provenance.sourceId,
          l.provenance.quote,
        ].join(' · ');
        return (
          <div key={l.id} title={tip} className="border-t pt-3 text-sm space-y-2">
            {changed ? (
              <>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  <div className="rounded-lg border border-border bg-muted/40 p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <strong>{previous ? 'Original · ' + (previous.index + 1) : 'New Addition'}</strong>
                      <ChangeBadge change={previous ? 'removed' : 'added'} />
                    </div>
                    <p className="text-xs break-words">
                      {previous?.line.text ?? 'Not in original resume version'}
                    </p>
                  </div>
                  <div
                    data-change="added"
                    className="rounded-lg border border-primary/30 bg-background/80 p-2.5 space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>
                        {l.section} · {l.provenance.sourceType}
                        {moved ? ' · move to ' + (positions.get(l.id)! + 1) : ''}
                      </strong>
                      <ChangeBadge change={changeKind} />
                    </div>
                    <p className="text-xs break-words">{l.text}</p>
                  </div>
                </div>
                <details className="text-xs text-muted-foreground">
                  <summary>Source</summary>
                  {tip}
                </details>
                {choice(l.id)}
              </>
            ) : (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 text-xs text-muted-foreground">
                <p className="break-words">{l.text}</p>
                <div className="flex items-start justify-between gap-2">
                  <span className="break-words">{l.text}</span>
                  <ChangeBadge change="same" />
                </div>
              </div>
            )}
          </div>
        );
      })}
      <details>
        <summary>Preview accepted lines</summary>
        {accepted.map((l) => (
          <p key={l.id}>{l.text}</p>
        ))}
      </details>
      <div className="cv-pair">
        <label>
          Version name
          <input
            className="field"
            value={label}
            maxLength={100}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <label>
          Template
          <select
            className="field"
            value={templateId}
            onChange={(e) => setTemplate(e.target.value)}
          >
            <option value="classic">Classic serif</option>
            <option value="compact">Compact sans</option>
          </select>
        </label>
      </div>
      <Button
        loading={save.isPending}
        disabled={!label.trim() || save.isSuccess}
        onClick={() => save.mutate()}
      >
        Save reviewed version
      </Button>
      {save.error && <p role="alert">{save.error.message}</p>}
    </section>
  );
}
