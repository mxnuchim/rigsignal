export function Brand({ compact }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5 text-lg font-semibold tracking-tight text-ink">
      <svg viewBox="0 0 32 32" aria-hidden className="size-8 shrink-0">
        <rect width="32" height="32" rx="6" fill="var(--accent)" />
        <circle cx="16" cy="16" r="8.5" fill="none" stroke="var(--on-accent)" strokeWidth="2.5" />
        <path d="M12.5 10.8 21.6 16l-9.1 5.2z" fill="var(--on-accent)" />
      </svg>
      <span className={compact ? "sr-only" : undefined}>RigSignal</span>
    </span>
  );
}
