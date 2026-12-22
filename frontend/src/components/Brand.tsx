export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap"
      aria-label="AI JobPilot"
    >
      <svg width="36" height="36" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <path fill="var(--primary)" d="M0 12Q0 0 12 0H28Q40 0 40 12V28Q40 40 28 40H12Q0 40 0 28Z" />
        <path fill="var(--accent-foreground)" d="M11 30 32 8l8 10v10q0 12-12 12h-7z" />
        <path fill="var(--primary-foreground)" d="M6 19 33 7 23 34l-4-11 9-11-12 9z" />
        <path fill="var(--marker)" d="m8 31 8-9 2 5-5 4z" />
      </svg>
      {!compact && (
        <span className="text-lg font-bold tracking-tight text-foreground">
          <span className="text-primary">AI</span> JobPilot
        </span>
      )}
    </span>
  );
}
