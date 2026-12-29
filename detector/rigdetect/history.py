"""Fills an empty database with a simulated week, so trends have something to show.

The readings come from the simulator and the alarms from the real detector.
Acknowledgements are made up, and signed "Simulated operator" to say so.
`make demo` runs it, then carries the same week on live.
"""

import heapq
import json
import logging
import os
import random
import sys
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .alarms import Detector, names
from .data import RANGE_HI, RANGE_LO, SIGNALS, fit, load
from .engine import Engine, Settings
from .live import Journal

log = logging.getLogger("history")
DAYS = 7
OPERATOR = "Simulated operator"
QUIET_S = 3 * 3600  # nobody has answered alarms this recent yet
CLOSE_UP_S = 120  # around each pump alarm, keep every second and not one a minute


def sensor_ids(db, stations, per):
    ids = np.empty((stations * per, 4), dtype=int)
    for p in range(stations * per):
        st, pu = names(p // per, p, per)
        for g, signal in enumerate(SIGNALS):
            ids[p, g] = db.execute("INSERT INTO sensors (station, pump, signal) VALUES (%s,%s,%s) ON CONFLICT (station, pump, signal)"
                                   " DO UPDATE SET signal = excluded.signal RETURNING id", (st, pu, signal)).fetchone()[0]
    return ids


def keep(ticks, pumps, raised):
    """Which readings to store: one a minute, plus every second around each pump alarm."""
    wanted = np.zeros((ticks, pumps), bool)
    wanted[::60] = True
    for tick, pump in raised:
        wanted[max(0, tick - CLOSE_UP_S):tick + CLOSE_UP_S, pump] = True
    return wanted


def main():
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    folder = Path(os.environ.get("COMMISSION_DIR", "/commission"))
    head, commissioning = load(folder)
    per = head["pumps_per_station"]
    journal = Journal(os.environ["DATABASE_URL"], per)
    db = journal.connect()
    if db.execute("SELECT EXISTS (SELECT FROM readings) OR EXISTS (SELECT FROM alarms)").fetchone()[0]:
        sys.exit("The database already holds data, so nothing was loaded. To start again from empty: docker compose down -v")

    base = fit(commissioning, per, head["every"])
    det = Detector(Engine(base, Settings(**json.loads(Path(__file__).with_name("settings.json").read_text()))), per)
    path = folder / "history" / "data.bin"
    head, data = load(path.parent)
    ticks = DAYS * 86400
    assert len(data) >= ticks and head["every"] == 1, "the recording is too short"
    zero = int(time.time()) // 60 * 60 - ticks
    log.info("detecting faults in %d days of readings", DAYS)

    rng, answers, raised, events = random.Random(head["seed"]), [], [], []
    for start in range(0, ticks, 3600):
        for i, row in enumerate(np.array(data[start:start + 3600], dtype=float)):
            t = start + i
            now = det.step(zero + t, row)
            while answers and answers[0][0] <= t:
                now += det.manager.acknowledge(zero + t, heapq.heappop(answers)[1], OPERATOR)
            for e in now:
                if e.kind in ("raised", "upgraded") and t < ticks - QUIET_S:
                    heapq.heappush(answers, (t + rng.randint(120, 2700), e.alarm.key))
                if e.kind == "raised" and e.alarm.cond.pump is not None:
                    raised.append((t, e.alarm.cond.pump))
                # The journal reads the alarm when it writes, so write before it changes again.
                journal.todo = deque([e])
                journal.flush()
                assert not journal.todo, "the database stopped answering"
                events.append(e.kind)

    log.info("storing readings")
    ids, wanted, seq = sensor_ids(db, head["stations"], per), keep(ticks, head["stations"] * per, raised), 0
    with db.cursor().copy("COPY readings (ts, sensor_id, value, quality, reasons, boot, seq, pub_ts, ingest_ts) FROM STDIN") as copy:
        for start in range(0, ticks, 3600):
            hour = np.array(data[start:start + 3600], dtype=float)
            for i, p in np.argwhere(wanted[start:start + 3600]).tolist():
                at = datetime.fromtimestamp(zero + start + i, timezone.utc)
                for g, v in enumerate(hour[i, p].tolist()):
                    if v == v:  # NaN: nothing arrived
                        seq += 1
                        out = not RANGE_LO[g] <= v <= RANGE_HI[g]
                        copy.write_row((at, int(ids[p, g]), round(v, 3), 2 if out else 0, 2 if out else 0, 0, seq, at, at))
    log.info("working out one-minute averages")
    db.execute("CALL refresh_continuous_aggregate('readings_1m', NULL, now() - INTERVAL '2 minutes')")
    db.execute("ANALYZE")
    del data
    path.unlink()
    log.info("loaded %d simulated readings and %d alarms, %s to %s UTC", seq, events.count("raised"),
             *(datetime.fromtimestamp(x, timezone.utc).strftime("%d %b %H:%M") for x in (zero, zero + ticks)))


if __name__ == "__main__":
    main()
