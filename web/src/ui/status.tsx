import type { Condition, Priority } from "@/data/types";
import { cx } from "@/lib/cx";
import { CONDITION } from "@/lib/words";

const INK: Record<Condition, string> = { high: "text-high", medium: "text-medium", low: "text-low", offline: "text-mute", normal: "text-mute" };
const TINT: Record<Priority, string> = { high: "bg-high-tint", medium: "bg-medium-tint", low: "bg-low-tint" };

/** Each priority has its own shape, so colour is never the only sign. */
export function Mark({ of, className }: { of: Condition; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cx("size-4 shrink-0", INK[of], className)}>
      {of === "high" && <path d="M8 1.2 15.4 14.4H.6z" fill="currentColor" />}
      {of === "medium" && <rect x="2" y="2" width="12" height="12" rx="1" fill="currentColor" />}
      {of === "low" && <circle cx="8" cy="8" r="6" fill="currentColor" />}
      {of === "normal" && <path d="m3.5 8.4 3 3 6-6.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
      {of === "offline" && <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
      {(of === "high" || of === "medium") && <path d={of === "high" ? "M8 6v4M8 12v.4" : "M8 4.8v4M8 11v.4"} stroke="var(--surface)" strokeWidth="1.8" strokeLinecap="round" />}
    </svg>
  );
}

/** Priority or condition as a shape and a word. */
export function Status({ of, label, className }: { of: Condition; label?: string; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium", INK[of], className)}>
      <Mark of={of} />
      {label ?? CONDITION[of]}
    </span>
  );
}

export function Pill({ of, children }: { of: Priority; children: React.ReactNode }) {
  return <span className={cx("inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-sm font-medium", INK[of], TINT[of])}>{children}</span>;
}
