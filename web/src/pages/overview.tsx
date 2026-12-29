import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { AlarmDays } from "@/charts/alarm-days";
import { RECORDED } from "@/data/client";
import { useOverview } from "@/data/queries";
import type { Overview as Data } from "@/data/types";
import { useNow } from "@/lib/clock";
import { cx } from "@/lib/cx";
import { ago, number, when } from "@/lib/format";
import { EVENT, headline, isShelved, needsAck, place, STATE } from "@/lib/words";
import { Fleet, FleetKey } from "@/ui/fleet";
import { Empty, Page, Panel, Ready, Skeleton } from "@/ui/layout";
import { Mark } from "@/ui/status";

function Figure({ to, label, value, of, note, alert }: { to: string; label: string; value: string; of?: string; note: ReactNode; alert?: boolean }) {
  return (
    <Link to={to} className="group flex flex-col gap-1 bg-surface p-4 transition-colors duration-150 hover:bg-sunken sm:p-5">
      <span className="flex items-center justify-between text-mute">
        {label}
        <ArrowRight aria-hidden className="size-4 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100" />
      </span>
      <span className={cx("figures text-2xl font-semibold tracking-tight", alert && "text-high")}>
        {value}
        {of && <span className="text-lg font-normal text-mute"> {of}</span>}
      </span>
      <span className="text-sm text-mute">{note}</span>
    </Link>
  );
}

export default function Overview() {
  const q = useOverview();
  return (
    <Ready
      query={q}
      skeleton={
        <div className="mx-auto max-w-[1400px] space-y-6 px-4 py-8 sm:px-8">
          <Skeleton className="h-10 w-96 max-w-full" />
          <Skeleton className="h-28" />
          <Skeleton className="h-96" />
        </div>
      }
    >
      {(d) => <Loaded d={d} />}
    </Ready>
  );
}

function Loaded({ d }: { d: Data }) {
  const now = useNow(d.at);
  const go = useNavigate();
  const pumps = d.stations.flatMap((s) => s.pumps);
  const normal = pumps.filter((p) => p.condition === "normal").length;
  const waiting = d.openAlarms.filter(needsAck);
  const flows = d.stations.filter((s) => s.flow !== null);
  const flowFrom = d.stations.reduce((n, s) => n + s.flowFrom, 0);
  const h = headline(d.stations, d.openAlarms);
  const since = d.dataSince ? Date.parse(d.dataSince) : now;
  const change = d.alarms24h - d.alarmsPrevious24h;
  const dayBefore = now - since >= 2 * 86_400_000;
  return (
    <Page title="Overview" lead={`${pumps.length} pumps at ${d.stations.length} stations${RECORDED ? ", as they were when this was recorded" : ""}.`}>
      <section aria-label="Summary" className="mb-6">
        <p className="flex items-start gap-3 text-xl font-semibold">
          <Mark of={pumps.some((p) => p.condition === "high") ? "high" : normal === pumps.length ? "normal" : "medium"} className="mt-1 size-6" />
          <span>{h.title}</span>
        </p>
        <p className="mt-1 pl-9 text-mute">{h.detail}</p>
      </section>

      <div className="mb-6 grid gap-px overflow-hidden rounded-md border border-rule bg-rule grid-cols-2 xl:grid-cols-4">
        <Figure to="/app/pumps?condition=attention" label="Pumps running normally" value={number(normal)} of={`of ${pumps.length}`} note={normal === pumps.length ? "None to check" : `${pumps.length - normal} to check`} />
        <Figure to="/app/alarms?state=open" label="Alarms to acknowledge" value={number(waiting.length)} note={`${d.openAlarms.length} open in total`} alert={waiting.length > 0} />
        <Figure
          to={`/app/alarms?from=${new Date(now - 86_400_000).toISOString()}&to=${new Date(now).toISOString()}`}
          label="Alarms raised, last 24 h"
          value={number(d.alarms24h)}
          note={dayBefore ? (change === 0 ? "Same as the 24 h before" : `${Math.abs(change)} ${change > 0 ? "more" : "fewer"} than the 24 h before`) : "No earlier day to compare with"}
        />
        <Figure to="/app/stations" label="Total flow now" value={flows.length ? number(flows.reduce((n, s) => n + (s.flow ?? 0), 0)) : "–"} of="m³/h" note={`Measured at ${flowFrom} of ${pumps.length} pumps`} />
      </div>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="grid min-w-0 grid-cols-1 gap-6">
          <Panel title="Every pump" note="Grey is normal. Colour means something needs a look." actions={<FleetKey />} flush>
            {pumps.length ? <Fleet stations={d.stations} /> : <Empty title="No pumps yet">They appear when the first readings arrive.</Empty>}
          </Panel>
          <Panel title="Alarms by day" note="Last seven 24-hour periods, by priority">
            <AlarmDays days={d.alarmsByDay} compare={now - since >= 14 * 86_400_000} onPick={(from, to) => go(`/app/alarms?from=${from}&to=${to}`)} />
          </Panel>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-6">
          <Panel title="Open alarms" note="Most urgent first" flush actions={<Link to="/app/alarms" className="text-accent underline-offset-4 hover:underline">All alarms</Link>}>
            {d.openAlarms.length === 0 ? (
              <Empty title="No open alarms">Nothing needs you right now.</Empty>
            ) : (
              <ul className="divide-y divide-rule border-t border-rule">
                {d.openAlarms.slice(0, 6).map((a) => (
                  <li key={a.id}>
                    <Link to={`/app/alarms?alarm=${a.id}`} className="flex gap-3 px-4 py-3 transition-colors duration-150 hover:bg-sunken sm:px-5">
                      <Mark of={a.priority} className="mt-1" />
                      <span className="min-w-0">
                        <span className="block font-medium">{a.message}</span>
                        <span className="block text-sm text-mute">
                          {place(a)}, {ago(a.raisedAt, now)}. {isShelved(a, now) ? "Shelved" : STATE[a.state]}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Recent events" flush>
            {d.events.length === 0 ? (
              <Empty title="Nothing has happened yet" />
            ) : (
              <ol className="divide-y divide-rule border-t border-rule">
                {d.events.map((e, i) => (
                  <li key={`${e.at}${i}`}>
                    <Link to={e.alarmId ? `/app/alarms?alarm=${e.alarmId}` : "/app/alarms"} className="flex justify-between gap-4 px-4 py-2.5 transition-colors duration-150 hover:bg-sunken sm:px-5">
                      <span className="min-w-0">
                        <span className="block">
                          {EVENT[e.event] ?? e.event}
                          {["acknowledged", "shelved"].includes(e.event) && e.detail && ` by ${e.detail}`}
                        </span>
                        <span className="block truncate text-sm text-mute">
                          {place(e)}: {e.message}
                        </span>
                      </span>
                      <time dateTime={e.at} className="figures shrink-0 text-sm text-mute">
                        {when(e.at, now)}
                      </time>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>
      </div>
    </Page>
  );
}
