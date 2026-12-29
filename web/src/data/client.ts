import type { AlarmDetail, AlarmPage, Overview, Performance, Pipeline, PumpDetail, PumpList, Series, StationList } from "./types";

/** True in the hosted demo, which replays a saved week and has no pipeline behind it. */
export const RECORDED = import.meta.env.MODE === "recorded";

export type Params = Record<string, string | number | undefined>;
export interface Source {
  overview(): Promise<Overview>;
  pumps(): Promise<PumpList>;
  pump(station: string, pump: string): Promise<PumpDetail>;
  stations(): Promise<StationList>;
  series(p: { station: string; pump?: string; from: string; to: string }): Promise<Series>;
  alarms(p: Params): Promise<AlarmPage>;
  alarm(id: number): Promise<AlarmDetail>;
  acknowledge(id: number, who: string): Promise<void>;
  shelve(id: number, who: string, minutes: number): Promise<void>;
  pipeline(): Promise<Pipeline>;
  performance(): Promise<Performance>;
}

/** An error whose message was written for the user. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function ask<T>(path: string, params: Params = {}, init?: RequestInit): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  let res: Response;
  try {
    res = await fetch(`/api/${path}${q.size ? `?${q}` : ""}`, init);
  } catch {
    throw new ApiError("The RigSignal server is not answering", 0);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(body?.error ?? "The RigSignal server is not answering", res.status);
  return body as T;
}

const send = (path: string, body: object) =>
  ask<void>(path, {}, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const live: Source = {
  overview: () => ask("overview"),
  pumps: () => ask("pumps"),
  pump: (s, p) => ask(`pumps/${encodeURIComponent(s)}/${encodeURIComponent(p)}`),
  stations: () => ask("stations"),
  series: (p) => ask("series", p),
  alarms: (p) => ask("alarms", p),
  alarm: (id) => ask(`alarms/${id}`),
  acknowledge: (id, who) => send(`alarms/${id}/ack`, { who }),
  shelve: (id, who, minutes) => send(`alarms/${id}/shelve`, { who, minutes }),
  pipeline: () => ask("pipeline"),
  performance: () => ask("performance"),
};

/** The recorded source is only downloaded by the hosted demo. */
export const source: Source = RECORDED
  ? new Proxy({} as Source, {
      get:
        (_t, name: keyof Source) =>
        async (...args: unknown[]) => {
          const { recorded } = await import("./recorded");
          return (recorded[name] as (...a: unknown[]) => unknown)(...args);
        },
    })
  : live;
