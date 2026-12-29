// Answers from a saved week, with the same rules as internal/api. Acknowledging
// and shelving work, but only in this browser tab.
import { ApiError, type Params, type Source } from "./client";
import type { Alarm, AlarmDetail, AlarmPage, Line, Overview, Performance, Pipeline, Pump, PumpDetail, Series, Signal } from "./types";

interface Core {
  at: string;
  overview: Overview;
  alarms: AlarmPage;
  alarmDetails: Record<string, AlarmDetail>;
  pumps: Record<string, PumpDetail>;
  performance: Performance;
}
export interface Packed {
  scale: number;
  avg: (number | null)[];
  min: Record<string, number>;
  max: Record<string, number>;
  bad: Record<string, number>;
}
interface PackedSeries {
  start: number;
  stepMs: number;
  signals: Record<Signal, Packed>;
}

const kept = new Map<string, Promise<unknown>>();
function file<T>(name: string): Promise<T> {
  let p = kept.get(name);
  if (!p) {
    p = fetch(`/recording/${name}.json`).then((r) => {
      if (!r.ok) throw new ApiError("The recording could not be loaded", r.status);
      return r.json();
    });
    p.catch(() => kept.delete(name));
    kept.set(name, p);
  }
  return p as Promise<T>;
}

/** Values were saved as whole-number changes. This turns them back. */
export function unpack(p: Packed): Line {
  let last = 0;
  const avg = p.avg.map((d) => (d === null ? null : (last += d) / p.scale));
  const own = (m: Record<string, number>) => avg.map((v, i) => (v === null ? null : (m[i] ?? v)));
  return { avg, min: own(p.min), max: own(p.max), bad: avg.map((_, i) => p.bad[i] ?? 0) };
}

/** Joins `every` neighbouring steps into one. */
export function thin(l: Line, from: number, to: number, every: number): Line {
  const out: Line = { avg: [], min: [], max: [], bad: [] };
  for (let i = from; i < to; i += every) {
    let sum = 0;
    let n = 0;
    let lo = Infinity;
    let hi = -Infinity;
    let bad = 0;
    for (let j = i; j < Math.min(i + every, to); j++) {
      const v = l.avg[j];
      bad += l.bad[j] ?? 0;
      if (v === null || v === undefined) continue;
      sum += v;
      n++;
      lo = Math.min(lo, l.min[j] as number);
      hi = Math.max(hi, l.max[j] as number);
    }
    out.avg.push(n ? sum / n : null);
    out.min.push(n ? lo : null);
    out.max.push(n ? hi : null);
    out.bad.push(bad);
  }
  return out;
}

// What this visitor has done since opening the page.
const changes = new Map<number, Partial<Alarm>>();
const steps = new Map<number, AlarmDetail["timeline"]>();

const apply = (a: Alarm): Alarm => ({ ...a, ...changes.get(a.id) });
const RANK = { high: 0, medium: 1, low: 2 };

