import { useEffect, useMemo } from "react";
import { Link, useLocation } from "react-router";
import { TimeChart } from "@/charts/time-chart";
import { useSeries, useStations } from "@/data/queries";
import type { Station } from "@/data/types";
import { useNow } from "@/lib/clock";
import { ago, number, plural, UNITS } from "@/lib/format";
import { Empty, Page, Panel, Ready, Skeleton } from "@/ui/layout";
import { type Range, RangePicker, spell, useRange } from "@/ui/range";
import { Status } from "@/ui/status";

export default function Stations() {
  const q = useStations();
  const now = useNow(q.data?.at);
  const range = useRange(now);
  const { hash } = useLocation();
  const ready = !!q.data;
  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);
  return (
    <Page title="Stations" lead="Whether each station is connected, and how its pumps compare." actions={<RangePicker range={range} now={now} />}>
      <Ready query={q} skeleton={<div className="space-y-6"><Skeleton className="h-64" /><Skeleton className="h-64" /></div>}>
        {(d) =>
          d.stations.length === 0 ? (
            <Panel><Empty title="No stations yet">They appear when the first readings arrive.</Empty></Panel>
          ) : (
            <div className="grid grid-cols-1 gap-6">
              {d.stations.map((s) => <Card key={s.station} s={s} now={now} range={range} />)}
            </div>
          )
        }
      </Ready>
    </Page>
  );
}

function Card({ s, now, range }: { s: Station; now: number; range: Range }) {
  const q = useSeries({ station: s.station, from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() });
  const look = s.pumps.filter((p) => p.condition !== "normal" && p.condition !== "offline").length;
  const lines = useMemo(() => [{ name: "Total flow", color: "series-1" as const, values: q.data?.signals.flow?.avg ?? [] }], [q.data]);
  const top = Math.max(1, ...s.pumps.map((p) => p.signals.flow?.value ?? 0));
  return (
    <section id={s.station} className="scroll-mt-20 rounded-md border border-rule bg-surface">
      <header className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-rule px-4 py-3 sm:px-5">
        <h2 className="text-lg">Station {s.station}</h2>
        <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-mute">
          {s.online ? <Status of="normal" label="Connected" /> : <Status of="offline" label="No data" />}
          <span className="figures">{s.lastSeen ? `Last reading ${ago(s.lastSeen, now)}` : "Never seen"}</span>
          <Link to={`/app/pumps?station=${s.station}${look ? "&condition=attention" : ""}`} className="text-accent underline-offset-4 hover:underline">{look ? `${plural(look, "pump")} to check` : `See its ${s.pumps.length} pumps`}</Link>
        </p>
      </header>
      <div className="grid grid-cols-1 gap-8 p-4 sm:p-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div>
          <h3 className="font-medium">Total flow <span className="font-normal text-mute">({UNITS.flow.unit})</span></h3>
          <p className="figures mb-2 text-sm text-mute">{spell(range)}</p>
          <Ready query={q} skeleton={<Skeleton className="h-44" />}>
            {(x) => x.signals.flow?.avg.some((v) => v !== null) ? <TimeChart title={`Total flow, station ${s.station}`} height={292} start={x.start} stepMs={x.stepMs} lines={lines} unit="m³/h" digits={0} link="stations" zero onZoom={(a, b) => b - a >= 60_000 && range.set(a, b)} /> : <Empty title="No readings in this period" />}
          </Ready>
        </div>
        <div>
          <h3 className="font-medium">Flow by pump now <span className="font-normal text-mute">({UNITS.flow.unit})</span></h3>
          <p className="mb-2 text-sm text-mute">Select a pump for its history</p>
          <ul className="figures">
            {s.pumps.map((p) => {
              const v = p.signals.flow?.value ?? null;
              return (
                <li key={p.pump}>
                  <Link to={`/app/pumps/${p.station}/${p.pump}`} className="grid grid-cols-[36px_1fr_56px] items-center gap-2 rounded-sm py-0.5 text-sm hover:bg-sunken">
                    <span className={p.condition === "normal" ? "text-mute" : "font-semibold"}>{p.pump}</span>
                    <span className="h-3">
                      <span className="block h-full rounded-r-sm transition-[width] duration-250 ease-settle" style={{ width: `${((v ?? 0) / top) * 100}%`, background: p.condition === "normal" || p.condition === "offline" ? "var(--series-1)" : `var(--${p.condition})` }} />
                    </span>
                    <span className="text-right">{v === null ? "–" : number(v, 1)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}
