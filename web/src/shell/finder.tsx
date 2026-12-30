import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useAlarms, usePumps } from "@/data/queries";
import type { Condition } from "@/data/types";
import { cx } from "@/lib/cx";
import { place, STATE } from "@/lib/words";
import { SearchField } from "@/ui/controls";
import { Mark } from "@/ui/status";

interface Hit {
  to: string;
  title: string;
  note: string;
  mark: Condition;
}

/** Finds pumps, stations and alarms from any page. */
export function Finder() {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const [early, setEarly] = useState(false); // Enter was pressed before the results arrived
  const go = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const on = q.trim().length > 0;
  const pumps = usePumps(on);
  const alarms = useAlarms({ q: q.trim(), size: 5 }, on);

  const loading = on && (pumps.isPending || alarms.isPending);

  const hits = useMemo<Hit[]>(() => {
    if (!on) return [];
    const words = q.toLowerCase().replace("/", " ").split(/\s+/).filter(Boolean);
    const all = pumps.data?.pumps ?? [];
    const fits = (t: string) => words.every((w) => t.toLowerCase().includes(w));
    const stations = [...new Set(all.map((p) => p.station))].filter((s) => fits(`station ${s}`));
    return [
      ...stations.slice(0, 5).map((s): Hit => ({ to: `/app/stations#${s}`, title: `Station ${s}`, note: "Station", mark: "normal" })),
      ...all.filter((p) => fits(`${p.station} ${p.pump} pump ${p.reason}`)).slice(0, 6).map((p): Hit => ({ to: `/app/pumps/${p.station}/${p.pump}`, title: `${p.station} ${p.pump}`, note: p.reason || "Pump, normal", mark: p.condition })),
      ...(alarms.data?.alarms ?? []).map((a): Hit => ({ to: `/app/alarms?alarm=${a.id}`, title: a.message, note: `Alarm at ${place(a)}. ${STATE[a.state]}`, mark: a.priority })),
    ];
  }, [on, q, pumps.data, alarms.data]);

  const pick = (h: Hit | undefined) => {
    setEarly(false);
    if (!h) return;
    setQ("");
    setOpen(false);
    go(h.to);
  };
  useEffect(() => {
    if (early && !loading) pick(hits[at]);
  });
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") setAt((i) => Math.min(i + 1, hits.length - 1));
    else if (e.key === "ArrowUp") setAt((i) => Math.max(i - 1, 0));
    else if (e.key === "Enter") loading ? setEarly(true) : pick(hits[at]);
    else if (e.key === "Escape") {
      setOpen(false);
      setEarly(false);
    } else return;
    e.preventDefault();
  };
  return (
    <div ref={box} className="relative w-full max-w-md" onKeyDown={keys} onFocus={() => setOpen(true)} onBlur={(e) => !box.current?.contains(e.relatedTarget) && setOpen(false)}>
      <SearchField label="Find a pump, station or alarm" placeholder="Find a pump or alarm" value={q} onChange={(v) => { setQ(v); setAt(0); setOpen(true); setEarly(false); }} />
      {on && open && (
        <div className="absolute inset-x-0 top-full z-40 mt-1 max-h-[70dvh] min-w-72 overflow-auto rounded-md border border-rule bg-surface p-1 shadow-float">
          <p role="status" className="sr-only">
            {hits.length} results
          </p>
          {hits.length === 0 ? (
            <p className="px-3 py-3 text-mute">{loading ? "Searching" : `Nothing matches “${q}”. Try a pump such as S02 P01.`}</p>
          ) : (
            <ul id={id}>
              {hits.map((h, i) => (
                <li key={h.to}>
                  <button type="button" tabIndex={-1} onMouseEnter={() => setAt(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)} className={cx("flex w-full items-start gap-3 rounded-sm px-3 py-2 text-left", i === at && "bg-sunken")}>
                    <Mark of={h.mark} className="mt-1" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{h.title}</span>
                      <span className="block truncate text-sm text-mute">{h.note}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
