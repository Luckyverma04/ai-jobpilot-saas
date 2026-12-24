import { useState } from 'react';
import type { StudioDiff } from '@jobpilot/shared';
import { useSession } from '@/api/client';
import {
  ArrowUpDown,
  Award,
  Check,
  Copy,
  Download,
  Minus,
  Pencil,
  Plus,
  Share2,
  TrendingUp,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

type ChangeKind = 'added' | 'removed' | 'moved' | 'changed' | 'same';

const CHANGE_META: Record<
  ChangeKind,
  { label: string; badgeClass: string; Icon: typeof Plus }
> = {
  added: {
    label: 'Added',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
    Icon: Plus,
  },
  removed: {
    label: 'Removed',
    badgeClass: 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-200',
    Icon: Minus,
  },
  moved: {
    label: 'Moved',
    badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
    Icon: ArrowUpDown,
  },
  changed: {
    label: 'Changed',
    badgeClass: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-800 dark:text-indigo-200',
    Icon: Pencil,
  },
  same: {
    label: 'Unchanged',
    badgeClass: 'border-border bg-muted/60 text-muted-foreground',
    Icon: Check,
  },
};

export function ChangeBadge({ change }: { change: string }) {
  const normalized: ChangeKind =
    change === 'added' ||
    change === 'removed' ||
    change === 'moved' ||
    change === 'changed' ||
    change === 'same'
      ? change
      : 'changed';
  const meta = CHANGE_META[normalized];
  const Icon = meta.Icon;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}

export function SideBySideSectionsDiff({ sections }: { sections: StudioDiff['sections'] }) {
  return (
    <div className="space-y-3">
      {sections.map((section, idx) => (
        <div
          key={`${section.name}-${idx}`}
          className="rounded-xl border border-border bg-card/80 p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-foreground">{section.name}</h4>
            <ChangeBadge change={section.change} />
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div className="rounded-lg border border-border bg-muted/40 p-2.5 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Original
              </p>
              {section.lines.filter((l) => l.change !== 'added').length === 0 ? (
                <p className="text-xs italic text-muted-foreground">No original lines in section</p>
              ) : (
                <ul className="space-y-1.5">
                  {section.lines
                    .filter((l) => l.change !== 'added')
                    .map((l, lineIdx) => (
                      <li key={lineIdx} className="flex items-start gap-2 text-xs text-foreground break-words">
                        <ChangeBadge change={l.change} />
                        <span className="min-w-0 flex-1">{l.text}</span>
                      </li>
                    ))}
                </ul>
              )}
            </div>
            <div className="rounded-lg border border-border bg-background/70 p-2.5 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Tailored
              </p>
              {section.lines.filter((l) => l.change !== 'removed').length === 0 ? (
                <p className="text-xs italic text-muted-foreground">Removed in tailored version</p>
              ) : (
                <ul className="space-y-1.5">
                  {section.lines
                    .filter((l) => l.change !== 'removed')
                    .map((l, lineIdx) => (
                      <li key={lineIdx} className="flex items-start gap-2 text-xs text-foreground break-words">
                        <ChangeBadge change={l.change} />
                        <span className="min-w-0 flex-1">{l.text}</span>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

const SUBSCORE_LABELS: Array<{
  key: keyof NonNullable<StudioDiff['afterSubScores']>;
  label: string;
}> = [
  { key: 'parseability', label: 'Parseability' },
  { key: 'structure', label: 'Structure' },
  { key: 'keywords', label: 'Keywords' },
  { key: 'impact', label: 'Impact' },
  { key: 'hygiene', label: 'Hygiene' },
];

export function AtsComparisonCard({
  comparison,
  onOpenShare,
}: {
  comparison: StudioDiff;
  onOpenShare?: () => void;
}) {
  const deltaSign = comparison.delta > 0 ? `+${comparison.delta}` : String(comparison.delta);
  return (
    <div
      className="rounded-xl border border-primary/30 bg-card/90 p-4 space-y-3"
      aria-label="ATS Before and After Comparison"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-primary" aria-hidden="true" />
          <p className="text-base font-bold tabular-nums text-foreground">
            ATS {comparison.before} → {comparison.after}{' '}
            <span className="ml-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
              {deltaSign} pts
            </span>
          </p>
        </div>
        {onOpenShare && (
          <Button type="button" size="sm" variant="outline" onClick={onOpenShare}>
            <Award className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Share scorecard
          </Button>
        )}
      </div>

      {comparison.afterSubScores && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {SUBSCORE_LABELS.map(({ key, label }) => {
            const b = comparison.beforeSubScores?.[key] ?? null;
            const a = comparison.afterSubScores?.[key] ?? null;
            if (b === null && a === null) return null;
            return (
              <div
                key={key}
                className="rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-xs"
              >
                <span className="block text-[11px] text-muted-foreground">{label}</span>
                <strong className="tabular-nums text-foreground">
                  {b ?? '—'} → {a ?? '—'}
                </strong>
              </div>
            );
          })}
        </div>
      )}

      {comparison.movedKeywords && comparison.movedKeywords.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-foreground">
            Keywords improved (missing/weak → present)
          </p>
          <div className="flex flex-wrap gap-1.5">
            {comparison.movedKeywords.map((k) => (
              <span
                key={`${k.skill}-${k.to}`}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                {k.skill}: {k.from} → {k.to}
              </span>
            ))}
          </div>
        </div>
      )}

      {comparison.reasons && comparison.reasons.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-semibold text-foreground">Why it went up</p>
          <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
            {comparison.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

type ScorecardData = {
  jobTitle: string;
  companyName: string;
  before: number;
  after: number;
  matchedSkills: string[];
  candidateName?: string | null;
};

async function drawScorecardPng(data: ScorecardData, includeName: boolean): Promise<Blob> {
  const delta = data.after - data.before;
  const deltaText = delta >= 0 ? `+${delta} pts` : `${delta} pts`;
  const skills = data.matchedSkills.slice(0, 3);
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) {
    const safeName =
      includeName && data.candidateName
        ? `<text x="64" y="540" fill="#cbd5e1" font-size="22">Candidate: ${data.candidateName.replace(/[<>&"]/g, '')}</text>`
        : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" rx="24" fill="#0f172a"/><text x="64" y="88" fill="#a5b4fc" font-size="26" font-weight="bold">AI JobPilot · ATS Scorecard</text><text x="64" y="165" fill="#f8fafc" font-size="42" font-weight="bold">${data.jobTitle.replace(/[<>&"]/g, '')}</text><text x="64" y="215" fill="#94a3b8" font-size="28">${data.companyName.replace(/[<>&"]/g, '')}</text><text x="64" y="330" fill="#34d399" font-size="64" font-weight="bold">ATS ${data.before} → ${data.after} (${deltaText})</text>${safeName}</svg>`;
    return new Blob([svg], { type: 'image/svg+xml' });
  }

  const grad = ctx.createLinearGradient(0, 0, 1200, 630);
  grad.addColorStop(0, '#0b1026');
  grad.addColorStop(1, '#1e1b4b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1200, 630);

  ctx.strokeStyle = 'rgba(165, 180, 252, 0.35)';
  ctx.lineWidth = 4;
  ctx.strokeRect(24, 24, 1152, 582);

  ctx.fillStyle = '#a5b4fc';
  ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
  ctx.fillText('AI JobPilot · Tailoring Scorecard', 64, 84);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 44px system-ui, -apple-system, sans-serif';
  ctx.fillText(data.jobTitle.slice(0, 48), 64, 160);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '28px system-ui, -apple-system, sans-serif';
  ctx.fillText(data.companyName.slice(0, 56), 64, 208);

  ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
  ctx.fillRect(64, 252, 540, 118);
  ctx.fillStyle = '#6ee7b7';
  ctx.font = 'bold 54px system-ui, -apple-system, sans-serif';
  ctx.fillText(`ATS ${data.before} → ${data.after}`, 90, 322);
  ctx.fillStyle = '#a7f3d0';
  ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
  ctx.fillText(deltaText, 90, 355);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
  ctx.fillText('Top matched skills:', 64, 430);
  ctx.fillStyle = '#c7d2fe';
  ctx.font = '24px system-ui, -apple-system, sans-serif';
  ctx.fillText(skills.length ? skills.join('  •  ') : 'Grounded resume match', 64, 470);

  if (includeName && data.candidateName) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Candidate: ${data.candidateName}`, 64, 542);
  }

  ctx.fillStyle = '#64748b';
  ctx.font = '18px system-ui, -apple-system, sans-serif';
  ctx.fillText('Generated locally in your browser · No data uploaded', 64, 578);

  return await new Promise<Blob>((resolve) => {
    canvas.toBlob(
      (b) => resolve(b ?? new Blob([], { type: 'image/png' })),
      'image/png',
    );
  });
}

export function ShareScorecardCard({
  jobTitle,
  companyName,
  before,
  after,
  matchedSkills,
  candidateName,
  onClose,
}: ScorecardData & { onClose?: () => void }) {
  // Privacy first: candidate name is OFF by default.
  const [includeName, setIncludeName] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const top3 = matchedSkills.slice(0, 3);
  const delta = after - before;
  const deltaText = delta >= 0 ? `+${delta} pts` : `${delta} pts`;
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  async function handleDownload() {
    setBusy(true);
    setStatus(null);
    try {
      const blob = await drawScorecardPng(
        { jobTitle, companyName, before, after, matchedSkills: top3, candidateName },
        includeName,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `jobpilot-scorecard-${after}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus('Scorecard downloaded locally (nothing was uploaded).');
    } catch {
      setStatus('Could not render scorecard download in this browser.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    setBusy(true);
    setStatus(null);
    try {
      const blob = await drawScorecardPng(
        { jobTitle, companyName, before, after, matchedSkills: top3, candidateName },
        includeName,
      );
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' &&
        typeof ClipboardItem !== 'undefined'
      ) {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        setStatus('Scorecard image copied to clipboard.');
      } else {
        setStatus('Image clipboard copy is unavailable here; use Download PNG instead.');
      }
    } catch {
      setStatus('Could not copy image to clipboard; use Download PNG instead.');
    } finally {
      setBusy(false);
    }
  }

  async function handleWebShare() {
    if (!canShare) return;
    setBusy(true);
    setStatus(null);
    try {
      const blob = await drawScorecardPng(
        { jobTitle, companyName, before, after, matchedSkills: top3, candidateName },
        includeName,
      );
      const file = new File([blob], `jobpilot-scorecard-${after}.png`, {
        type: blob.type || 'image/png',
      });
      await navigator.share({
        title: `ATS Scorecard · ${jobTitle}`,
        text: `${jobTitle} at ${companyName}: ATS ${before} → ${after} (${deltaText}) on AI JobPilot`,
        files: [file],
      });
      setStatus('Shared scorecard.');
    } catch {
      setStatus('Share cancelled or unavailable.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="rounded-xl border border-primary/35 bg-card p-4 space-y-3 shadow-sm"
      role="region"
      aria-label="Shareable ATS Scorecard"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-foreground">Shareable ATS Scorecard</h4>
          <p className="text-xs text-muted-foreground">
            Drawn locally in your browser. Nothing is uploaded or stored on any server.
          </p>
        </div>
        {onClose && (
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        )}
      </div>

      {/* Faithful live card preview */}
      <div className="rounded-xl border border-indigo-400/30 bg-slate-950 p-5 text-slate-100 space-y-3">
        <div className="flex items-center justify-between text-xs font-semibold text-indigo-300">
          <span>AI JobPilot · ATS Scorecard</span>
          <span>Browser Preview</span>
        </div>
        <div>
          <p className="text-lg font-bold text-white break-words">{jobTitle}</p>
          <p className="text-sm text-slate-300">{companyName}</p>
        </div>
        <div className="inline-flex items-baseline gap-3 rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-3.5 py-2">
          <span className="text-2xl font-bold tabular-nums text-emerald-300">
            ATS {before} → {after}
          </span>
          <span className="text-xs font-semibold text-emerald-200">{deltaText}</span>
        </div>
        <div className="space-y-1">
          <p className="text-[11px] uppercase tracking-wide text-slate-400">Top 3 matched skills</p>
          <div className="flex flex-wrap gap-1.5">
            {top3.length > 0 ? (
              top3.map((skill) => (
                <span
                  key={skill}
                  className="rounded-full border border-indigo-300/30 bg-indigo-500/20 px-2.5 py-0.5 text-xs text-indigo-100"
                >
                  {skill}
                </span>
              ))
            ) : (
              <span className="text-xs text-slate-300">Grounded resume match</span>
            )}
          </div>
        </div>
        {includeName && candidateName && (
          <p className="text-xs text-slate-300">Candidate: {candidateName}</p>
        )}
      </div>

      <label className="inline-flex min-h-[44px] items-center gap-2 text-xs font-medium text-foreground">
        <input
          type="checkbox"
          checked={includeName}
          onChange={(e) => setIncludeName(e.target.checked)}
        />
        <span>Include my name on scorecard (off by default)</span>
      </label>

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="default" disabled={busy} onClick={() => void handleDownload()}>
          <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          Download PNG
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void handleCopy()}>
          <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          Copy image
        </Button>
        {canShare && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void handleWebShare()}
          >
            <Share2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Share
          </Button>
        )}
      </div>
      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}

export function SavedComparisonBlock({ diff }: { diff: StudioDiff }) {
  const session = useSession();
  const [showShare, setShowShare] = useState(false);
  return (
    <div className="space-y-3">
      <AtsComparisonCard comparison={diff} onOpenShare={() => setShowShare((s) => !s)} />
      {showShare && (
        <ShareScorecardCard
          jobTitle={diff.jobTitle || 'Tailored Resume'}
          companyName={diff.companyName || 'Target Role'}
          before={diff.before}
          after={diff.after}
          matchedSkills={diff.matchedSkillsTop3 ?? []}
          candidateName={session?.fullName}
          onClose={() => setShowShare(false)}
        />
      )}
      <SideBySideSectionsDiff sections={diff.sections} />
    </div>
  );
}
