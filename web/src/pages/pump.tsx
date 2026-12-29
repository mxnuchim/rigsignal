import { ChartLine, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { Legend } from "@/charts/legend";
import { type Span, TimeChart } from "@/charts/time-chart";
import { useAlarms, usePump, usePumps, useSeries } from "@/data/queries";
import { type Alarm, type PumpDetail, type Series, type Signal, SIGNALS } from "@/data/types";
import { useNow } from "@/lib/clock";
import { cx } from "@/lib/cx";
import { useFilters } from "@/lib/filters";
import { ago, day, duration, reading, time, timeWithSeconds, UNITS, when } from "@/lib/format";
import { place, STATE } from "@/lib/words";
import { Segmented, Select } from "@/ui/controls";
import { Empty, Page, Pager, Panel, Ready, Skeleton, Wide } from "@/ui/layout";
import { type Range, RangePicker, spell, useRange } from "@/ui/range";
import { Mark, Status } from "@/ui/status";

const TYPICAL_HOURS = 24; // less than a day does not show what is usual

export default function PumpPage() {
  const { station = "", pump = "" } = useParams();
  const q = usePump(station, pump);
  return (
    <Ready query={q} skeleton={<div className="mx-auto max-w-[1400px] space-y-6 px-4 py-8 sm:px-8"><Skeleton className="h-10 w-60" /><Skeleton className="h-24" /><Skeleton className="h-96" /></div>}>
      {(d) => <Detail key={station + pump} d={d} />}
    </Ready>
  );
}

export function spansOf(alarms: Alarm[], now: number): Span[] {
  return alarms.map((a) => ({ from: Date.parse(a.raisedAt), to: a.clearedAt ? Date.parse(a.clearedAt) : now, priority: a.priority, label: a.message }));
}

function Detail({ d }: { d: PumpDetail }) {
  const p = d.pump;
  const now = useNow(d.at);
  const range = useRange(now);
  const [params, update] = useFilters();
  const other = params.get("compare") ?? "";
  const [os, op] = other.split("/");
  const view = params.get("view") === "table" ? "table" : "charts";
  const period = { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() };
  const series = useSeries({ station: p.station, pump: p.pump, ...period });
  const second = useSeries({ station: os ?? "", pump: op ?? "", ...period }, !!op);
  const alarms = useAlarms({ station: p.station, pump: p.pump, ...period, size: 200 });
  const fleet = usePumps();
  const spans = useMemo(() => spansOf(alarms.data?.alarms ?? [], range.to), [alarms.data, range.to]);
  const [band, setBand] = useState(true);
  const compare = [
    { value: "none", label: "No comparison" },
    ...(fleet.data?.pumps ?? []).filter((x) => x.station !== p.station || x.pump !== p.pump).sort((a, b) => Number(b.station === p.station) - Number(a.station === p.station)).map((x) => ({ value: `${x.station}/${x.pump}`, label: `${x.station} ${x.pump}` })),
  ];
  const known = SIGNALS.some((s) => (d.typical[s]?.hours ?? 0) >= TYPICAL_HOURS);

  return (
    <Page title={`${p.station} ${p.pump}`} crumbs={[{ to: "/app/pumps", label: "Pumps" }]} lead={p.lastSeen ? `Last reading ${ago(p.lastSeen, now)}` : "No readings yet"}>
      {p.condition === "normal" ? (
        <p className="mb-5">
          <Status of="normal" label="Running normally" className="text-base" />
        </p>
      ) : (
        <div className={cx("mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-surface px-4 py-3", p.condition === "offline" ? "border-rule-strong" : { high: "border-high", medium: "border-medium", low: "border-low" }[p.condition])}>
          <p className="flex items-start gap-3">
            <Mark of={p.condition} className="mt-1 size-5" />
            <span>
              <strong className="block font-semibold">{p.reason}</strong>
              <span className="text-sm text-mute">{p.condition === "offline" ? "Values are hidden because they could be out of date." : d.openAlarms[0] ? STATE[d.openAlarms[0].state] : ""}</span>
            </span>
          </p>
          {p.alarmId && (
            <Link to={`/app/alarms?alarm=${p.alarmId}`} className="font-medium text-accent underline-offset-4 hover:underline">
              See the alarm
            </Link>
          )}
        </div>
      )}

      <dl className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-rule bg-rule xl:grid-cols-4">
        {SIGNALS.map((s) => {
          const r = p.signals[s];
          const t = d.typical[s];
          const usual = t && t.hours >= TYPICAL_HOURS && t.low !== null && t.high !== null ? t : null;
          const v = r?.value ?? null;
          const side = usual && v !== null ? (v > usual.high! ? "Above" : v < usual.low! ? "Below" : "Within") : null;
          return (
            <div key={s} className="bg-surface p-4 sm:p-5">
              <dt className="text-mute">{UNITS[s].label}</dt>
              <dd className="figures">
                <span className="text-xl font-semibold tracking-tight sm:text-2xl">{reading(s, v)}</span> <span className="text-mute">{UNITS[s].unit}</span>
                <span className={cx("block text-sm", side && side !== "Within" ? "font-medium text-ink" : "text-mute")}>
                  {v === null ? (r?.quality === "bad" ? "Latest reading rejected as impossible" : "No current reading") : usual ? `${side} usual ${reading(s, usual.low)} to ${reading(s, usual.high)}` : "Usual range needs a day of data"}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>

      <Panel
        title="History"
        note={<span className="figures">{spell(range)}</span>}
        actions={<RangePicker range={range} now={now} />}
      >
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-4">
          <Legend
            items={[
              { name: `${p.station} ${p.pump}`, color: "var(--series-1)" },
              ...(op ? [{ name: `${os} ${op}`, color: "var(--series-2)", kind: "dash" as const }] : []),
              ...(known ? [{ name: "Usual range, last 7 days", color: "var(--band)", kind: "area" as const, off: !band, onToggle: () => setBand(!band) }] : []),
              ...(["high", "medium", "low"] as const).filter((p) => spans.some((s) => s.priority === p)).map((p) => ({ name: `${{ high: "High", medium: "Medium", low: "Low" }[p]} priority alarm active`, color: `var(--${p})` })),
            ]}
          />
          <div className="flex flex-wrap items-end gap-3">
            <Select label="Compare with" value={other || "none"} options={compare} onChange={(v) => update({ compare: v === "none" ? undefined : v })} className="min-w-44" />
            <Segmented label="Show as" value={view} options={[{ value: "charts", label: "Charts" }, { value: "table", label: "Table" }]} onChange={(v) => update({ view: v === "table" ? v : undefined })} />
          </div>
        </div>
        <Ready query={series} skeleton={<div className="grid gap-8 xl:grid-cols-2">{SIGNALS.map((s) => <Skeleton key={s} className="h-56" />)}</div>}>
          {(x) =>
            SIGNALS.every((s) => x.signals[s]?.avg.every((v) => v === null)) ? (
              <Empty title="No readings in this period">Choose a later or longer period.</Empty>
            ) : view === "table" ? (
              <Readings x={x} />
            ) : (
              <>
                <div className={cx("grid grid-cols-1 gap-x-8 gap-y-7 transition-opacity duration-200 xl:grid-cols-2", series.isPlaceholderData && "opacity-60")}>
                  {SIGNALS.map((s) => (
                    <SignalChart key={s} signal={s} x={x} second={op && second.data?.start === x.start ? second.data : undefined} names={[`${p.station} ${p.pump}`, `${os} ${op}`]} typical={band && (d.typical[s]?.hours ?? 0) >= TYPICAL_HOURS ? d.typical[s] : undefined} spans={spans} range={range} />
                  ))}
                </div>
                <p className="mt-4 flex items-center gap-2 text-sm text-mute">
                  <ChartLine aria-hidden className="size-4" />
                  Drag across a chart to look closer. Each point covers {duration(x.stepMs / 1000)}. A gap means no usable reading arrived.
                </p>
              </>
            )
          }
        </Ready>
      </Panel>

      <Panel title="Alarms in this period" className="mt-6" flush>
        <Ready query={alarms} skeleton={<Skeleton className="m-5 h-16" />}>
          {(l) =>
            l.alarms.length === 0 ? (
              <Empty title="No alarms in this period" />
            ) : (
              <ul className="divide-y divide-rule border-t border-rule">
                {l.alarms.map((a) => (
                  <li key={a.id}>
                    <Link to={`/app/alarms?alarm=${a.id}`} className="flex gap-3 px-4 py-3 transition-colors duration-150 hover:bg-sunken sm:px-5">
                      <Mark of={a.priority} className="mt-1" />
                      <span>
                        <span className="block font-medium">{a.message}</span>
                        <span className="figures block text-sm text-mute">
                          {a.pump === null && `${place(a)}. `}
                          {when(a.raisedAt, now)}, {a.clearedAt ? `lasted ${duration((Date.parse(a.clearedAt) - Date.parse(a.raisedAt)) / 1000)}` : "still active"}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )
          }
        </Ready>
      </Panel>
    </Page>
  );
}

function SignalChart({ signal: s, x, second, names, typical, spans, range }: { signal: Signal; x: Series; second?: Series; names: [string, string]; typical?: { low: number | null; high: number | null }; spans: Span[]; range: Range }) {
  const u = UNITS[s];
  const l = x.signals[s];
  const m = second?.signals[s];
  const lines = useMemo(
    () => [
      { name: names[0], color: "series-1" as const, values: l?.avg ?? [], min: l?.min, max: l?.max },
      ...(m ? [{ name: names[1], color: "series-2" as const, dashed: true, values: m.avg, min: m.min, max: m.max }] : []),
    ],
    [l, m, names[0], names[1]],
  );
  return (
    <div>
      <h3 className="mb-1 font-medium">
        {u.label} <span className="font-normal text-mute">({u.unit})</span>
      </h3>
      <TimeChart
        title={`${u.label}, ${names[0]}`}
        start={x.start}
        stepMs={x.stepMs}
        lines={lines}
        unit={u.unit}
        digits={u.digits}
        band={typical && typical.low !== null && typical.high !== null ? { low: typical.low, high: typical.high } : undefined}
        spans={spans}
        bad={l?.bad}
        link="pump"
        onZoom={(a, b) => b - a >= 60_000 && range.set(a, b)}
      />
    </div>
  );
}

const ROWS = 25;
function Readings({ x }: { x: Series }) {
  const [page, setPage] = useState(1);
  const n = x.signals.flow?.avg.length ?? 0;
  const last = Math.max(1, Math.ceil(n / ROWS));
  const at = Math.min(page, last);
  const rows = Array.from({ length: Math.min(ROWS, n - (at - 1) * ROWS) }, (_, i) => n - 1 - (at - 1) * ROWS - i); // newest first
  return (
    <div className="-mx-4 -mb-4 sm:-mx-5 sm:-mb-5">
      <Wide label="Readings">
        <table className="w-full min-w-[560px] text-right">
          <caption className="px-5 pb-2 text-left text-sm text-mute">
            <Table2 aria-hidden className="mr-2 inline size-4" />
            Average over each {duration(x.stepMs / 1000)}, newest first
          </caption>
          <thead className="border-y border-rule text-sm text-mute">
            <tr>
              <th scope="col" className="py-2 pr-3 pl-5 text-left font-medium">Time</th>
              {SIGNALS.map((s) => (
                <th key={s} scope="col" className="px-3 py-2 font-medium last:pr-5">{UNITS[s].label} ({UNITS[s].unit})</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i} className="border-b border-rule last:border-0">
                <th scope="row" className="py-2 pr-3 pl-5 text-left font-normal whitespace-nowrap">{day(x.start + i * x.stepMs)}, {x.stepMs < 60_000 ? timeWithSeconds(x.start + i * x.stepMs) : time(x.start + i * x.stepMs)}</th>
                {SIGNALS.map((s) => (
                  <td key={s} className="px-3 py-2 last:pr-5">{reading(s, x.signals[s]?.avg[i])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Wide>
      <Pager page={at} size={ROWS} total={n} what="rows" onPage={setPage} />
    </div>
  );
}
