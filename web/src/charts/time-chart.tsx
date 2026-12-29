import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import type { Priority } from "@/data/types";
import { day, number, time, timeWithSeconds } from "@/lib/format";
import { useTheme } from "@/lib/prefs";

export interface ChartLine {
  name: string;
  color: "series-1" | "series-2";
  dashed?: boolean;
  values: (number | null)[];
  min?: (number | null)[];
  max?: (number | null)[];
}
export interface Span {
  from: number;
  to: number;
  priority: Priority;
  label: string;
}
interface Props {
  title: string;
  start: number;
  stepMs: number;
  lines: ChartLine[];
  unit: string;
  digits: number;
  height?: number;
  band?: { low: number; high: number };
  spans?: Span[];
  bad?: number[];
  /** Charts with the same name move their crosshair together. */
  link?: string;
  zero?: boolean;
  /** Dragging across the chart picks a time range. */
  onZoom?: (from: number, to: number) => void;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

/** One axis, thin lines, gaps left as gaps. The tooltip says what a gap means. */
export function TimeChart({ title, start, stepMs, lines, unit, digits, height = 200, band, spans = [], bad, link, zero, onZoom }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const theme = useTheme();
  const [tip, setTip] = useState<{ i: number; left: number; flip: boolean } | null>(null);
  const extra = useRef({ band, spans, onZoom });
  extra.current = { band, spans, onZoom };

  const n = lines[0]?.values.length ?? 0;
  const data = useMemo<uPlot.AlignedData>(() => [Array.from({ length: n }, (_, i) => (start + i * stepMs) / 1000), ...lines.map((l) => l.values)], [n, start, stepMs, lines]);
  const shape = lines.map((l) => `${l.name}|${l.color}|${l.dashed}`).join();

  // biome-ignore lint: rebuilt only when the shape of the chart changes; data goes in below
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ink = css("mute");
    const font = '13px "IBM Plex Sans Variable", sans-serif';
    const u = new uPlot(
      {
        width: el.clientWidth || 300,
        height,
        legend: { show: false },
        cursor: {
          y: false,
          points: { size: 9, width: 2, stroke: css("surface"), fill: (_u, i) => css(lines[i - 1]?.color ?? "series-1") },
          drag: { x: !!onZoom, y: false, setScale: false },
          sync: link ? { key: link, setSeries: false } : undefined,
        },
        scales: {
          y: {
            range: (_u, lo, hi) => {
              const b = extra.current.band;
              // Always show the usual range, so a flat line does not look dramatic.
              let a = Math.min(lo ?? Infinity, b?.low ?? Infinity);
              let z = Math.max(hi ?? -Infinity, b?.high ?? -Infinity);
              if (!Number.isFinite(a) || !Number.isFinite(z)) return [0, 1];
              if (zero) a = 0;
              const pad = (z - a || Math.abs(z) || 1) * 0.08;
              return [zero ? 0 : a - pad, z + pad];
            },
          },
        },
        axes: [
          {
            stroke: ink,
            font,
            grid: { show: false },
            ticks: { stroke: css("rule"), size: 5 },
            size: 32,
            space: 90,
            values: (_u, at, _a, _s, step) =>
              at.map((t, i) => (step >= 86400 || (i === 0 && n * stepMs > 86_400_000) ? day(t * 1000) : step < 60 ? timeWithSeconds(t * 1000) : new Date(t * 1000).getHours() + new Date(t * 1000).getMinutes() === 0 ? day(t * 1000) : time(t * 1000))),
          },
          { stroke: ink, font, size: 56, grid: { stroke: css("rule"), width: 1 }, ticks: { show: false }, splits: undefined, space: 38 },
        ],
        series: [{}, ...lines.map((l) => ({ stroke: css(l.color), width: 2, dash: l.dashed ? [6, 4] : undefined, points: { show: false }, spanGaps: false }))],
        hooks: {
          drawClear: [
            (p) => {
              const { ctx, bbox } = p;
              const x = (t: number) => Math.min(bbox.left + bbox.width, Math.max(bbox.left, p.valToPos(t / 1000, "x", true)));
              const y = (v: number) => p.valToPos(v, "y", true);
              ctx.save();
              const b = extra.current.band;
              if (b) {
                ctx.fillStyle = css("band");
                ctx.fillRect(bbox.left, y(b.high), bbox.width, y(b.low) - y(b.high));
              }
              for (const s of extra.current.spans) {
                const l = x(s.from);
                const w = Math.max(2, x(s.to) - l);
                if (l >= bbox.left + bbox.width || x(s.to) <= bbox.left) continue;
                ctx.fillStyle = css(`${s.priority}-tint`);
                ctx.fillRect(l, bbox.top, w, bbox.height);
              }
              ctx.restore();
            },
          ],
          draw: [
            // After the grid, so no line crosses the marker.
            (p) => {
              const { ctx, bbox } = p;
              const x = (t: number) => Math.min(bbox.left + bbox.width, Math.max(bbox.left, p.valToPos(t / 1000, "x", true)));
              for (const s of extra.current.spans) {
                const l = x(s.from);
                if (l >= bbox.left + bbox.width || x(s.to) <= bbox.left) continue;
                ctx.fillStyle = css(s.priority);
                ctx.fillRect(l, bbox.top - 1, Math.max(2, x(s.to) - l), 4 * devicePixelRatio);
              }
            },
          ],
          setCursor: [
            (p) => {
              const i = p.cursor.idx;
              const left = p.cursor.left ?? -1;
              setTip(i == null || left < 0 ? null : { i, left: left + p.bbox.left / devicePixelRatio, flip: left > p.bbox.width / devicePixelRatio / 2 });
            },
          ],
          setSelect: [
            (p) => {
              if (p.select.width < 8) return;
              const from = p.posToVal(p.select.left, "x") * 1000;
              const to = p.posToVal(p.select.left + p.select.width, "x") * 1000;
              p.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
              extra.current.onZoom?.(from, to);
            },
          ],
        },
      },
      data,
      el,
    );
    plot.current = u;
    const watch = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height }));
    watch.observe(el);
    return () => {
      watch.disconnect();
      u.destroy();
      plot.current = null;
    };
  }, [shape, theme, height, link, stepMs, zero, !!onZoom]);

  useEffect(() => {
    plot.current?.setData(data);
  }, [data, band?.low, band?.high, spans]);

  const at = tip ? start + tip.i * stepMs : 0;
  const here = tip ? spans.filter((s) => at + stepMs > s.from && at < s.to) : [];
  return (
    <figure className="relative m-0" aria-label={`${title}, ${unit}. ${summary(lines, digits, unit)}`} role="img">
      <div ref={box} className="wipe" />
      {tip && tip.i < n && (
        <div
          className="figures pointer-events-none absolute top-2 z-10 w-max max-w-64 rounded-md border border-rule bg-surface px-3 py-2 text-sm shadow-float"
          style={{ left: tip.left, transform: tip.flip ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}
        >
          <p className="text-mute">
            {day(at)}, {stepMs < 60_000 ? timeWithSeconds(at) : time(at)}
          </p>
          {lines.map((l) => {
            const v = l.values[tip.i];
            const lo = l.min?.[tip.i];
            const hi = l.max?.[tip.i];
            return (
              <p key={l.name} className="flex items-center gap-2">
                <span aria-hidden className="h-0.5 w-3" style={{ background: `var(--${l.color})` }} />
                {lines.length > 1 && <span>{l.name}</span>}
                <strong className="font-semibold">{v == null ? "No usable reading" : `${number(v, digits)} ${unit}`}</strong>
                {v != null && lo != null && hi != null && hi - lo > 10 ** -digits && (
                  <span className="text-mute">
                    ({number(lo, digits)} to {number(hi, digits)})
                  </span>
                )}
              </p>
            );
          })}
          {!!bad?.[tip.i] && <p className="text-mute">{bad[tip.i]} rejected as impossible</p>}
          {here.map((s) => (
            <p key={s.label + s.from} className="mt-1 max-w-56 border-t border-rule pt-1">
              Alarm: {s.label}
            </p>
          ))}
        </div>
      )}
    </figure>
  );
}

function summary(lines: ChartLine[], digits: number, unit: string) {
  return lines
    .map((l) => {
      let lo = Infinity;
      let hi = -Infinity;
      let last: number | null = null;
      for (const v of l.values)
        if (v != null) {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
          last = v;
        }
      return last === null ? `${l.name}: no readings` : `${l.name}: from ${number(lo, digits)} to ${number(hi, digits)}, latest ${number(last, digits)} ${unit}`;
    })
    .join(". ");
}
