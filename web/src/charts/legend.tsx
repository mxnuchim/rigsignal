import { cx } from "@/lib/cx";

/** A key for lines and shaded areas. With `onToggle`, clicking a line hides or shows it. */
export function Legend({ items }: { items: { name: string; color: string; kind?: "line" | "dash" | "area"; off?: boolean; onToggle?: () => void }[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      {items.map((i) => {
        const body = (
          <>
            {i.kind === "area" ? (
              <span aria-hidden className="h-3 w-4 rounded-[2px]" style={{ background: i.color }} />
            ) : (
              <svg aria-hidden viewBox="0 0 18 4" className="h-1 w-4.5">
                <path d="M0 2h18" stroke={i.color} strokeWidth="3" strokeDasharray={i.kind === "dash" ? "5 3" : undefined} />
              </svg>
            )}
            {i.name}
          </>
        );
        return (
          <li key={i.name}>
            {i.onToggle ? (
              <button type="button" aria-pressed={!i.off} onClick={i.onToggle} className={cx("flex min-h-8 items-center gap-2 rounded-sm hover:text-accent", i.off && "text-mute line-through opacity-70")}>
                {body}
              </button>
            ) : (
              <span className="flex items-center gap-2 text-mute">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
