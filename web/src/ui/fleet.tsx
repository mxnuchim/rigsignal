import { Link } from "react-router";
import type { Condition, Pump, Station } from "@/data/types";
import { cx } from "@/lib/cx";
import { number } from "@/lib/format";
import { CONDITION } from "@/lib/words";
import { Mark } from "./status";

const RING: Record<Condition, string> = { normal: "text-rule-strong", offline: "text-rule-strong", low: "text-low", medium: "text-medium", high: "text-high" };

/** The usual drawing symbol for a pump. Grey until something is wrong. */
function PumpSymbol({ pump }: { pump: Pump }) {
  const c = pump.condition;
  return (
    <Link
      to={`/app/pumps/${pump.station}/${pump.pump}`}
      title={`${pump.station} ${pump.pump}: ${pump.reason || CONDITION[c]}`}
      aria-label={`${pump.station} ${pump.pump}, ${CONDITION[c]}${pump.reason ? `, ${pump.reason}` : ""}`}
      className="group relative flex flex-col items-center gap-0.5 rounded-md pt-3 pb-1 text-xs text-mute transition-colors duration-150 before:absolute before:top-0 before:h-3 before:w-px before:bg-rule-strong hover:bg-sunken hover:text-ink"
    >
      <span className="relative">
        <svg viewBox="0 0 32 32" aria-hidden className={cx("size-9", RING[c])}>
          <circle cx="16" cy="16" r="13" fill={c === "normal" || c === "offline" ? "var(--surface)" : `var(--${c}-tint)`} stroke="currentColor" strokeWidth={c === "normal" ? 1.5 : 2.5} strokeDasharray={c === "offline" ? "4 3" : undefined} />
          <path d="M11 7.2 27.4 16 11 24.8z" fill={c === "normal" || c === "offline" ? "none" : "currentColor"} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
        {c !== "normal" && <Mark of={c} className="absolute -top-1 -right-1.5 size-4 rounded-full bg-surface ring-2 ring-surface" />}
      </span>
      <span className={cx("figures", c !== "normal" && "font-semibold text-ink")}>{pump.pump}</span>
    </Link>
  );
}

/** Every pump on its station's header pipe. */
export function Fleet({ stations }: { stations: Station[] }) {
  return (
    <ul className="divide-y divide-rule">
      {stations.map((s) => (
        <li key={s.station} className="grid gap-x-4 gap-y-2 px-4 py-3 sm:px-5 md:grid-cols-[88px_1fr_104px] md:items-center">
          <div className="flex items-baseline justify-between md:block">
            <Link to={`/app/stations#${s.station}`} className="font-semibold text-ink underline-offset-4 hover:underline">
              {s.station}
            </Link>
            <p className="text-sm text-mute md:hidden">{flow(s)}</p>
          </div>
          <div className="grid grid-cols-5 border-t border-rule-strong sm:grid-cols-10">
            {s.pumps.map((p) => (
              <PumpSymbol key={p.pump} pump={p} />
            ))}
          </div>
          <p className="figures hidden text-right text-sm text-mute md:block">{flow(s)}</p>
        </li>
      ))}
    </ul>
  );
}

const flow = (s: Station) => (s.flow === null ? "No flow data" : `${number(s.flow)} m³/h`);

export function FleetKey() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-mute">
      {(["normal", "high", "medium", "low", "offline"] as const).map((c) => (
        <li key={c} className="flex items-center gap-1.5">
          <Mark of={c} className="size-3.5" />
          {CONDITION[c]}
        </li>
      ))}
    </ul>
  );
}
