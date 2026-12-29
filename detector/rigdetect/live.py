"""Live service: RabbitMQ in, alarms out to TimescaleDB."""

import json
import logging
import os
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import orjson
import pika
import psycopg
from prometheus_client import Counter, Gauge, Histogram, start_http_server

from .alarms import Alarm, Condition, Detector, names
from .data import SIGNALS, fit, load
from .engine import Engine, Settings

log = logging.getLogger("detector")
WAIT_S = 5  # how long to wait for out-of-order readings
INDEX = {s: i for i, s in enumerate(SIGNALS)}

READINGS = Counter("detector_readings_total", "Readings received")
UNREADABLE = Counter("detector_unreadable_total", "Readings that could not be understood")
LATE = Counter("detector_late_total", "Readings too late for live detection")
TICKS = Counter("detector_seconds_processed_total", "Seconds of plant time processed")
STEP = Histogram("detector_step_seconds", "Time to process one second of data", buckets=[0.0001 * 2**i for i in range(14)])
BEHIND = Gauge("detector_behind_seconds", "Age of the second just processed")
EVENTS = Counter("alarm_events_total", "Alarm state changes", ["event", "priority"])
OPEN = Gauge("alarms_open", "Open alarms", ["priority"])
SUPPRESSED = Gauge("alarms_suppressed", "Alarms suppressed by design since start")
UP = Gauge("detector_connected", "1 when connected", ["to"])


def parse(body):
    """Readings in a message: one JSON object per line. Returns them and how many lines were unusable."""
    try:
        got = orjson.loads(b"[" + body.replace(b"\n", b",") + b"]")
    except orjson.JSONDecodeError:
        got = []
        for line in body.split(b"\n"):
            try:
                got.append(orjson.loads(line))
            except orjson.JSONDecodeError:
                got.append(None)
    good = [r for r in got if isinstance(r, dict) and {"st", "pu", "sg", "ts", "v"} <= r.keys() and r["sg"] in INDEX]
    return good, len(got) - len(good)


class Assembler:
    """Puts readings back into whole seconds, whatever order they arrive in."""

    def __init__(self, stations, per_station):
        self.shape = (stations * per_station, 4)
        self.stations, self.per = stations, per_station
        self.buffer: dict[int, np.ndarray] = {}
        self.next = None  # next second to process
        self.newest = 0
        self.where = {}

    def index(self, r):
        key = (r["st"], r["pu"], r["sg"])
        at = self.where.get(key)
        if at is None:
            s, p = int(key[0][1:]) - 1, int(key[1][1:]) - 1
            if not (0 <= s < self.stations and 0 <= p < self.per):
                return None
            at = self.where[key] = (s * self.per + p, INDEX[key[2]])
        return at

    def add(self, r):
        """Returns False if the reading came too late to use."""
        at, second = self.index(r), r["ts"] // 1000
        if at is None:
            return False
        if self.next is None:
            self.next = second
        if second < self.next:
            return False
        row = self.buffer.get(second)
        if row is None:
            row = self.buffer[second] = np.full(self.shape, np.nan)
        row[at] = np.nan if r["v"] is None else r["v"]
        self.newest = max(self.newest, second)
        return True

    def due(self, now, idle_s):
        """The next second, once complete.

        It waits for newer data to prove the second is over. The wall clock is
        used only when nothing is arriving. Otherwise a detector that has fallen
        behind would see its own backlog as every sensor going silent.
        """
        if self.next is None:
            return None
        if self.newest >= self.next + WAIT_S or (idle_s > 2 and now >= self.next + WAIT_S + 2):
            second = self.next
            self.next += 1
            row = self.buffer.pop(second, None)
            return second, np.full(self.shape, np.nan) if row is None else row
        return None


