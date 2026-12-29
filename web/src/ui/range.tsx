import { useMemo, useState } from "react";
import { RECORDED } from "@/data/client";
import { useFilters } from "@/lib/filters";
import { dateTime } from "@/lib/format";
import { Button, Segmented } from "./controls";

const MIN = 60_000;
const SPANS: Record<string, { label: string; ms: number }> = {
  "15m": { label: "15 min", ms: 15 * MIN },
  "6h": { label: "6 h", ms: 360 * MIN },
  "24h": { label: "24 h", ms: 1440 * MIN },
  "7d": { label: "7 days", ms: 10080 * MIN },
};
const LONGEST = 31 * 1440 * MIN;

/** The period on show, kept in the address. Moves with the clock unless set by hand. */
export function useRange(now: number, fallback = "24h") {
  const [params, update] = useFilters();
  const from = Date.parse(params.get("from") ?? "");
  const to = Date.parse(params.get("to") ?? "");
  const custom = Number.isFinite(from) && Number.isFinite(to) && from < to;
  const key = params.get("range") ?? "";
  const span = key in SPANS ? key : fallback;
  // Steps of 10 s: often enough to look live, seldom enough not to flood the server.
  const end = custom ? to : Math.ceil(now / 10_000) * 10_000;
  const start = custom ? from : end - SPANS[span]!.ms;
  return useMemo(
    () => ({
      from: start,
      to: end,
      custom,
      span,
      pick: (k: string) => update({ range: k === fallback ? undefined : k, from: undefined, to: undefined }),
      set: (a: number, b: number) => update({ range: undefined, from: new Date(a).toISOString(), to: new Date(b).toISOString() }, false),
    }),
    [start, end, custom, span, fallback, update],
  );
}
export type Range = ReturnType<typeof useRange>;

/** datetime-local wants local time without a zone. */
const local = (t: number) => new Date(t - new Date(t).getTimezoneOffset() * MIN).toISOString().slice(0, 16);

export function RangePicker({ range, now }: { range: Range; now: number }) {
  const [open, setOpen] = useState(false);
  const options = [
    ...Object.entries(SPANS).filter(([k]) => !RECORDED || k !== "15m").map(([value, x]) => ({ value, label: x.label })),
    { value: "custom", label: "Custom" },
  ];
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <div className="max-w-full overflow-x-auto">
        <Segmented
          label="Period"
          value={range.custom || open ? "custom" : range.span}
          options={options}
          onChange={(v) => {
            setOpen(v === "custom");
            if (v !== "custom") range.pick(v);
          }}
        />
      </div>
      {(open || range.custom) && <Custom key={`${range.custom}${range.custom && range.from}${range.custom && range.to}`} range={range} now={now} />}
    </div>
  );
}

function Custom({ range, now }: { range: Range; now: number }) {
  const [a, setA] = useState(() => local(range.from));
  const [b, setB] = useState(() => local(range.to));
  const from = Date.parse(a);
  const to = Date.parse(b);
  const wrong = !Number.isFinite(from) || !Number.isFinite(to) ? "Enter both dates" : from >= to ? "The start must be before the end" : from >= now ? "That is in the future" : to - from > LONGEST ? "Choose 31 days or less" : "";
  const input = "min-h-11 rounded-md border border-rule-strong bg-surface px-3 sm:min-h-10";
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!wrong) range.set(from, to);
      }}
    >
      <label className="flex flex-col gap-1 text-sm text-mute">
        From
        <input type="datetime-local" value={a} max={local(now)} onChange={(e) => setA(e.target.value)} className={`${input} text-base text-ink`} />
      </label>
      <label className="flex flex-col gap-1 text-sm text-mute">
        To
        <input type="datetime-local" value={b} onChange={(e) => setB(e.target.value)} className={`${input} text-base text-ink`} />
      </label>
      <Button type="submit" isDisabled={!!wrong}>
        Show
      </Button>
      {wrong && (
        <p role="alert" className="w-full text-sm text-high">
          {wrong}
        </p>
      )}
    </form>
  );
}

export const spell = (r: Range) => `${dateTime(r.from)} to ${dateTime(r.to)}`;
