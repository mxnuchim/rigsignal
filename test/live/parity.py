"""Checks that the live pipeline raises the same alarms as offline scoring.

Same seed and faults, once through MQTT, RabbitMQ and the live detector, and once
straight from a file. Run: cd detector && uv run python ../test/live/parity.py
Leaves the stack running. WARNING: deletes the data in the local stack.
"""

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

from rigdetect.alarms import Detector
from rigdetect.data import fit, load
from rigdetect.engine import Engine, Settings

ROOT = Path(__file__).resolve().parents[2]
SECONDS, SEED = 240, 77
KINDS = ("raised", "upgraded")


def compose(*args, env=None):
    r = subprocess.run(["docker", "compose", *args], cwd=ROOT, env={**os.environ, **(env or {})}, capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(r.stderr)
    return r.stdout


def offline():
    sim = ROOT / "bin" / "simulator"
    run = lambda out, *a: subprocess.run([sim, "-mode", "file", "-out", ROOT / "runs" / out, *a], check=True, capture_output=True)
    run("parity-commission", "-seed", "1000", "-seconds", "86400", "-every", "10", "-faults", "none")
    run("parity", "-seed", str(SEED), "-seconds", str(SECONDS), "-faults", ROOT / "test/live/scenario.json")
    head, c = load(ROOT / "runs/parity-commission")
    settings = Settings(**json.loads((ROOT / "detector/rigdetect/settings.json").read_text()))
    det = Detector(Engine(fit(c, 10, head["every"]), settings), 10)
    events = [e for t, row in enumerate(np.array(load(ROOT / "runs/parity")[1], float)) for e in det.step(t, row)]
    return {(e.at, e.alarm.key, e.kind) for e in events if e.kind in KINDS}


def live():
    compose("down", "-v", "-t", "3")
    (ROOT / "runs").mkdir(exist_ok=True)
    shutil.copy(ROOT / "test/live/scenario.json", ROOT / "runs/scenario.json")
    compose("up", "-d", "--wait", "ingest", "writer", "detector", "prometheus", "grafana")
    compose("up", "-d", "--no-deps", "simulator", env={"SEED": str(SEED), "FAULTS": "/runs/scenario.json", "SECONDS_TO_RUN": os.environ.get("RUN_FOR", str(SECONDS))})
    time.sleep(SECONDS + 14)  # the detector runs about 6 s behind
    q = ("SELECT floor(extract(epoch FROM at))::bigint - (SELECT floor(extract(epoch FROM min(ts)))::bigint FROM readings), key, event"
         " FROM alarm_journal WHERE event IN ('raised', 'upgraded')")
    rows = [l.split("|") for l in compose("exec", "-T", "timescaledb", "psql", "-U", "rig", "rigsignal", "-At", "-c", q).splitlines()]
    return {(int(t), k, e) for t, k, e in rows if int(t) < SECONDS}


if __name__ == "__main__":
    a, b = offline(), live()
    at = lambda events: {(k, e): t for t, k, e in sorted(events, reverse=True)}
    a, b = at(a), at(b)
    rows, ok = [], a.keys() == b.keys()
    for key in sorted(a.keys() | b.keys(), key=lambda k: a.get(k, 0)):
        t, u = a.get(key), b.get(key)
        # A last will reports a lost station sooner than silence can. Otherwise
        # allow 2 s, because readings dropped on the way can delay a verdict.
        fine = t is not None and u is not None and (u <= t if key[0].endswith("#link") else abs(t - u) <= 2)
        ok &= fine
        rows.append(dict(alarm=key[0], event=key[1], offline_s=t, live_s=u, ok=fine))
        print(f"{key[1]:9} {key[0]:20} offline {t} s, live {u} s  {'ok' if fine else 'MISMATCH'}")
    (ROOT / "results/parity.json").write_text(json.dumps(rows, indent=1) + "\n")
    print("PASS" if ok else "FAIL")
    sys.exit(not ok)
