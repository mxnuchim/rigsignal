// Saves the two cases shown on the introduction page from a running stack that
// has the demonstration week loaded: node scripts/intro-data.mjs [end time]
import { writeFileSync } from "node:fs";
const api = "http://localhost:8080/api";
const end = Date.parse(process.argv[2] ?? "2026-12-29T22:30:00Z");
const get = (p) => fetch(api + p).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${p}: ${r.status}`))));
const cases = [];
for (const [station, pump] of [["S02", "P01"], ["S03", "P02"]]) {
  const q = new URLSearchParams({ station, pump, from: new Date(end - 12 * 3600e3).toISOString(), to: new Date(end).toISOString() });
  const [series, detail] = await Promise.all([get(`/series?${q}`), get(`/pumps/${station}/${pump}`)]);
  const signals = {};
  for (const [name, s] of Object.entries(series.signals)) {
    const each = Math.round(300_000 / series.stepMs); // five-minute averages
    const points = [];
    for (let i = 0; i < s.avg.length; i += each) {
      const part = s.avg.slice(i, i + each).filter((v) => v !== null);
      points.push(part.length ? +(part.reduce((a, b) => a + b, 0) / part.length).toFixed(3) : null);
    }
    signals[name] = { points, low: detail.typical[name].low, high: detail.typical[name].high };
  }
  cases.push({ station, pump, alarm: detail.openAlarms[0]?.message, signals });
}
writeFileSync(new URL("../src/pages/intro-cases.json", import.meta.url), JSON.stringify({ end: new Date(end).toISOString(), cases }));
for (const c of cases) console.log(c.station, c.pump, c.alarm, Object.entries(c.signals).map(([k, v]) => `${k} ${v.points[0]}->${v.points.at(-1)} (usual ${v.low?.toFixed(2)}-${v.high?.toFixed(2)})`).join("; "));
