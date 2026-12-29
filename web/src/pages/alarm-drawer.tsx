import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { TimeChart } from "@/charts/time-chart";
import { RECORDED } from "@/data/client";
import { useAlarm, useAlarmAction, useSeries } from "@/data/queries";
import type { Alarm, Signal } from "@/data/types";
import { cx } from "@/lib/cx";
import { duration, plural, UNITS, when } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import { CONDITION, checks, EVENT, isShelved, needsAck, place, STATE, VERDICT, why } from "@/lib/words";
import { NameField } from "@/shell/settings";
import { Button, Drawer, Select } from "@/ui/controls";
import { Ready, Skeleton } from "@/ui/layout";
import { Pill, Mark } from "@/ui/status";
import { spansOf } from "./pump";

const HOUR = 3_600_000;

export function AlarmDrawer({ id, open, onClose, now }: { id: number | null; open: boolean; onClose: () => void; now: number }) {
  const q = useAlarm(id);
  const a = q.data?.alarm;
  return (
    <Drawer open={open} onClose={onClose} title={a ? a.message : "Alarm"} footer={a && a.state !== "normal" && <Actions key={a.id} a={a} now={now} />}>
      <Ready query={q} skeleton={<div className="space-y-4"><Skeleton className="h-6 w-40" /><Skeleton className="h-24" /><Skeleton className="h-52" /></div>}>
        {({ alarm: a, timeline, sameInWeekBefore }) => (
          <div className="flex flex-col gap-7">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Pill of={a.priority}><Mark of={a.priority} />{CONDITION[a.priority]}</Pill>
              {a.pump ? (
                <Link to={`/app/pumps/${a.station}/${a.pump}`} className="font-medium text-accent underline-offset-4 hover:underline">{place(a)}</Link>
              ) : (
                <span className="font-medium">{place(a)}</span>
              )}
              <span className="text-mute">{isShelved(a, now) ? `Shelved until ${when(a.shelvedUntil!, now)}` : STATE[a.state]}</span>
            </div>
            <section>
              <h3 className="mb-1">Likely cause: {VERDICT[a.verdict].toLowerCase()}</h3>
              <p>{why(a)}</p>
              <p className="mt-2 text-sm text-mute">
                {sameInWeekBefore === 0 ? "First alarm of this kind here in the 7 days before it." : `The same alarm was raised ${plural(sameInWeekBefore, "time")} here in the 7 days before.`}
              </p>
            </section>
            {a.pump && <Around a={a} now={now} />}
            <section>
              <h3 className="mb-2">What to check</h3>
              <ol className="list-decimal space-y-1.5 pl-5 marker:text-mute">{checks(a).map((c) => <li key={c}>{c}</li>)}</ol>
              <p className="mt-2 text-sm text-mute">General suggestions. Follow your site’s own procedure first.</p>
            </section>
            <section>
              <h3 className="mb-3">Timeline</h3>
              <ol className="border-l border-rule-strong pl-5">
                {timeline.map((t, i) => (
                  <li key={`${t.at}${i}`} className="relative pb-4 last:pb-0 before:absolute before:top-2 before:-left-[25px] before:size-2.5 before:rounded-full before:border-2 before:border-surface before:bg-ink">
                    <span className="flex flex-wrap justify-between gap-x-4">
                      <span className="font-medium">
                        {EVENT[t.event] ?? t.event}
                        {["acknowledged", "shelved"].includes(t.event) && t.detail && ` by ${t.detail}`}
                      </span>
                      <time dateTime={t.at} className="figures text-sm text-mute">{when(t.at, now)}</time>
                    </span>
                    {["raised", "upgraded"].includes(t.event) && <span className="block text-sm text-mute">{t.detail || a.message}</span>}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </Ready>
    </Drawer>
  );
}

/** The affected signals from before the alarm until after it cleared. */
function Around({ a, now }: { a: Alarm; now: number }) {
  const raised = Date.parse(a.raisedAt);
  const cleared = a.clearedAt ? Date.parse(a.clearedAt) : Math.ceil(now / 60_000) * 60_000;
  const side = Math.min(6 * HOUR, Math.max(1800_000, (cleared - raised) / 2));
  const from = raised - side;
  const to = Math.min(cleared + side, Math.ceil(now / 60_000) * 60_000);
  const q = useSeries({ station: a.station, pump: a.pump!, from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  const spans = useMemo(() => spansOf([a], cleared), [a, cleared]);
  const shown: Signal[] = a.signals.length ? a.signals.slice(0, 2) : ["flow"];
  return (
    <section>
      <h3>Before, during and after</h3>
      <p className="mb-3 text-sm text-mute">The shaded part is when the alarm was active.</p>
      <Ready query={q} skeleton={<Skeleton className="h-40" />}>
        {(x) => (
          <div className="flex flex-col gap-5">
            {shown.map((s) => (
              <div key={s}>
                <p className="mb-1 text-sm">{UNITS[s].label} <span className="text-mute">({UNITS[s].unit})</span></p>
                <TimeChart title={`${UNITS[s].label} around the alarm`} height={150} start={x.start} stepMs={x.stepMs} lines={[{ name: place(a), color: "series-1", values: x.signals[s]?.avg ?? [], min: x.signals[s]?.min, max: x.signals[s]?.max }]} unit={UNITS[s].unit} digits={UNITS[s].digits} spans={spans} bad={x.signals[s]?.bad} link="alarm" />
              </div>
            ))}
          </div>
        )}
      </Ready>
    </section>
  );
}

const TIMES = [15, 60, 240, 720].map((m) => ({ value: String(m), label: duration(m * 60) }));

function Actions({ a, now }: { a: Alarm; now: number }) {
  const { name } = usePrefs();
  const [asked] = useState(!name.trim()); // stays while the name is being typed
  const [minutes, setMinutes] = useState("60");
  const act = useAlarmAction(a.id);
  const who = name.trim();
  const busy = act.isPending;
  // The button just used is gone, so the result takes the focus. Without this, Escape stops working.
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (act.isSuccess) result.current?.focus();
  }, [act.isSuccess, act.variables]);
  return (
    <div className="flex flex-col gap-3">
      {asked && <NameField />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {needsAck(a) ? (
          <Button look="primary" isDisabled={!who || busy} onPress={() => act.mutate({ kind: "ack", who })}>
            {busy && act.variables?.kind === "ack" ? "Acknowledging" : "Acknowledge"}
          </Button>
        ) : (
          <p className="self-center text-mute">{a.ackedBy ? `Acknowledged by ${a.ackedBy}` : STATE[a.state]}</p>
        )}
        {!isShelved(a, now) && (
          <div className="flex items-center gap-2">
            <Select label="Shelve for" hideLabel value={minutes} options={TIMES} onChange={setMinutes} className="w-24" />
            <Button isDisabled={!who || busy} onPress={() => act.mutate({ kind: "shelve", who, minutes: Number(minutes) })}>
              {busy && act.variables?.kind === "shelve" ? "Shelving" : "Shelve"}
            </Button>
          </div>
        )}
      </div>
      <p ref={result} tabIndex={-1} role="status" className={cx("text-sm", act.isError ? "text-high" : "text-mute")}>
        {act.isError ? act.error.message : act.isSuccess ? (act.variables.kind === "ack" ? "Acknowledged." : "Shelved. It comes back by itself.") : !who ? "Enter your name to act on this alarm." : RECORDED ? "In this recording, actions change only this browser tab." : "Shelving sets an alarm aside for a while. It always comes back."}
      </p>
    </div>
  );
}
