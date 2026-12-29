import { useState } from "react";
import type { AlarmDay, Priority } from "@/data/types";
import { cx } from "@/lib/cx";
import { dateTime, plural } from "@/lib/format";

const ORDER: Priority[] = ["high", "medium", "low"];

/** Alarms in each of the last seven 24-hour periods, stacked by priority. */
export function AlarmDays({ days, compare, onPick }: { days: AlarmDay[]; compare: boolean; onPick: (from: string, to: string) => void }) {
  const [on, setOn] = useState<number | null>(null);
  const total = (d: AlarmDay) => d.high + d.medium + d.low;
  const top = Math.max(4, ...days.map((d) => Math.max(total(d), compare ? d.previous : 0)));
  const d = on === null ? null : days[on];
  const end = (x: AlarmDay) => new Date(Date.parse(x.day) + 86_400_000).toISOString();
  return (
    <div>
      <p className="figures mb-3 min-h-6 text-sm text-mute" aria-live="polite">
        {d ? (
          <>
            <strong className="font-semibold text-ink">{plural(total(d), "alarm")}</strong> in the 24 h to {dateTime(end(d))}: {d.high} high, {d.medium} medium, {d.low} low
            {compare && `. ${d.previous} a week earlier`}
          </>
        ) : (
          "Point at a bar for detail. Select it to list those alarms."
        )}
      </p>
      <div className="flex h-44 items-stretch gap-2" onMouseLeave={() => setOn(null)}>
        {days.map((x, i) => (
          <button
            key={i}
            type="button"
            onMouseEnter={() => setOn(i)}
            onFocus={() => setOn(i)}
            onBlur={() => setOn(null)}
            onClick={() => onPick(x.day, end(x))}
            className={cx("group flex min-w-0 flex-1 flex-col rounded-sm px-1 pt-1 transition-colors duration-150", on === i && "bg-sunken")}
          >
            <span className="figures text-sm font-medium">
              {total(x)}
              <span className="sr-only"> alarms in the 24 hours to {dateTime(end(x))}. List them.</span>
            </span>
            <span className="relative flex w-full flex-1 flex-col justify-end border-b border-rule-strong">
              {compare && <span aria-hidden className="absolute inset-x-0 border-t-2 border-dashed border-mute" style={{ bottom: `${(x.previous / top) * 100}%` }} />}
              <span className="mx-auto flex h-full w-full max-w-9 flex-col justify-end gap-0.5">
                {ORDER.map((p) => x[p] > 0 && <span key={p} className="w-full first:rounded-t-sm" style={{ height: `${(x[p] / top) * 100}%`, background: `var(--${p})` }} />)}
              </span>
            </span>
            <span aria-hidden className="mt-1.5 truncate text-xs text-mute">{i === days.length - 1 ? "Last 24 h" : new Date(end(x)).toLocaleDateString("en-GB", { weekday: "short" })}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
