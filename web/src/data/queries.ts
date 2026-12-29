import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Params, RECORDED, source } from "./client";

const every = (ms: number) => (RECORDED ? false : ms);

export const useOverview = () => useQuery({ queryKey: ["overview"], queryFn: source.overview, refetchInterval: every(5000) });
export const usePumps = (enabled = true) => useQuery({ queryKey: ["pumps"], queryFn: source.pumps, refetchInterval: every(5000), enabled });
export const useStations = () => useQuery({ queryKey: ["stations"], queryFn: source.stations, refetchInterval: every(5000) });
export const usePump = (s: string, p: string) =>
  useQuery({ queryKey: ["pump", s, p], queryFn: () => source.pump(s, p), refetchInterval: every(5000) });
export const usePipeline = () => useQuery({ queryKey: ["pipeline"], queryFn: source.pipeline, refetchInterval: every(5000) });
export const usePerformance = () => useQuery({ queryKey: ["performance"], queryFn: source.performance, staleTime: Infinity });
export const useAlarms = (p: Params, enabled = true) =>
  useQuery({ queryKey: ["alarms", p], queryFn: () => source.alarms(p), refetchInterval: every(5000), placeholderData: keepPreviousData, enabled });
export const useAlarm = (id: number | null) =>
  useQuery({ queryKey: ["alarm", id], queryFn: () => source.alarm(id!), enabled: id !== null, refetchInterval: every(3000) });

/** Readings for one pump, or a station's total flow when `pump` is left out. */
export const useSeries = (p: { station: string; pump?: string; from: string; to: string }, enabled = true) =>
  useQuery({ queryKey: ["series", p], queryFn: () => source.series(p), placeholderData: keepPreviousData, enabled });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends an operator action, then waits for the detector to carry it out. The
 * detector owns alarm state, so "sent" is not yet "done".
 */
export function useAlarmAction(id: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (a: { kind: "ack"; who: string } | { kind: "shelve"; who: string; minutes: number }) => {
      if (a.kind === "ack") await source.acknowledge(id, a.who);
      else await source.shelve(id, a.who, a.minutes);
      for (let i = 0; i < 12; i++) {
        const { alarm } = await source.alarm(id);
        const done = a.kind === "ack" ? alarm.state === "acknowledged" || alarm.state === "normal" : alarm.shelvedUntil !== null;
        if (done) return;
        await wait(700);
      }
      throw new Error("Sent, but the detector has not confirmed it yet. Check Data health.");
    },
    onSettled: () => client.invalidateQueries(),
  });
}
