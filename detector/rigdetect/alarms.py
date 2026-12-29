"""Turns evidence into a small number of alarms, following ISA-18.2 ideas."""

from dataclasses import dataclass

import numpy as np

from .data import SIGNALS, VIBRATION

HIGH, MEDIUM, LOW = "high", "medium", "low"
RANK = {LOW: 0, MEDIUM: 1, HIGH: 2}

# States
UNACKED, ACKED, RETURNED, NORMAL = "unacknowledged", "acknowledged", "returned", "normal"


@dataclass
class Condition:
    station: int
    pump: int | None  # index across all stations
    verdict: str  # equipment, undetermined, sensor, connection
    priority: str
    signals: frozenset
    message: str
    on_delay: int = 0
    off_delay: int = 300


@dataclass
class Alarm:
    key: str
    cond: Condition
    raised: int
    state: str = UNACKED
    first_verdict: str = ""
    clear_since: int | None = None
    shelved_until: int | None = None
    db_id: int | None = None


@dataclass
class Event:
    at: int
    kind: str  # raised, upgraded, returned, normal, acknowledged, shelved, unshelved, suppressed
    alarm: Alarm
    detail: str = ""


def names(station, pump, per_station):
    s = f"S{station + 1:02d}"
    return s, None if pump is None else f"P{pump % per_station + 1:02d}"


def conditions(ev, per_station, offline=frozenset()):
    """Groups evidence into conditions, widest first. Returns (conditions, children suppressed).

    One lost station is one condition, not 40. Several abnormal signals on one
    pump are one condition, not four.
    """
    out, suppressed = {}, 0
    pumps = len(ev.missing)
    dead_pump = ev.missing.all(axis=1)
    lost = set()
    if dead_pump.any() or offline:
        share = dead_pump.reshape(-1, per_station).mean(axis=1)
        lost = set(np.flatnonzero(share >= 0.8).tolist()) | set(offline)
    stations = pumps // per_station
    if stations > 1 and len(lost) >= 0.8 * stations:
        # Nearly everything went quiet at once: suspect the monitoring system, not the pumps.
        out["ALL#data"] = Condition(-1, None, "connection", HIGH, frozenset(), "No data from most stations: check the monitoring pipeline first", off_delay=30)
        return out, int(ev.missing.sum())
    for s in lost:
        out[f"S{s + 1:02d}#link"] = Condition(s, None, "connection", MEDIUM, frozenset(),
            "Station link lost: no data from any pump", off_delay=30)
        suppressed += int(ev.missing[s * per_station:(s + 1) * per_station].sum())

    faulty = ev.impossible | ev.glitch | ev.stuck | ev.missing
    for p in np.flatnonzero((faulty | ev.abnormal).any(axis=1)).tolist():
        s = p // per_station
        st, pu = names(s, p, per_station)
        if s in lost:
            continue
        if dead_pump[p]:
            out[f"{st}/{pu}#link"] = Condition(s, p, "connection", MEDIUM, frozenset(), "Pump link lost: all four signals silent", off_delay=30)
            suppressed += 4
            continue
        for g in np.flatnonzero(faulty[p]).tolist():
            if ev.missing[p, g]:
                verdict, why, off = "connection", "no data", 30
            else:
                why = "impossible value" if ev.impossible[p, g] else "frozen value" if ev.stuck[p, g] else "brief spike"
                verdict, off = "sensor", 300
            out[f"{st}/{pu}/{SIGNALS[g]}"] = Condition(s, p, verdict, LOW, frozenset([g]), f"{SIGNALS[g].capitalize()} sensor: {why}", off_delay=off)
        odd = frozenset(np.flatnonzero(ev.abnormal[p]).tolist())
        if len(odd) >= 2:
            c = ("equipment", HIGH, "Pump fault: " + " and ".join(SIGNALS[g] for g in sorted(odd)) + " abnormal together")
        elif odd == {VIBRATION}:
            c = ("undetermined", MEDIUM, "Vibration abnormal alone: early wear or a bad sensor. Inspect")
        elif odd:
            c = ("sensor", LOW, f"{SIGNALS[min(odd)].capitalize()} abnormal alone: check the sensor first")
        else:
            continue
        # The delay lets linked signals line up before a verdict is given.
        out[f"{st}/{pu}"] = Condition(s, p, c[0], c[1], odd, c[2], on_delay=10)
    return out, suppressed


