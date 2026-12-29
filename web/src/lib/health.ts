import type { Pipeline } from "@/data/types";
import { number } from "./format";

export const SERVICE: Record<string, string> = { simulator: "Pump simulator", ingest: "Checking service", rabbitmq: "Queue", writer: "Storing service", detector: "Fault detector" };

/** Worst problem first, in words. */
export function verdict(p: Pipeline): { ok: boolean; title: string; detail: string } {
  const c = p.current;
  const down = p.services.filter((s) => !s.up).map((s) => SERVICE[s.name] ?? s.name);
  if (down.length) return { ok: false, title: `${down.join(" and ")} ${down.length > 1 ? "are" : "is"} not responding`, detail: "Readings wait in the queue ahead of a stopped service, so they arrive late but are not lost." };
  if (!c.sent) return { ok: false, title: "No readings are being sent", detail: "The simulator has just started, finished or stopped." };
  if ((c.stored ?? 0) < 0.9 * c.sent) return { ok: false, title: "Readings are being stored more slowly than they arrive", detail: "The queue is growing. Nothing is lost while it has room." };
  if ((c.setAside ?? 0) > 0) return { ok: false, title: `${number(c.setAside!)} unreadable messages were set aside`, detail: "They are kept for inspection. Everything else is flowing." };
  return { ok: true, title: "Data is flowing normally", detail: "Readings are being checked, stored and analysed as they arrive." };
}