/** Same filters and order as internal/api/alarms.go. */
export function choose(all: Alarm[], p: Params, now: number): AlarmPage {
  const words = String(p.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const list = (v: unknown) => (v ? String(v).split(",") : null);
  const priority = list(p.priority);
  const verdict = list(p.verdict);
  const from = p.from ? Date.parse(String(p.from)) : -Infinity;
  const to = p.to ? Date.parse(String(p.to)) : Infinity;
  const end = (a: Alarm) => (a.clearedAt ? Date.parse(a.clearedAt) : now);
  const found = all.filter((a) => {
    const text = `${a.station} ${a.pump ?? ""} ${a.message} ${a.verdict}`.toLowerCase();
    return (
      (!p.state || p.state === "all" || (p.state === "open") === (a.state !== "normal")) &&
      (!priority || priority.includes(a.priority)) &&
      (!verdict || verdict.includes(a.verdict)) &&
      (!p.station || a.station === p.station) &&
      (!p.pump || a.pump === null || a.pump === p.pump) &&
      words.every((w) => text.includes(w)) &&
      Date.parse(a.raisedAt) < to &&
      (a.state !== "normal" || end(a) >= from)
    );
  });
  const by: Record<string, (a: Alarm) => number | string> = {
    raised: (a) => Date.parse(a.raisedAt),
    priority: (a) => RANK[a.priority],
    station: (a) => `${a.station} ${a.pump ?? ""}`,
    duration: (a) => end(a) - Date.parse(a.raisedAt),
  };
  const key = by[String(p.sort ?? "raised")] ?? by.raised!;
  const sign = p.dir === "asc" ? 1 : -1;
  found.sort((a, b) => (key(a) < key(b) ? -sign : key(a) > key(b) ? sign : b.id - a.id));
  const page = Number(p.page ?? 1);
  const size = Number(p.size ?? 25);
  return { alarms: found.slice((page - 1) * size, page * size), total: found.length, page, size };
}

async function act(id: number, change: (a: Alarm, at: string) => Partial<Alarm>, event: string, who: string) {
  const c = await core();
  const a = apply(c.alarmDetails[id]!.alarm);
  if (a.state === "normal") throw new ApiError("This alarm is already closed", 409);
  changes.set(id, { ...changes.get(id), ...change(a, c.at) });
  steps.set(id, [...(steps.get(id) ?? []), { at: c.at, event, detail: who }]);
}

const core = () => file<Core>("core");

async function stations() {
  const c = await core();
  return c.overview.stations;
}

export const recorded: Source = {
  async overview() {
    const c = await core();
    const mine = [...steps].flatMap(([id, list]) => {
      const a = c.alarmDetails[id]!.alarm;
      return list.map((s) => ({ ...s, alarmId: id, station: a.station, pump: a.pump, message: a.message, priority: a.priority }));
    });
    return {
      ...c.overview,
      openAlarms: c.overview.openAlarms.map(apply).filter((a) => a.state !== "normal"),
      events: [...mine.reverse(), ...c.overview.events].slice(0, 8),
    };
  },
  async pumps() {
    const c = await core();
    return { at: c.at, pumps: (await stations()).flatMap((s): Pump[] => s.pumps) };
  },
  async pump(station, pump) {
    const d = (await core()).pumps[`${station}/${pump}`];
    if (!d) throw new ApiError(`There is no pump ${station} ${pump}`, 404);
    return { ...d, openAlarms: d.openAlarms.map(apply) };
  },
  async stations() {
    return { at: (await core()).at, stations: await stations() };
  },
  async series({ station, pump, from, to }): Promise<Series> {
    const names = pump ? [pump] : (await stations()).find((s) => s.station === station)!.pumps.map((p) => p.pump);
    const files = await Promise.all(names.map((n) => file<PackedSeries>(`series-${station}-${n}`)));
    const f = files[0]!;
    const total = f.signals.flow.avg.length;
    const a = Math.floor((Date.parse(from) - f.start) / f.stepMs);
    const n = Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / f.stepMs));
    const every = Math.max(1, Math.ceil(n / 720));
    const cut = (l: Line): Line => {
      // Steps outside the recording are empty, so the time axis stays as asked.
      const at = (x: (number | null)[]) => Array.from({ length: n }, (_, i) => x[a + i] ?? null);
      return thin({ avg: at(l.avg), min: at(l.min), max: at(l.max), bad: Array.from({ length: n }, (_, i) => l.bad[a + i] ?? 0) }, 0, n, every);
    };
    if (a >= total) throw new ApiError("That is after the end of the recording", 400);
    let signals: Series["signals"];
    if (pump) {
      signals = Object.fromEntries(Object.entries(f.signals).map(([k, v]) => [k, cut(unpack(v))]));
    } else {
      const flows = files.map((x) => unpack(x.signals.flow).avg);
      const sum = flows[0]!.map((_, i) => {
        const v = flows.map((x) => x[i]).filter((x) => x != null) as number[];
        return v.length >= 0.9 * flows.length ? v.reduce((p, q) => p + q, 0) : null;
      });
      signals = { flow: cut({ avg: sum, min: sum, max: sum, bad: sum.map(() => 0) }) };
    }
    return { start: f.start + a * f.stepMs, stepMs: every * f.stepMs, signals };
  },
  async alarms(p) {
    const c = await core();
    return choose(c.alarms.alarms.map(apply), p, Date.parse(c.at));
  },
  async alarm(id) {
    const d = (await core()).alarmDetails[id];
    if (!d) throw new ApiError("There is no such alarm", 404);
    return { ...d, alarm: apply(d.alarm), timeline: [...d.timeline, ...(steps.get(id) ?? [])] };
  },
  acknowledge: (id, who) =>
    act(
      id,
      (a, at) => {
        if (a.state === "acknowledged") throw new ApiError("Someone has already acknowledged this alarm", 409);
        return { state: a.state === "returned" ? "normal" : "acknowledged", ackedAt: at, ackedBy: who };
      },
      "acknowledged",
      who,
    ),
  shelve: (id, who, minutes) =>
    act(id, (_a, at) => ({ shelvedUntil: new Date(Date.parse(at) + minutes * 60_000).toISOString(), shelvedBy: who }), "shelved", who),
  pipeline: () => file<Pipeline>("pipeline"),
  performance: async () => (await core()).performance,
};
