import { useState } from "react";
import { useAlarms, useStations } from "@/data/queries";
import type { Alarm } from "@/data/types";
import { useNow } from "@/lib/clock";
import { useFilters } from "@/lib/filters";
import { dateTime, duration, plural, when } from "@/lib/format";
import { isShelved, needsAck, place, STATE, VERDICT } from "@/lib/words";
import { Button, SearchField, Segmented, Select } from "@/ui/controls";
import { Empty, Page, Pager, Panel, Ready, Skeleton, SortHead } from "@/ui/layout";
import { Status } from "@/ui/status";
import { AlarmDrawer } from "./alarm-drawer";

const PRIORITIES = [
  { value: "all", label: "Any priority" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];
const CAUSES = [
  { value: "all", label: "Any cause" },
  ...(["equipment", "undetermined", "sensor", "connection"] as const).map((v) => ({ value: v, label: VERDICT[v] })),
];

const lasted = (a: Alarm, now: number) => duration(((a.clearedAt ? Date.parse(a.clearedAt) : now) - Date.parse(a.raisedAt)) / 1000);
const state = (a: Alarm, now: number) => (isShelved(a, now) ? `Shelved until ${when(a.shelvedUntil!, now)}` : STATE[a.state]);

export default function Alarms() {
  const [params, update] = useFilters();
  const get = (k: string, d = "all") => params.get(k) ?? d;
  const f = { state: get("state"), priority: get("priority"), verdict: get("verdict"), station: get("station"), sort: get("sort", "raised"), dir: get("dir", "desc"), q: get("q", "") };
  const from = params.get("from") ?? undefined;
  const to = params.get("to") ?? undefined;
  const some = (v: string) => (v === "all" || v === "" ? undefined : v);
  const page = Math.max(1, Number(params.get("page")) || 1);
  const query = useAlarms({ state: some(f.state), priority: some(f.priority), verdict: some(f.verdict), station: some(f.station), q: some(f.q), from, to, sort: f.sort, dir: f.dir, page, size: 15 });
  const stations = useStations();
  const now = useNow(stations.data?.at);
  // Keeps the drawer's content while it slides away.
  const open = Number(params.get("alarm")) || null;
  const [last, setLast] = useState(open);
  if (open !== null && open !== last) setLast(open);

  const set = (c: Record<string, string | undefined>) => update({ page: undefined, ...c });
  const filtered = [f.priority, f.verdict, f.station].some((v) => v !== "all") || f.q !== "" || !!from || !!to;
  const reset = () => set({ priority: undefined, verdict: undefined, station: undefined, q: undefined, from: undefined, to: undefined });
  const head = { sort: f.sort, dir: f.dir as "asc", onSort: (k: string) => set({ sort: k, dir: f.sort === k ? (f.dir === "asc" ? "desc" : "asc") : k === "priority" || k === "station" ? "asc" : "desc" }) };
  const show = (a: Alarm) => update({ alarm: String(a.id) }, false);

  return (
    <Page title="Alarms" lead="Each alarm says whether the pump, the sensor or the connection is the likely cause.">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Segmented label="Show" value={f.state} options={[{ value: "all", label: "All" }, { value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} onChange={(v) => set({ state: some(v) })} />
        <SearchField label="Search alarms" placeholder="Pump or problem" value={f.q} onChange={(q) => set({ q })} className="w-full sm:w-64" />
        <Select label="Priority" hideLabel value={f.priority} options={PRIORITIES} onChange={(v) => set({ priority: some(v) })} className="min-w-36 flex-1 sm:flex-none" />
        <Select label="Likely cause" hideLabel value={f.verdict} options={CAUSES} onChange={(v) => set({ verdict: some(v) })} className="min-w-36 flex-1 sm:flex-none" />
        <Select label="Station" hideLabel value={f.station} options={[{ value: "all", label: "All stations" }, ...(stations.data?.stations ?? []).map((s) => ({ value: s.station, label: `Station ${s.station}` }))]} onChange={(v) => set({ station: some(v) })} className="min-w-36 flex-1 sm:flex-none" />
        {filtered && (
          <Button look="quiet" onPress={reset}>
            Clear filters
          </Button>
        )}
      </div>
      {from && to && (
        <p className="mb-4 text-mute">
          Active between {dateTime(from)} and {dateTime(to)}
        </p>
      )}
      <Panel flush>
        <Ready query={query} skeleton={<div className="space-y-3 p-5">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>}>
          {(d) =>
            d.alarms.length === 0 ? (
              filtered ? (
                <Empty title="No alarms match these filters" action={<Button onPress={reset}>Clear filters</Button>} />
              ) : (
                <Empty title={f.state === "open" ? "No open alarms" : "No alarms yet"}>{f.state === "open" ? "Nothing needs you right now." : "Alarms are kept here after they close."}</Empty>
              )
            ) : (
              <>
                <table className="hidden w-full text-left xl:table">
                  <caption className="sr-only">{plural(d.total, "alarm")}</caption>
                  <thead className="border-b border-rule text-sm text-mute">
                    <tr>
                      <SortHead id="priority" {...head} className="pl-5">Priority</SortHead>
                      <SortHead id="station" {...head}>Where</SortHead>
                      <th scope="col" className="px-3 py-2 font-medium">What</th>
                      <th scope="col" className="px-3 py-2 font-medium">Likely cause</th>
                      <SortHead id="raised" {...head}>Raised</SortHead>
                      <SortHead id="duration" {...head}>Lasted</SortHead>
                      <th scope="col" className="py-2 pr-5 pl-3 font-medium">State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.alarms.map((a) => (
                      <tr key={a.id} onClick={() => show(a)} className="cursor-pointer border-b border-rule transition-colors duration-150 last:border-0 hover:bg-sunken">
                        <td className="py-3 pr-3 pl-5"><Status of={a.priority} label={{ high: "High", medium: "Medium", low: "Low" }[a.priority]} /></td>
                        <td className="px-3 py-3 whitespace-nowrap">{place(a)}</td>
                        <td className="px-3 py-3">
                          <button type="button" onClick={(e) => { e.stopPropagation(); show(a); }} className="text-left font-medium underline-offset-4 hover:underline">{a.message}</button>
                        </td>
                        <td className="px-3 py-3">{VERDICT[a.verdict]}</td>
                        <td className="px-3 py-3 whitespace-nowrap">{when(a.raisedAt, now)}</td>
                        <td className="px-3 py-3 whitespace-nowrap">{a.clearedAt ? lasted(a, now) : `${lasted(a, now)} so far`}</td>
                        <td className={`py-3 pr-5 pl-3 ${needsAck(a) ? "font-medium" : "text-mute"}`}>{state(a, now)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ul className="divide-y divide-rule xl:hidden">
                  {d.alarms.map((a) => (
                    <li key={a.id}>
                      <button type="button" onClick={() => show(a)} className="block w-full px-4 py-3.5 text-left active:bg-sunken">
                        <span className="flex items-center justify-between gap-3">
                          <Status of={a.priority} />
                          <span className="figures text-sm text-mute">{when(a.raisedAt, now)}</span>
                        </span>
                        <span className="mt-1 block font-medium">{a.message}</span>
                        <span className="block text-sm text-mute">{place(a)}. Likely cause: {VERDICT[a.verdict].toLowerCase()}. {state(a, now)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Pager page={d.page} size={d.size} total={d.total} what="alarms" onPage={(n) => update({ page: n === 1 ? undefined : String(n) })} />
              </>
            )
          }
        </Ready>
      </Panel>
      <AlarmDrawer id={open ?? last} open={open !== null} onClose={() => update({ alarm: undefined })} now={now} />
    </Page>
  );
}
