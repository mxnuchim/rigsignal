import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { thin, unpack } from "@/data/recorded";
import type { Alarm, Pump, Station } from "@/data/types";
import { ago, duration, milliseconds, reading, when } from "@/lib/format";
import { headline, isShelved, why } from "@/lib/words";
import { verdict } from "@/lib/health";
import { FACTS } from "@/pages/intro-facts";
import { pickPumps } from "@/lib/pick-pumps";

const pump = (station: string, name: string, more: Partial<Pump> = {}) =>
  ({ station, pump: name, condition: "normal", reason: "", alarmId: null, alarmsWeek: 0, lastSeen: null, signals: {}, ...more }) as Pump;
const station = (id: string, pumps: Pump[], online = true) => ({ station: id, online, pumps, flow: 0, flowFrom: 0, lastSeen: null }) as Station;
const alarm = (more: Partial<Alarm>) => ({ id: 1, state: "unacknowledged", shelvedUntil: null, signals: [], message: "", station: "S01", pump: "P01", ...more }) as Alarm;

describe("recorded series", () => {
  it("rebuilds values from saved changes and keeps gaps", () => {
    const l = unpack({ scale: 10, avg: [100, 5, null, -10], min: { 1: 9 }, max: {}, bad: { 2: 3 } });
    expect(l.avg).toEqual([10, 10.5, null, 9.5]);
    expect(l.min).toEqual([10, 9, null, 9.5]);
    expect(l.bad).toEqual([0, 0, 3, 0]);
  });
  it("joins steps without hiding extremes, and leaves an empty step empty", () => {
    const l = { avg: [1, 3, null, null], min: [0, 3, null, null], max: [1, 9, null, null], bad: [0, 1, 1, 0] };
    expect(thin(l, 0, 4, 2)).toEqual({ avg: [2, null], min: [0, null], max: [9, null], bad: [1, 1] });
  });
});

describe("words", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  it("formats times and lengths", () => {
    expect(duration(59)).toBe("59 s");
    expect(duration(3780)).toBe("1 h 3 min");
    expect(duration(72 * 3600)).toBe("3 days");
    expect(ago("2026-12-29T11:59:58Z", now)).toBe("just now");
    expect(when("2026-12-29T09:05:00Z", now)).toBe("09:05");
    expect(when("2026-12-28T09:05:00Z", now)).toBe("Mon 28 Dec, 09:05");
    expect(reading("flow", null)).toBe("–");
    expect(reading("flow", 0)).toBe("0.0");
    expect(milliseconds(0.131)).toBe("131 ms");
  });
  it("puts the worst thing first in the headline", () => {
    expect(headline([], []).title).toBe("Waiting for the first readings");
    expect(headline([station("S01", [pump("S01", "P01")])], []).title).toContain("running normally");
    expect(headline([station("S01", [pump("S01", "P01", { condition: "high" })]), station("S02", [pump("S02", "P01", { condition: "offline" })], false)], [alarm({})])).toEqual({ title: "1 pump needs attention now", detail: "No data from station S02. 1 alarm is waiting to be acknowledged." });
    expect(headline([station("S01", [pump("S01", "P01", { condition: "offline" })], false)], []).title).toBe("No data from any station");
  });
  it("treats an ended shelf as over", () => {
    expect(isShelved(alarm({ shelvedUntil: "2026-12-29T12:01:00Z" }), now)).toBe(true);
    expect(isShelved(alarm({ shelvedUntil: "2026-12-29T11:59:00Z" }), now)).toBe(false);
  });
  it("names the signals behind a pump fault", () => {
    expect(why(alarm({ verdict: "equipment", signals: ["temperature", "vibration"] }))).toMatch(/^Temperature and vibration are abnormal/);
  });
});

describe("pump list", () => {
  const all = [pump("S01", "P02", { signals: { flow: { value: 5, quality: "good" } } as never }), pump("S01", "P01"), pump("S02", "P01", { condition: "high", reason: "Pump fault", signals: { flow: { value: 9, quality: "good" } } as never })];
  const none = { q: "", station: "all", condition: "all", sort: "condition", dir: "asc" };
  const names = (f: Partial<typeof none>) => pickPumps(all, { ...none, ...f }).map((p) => p.station + p.pump);
  it("sorts the worst first", () => expect(names({})).toEqual(["S02P01", "S01P01", "S01P02"]));
  it("searches station, pump and problem", () => {
    expect(names({ q: "s01/p02" })).toEqual(["S01P02"]);
    expect(names({ q: "fault" })).toEqual(["S02P01"]);
  });
  it("filters", () => expect(names({ condition: "attention" })).toEqual(["S02P01"]));
  it("keeps pumps without a reading last in both directions", () => {
    expect(names({ sort: "flow" })).toEqual(["S01P02", "S02P01", "S01P01"]);
    expect(names({ sort: "flow", dir: "desc" })).toEqual(["S02P01", "S01P02", "S01P01"]);
  });
});

describe("data health", () => {
  const p = (current: object, down: string[] = []) => ({ current, services: ["ingest", "writer"].map((name) => ({ name, up: !down.includes(name) })) }) as never;
  it("names a stopped service before anything else", () => expect(verdict(p({ sent: 0 }, ["writer"])).title).toBe("Storing service is not responding"));
  it("notices falling behind", () => expect(verdict(p({ sent: 200, stored: 100 })).ok).toBe(false));
  it("is happy otherwise", () => expect(verdict(p({ sent: 200, stored: 199, setAside: 0 })).ok).toBe(true));
});

it("introduction figures match the measured results", () => {
  const r = JSON.parse(readFileSync(new URL("../../results/summary.json", import.meta.url), "utf8"));
  const [found, wrong, lost, met] = FACTS.map((f) => f.value);
  expect(found).toBe(`${r.detection.found} of ${r.detection.faults}`);
  expect(wrong).toBe(String(r.detection.falsePerPumpDay));
  expect(Math.round(r.detection.falsePerPumpDay * 50 * 7)).toBe(1);
  expect(lost).toBe(String(Math.max(...r.loss.filter((l: { protected: boolean }) => l.protected).map((l: { lost: number }) => l.lost))));
  expect(met).toBe(`${r.targets.filter((t: { met: boolean }) => t.met).length} of ${r.targets.length}`);
});
