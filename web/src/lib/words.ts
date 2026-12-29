// Plain words for what the detector reports. The rules are in
// detector/rigdetect/alarms.py; this only explains them.
import type { Alarm, AlarmState, Condition, Pump, Station, Verdict } from "@/data/types";
import { plural } from "./format";

export const CONDITION: Record<Condition, string> = {
  normal: "Normal",
  low: "Low priority",
  medium: "Medium priority",
  high: "High priority",
  offline: "No data",
};

export const VERDICT: Record<Verdict, string> = {
  equipment: "Pump",
  undetermined: "Pump or sensor",
  sensor: "Sensor",
  connection: "Connection",
};

export const STATE: Record<AlarmState, string> = {
  unacknowledged: "Needs acknowledging",
  acknowledged: "Acknowledged",
  returned: "Cleared, not yet acknowledged",
  normal: "Closed",
};

export const EVENT: Record<string, string> = {
  raised: "Alarm raised",
  upgraded: "Priority raised",
  acknowledged: "Acknowledged",
  returned: "Condition cleared",
  normal: "Closed",
  shelved: "Shelved",
  unshelved: "No longer shelved",
};

export const needsAck = (a: Alarm) => a.state === "unacknowledged" || a.state === "returned";
export const isShelved = (a: Alarm, now: number) => a.shelvedUntil !== null && Date.parse(a.shelvedUntil) > now;
export const place = (a: { station: string; pump: string | null }) => (a.station === "ALL" ? "All stations" : a.pump ? `${a.station} ${a.pump}` : `Station ${a.station}`);

const join = (x: string[]) => (x.length < 2 ? (x[0] ?? "") : `${x.slice(0, -1).join(", ")} and ${x.at(-1)}`);

/** Why the detector reached this verdict. */
export function why(a: Alarm): string {
  const s = join(a.signals);
  switch (a.verdict) {
    case "equipment":
      return `${s[0]?.toUpperCase()}${s.slice(1)} are abnormal at the same time. Separate instruments rarely fail together, so this points to the pump itself.`;
    case "undetermined":
      return "Vibration is abnormal but pressure, flow and temperature are not. That fits early wear, and it also fits a bad vibration sensor.";
    case "connection":
      return a.pump === null
        ? "Every pump at the station went silent together. That points to the link, not to the pumps."
        : a.signals.length === 1
          ? `Only ${s} stopped arriving. The other readings from this pump are still coming in.`
          : "All four signals from this pump stopped together, while the rest of the station is still reporting.";
    case "sensor":
      if (/frozen/.test(a.message)) return `The ${s} reading has not changed at all for a minute. Real readings always move a little.`;
      if (/impossible/.test(a.message)) return `The ${s} reading is outside what the instrument can measure.`;
      if (/spike/.test(a.message)) return `The ${s} reading jumped and came straight back. A real change would last longer and show in other signals.`;
      return `Only ${s} is abnormal. A real pump fault would usually disturb another signal too.`;
  }
}

/** General first checks. Not a site procedure. */
export function checks(a: Alarm): string[] {
  switch (a.verdict) {
    case "equipment":
      return a.signals.includes("vibration") && a.signals.includes("temperature")
        ? ["Listen to the pump and feel for heat at the bearings", "Check lubrication and coupling alignment", "Plan a changeover to a standby pump if it keeps rising"]
        : ["Check that suction and discharge valves are where they should be", "Look for a blocked strainer or line", "Compare with another pump at the same station"];
    case "undetermined":
      return ["Take a reading with a handheld vibration meter", "If it agrees, inspect the bearings", "If it does not, replace or remount the sensor"];
    case "connection":
      return a.pump === null
        ? ["Check power and network at the station gateway", "Phone the site: the pumps are probably still running", "Follow the runbook “Data has stopped arriving from station X”"]
        : ["Check the cable and power to the instrument", "Confirm the pump locally: it is probably still running"];
    case "sensor":
      return ["Compare with a local gauge or a second instrument", "Check wiring and mounting", "Do not adjust the pump on this reading alone"];
  }
}

/** One sentence on the state of the plant, worst thing first. */
export function headline(stations: Station[], open: Alarm[]): { title: string; detail: string } {
  const pumps = stations.flatMap((s) => s.pumps);
  if (pumps.length === 0) return { title: "Waiting for the first readings", detail: "Pumps appear here as soon as their data arrives." };
  const is = (c: Pump["condition"]) => pumps.filter((p) => p.condition === c).length;
  const down = stations.filter((s) => !s.online);
  const waiting = open.filter((a) => needsAck(a)).length;
  const ack = waiting ? `${plural(waiting, "alarm")} ${waiting === 1 ? "is" : "are"} waiting to be acknowledged.` : "Every alarm has been acknowledged.";
  if (is("offline") === pumps.length) return { title: "No data from any station", detail: "The pumps may be running normally. Check the monitoring system first." };
  const lost = `No data from ${down.length === 1 ? `station ${down[0]?.station}` : `${down.length} stations`}`;
  if (is("high")) return { title: `${plural(is("high"), "pump needs", "pumps need")} attention now`, detail: down.length ? `${lost}. ${ack}` : ack };
  if (down.length) return { title: lost, detail: ack };
  const other = is("medium") + is("low") + is("offline");
  if (other) return { title: `No pump faults. ${plural(other, "pump has", "pumps have")} something to check`, detail: ack };
  return { title: `All ${pumps.length} pumps are running normally`, detail: ack };
}
