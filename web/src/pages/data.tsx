import { ArrowRight, ExternalLink } from "lucide-react";
import { useMemo } from "react";
import { TimeChart } from "@/charts/time-chart";
import { Legend } from "@/charts/legend";
import { RECORDED } from "@/data/client";
import { usePipeline } from "@/data/queries";
import type { Pipeline } from "@/data/types";
import { cx } from "@/lib/cx";
import { SERVICE, verdict } from "@/lib/health";
import { bytes, dateTime, duration, milliseconds, number } from "@/lib/format";
import { Page, Panel, Ready, Skeleton } from "@/ui/layout";
import { Mark } from "@/ui/status";

export default function DataHealth() {
  const q = usePipeline();
  return (
    <Page title="Data health" lead="Can the readings be trusted right now? This page is about the monitoring system, not the pumps.">
      <Ready query={q} skeleton={<div className="space-y-6"><Skeleton className="h-16" /><Skeleton className="h-40" /><Skeleton className="h-64" /></div>}>
        {(p) => <Loaded p={p} />}
      </Ready>
    </Page>
  );
}

function Loaded({ p }: { p: Pipeline }) {
  const c = p.current;
  const v = verdict(p);
  const rate = (n: number | null | undefined) => (n == null ? "–" : number(n));
  const h = p.history;
  const span = `Last ${duration((h.lines.sent.length * h.stepMs) / 1000)}`;
  const lines = useMemo(
    () => ({
      flow: [
        { name: "Sent", color: "series-2" as const, dashed: true, values: h.lines.sent },
        { name: "Stored", color: "series-1" as const, values: h.lines.stored },
      ],
      delay: [
        { name: "Slowest 5% take at least", color: "series-2" as const, dashed: true, values: h.lines.delayP95.map((x) => (x === null ? null : x * 1000)) },
        { name: "Typical", color: "series-1" as const, values: h.lines.delayP50.map((x) => (x === null ? null : x * 1000)) },
      ],
    }),
    [h],
  );
  const steps = [
    { name: "Sent by pumps", value: rate(c.sent), unit: "readings/s", note: "Over MQTT, from 5 stations" },
    { name: "Checked", value: rate(c.checked), unit: "readings/s", note: "Repeats removed, impossible values marked" },
    { name: "Waiting in queue", value: c.queueBytes == null ? "–" : bytes(c.queueBytes), unit: "", note: "Close to zero is normal" },
    { name: "Stored", value: rate(c.stored), unit: "readings/s", note: "In the history database" },
    { name: "Analysed for faults", value: rate(c.analysed), unit: "readings/s", note: "Compared with normal behaviour" },
  ];
  const facts: [string, string, string][] = [
    ["Rejected as impossible, last hour", rate(c.markedBad), "Stored and marked bad, never charted as a value"],
    ["Arrived late, last hour", rate(c.late), "Stored with their original time"],
    ["Repeats removed, last hour", rate(c.repeats), "Sent twice on purpose by the simulator, or resent after a fault"],
    ["Set aside as unreadable", rate(c.setAside), "Kept for inspection"],
    ["Detector running behind", c.detectorBehind == null ? "–" : `${number(c.detectorBehind)} s`, "It waits 5 s for late readings, so 5 to 7 s is normal"],
  ];
  return (
    <div className="grid grid-cols-1 gap-6">
      {RECORDED && (
        <p className="rounded-md border border-rule-strong bg-surface px-4 py-3">
          Saved from a real run of the pipeline on a laptop, {dateTime(p.at)}. The hosted demo has no pipeline behind it, so these numbers do not change.
        </p>
      )}
      <p className="flex items-start gap-3">
        <Mark of={v.ok ? "normal" : "medium"} className="mt-1.5 size-6" />
        <span>
          <strong className="block text-xl font-semibold">{v.title}</strong>
          <span className="text-mute">{v.detail}</span>
        </span>
      </p>
      <ol className="grid gap-px overflow-hidden rounded-md border border-rule bg-rule md:grid-cols-5">
        {steps.map((s, i) => (
          <li key={s.name} className="relative bg-surface p-4">
            <p className="font-medium">{s.name}</p>
            <p className="figures my-1">
              <span className="text-xl font-semibold">{s.value}</span> <span className="text-sm text-mute">{s.unit}</span>
            </p>
            <p className="text-sm text-mute">{s.note}</p>
            {i < steps.length - 1 && <ArrowRight aria-hidden className="absolute top-1/2 -right-2.5 z-10 hidden size-5 -translate-y-1/2 rounded-full border border-rule bg-surface p-0.5 text-mute md:block" />}
          </li>
        ))}
      </ol>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Panel title="Readings each second" note={`${span}. The two lines should overlap.`}>
          <Legend items={[{ name: "Sent", color: "var(--series-2)", kind: "dash" }, { name: "Stored", color: "var(--series-1)" }]} />
          <TimeChart title="Readings each second" start={h.start} stepMs={h.stepMs} lines={lines.flow} unit="readings/s" digits={0} link="data" zero />
        </Panel>
        <Panel title="Time from pump to database" note={c.delayP50 != null && c.delayP95 != null ? `${RECORDED ? "Then" : "Now"}: typically ${milliseconds(c.delayP50)}, and 95% within ${milliseconds(c.delayP95)}` : `${span}, in milliseconds`}>
          <Legend items={[{ name: "95% arrive within", color: "var(--series-2)", kind: "dash" }, { name: "Typical", color: "var(--series-1)" }]} />
          <TimeChart title="Time from pump to database" start={h.start} stepMs={h.stepMs} lines={lines.delay} unit="ms" digits={0} link="data" zero />
        </Panel>
      </div>
      <details className="group rounded-md border border-rule bg-surface">
        <summary className="flex min-h-12 cursor-pointer items-center px-4 font-medium sm:px-5">More detail</summary>
        <div className="grid grid-cols-1 gap-8 border-t border-rule p-4 sm:p-5 lg:grid-cols-2">
          <dl className="figures">
            {facts.map(([k, val, note]) => (
              <div key={k} className="grid grid-cols-[1fr_auto] gap-x-4 border-b border-rule py-2 last:border-0">
                <dt>{k}<span className="block text-sm text-mute">{note}</span></dt>
                <dd className="font-medium">{val}</dd>
              </div>
            ))}
          </dl>
          <div>
            <h3 className="mb-2">Services</h3>
            <ul>
              {p.services.map((s) => (
                <li key={s.name} className="flex items-center justify-between border-b border-rule py-2 last:border-0">
                  {SERVICE[s.name] ?? s.name}
                  <span className={cx("inline-flex items-center gap-1.5", s.up ? "text-mute" : "font-medium text-medium")}><Mark of={s.up ? "normal" : "offline"} />{s.up ? "Running" : "Not responding"}</span>
                </li>
              ))}
            </ul>
            {!RECORDED && (
              <a href="http://localhost:3000" target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-2 text-accent underline-offset-4 hover:underline">
                Engineering dashboards in Grafana <ExternalLink aria-hidden className="size-4" />
              </a>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
