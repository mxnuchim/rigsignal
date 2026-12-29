import { useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { usePumps } from "@/data/queries";
import { SIGNALS } from "@/data/types";
import { useFilters } from "@/lib/filters";
import { plural, reading, UNITS } from "@/lib/format";
import { pickPumps } from "@/lib/pick-pumps";
import { CONDITION } from "@/lib/words";
import { Button, SearchField, Select } from "@/ui/controls";
import { Empty, Page, Pager, Panel, Ready, Skeleton, SortHead } from "@/ui/layout";
import { Status } from "@/ui/status";

const SIZE = 15;
type Key = "pump" | "condition" | "alarms" | (typeof SIGNALS)[number];

const CONDITIONS = [
  { value: "all", label: "Any condition" },
  { value: "attention", label: "Needs a look" },
  ...(["high", "medium", "low", "offline", "normal"] as const).map((c) => ({ value: c, label: CONDITION[c] })),
];

export default function Pumps() {
  const query = usePumps();
  const [params, update] = useFilters();
  const go = useNavigate();
  const f = {
    q: params.get("q") ?? "",
    station: params.get("station") ?? "all",
    condition: params.get("condition") ?? "all",
    sort: params.get("sort") ?? "condition",
    dir: params.get("dir") ?? "asc",
  };
  const all = query.data?.pumps;
  const found = useMemo(() => pickPumps(all ?? [], f), [all, f.q, f.station, f.condition, f.sort, f.dir]);
  const page = Math.min(Math.max(1, Number(params.get("page")) || 1), Math.max(1, Math.ceil(found.length / SIZE)));
  const shown = found.slice((page - 1) * SIZE, page * SIZE);
  const stations = [{ value: "all", label: "All stations" }, ...[...new Set((all ?? []).map((p) => p.station))].map((s) => ({ value: s, label: `Station ${s}` }))];
  const some = (v: string) => (v === "all" ? undefined : v);
  const sort = (k: Key) => update({ sort: k, dir: f.sort === k && f.dir === "asc" ? "desc" : "asc", page: undefined });
  const head = { sort: f.sort, dir: f.dir as "asc", onSort: sort };
  const filtered = f.q !== "" || f.station !== "all" || f.condition !== "all";
  const reset = () => update({ q: undefined, station: undefined, condition: undefined, page: undefined });

  return (
    <Page title="Pumps" lead="Latest readings from every pump. Select one to see its history.">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <SearchField label="Search pumps" placeholder="Pump, station or problem" value={f.q} onChange={(q) => update({ q, page: undefined })} className="w-full sm:w-72" />
        <Select label="Station" hideLabel value={f.station} options={stations} onChange={(v) => update({ station: some(v), page: undefined })} className="min-w-40 flex-1 sm:flex-none" />
        <Select label="Condition" hideLabel value={f.condition} options={CONDITIONS} onChange={(v) => update({ condition: some(v), page: undefined })} className="min-w-40 flex-1 sm:flex-none" />
        {filtered && (
          <Button look="quiet" onPress={reset}>
            Clear filters
          </Button>
        )}
      </div>
      <Panel flush>
        <Ready query={query} skeleton={<div className="space-y-3 p-5">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>}>
          {() =>
            shown.length === 0 ? (
              <Empty title={filtered ? "No pumps match these filters" : "No pumps yet"} action={filtered && <Button onPress={reset}>Clear filters</Button>}>
                {filtered ? "Try fewer words or another condition." : "They appear when the first readings arrive."}
              </Empty>
            ) : (
              <>
                <table className="hidden w-full text-left xl:table">
                  <caption className="sr-only">{plural(found.length, "pump")}, latest readings</caption>
                  <thead className="border-b border-rule text-sm text-mute">
                    <tr>
                      <SortHead id="pump" {...head} className="pl-5">Pump</SortHead>
                      <SortHead id="condition" {...head}>Condition</SortHead>
                      {SIGNALS.map((s) => (
                        <SortHead key={s} id={s} {...head} className="text-right">
                          {UNITS[s].label} <span className="font-normal">({UNITS[s].unit})</span>
                        </SortHead>
                      ))}
                      <SortHead id="alarms" {...head} className="pr-5 text-right whitespace-nowrap">Alarms (7 days)</SortHead>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((p) => (
                      <tr key={p.station + p.pump} onClick={() => go(`/app/pumps/${p.station}/${p.pump}`)} className="cursor-pointer border-b border-rule transition-colors duration-150 last:border-0 hover:bg-sunken">
                        <th scope="row" className="py-2.5 pr-3 pl-5 font-medium whitespace-nowrap">
                          <Link to={`/app/pumps/${p.station}/${p.pump}`} onClick={(e) => e.stopPropagation()} className="underline-offset-4 hover:underline">
                            {p.station} {p.pump}
                          </Link>
                        </th>
                        <td className="px-3 py-2.5">
                          <Status of={p.condition} />
                          {p.reason && <span className="block max-w-80 text-sm text-mute">{p.reason}</span>}
                        </td>
                        {SIGNALS.map((s) => (
                          <td key={s} className="px-3 py-2.5 text-right" title={p.signals[s]?.quality === "bad" ? "The latest reading was rejected as impossible" : undefined}>
                            {reading(s, p.signals[s]?.value)}
                          </td>
                        ))}
                        <td className="py-2.5 pr-5 pl-3 text-right">{p.alarmsWeek}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ul className="grid gap-px bg-rule md:grid-cols-2 xl:hidden">
                  {shown.map((p) => (
                    <li key={p.station + p.pump} className="bg-surface md:last:odd:col-span-2">
                      <Link to={`/app/pumps/${p.station}/${p.pump}`} className="block px-4 py-3.5 active:bg-sunken">
                        <span className="flex items-center justify-between gap-3">
                          <strong className="font-semibold">{p.station} {p.pump}</strong>
                          <Status of={p.condition} />
                        </span>
                        {p.reason && <span className="mt-0.5 block text-sm text-mute">{p.reason}</span>}
                        <span className="figures mt-2 grid grid-cols-4 gap-x-2 text-sm">
                          {SIGNALS.map((s) => (
                            <span key={s} className="whitespace-nowrap">
                              <span className="block text-xs text-mute">{UNITS[s].label}</span>
                              {reading(s, p.signals[s]?.value)} <span className="text-xs text-mute">{UNITS[s].unit}</span>
                            </span>
                          ))}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <Pager page={page} size={SIZE} total={found.length} what="pumps" onPage={(n) => update({ page: n === 1 ? undefined : String(n) })} />
              </>
            )
          }
        </Ready>
      </Panel>
    </Page>
  );
}
