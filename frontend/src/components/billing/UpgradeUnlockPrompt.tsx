import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { useSession } from '@/api/client';
import { useUsageMeter } from '@/components/UsageMeter';
import { Button } from '@/components/ui/button';

export type LimitUnlockKey = 'quick_search' | 'match_run' | 'saved_jobs' | 'resumes';

type LimitCopy = {
  title: string;
  detail: string;
};

const LIMIT_COPY: Record<LimitUnlockKey, LimitCopy> = {
  quick_search: {
    title: 'What Pro would unlock: 20 quick searches/day',
    detail:
      'Free includes 3 quick searches per day. Pro and Job Sprint unlock 20 quick searches per day.',
  },
  match_run: {
    title: 'What Pro would unlock: 15 match runs/day',
    detail:
      'Free includes 3 match runs per day (up to 30 jobs). Pro and Job Sprint unlock 15 match runs per day (up to 200 jobs each).',
  },
  saved_jobs: {
    title: 'What Pro would unlock: 200 saved jobs',
    detail:
      'Free allows up to 20 saved jobs. Pro and Job Sprint unlock up to 200 saved jobs.',
  },
  resumes: {
    title: 'What Pro would unlock: 5 stored resumes',
    detail:
      'Free allows 1 stored resume. Pro and Job Sprint unlock up to 5 stored resumes.',
  },
};

export function isLimitHitError(error: unknown, expectedKey?: LimitUnlockKey): boolean {
  if (!error) return false;
  const msg = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : undefined;
  const isQuotaCode = code === 'QUOTA_EXCEEDED' || code === 'PLAN_LIMIT';
  const matchesGeneric =
    isQuotaCode ||
    /\b(limit reached|upgrade your plan|quick search limit|match run limit|saved jobs limit|resume storage limit)\b/i.test(
      msg,
    );
  if (!matchesGeneric) return false;
  if (!expectedKey) return true;
  if (expectedKey === 'quick_search') return /quick search/i.test(msg) || isQuotaCode;
  if (expectedKey === 'match_run') return /match run/i.test(msg) || isQuotaCode;
  if (expectedKey === 'saved_jobs') return /saved job/i.test(msg) || isQuotaCode;
  if (expectedKey === 'resumes') return /resume/i.test(msg) || isQuotaCode;
  return true;
}

function storageKeyFor(userId: string | undefined, limitKey: LimitUnlockKey): string {
  return `jobpilot:unlock-prompt:${userId ?? 'anon'}:${limitKey}`;
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function readShownToday(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === todayKey();
  } catch {
    return false;
  }
}

function writeShownToday(key: string): void {
  try {
    window.localStorage.setItem(key, todayKey());
  } catch {
    /* Ignore storage quota or private browsing errors. */
  }
}

// Tracks currently open error instances across React StrictMode double-effect mounts.
const activePromptErrors = new WeakSet<object>();

export function UpgradeUnlockPrompt({
  limitKey,
  error,
}: {
  limitKey: LimitUnlockKey;
  error: unknown;
}) {
  const user = useSession();
  const { data: meter } = useUsageMeter();
  const [visible, setVisible] = useState(false);

  const isFreeAccount = !meter || meter.planCode === 'FREE';
  const matched = isFreeAccount && isLimitHitError(error, limitKey);
  const storageKey = storageKeyFor(user?.id, limitKey);

  useEffect(() => {
    if (!matched) {
      setVisible(false);
      return;
    }
    if (error && typeof error === 'object' && activePromptErrors.has(error)) {
      setVisible(true);
      return;
    }
    if (readShownToday(storageKey)) return;
    if (error && typeof error === 'object') activePromptErrors.add(error);
    writeShownToday(storageKey);
    setVisible(true);
  }, [matched, storageKey, error]);

  if (!visible || !isFreeAccount) return null;

  const copy = LIMIT_COPY[limitKey];

  return (
    <section
      aria-label="What Pro would unlock"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 p-4 text-sm text-foreground"
    >
      <div className="space-y-1">
        <p className="flex items-center gap-1.5 font-semibold text-foreground">
          <Sparkles size={15} className="text-primary" aria-hidden="true" />
          {copy.title}
        </p>
        <p className="text-xs text-muted-foreground">{copy.detail}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild size="sm">
          <Link to="/billing?focus=sprint">Job Sprint (₹299)</Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link to="/billing?plan=PRO">Pro (₹499/mo)</Link>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            if (error && typeof error === 'object') activePromptErrors.delete(error);
            writeShownToday(storageKey);
            setVisible(false);
          }}
        >
          Close
        </Button>
      </div>
    </section>
  );
}
