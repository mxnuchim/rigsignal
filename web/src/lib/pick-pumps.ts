import type { Condition, Pump } from "@/data/types";

const RANK: Record<Condition, number> = { high: 0, offline: 1, medium: 2, low: 3, normal: 4 };

/** Search, filter and sort the pump list. */
export function pickPumps(all: Pump[], f: { q: string; station: string; condition: string; sort: string; dir: string }) {
  const words = f.q.toLowerCase().replace("/", " ").split(/\s+/).filter(Boolean);
  const list = all.filter(
    (p) =>
      words.every((w) => `${p.station} ${p.pump} ${p.reason}`.toLowerCase().includes(w)) &&
      (f.station === "all" || p.station === f.station) &&
      (f.condition === "all" || (f.condition === "attention" ? p.condition !== "normal" : p.condition === f.condition)),
  );
  const sign = f.dir === "desc" ? -1 : 1;
  const name = (p: Pump) => p.station + p.pump;
  const value = (p: Pump): number | string | null =>
    f.sort === "condition" ? RANK[p.condition] : f.sort === "alarms" ? p.alarmsWeek : f.sort === "pump" ? name(p) : (p.signals[f.sort as "flow"]?.value ?? null);
  return list.sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1; // no reading: always last
    return x < y ? -sign : x > y ? sign : name(a) < name(b) ? -1 : 1;
  });
}
