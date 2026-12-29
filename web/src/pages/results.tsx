import { Check, X } from "lucide-react";
import { usePerformance } from "@/data/queries";
import type { Performance } from "@/data/types";
import { cx } from "@/lib/cx";
import { duration, number } from "@/lib/format";
import { Page, Panel, Ready, Skeleton, Wide } from "@/ui/layout";

export default function Results() {
  const q = usePerformance();
  return (
    <Page title="How well it works" lead="Every number here was measured on this system, on one laptop, with simulated faults whose true times were known. None of it comes from a real site.">
      <Ready query={q} skeleton={<div className="space-y-6"><Skeleton className="h-80" /><Skeleton className="h-64" /></div>}>{(p) => <Loaded p={p} />}</Ready>
    </Page>
  );
}

const cell = "px-3 py-2.5 first:pl-5 last:pr-5";
const head = "px-3 py-2 font-medium first:pl-5 last:pr-5";

function Loaded({ p }: { p: Performance }) {
  const met = p.targets.filter((t) => t.met).length;
  const d = p.detection;
  const slowest = Math.max(...d.kinds.map((k) => k.medianDelayS ?? 0));
  return (
    <div className="grid grid-cols-1 gap-6">
      <Panel title={`${met} of ${p.targets.length} targets met`} note="The targets were written down before anything was measured." flush>
        <ul className="divide-y divide-rule border-t border-rule">
          {[...p.targets].sort((a, b) => Number(a.met) - Number(b.met)).map((t) => (
            <li key={t.target} className="grid gap-x-6 gap-y-1 px-4 py-3 sm:px-5 md:grid-cols-[110px_1fr_1.3fr]">
              <span className={cx("inline-flex items-center gap-1.5 font-medium", t.met ? "text-good" : "text-medium")}>
                {t.met ? <Check aria-hidden className="size-4" /> : <X aria-hidden className="size-4" />}
                {t.met ? "Met" : "Missed"}
              </span>
              <span className="font-medium">{t.target}</span>
              <span className="figures text-mute">{t.measured}</span>
            </li>
          ))}
        </ul>
      </Panel>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <Panel title="Time to notice each fault" note={`Middle value over ${d.kinds[0]?.n} faults of each kind. All ${number(d.found)} of ${number(d.faults)} were found.`}>
          <ul className="figures space-y-2.5">
            {[...d.kinds].sort((a, b) => (a.medianDelayS ?? 0) - (b.medianDelayS ?? 0)).map((k) => (
              <li key={k.kind} className="grid grid-cols-[112px_1fr_84px] items-center gap-3">
                <span>{k.kind}</span>
                <span className="h-4"><span className="block h-full min-w-0.5 rounded-r-sm bg-series-1" style={{ width: `${((k.medianDelayS ?? 0) / slowest) * 100}%` }} /></span>
                <span className="text-right">{k.medianDelayS === null ? "–" : duration(k.medianDelayS)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-mute">Slow drifts take longer because at first they are smaller than normal variation.</p>
        </Panel>
        <Panel title="Which method finds faults best" note={`False alarms were counted over ${number(d.quietPumpDays)} pump-days with no faults.`} flush>
          <Wide label="Methods compared" className="border-t border-rule">
            <table className="w-full text-left">
              <thead className="border-b border-rule text-sm text-mute">
                <tr><th scope="col" className={head}>Method</th><th scope="col" className={cx(head, "text-right")}>Faults found</th><th scope="col" className={cx(head, "text-right")}>False alarms per pump per day</th></tr>
              </thead>
              <tbody>
                {d.methods.map((m) => (
                  <tr key={m.method} className={cx("border-b border-rule last:border-0", m.method === "Combined" && "font-medium")}>
                    <th scope="row" className={cx(cell, m.method !== "Combined" && "font-normal")}>{m.method === "Rules" ? "Limits and jumps" : m.method === "Combined" ? "Combined (used here)" : `${m.method} drift test`}</th>
                    <td className={cx(cell, "text-right")}>{m.found} of {m.n}</td>
                    <td className={cx(cell, "text-right")}>{m.falsePerPumpDay}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Wide>
        </Panel>
        <Panel title="Readings lost when something breaks" note="The last row repeats the test with protection off, to show the test can detect a loss." flush>
          <Wide label="Readings lost" className="border-t border-rule">
            <table className="w-full min-w-[480px] text-left">
              <thead className="border-b border-rule text-sm text-mute">
                <tr><th scope="col" className={head}>What was broken</th><th scope="col" className={cx(head, "text-right")}>Sent</th><th scope="col" className={cx(head, "text-right")}>Lost</th></tr>
              </thead>
              <tbody>
                {p.loss.map((l) => (
                  <tr key={l.name} className="border-b border-rule last:border-0">
                    <th scope="row" className={cx(cell, "font-normal")}>{l.name}</th>
                    <td className={cx(cell, "text-right")}>{number(l.sent)}</td>
                    <td className={cx(cell, "text-right font-semibold")}>{number(l.lost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Wide>
        </Panel>
        <Panel title="Speed under load" note="Worst of the one-minute measurements at each level" flush>
          <Wide label="Speed under load" className="border-t border-rule">
            <table className="w-full min-w-[480px] text-left">
              <thead className="border-b border-rule text-sm text-mute">
                <tr><th scope="col" className={head}>Load</th><th scope="col" className={cx(head, "text-right")}>Sent each second</th><th scope="col" className={cx(head, "text-right")}>Stored each second</th><th scope="col" className={cx(head, "text-right")}>95% stored within</th></tr>
              </thead>
              <tbody>
                {p.load.map((l) => (
                  <tr key={l.level} className="border-b border-rule last:border-0">
                    <th scope="row" className={cx(cell, "font-normal")}>{l.level === 1 ? "Normal" : `${l.level} times normal`}</th>
                    <td className={cx(cell, "text-right")}>{number(l.sentPerS)}</td>
                    <td className={cx(cell, "text-right")}>{number(l.storedPerS)}</td>
                    <td className={cx(cell, "text-right")}>{l.p95Ms < 1000 ? `${number(l.p95Ms)} ms` : `${number(l.p95Ms / 1000, 1)} s`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Wide>
        </Panel>
      </div>
    </div>
  );
}