class Journal:
    """Saves alarm changes, holding them through a database outage."""

    def __init__(self, url, per_station):
        self.url, self.per = url, per_station
        self.todo = deque()
        self.db = None
        self.retry_at = 0.0

    def connect(self):
        if self.db is None or self.db.closed:
            self.db = psycopg.connect(self.url, autocommit=True, connect_timeout=3)
        UP.labels("timescaledb").set(1)
        return self.db

    def restore(self, manager, now):
        """Picks up open alarms after a restart, so they are not raised twice."""
        rows = self.connect().execute("SELECT id, key, station, pump, signals, verdict, priority, message, state, extract(epoch FROM raised_at)::bigint,"
                                      " extract(epoch FROM shelved_until)::bigint FROM alarms WHERE state <> 'normal' ORDER BY id").fetchall()
        for i, key, st, pu, sig, verdict, prio, text, state, raised, shelved in rows:
            s = int(st[1:]) - 1 if st.startswith("S") else -1
            p = None if pu is None else s * self.per + int(pu[1:]) - 1
            c = Condition(s, p, verdict, prio, frozenset(INDEX[x] for x in sig), text)
            manager.open[key] = Alarm(key, c, raised, state, verdict, None, shelved, i)
        if rows:
            log.info("restored %d open alarms", len(rows))

    def flush(self):
        if not self.todo or time.monotonic() < self.retry_at:
            return
        try:
            db = self.connect()
            while self.todo:
                with db.transaction():
                    self._write(db, self.todo[0])
                self.todo.popleft()
        except psycopg.OperationalError as e:
            UP.labels("timescaledb").set(0)
            self.retry_at = time.monotonic() + 2
            log.warning("database: %s; holding %d alarm changes", str(e).strip(), len(self.todo))

    def _write(self, db, e):
        a, c = e.alarm, e.alarm.cond
        at = datetime.fromtimestamp(e.at, timezone.utc)
        if e.kind == "raised":
            st, pu = ("ALL", None) if c.station < 0 else names(c.station, c.pump, self.per)
            db.execute("UPDATE alarms SET state = 'normal' WHERE key = %s AND state <> 'normal'", (a.key,))
            a.db_id = db.execute("INSERT INTO alarms (key, station, pump, signals, verdict, priority, message, state, raised_at)"
                                 " VALUES (%s,%s,%s,%s,%s,%s,%s,'unacknowledged',%s) RETURNING id",
                                 (a.key, st, pu, [SIGNALS[g] for g in sorted(c.signals)], c.verdict, c.priority, c.message, at)).fetchone()[0]
        elif e.kind == "upgraded":
            db.execute("UPDATE alarms SET state='unacknowledged', verdict=%s, priority=%s, message=%s, signals=%s, acked_at=NULL, acked_by=NULL WHERE id=%s",
                       (c.verdict, c.priority, c.message, [SIGNALS[g] for g in sorted(c.signals)], a.db_id))
        elif e.kind == "acknowledged":
            db.execute("UPDATE alarms SET state='acknowledged', acked_at=%s, acked_by=%s WHERE id=%s", (at, e.detail, a.db_id))
        elif e.kind == "returned":
            db.execute("UPDATE alarms SET state='returned', cleared_at=%s WHERE id=%s", (at, a.db_id))
        elif e.kind == "normal":
            db.execute("UPDATE alarms SET state='normal', cleared_at=coalesce(cleared_at, %s) WHERE id=%s", (at, a.db_id))
        elif e.kind == "shelved":
            db.execute("UPDATE alarms SET shelved_until=to_timestamp(%s), shelved_by=%s WHERE id=%s", (a.shelved_until, e.detail, a.db_id))
        elif e.kind == "unshelved":
            db.execute("UPDATE alarms SET shelved_until=NULL, shelved_by=NULL WHERE id=%s", (a.db_id,))
        db.execute("INSERT INTO alarm_journal (at, key, alarm_id, event, detail) VALUES (%s,%s,%s,%s,%s)", (at, a.key, a.db_id, e.kind, e.detail))

    def commands(self, manager, now):
        if self.todo or time.monotonic() < self.retry_at:
            return []
        try:
            out = []
            for i, key, action, seconds, who in self.connect().execute("UPDATE alarm_commands SET done = true WHERE NOT done RETURNING id, key, action, seconds, who").fetchall():
                out += manager.acknowledge(now, key, who) if action == "ack" else manager.shelve(now, key, seconds, who)
            return out
        except psycopg.OperationalError:
            return []


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    logging.getLogger("pika").setLevel(logging.WARNING)
    start_http_server(int(os.environ.get("METRICS_PORT", "2113")))
    header, data = load(os.environ.get("COMMISSION_DIR", "/commission"))
    per, stations = header["pumps_per_station"], header["stations"]
    base = fit(data, per, header["every"])
    del data
    chosen = json.loads(Path(os.environ.get("SETTINGS", Path(__file__).with_name("settings.json"))).read_text())
    det = Detector(Engine(base, Settings(**chosen)), per)
    log.info("baseline fitted for %d pumps; settings %s", stations * per, chosen)
    journal = Journal(os.environ["DATABASE_URL"], per)
    while True:
        try:
            journal.restore(det.manager, int(time.time()))
            break
        except psycopg.Error as e:
            log.warning("database not ready: %s", str(e).strip())
            time.sleep(2)
    asm = Assembler(stations, per)
    offline = {}  # station -> second its link was reported down
    heard = time.monotonic()
    tag = 0

    def on_message(ch, method, _props, body):
        nonlocal heard, tag
        tag, heard = method.delivery_tag, time.monotonic()
        if method.routing_key == "status":
            r = orjson.loads(body)
            s = int(r["st"][1:]) - 1
            if r["online"]:
                offline.pop(s, None)
            elif 0 <= s < stations:
                offline[s] = r["ts"] // 1000
            return
        readings, bad = parse(body)
        READINGS.inc(len(readings))
        if bad:
            UNREADABLE.inc(bad)
        if late := sum(not asm.add(r) for r in readings):
            LATE.inc(late)

    while True:
        try:
            conn = pika.BlockingConnection(pika.URLParameters(os.environ["AMQP_URL"]))
            ch = conn.channel()
            ch.basic_qos(prefetch_count=500)
            ch.basic_consume("q.detect", on_message)
            UP.labels("rabbitmq").set(1)
            log.info("consuming")
            last_poll = 0.0
            while True:
                conn.process_data_events(time_limit=0.1)
                if tag:
                    ch.basic_ack(tag, multiple=True)
                    tag = 0
                while (row := asm.due(time.time(), time.monotonic() - heard)) is not None:
                    second, x = row
                    began = time.perf_counter()
                    events = det.step(second, x, frozenset(s for s, since in offline.items() if since <= second))
                    STEP.observe(time.perf_counter() - began)
                    TICKS.inc()
                    BEHIND.set(time.time() - second)
                    journal.todo.extend(record(events))
                    if len(asm.buffer) > 30:  # catching up: let RabbitMQ heartbeats through
                        break
                if time.monotonic() - last_poll > 1:
                    last_poll = time.monotonic()
                    journal.flush()
                    journal.todo.extend(record(journal.commands(det.manager, int(time.time()))))
                    journal.flush()
                    for p in ("high", "medium", "low"):
                        OPEN.labels(p).set(sum(a.cond.priority == p and a.state != "returned" for a in det.manager.open.values()))
                    SUPPRESSED.set(det.manager.suppressed_total)
        except (pika.exceptions.AMQPError, OSError) as e:
            UP.labels("rabbitmq").set(0)
            tag = 0
            log.warning("rabbitmq: %r; retry in 2 s", e)
            time.sleep(2)


def record(events):
    for e in events:
        EVENTS.labels(e.kind, e.alarm.cond.priority).inc()
        log.info("%s %s [%s] %s", e.kind, e.alarm.key, e.alarm.cond.priority, e.detail)
    return events


if __name__ == "__main__":
    main()
