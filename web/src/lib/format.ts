import type { Signal } from "@/data/types";

export const UNITS: Record<Signal, { label: string; unit: string; digits: number }> = {
  pressure: { label: "Pressure", unit: "bar", digits: 2 },
  flow: { label: "Flow", unit: "m³/h", digits: 1 },
  temperature: { label: "Temperature", unit: "°C", digits: 1 },
  vibration: { label: "Vibration", unit: "mm/s", digits: 2 },
};

export const number = (v: number, digits = 0) => v.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const reading = (s: Signal, v: number | null | undefined) => (v == null ? "–" : number(v, UNITS[s].digits));

const ms = (t: string | number) => (typeof t === "string" ? Date.parse(t) : t);
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { hourCycle: "h23", ...o });
const TIME = f({ hour: "2-digit", minute: "2-digit" });
const SECONDS = f({ hour: "2-digit", minute: "2-digit", second: "2-digit" });
const DAY = f({ weekday: "short", day: "numeric", month: "short" });
const FULL = f({ day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export const time = (t: string | number) => TIME.format(ms(t));
export const timeWithSeconds = (t: string | number) => SECONDS.format(ms(t));
export const day = (t: string | number) => DAY.format(ms(t));
export const dateTime = (t: string | number) => FULL.format(ms(t));

/** "14:05" today, "Mon 28 Dec, 14:05" on other days. */
export function when(t: string | number, now: number) {
  return day(t) === day(now) ? time(t) : `${day(t)}, ${time(t)}`;
}

export function duration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

export function ago(t: string | number, now: number) {
  const s = (now - ms(t)) / 1000;
  return s < 5 ? "just now" : `${duration(s)} ago`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

export const bytes = (n: number) => (n < 1000 ? `${number(n)} B` : n < 1e6 ? `${number(n / 1e3)} kB` : `${number(n / 1e6, 1)} MB`);

export const milliseconds = (seconds: number) => (seconds < 1 ? `${number(seconds * 1000)} ms` : `${number(seconds, 1)} s`);