class AlarmManager:
    def __init__(self, per_station):
        self.per_station = per_station
        self.open: dict[str, Alarm] = {}
        self.waiting: dict[str, int] = {}  # condition present, on-delay running
        self.suppressed_total = 0

    def update(self, now, conds):
        events = []
        for key in [k for k in self.waiting if k not in conds]:
            del self.waiting[key]
        for key, c in conds.items():
            a = self.open.get(key)
            if a is None or a.state == RETURNED:
                since = self.waiting.setdefault(key, now)
                if now - since < c.on_delay:
                    continue
                del self.waiting[key]
                if a is None and self._child_of_open(key, c):
                    self.suppressed_total += 1
                    continue
                a = Alarm(key, c, now, first_verdict=c.verdict)
                self.open[key] = a
                events.append(Event(now, "raised", a, c.message))
                continue
            a.clear_since = None
            if RANK[c.priority] > RANK[a.cond.priority]:
                # More evidence made it worse: tell the operator again.
                a.cond, a.state = c, UNACKED
                events.append(Event(now, "upgraded", a, c.message))
            elif c.signals - a.cond.signals and c.priority == a.cond.priority:
                a.cond = c
        for key in list(self.open):
            a = self.open[key]
            if a.shelved_until is not None and now >= a.shelved_until:
                a.shelved_until = None
                events.append(Event(now, "unshelved", a))
            if key in conds or a.state == RETURNED:
                continue
            if a.clear_since is None:
                a.clear_since = now
            if now - a.clear_since >= a.cond.off_delay:
                if a.state == ACKED:
                    a.state = NORMAL
                    del self.open[key]
                    events.append(Event(now, "normal", a))
                else:  # cleared before anyone saw it: stay visible until acknowledged
                    a.state = RETURNED
                    events.append(Event(now, "returned", a))
        return events

    def _child_of_open(self, key, c):
        """A sensor alarm adds nothing while its pump already has an alarm on that signal."""
        if c.pump is None:
            return False
        st, pu = names(c.station, c.pump, self.per_station)
        parent = self.open.get(f"{st}/{pu}")
        return parent is not None and key != parent.key and parent.state != RETURNED and c.signals <= parent.cond.signals

    def acknowledge(self, now, key, who=""):
        a = self.open.get(key)
        if a is None or a.state == ACKED:
            return []
        out = [Event(now, "acknowledged", a, who)]
        if a.state == RETURNED:
            a.state = NORMAL
            del self.open[key]
            out.append(Event(now, "normal", a))
        else:
            a.state = ACKED
        return out

    def shelve(self, now, key, seconds, who=""):
        a = self.open.get(key)
        if a is None:
            return []
        a.shelved_until = now + min(seconds, 12 * 3600)  # never for ever
        return [Event(now, "shelved", a, who)]


class Detector:
    """Engine, grouping and alarm states together: readings in, events out."""

    def __init__(self, engine, per_station):
        self.engine, self.per_station = engine, per_station
        self.manager = AlarmManager(per_station)
        self._last, self._conds = None, {}

    def step(self, now, x, offline=frozenset()):
        ev = self.engine.step(x)
        # Evidence rarely changes from one second to the next, so reuse the grouping.
        mark = (np.packbits([ev.impossible, ev.glitch, ev.stuck, ev.missing, ev.abnormal]).tobytes(), offline)
        if mark != self._last:
            self._last = mark
            self._conds, _ = conditions(ev, self.per_station, offline)
        return self.manager.update(now, self._conds)
