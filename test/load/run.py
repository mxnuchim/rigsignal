"""Load test. Measures; never estimates.

  python3 test/load/run.py 1 10 50            three 60-second windows per level
  python3 test/load/run.py 50 --soak 300      plus one long window

Levels run one at a time, each on empty volumes, because they share one machine.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PORTS = {"simulator": 2110, "ingest": 2111, "writer": 2112, "detector": 2113, "rabbitmq": 15692}


def compose(*args, env=None, check=True):
    return subprocess.run(["docker", "compose", *args], cwd=ROOT, env={**os.environ, **(env or {})}, check=check, capture_output=True, text=True).stdout


def get(url):
    with urllib.request.urlopen(url, timeout=10) as r:
        return r.read().decode()


def metric(service, name):
    m = re.search(rf"^{re.escape(name)} (\S+)$", get(f"http://127.0.0.1:{PORTS[service]}/metrics"), re.M)
    return float(m[1]) if m else 0.0


def queues():
    """Bytes waiting in each queue. Messages hold a varying number of readings, so counting them would mislead."""
    text = get("http://127.0.0.1:15692/metrics")
    return {q: int(float(v)) for q, v in re.findall(r'^rabbitmq_queue_messages_bytes\{[^}]*queue="(q\.\w+)"[^}]*\} (\S+)$', text, re.M)}


COUNTERS = {"sent": ("simulator", "sim_readings_sent_total"), "confirmed": ("ingest", "ingest_confirmed_total"), "stored": ("writer", "writer_rows_committed_total"),
            "detector_read": ("detector", "detector_readings_total"), "detector_late": ("detector", "detector_late_total"), "detector_seconds": ("detector", "detector_seconds_processed_total"),
            "confirms": ("ingest", "ingest_confirm_seconds_count"), "confirm_time": ("ingest", "ingest_confirm_seconds_sum"),
            "commits": ("writer", "writer_commit_seconds_count"), "commit_time": ("writer", "writer_commit_seconds_sum")}


def snapshot():
    return time.time(), {k: metric(*v) for k, v in COUNTERS.items()}


def usage():
    """CPU in cores and memory in MB for each container."""
    out = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}} {{.MemUsage}}"], capture_output=True, text=True).stdout
    unit = {"KiB": 1 / 1024, "MiB": 1, "GiB": 1024, "B": 0}
    got = {}
    for name, cpu, num, u in re.findall(r"^rigsignal-(\w+)-1 ([\d.]+)% ([\d.]+)(\w+) /", out, re.M):
        got[name] = (float(cpu) / 100, float(num) * unit[u])
    return got


def window(seconds):
    get("http://127.0.0.1:2112/delays?reset=1")
    q0, (t0, a) = queues(), snapshot()
    samples, depths, waits, line, done = [], [], [], [], threading.Event()

    def sample():
        while not done.is_set():
            if shutil.disk_usage(ROOT).free < 1.2e9:  # never fill the owner's disk
                print("under 1.2 GB of disk free; abandoning this run", flush=True)
                (ROOT / "runs" / "aborted.json").write_text(json.dumps(line))
                compose("down", "-v", "-t", "3")
                os._exit(1)
            samples.append(usage())
            depths.append(queues())
            waits.append((metric("ingest", "ingest_backlog"), metric("ingest", "ingest_unconfirmed"), metric("ingest", 'mosquitto_sys{name="stored"}')))
            line.append(dict(t=round(time.time() - t0), stored=metric("writer", "writer_rows_committed_total"), sent=metric("simulator", "sim_readings_sent_total"), backlog=waits[-1][0], unconfirmed=waits[-1][1],
                             mosquitto=waits[-1][2], queue=depths[-1].get("q.storage", 0), disk_free_mb=round(shutil.disk_usage(ROOT).free / 1e6), cpu={k: round(v[0], 1) for k, v in samples[-1].items()}))
            done.wait(3)

    th = threading.Thread(target=sample)
    th.start()
    time.sleep(max(0, t0 + seconds - time.time()))
    t1, b = snapshot()
    delays = json.loads(get("http://127.0.0.1:2112/delays"))
    q1, behind, lag = queues(), metric("detector", "detector_behind_seconds"), metric("simulator", "sim_schedule_lag_seconds")
    done.set()
    th.join()
    dt = t1 - t0
    d = {k: b[k] - a[k] for k in a}
    names = {n for s in samples for n in s}
    return dict(seconds=round(dt, 1), sent_per_s=round(d["sent"] / dt, 1), confirmed_per_s=round(d["confirmed"] / dt, 1), stored_per_s=round(d["stored"] / dt, 1), delay=delays,
                storage_queue_bytes=dict(start=q0.get("q.storage", 0), end=q1.get("q.storage", 0), max=max(x.get("q.storage", 0) for x in depths)),
                detect_queue_bytes=dict(start=q0.get("q.detect", 0), end=q1.get("q.detect", 0), max=max(x.get("q.detect", 0) for x in depths)),
                detector_read_per_s=round(d["detector_read"] / dt, 1), detector_late=d["detector_late"], detector_seconds_per_s=round(d["detector_seconds"] / dt, 3), detector_behind_s=round(behind, 1),
                confirm_ms=round(1000 * d["confirm_time"] / max(1, d["confirms"]), 1), ingest_backlog_max=max(w[0] for w in waits), ingest_unconfirmed_max=max(w[1] for w in waits),
                mosquitto_stored_max=max(w[2] for w in waits), commit_ms=round(1000 * d["commit_time"] / max(1, d["commits"]), 2), commits_per_s=round(d["commits"] / dt, 1), simulator_lag_s=round(lag, 3),
                cpu_cores={n: round(sum(s[n][0] for s in samples if n in s) / sum(n in s for s in samples), 2) for n in sorted(names)},
                timeline=line, memory_mb={n: round(max(s[n][1] for s in samples if n in s)) for n in sorted(names)})


def show(level, w):
    print(f"{level:>4}x sent {w['sent_per_s']:>8} stored {w['stored_per_s']:>8}/s  p50 {w['delay']['p50_ms']} p95 {w['delay']['p95_ms']} p99 {w['delay']['p99_ms']} max {w['delay']['max_ms']} ms  "
          f"storage q {w['storage_queue_bytes']}  detect q {w['detect_queue_bytes']} behind {w['detector_behind_s']} s  sim lag {w['simulator_lag_s']}", flush=True)
    print(f"      confirm {w['confirm_ms']} ms, ingest backlog {w['ingest_backlog_max']}, unconfirmed {w['ingest_unconfirmed_max']}, mosquitto holds {w['mosquitto_stored_max']}, commit {w['commit_ms']} ms", flush=True)
    print("      cpu", w["cpu_cores"], "mem", w["memory_mb"], flush=True)


def check_disk(gb):
    free = shutil.disk_usage(ROOT).free / 1e9
    if free < gb:
        compose("down", "-v", "-t", "3")
        raise SystemExit(f"{free:.1f} GB of disk free, need {gb}; stopped and removed the test data")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("levels", type=int, nargs="+")
    ap.add_argument("--windows", type=int, default=3)
    ap.add_argument("--seconds", type=int, default=60)
    ap.add_argument("--warmup", type=int, default=30)
    ap.add_argument("--soak", type=int, default=0, help="extra long window at the last level")
    ap.add_argument("--label", default="baseline")
    ap.add_argument("--keep", action="store_true", help="leave the last level running")
    a = ap.parse_args()
    out = ROOT / "results" / f"load-{a.label}.json"
    result = json.loads(out.read_text()) if out.exists() else {}
    for level in a.levels:
        compose("down", "-v", "-t", "3")
        check_disk(2)
        env = {"STATIONS": str(5 * level), "FAULTS": "none", "COMMISSION_EVERY": "10" if level < 10 else "60"}
        compose("up", "-d", "--wait", "ingest", "writer", "detector", "prometheus", "grafana", env=env)
        compose("up", "-d", "--no-deps", "simulator", env=env)
        time.sleep(a.warmup)
        runs = []
        for seconds in [a.seconds] * a.windows + ([a.soak] if a.soak and level == a.levels[-1] else []):
            check_disk(1)
            runs.append(window(seconds))
            show(level, runs[-1])
        result[str(level)] = dict(target_per_s=200 * level, pumps=50 * level, windows=runs)
        out.write_text(json.dumps(result, indent=1) + "\n")
    if not a.keep:
        compose("down", "-v", "-t", "3")


if __name__ == "__main__":
    main()
