export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap">
      <svg width="36" height="36" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="jp-mark" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
            <stop stopColor="var(--primary)" />
            <stop offset="1" stopColor="var(--aurora, var(--primary))" />
          </linearGradient>
        </defs>
        <rect width="40" height="40" rx="12" fill="url(#jp-mark)" />
        <path
          d="M7 29c6-1 9-5 13-10s8-8 13-9"
          stroke="var(--primary-foreground)"
          strokeOpacity=".45"
          strokeWidth="1.6"
          strokeDasharray="1.5 3.5"
          strokeLinecap="round"
        />
        <path fill="var(--primary-foreground)" d="M8 19 33 8 24 33l-4-10 8-10-11 8z" />
        <circle cx="33" cy="8" r="2.6" fill="var(--marker)" />
      </svg>
      {compact ? (
        <span className="sr-only">AI JobPilot</span>
      ) : (
        <span className="font-display text-[1.15rem] font-bold tracking-[-0.03em] text-foreground">
          AI JobPilot
        </span>
      )}
    </span>
  );
}
