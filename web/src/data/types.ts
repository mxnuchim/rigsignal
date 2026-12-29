// The API's answers. Must match internal/api.

export const SIGNALS = ["pressure", "flow", "temperature", "vibration"] as const;
export type Signal = (typeof SIGNALS)[number];
export type Priority = "high" | "medium" | "low";
export type Condition = "normal" | Priority | "offline";
export type Verdict = "equipment" | "undetermined" | "sensor" | "connection";
export type AlarmState = "unacknowledged" | "acknowledged" | "returned" | "normal";

export interface Reading {
  value: number | null;
  at: string | null;
  quality: "good" | "uncertain" | "bad" | "none";
}
export interface Pump {
  station: string;
  pump: string;
  condition: Condition;
  reason: string;
  alarmId: number | null;
  signals: Record<Signal, Reading>;
  lastSeen: string | null;
  alarmsWeek: number;
}
export interface Station {
  station: string;
  online: boolean;
  lastSeen: string | null;
  pumps: Pump[];
  flow: number | null;
  flowFrom: number;
}
export interface Alarm {
  id: number;
  key: string;
  station: string;
  pump: string | null;
  signals: Signal[];
  verdict: Verdict;
  priority: Priority;
  message: string;
  state: AlarmState;
  raisedAt: string;
  ackedAt: string | null;
  ackedBy: string | null;
  clearedAt: string | null;
  shelvedUntil: string | null;
  shelvedBy: string | null;
}
export interface AlarmDay {
  day: string;
  high: number;
  medium: number;
  low: number;
  previous: number;
}
export interface AlarmEvent {
  at: string;
  alarmId: number | null;
  event: string;
  detail: string;
  station: string;
  pump: string | null;
  message: string;
  priority: Priority;
}
export interface Overview {
  at: string;
  dataSince: string | null;
  stations: Station[];
  openAlarms: Alarm[];
  alarms24h: number;
  alarmsPrevious24h: number;
  alarmsByDay: AlarmDay[];
  events: AlarmEvent[];
}
export interface PumpList {
  at: string;
  pumps: Pump[];
}
export interface StationList {
  at: string;
  stations: Station[];
}
export interface PumpDetail {
  at: string;
  pump: Pump;
  openAlarms: Alarm[];
  typical: Partial<Record<Signal, { low: number | null; high: number | null; hours: number }>>;
}
export interface Line {
  avg: (number | null)[];
  min: (number | null)[];
  max: (number | null)[];
  bad: number[];
}
export interface Series {
  start: number;
  stepMs: number;
  signals: Partial<Record<Signal, Line>>;
}
export interface AlarmPage {
  alarms: Alarm[];
  total: number;
  page: number;
  size: number;
}
export interface AlarmDetail {
  alarm: Alarm;
  timeline: { at: string; event: string; detail: string }[];
  sameInWeekBefore: number;
}
export interface Pipeline {
  at: string;
  current: Record<string, number | null | undefined>;
  services: { name: string; up: boolean }[];
  history: { start: number; stepMs: number; lines: Record<"sent" | "stored" | "delayP50" | "delayP95", (number | null)[]> };
}
export interface Performance {
  targets: { target: string; measured: string; met: boolean }[];
  detection: {
    falsePerPumpDay: number;
    falseAlarms: number;
    quietPumpDays: number;
    faults: number;
    found: number;
    kinds: { kind: string; found: number; n: number; medianDelayS: number | null }[];
    methods: { method: string; found: number; n: number; falsePerPumpDay: number }[];
  };
  loss: { name: string; protected: boolean; sent: number; stored: number; lost: number; outageS: number }[];
  load: { level: number; sentPerS: number; storedPerS: number; p50Ms: number; p95Ms: number }[];
}
