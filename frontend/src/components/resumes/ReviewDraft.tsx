import { useState } from 'react';
import type { StudioDraft, StudioLine, StudioVersion } from '@jobpilot/shared';
import { useMutation } from '@tanstack/react-query';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';

export function ReviewDraft({
  draft,
  jobId,
  path,
  baseVersionId,
  onSaved,
  initialLabel,
}: {
  draft: StudioDraft;
  jobId: string;
  path: string;
  baseVersionId: string;
  onSaved: () => void;
  initialLabel: string;
}) {
  const [label, setLabel] = useState(initialLabel.slice(0, 100));
  const [templateId, setTemplate] = useState('classic');
  const [reject, setReject] = useState(new Set<string>());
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
      <h3>Review changes</h3>
      <p>
        {draft.aiUsed
          ? 'AI wording checked against your source.'
          : 'Deterministic draft · no AI credit charged.'}{' '}
        Uncheck to keep the original. Review every quote before saving.
      </p>
      {reordered && (
        <div>
          <p>Section order · {after.join(' → ')}</p>
          {choice('order')}
        </div>
      )}
      {draft.lines.map((l) => {
        const previous = old.get(l.id);
        const moved = previous && previous.index !== positions.get(l.id);
        const changed = !previous || previous.line.text !== l.text || moved;
        const tip = [
          l.provenance.sourceType,
          l.provenance.citation ?? l.provenance.sourceId,
          l.provenance.quote,
        ].join(' · ');
        return (
          <div key={l.id} title={tip} className="border-t pt-2 text-sm space-y-1">
            {changed ? (
              <>
                <div className="cv-pair">
                  <div>
                    <strong>{previous ? 'Original · ' + (previous.index + 1) : 'Addition'}</strong>
                    <p>{previous?.line.text}</p>
                  </div>
                  <div data-change="added">
                    <strong>
                      {l.section} · {l.provenance.sourceType}
                      {moved ? ' · move to ' + (positions.get(l.id)! + 1) : ''}
                    </strong>
                    <p>{l.text}</p>
                  </div>
                </div>
                <details>
                  <summary>Source</summary>
                  {tip}
                </details>
                {choice(l.id)}
              </>
            ) : (
              <p>{l.text}</p>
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
