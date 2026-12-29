"""Scores the detection methods against the simulator's true fault log.

Thresholds are tuned on one set of seeds and scored once on others. Every
method gets the same false-alarm budget. Only this module reads the truth log.
"""

import argparse
import json
import pickle
import subprocess
import time
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from .alarms import Detector
from .data import fit, load
from .engine import Engine, Settings

ROOT = Path(__file__).resolve().parents[2]
RUNS = ROOT / "runs" / "score"
STATIONS, PER = 5, 10
PUMPS = STATIONS * PER
DAY = 86400
BUDGET = 0.02  # false alarms per pump per day, from the design document
GRACE = 60  # an alarm this long after a fault ends still counts as finding it
TAIL = 3600  # alarms this long after a fault are its aftermath, not false
COMMISSION_SEED = 1000
TUNE = [2001, 2002, 2003]
# Seeds 3001 to 3005 were used once, by a first version that was tuned on too few
# fault-free days (results/detection-first-attempt.json). These are fresh.
TEST = [4001, 4002, 4003, 4004, 4005]
TRUTH_CLASS = {"stuck": "sensor", "sensor_spike": "sensor", "sensor_drift": "sensor", "bearing_wear": "equipment",
               "impeller_wear": "equipment", "blockage": "equipment", "lost_sensor": "connection", "lost_station": "connection"}


def simulate(name, seed, days, faults):
    out = RUNS / name
    if not (out / "data.bin").exists():
        subprocess.run([ROOT / "bin" / "simulator", "-mode", "file", "-seed", str(seed), "-seconds", str(int(days * DAY)),
                        "-faults", "random" if faults else "none", "-faults-per-kind", "6", "-out", out], check=True, capture_output=True)
    return out


def candidates():
    """Every setting tried, by method."""
    c = {"rules": [], "ewma": [], "cusum": []}
    for m in (0.25, 0.5, 1.0):
        for j in (7, 9, 12):
            c["rules"].append(dict(rules=True, ewma=False, cusum=False, limit_margin=m, jump_sigmas=j))
    for w in (0.03, 0.1, 0.3):
        for l in (4, 5.5, 7.5):
            c["ewma"].append(dict(rules=False, ewma=True, cusum=False, ewma_weight=w, ewma_limit=l))
    for k in (1, 2, 4):
        for h in (50, 150, 400):
            c["cusum"].append(dict(rules=False, ewma=False, cusum=True, cusum_slack=k, cusum_limit=h))
    return c


def baseline():
    """Fitted once and shared: the fit needs far more memory than the replay."""
    path = RUNS / "commission" / "baseline.pkl"
    if not path.exists():
        path.write_bytes(pickle.dumps(fit(load(RUNS / "commission")[1], PER)))
    return pickle.loads(path.read_bytes())


def replay(args):
    """Runs many settings over one recording in a single pass."""
    job, settings = args
    path = simulate(*job)
    _, data = load(path)
    base = baseline().tile(len(settings))
    det = Detector(Engine(base, Settings.stack([Settings(**s) for s in settings], PUMPS)), PER)
    copies, alarms, live = len(settings), [], {}
    for start in range(0, len(data), 3600):
        for i, row in enumerate(np.array(data[start:start + 3600], dtype=float)):
            for e in det.step(start + i, np.tile(row, (copies, 1))):
                if e.kind == "raised":
                    c = e.alarm.cond
                    live[id(e.alarm)] = a = dict(cfg=c.station // STATIONS, station=c.station % STATIONS, pump=None if c.pump is None else c.pump % PUMPS,
                                                 at=e.at, first=c.verdict, final=c.verdict, priority=c.priority, signals=sorted(c.signals), ref=e.alarm)
                    alarms.append(a)
                elif e.kind == "upgraded":
                    live[id(e.alarm)].update(final=e.alarm.cond.verdict, priority=e.alarm.cond.priority)
    for a in alarms:
        del a["ref"]  # was held so that id() stays unique
    pump_days = len(data) / DAY * PUMPS
    del data
    (path / "data.bin").unlink()  # a recording is up to 200 MB and takes seconds to make again
    truth = [json.loads(l) for l in open(Path(path) / "truth.jsonl")]
    return path.name, pump_days, truth, alarms


def related(f, a):
    if a["station"] != f["station"]:
        return False
    return f["kind"] == "lost_station" or a["pump"] is None or a["pump"] == f["pump"]


def wilson(k, n):
    if n == 0:
        return [0.0, 1.0]
    z, p = 1.96, k / n
    mid, half = p + z * z / (2 * n), z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return [round(float(x) / (1 + z * z / n), 3) for x in (mid - half, mid + half)]


def score(runs, cfg):
    kinds = defaultdict(lambda: dict(n=0, found=0, delays=[], alarms=0))
    confusion, false, quiet_false, quiet_days, days, priorities = defaultdict(Counter), [], 0, 0.0, 0.0, Counter()
    worst10 = 0
    for name, pump_days, truth, alarms in runs:
        mine = [a for a in alarms if a["cfg"] == cfg]
        priorities.update(a["priority"] for a in mine)
        days += pump_days
        at = sorted(a["at"] for a in mine)
        worst10 = max([worst10] + [np.searchsorted(at, t + 600) - i for i, t in enumerate(at)])
        used = set()
        for f in truth:
            hits = [i for i, a in enumerate(mine) if related(f, a) and f["start"] <= a["at"] <= f["end"] + TAIL]
            used.update(hits)
            k = kinds[f["kind"]]
            k["n"] += 1
            inside = [mine[i] for i in hits if mine[i]["at"] <= f["end"] + GRACE]
            if inside:
                k["found"] += 1
                k["alarms"] += len(hits)
                k["delays"].append(inside[0]["at"] - f["start"])
                order = ("equipment", "undetermined", "connection", "sensor")
                confusion[TRUTH_CLASS[f["kind"]]][min((a["final"] for a in inside), key=order.index)] += 1
            else:
                confusion[TRUTH_CLASS[f["kind"]]]["missed"] += 1
        wrong = [a for i, a in enumerate(mine) if i not in used]
        false += wrong
        if not truth:
            quiet_false += len(wrong)
            quiet_days += pump_days
    out = dict(kinds={}, confusion={k: dict(v) for k, v in confusion.items()}, false_per_pump_day=round(quiet_false / quiet_days, 4),
               false_quiet=quiet_false, quiet_pump_days=quiet_days, false_all=len(false), pump_days=days,
               priorities=dict(priorities), worst_10min=int(worst10))
    for k, v in sorted(kinds.items()):
        out["kinds"][k] = dict(n=v["n"], found=v["found"], rate=round(v["found"] / v["n"], 3), ci95=wilson(v["found"], v["n"]),
                               median_delay_s=float(np.median(v["delays"])) if v["delays"] else None,
                               p90_delay_s=float(np.percentile(v["delays"], 90)) if v["delays"] else None,
                               alarms_per_found=round(v["alarms"] / v["found"], 2) if v["found"] else None)
    return out


# Stuck, silent and impossible readings are found by checks every method shares.
JUDGED = ("sensor_drift", "bearing_wear", "impeller_wear", "blockage", "sensor_spike")


def merit(s):
    """Mean detection over the faults the methods differ on, then speed."""
    r = np.mean([s["kinds"][k]["rate"] for k in JUDGED])
    delay = [s["kinds"][k]["median_delay_s"] for k in JUDGED]
    d = np.mean([DAY if x is None else x for x in delay])
    return round(float(r), 4), -float(d)


def choose(runs, options, first):
    scored = [(score(runs, first + i), o) for i, o in enumerate(options)]
    inside = [x for x in scored if x[0]["false_per_pump_day"] <= BUDGET]
    best = max(inside, key=lambda x: merit(x[0])) if inside else min(scored, key=lambda x: x[0]["false_per_pump_day"])
    return best[1], [dict(settings=o, false_per_pump_day=s["false_per_pump_day"], merit=merit(s)) for s, o in scored]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=5)
    ap.add_argument("--out", default=str(ROOT / "results" / "detection.json"))
    a = ap.parse_args()
    began = time.time()
    simulate("commission", COMMISSION_SEED, 1, False)
    baseline()
    with ProcessPoolExecutor(a.workers) as pool:
        def play(seeds, settings, tag, days, quiet_days):
            jobs = [(f"{tag}-quiet-{s}-{i}", s * 100 + i, 1, False) for s in seeds for i in range(quiet_days)] + [(f"{tag}-faults-{s}", s, days, True) for s in seeds]
            return list(pool.map(replay, [(j, settings) for j in sorted(jobs, key=lambda j: -j[2])]))

        c = candidates()
        flat = [s for m in c for s in c[m]]
        runs = play(TUNE, flat, "tune", 1, 3)
        chosen, tuning, i = {}, {}, 0
        for m in c:
            chosen[m], tuning[m] = choose(runs, c[m], i)
            i += len(c[m])
            print(f"tuned {m}: {chosen[m]}  ({time.time() - began:.0f} s)", flush=True)
        # Combined: rules plus whichever statistical method did better, retuned
        # because two sources of false alarms must share one budget.
        stat = max(("ewma", "cusum"), key=lambda m: max(t["merit"] for t in tuning[m] if t["settings"] == chosen[m]))
        both = []
        for r in c["rules"]:
            if r["jump_sigmas"] >= chosen["rules"]["jump_sigmas"] and r["limit_margin"] >= chosen["rules"]["limit_margin"]:
                for s in [chosen[stat]] + [x for x in c[stat] if x["ewma_weight" if stat == "ewma" else "cusum_slack"] == chosen[stat]["ewma_weight" if stat == "ewma" else "cusum_slack"] and x != chosen[stat]]:
                    both.append({**s, "rules": True, "limit_margin": r["limit_margin"], "jump_sigmas": r["jump_sigmas"]})
        runs = play(TUNE, both, "tune", 1, 3)
        chosen["combined"], tuning["combined"] = choose(runs, both, 0)
        print(f"tuned combined with {stat}: {chosen['combined']}  ({time.time() - began:.0f} s)", flush=True)

        methods = list(chosen)
        runs = play(TEST, [chosen[m] for m in methods], "test", 2, 3)
    held = {m: score(runs, i) for i, m in enumerate(methods)}
    for m in methods:
        held[m]["merit"] = merit(held[m])
    ok = [m for m in methods if held[m]["false_per_pump_day"] <= BUDGET]
    winner = max(ok or methods, key=lambda m: held[m]["merit"])
    simple = [m for m in ("rules", "ewma", "cusum") if m in ok] or ["rules"]
    result = dict(budget=BUDGET, tune_seeds=TUNE, test_seeds=TEST, statistical=stat, chosen=chosen, held_out=held, winner=winner,
                  best_single=max(simple, key=lambda m: held[m]["merit"]), tuning=tuning, seconds=round(time.time() - began))
    Path(a.out).write_text(json.dumps(result, indent=1) + "\n")
    for m in methods:
        h = held[m]
        print(f"\n{m}: false/pump/day {h['false_per_pump_day']} ({h['false_quiet']} in {h['quiet_pump_days']:.0f} quiet pump-days; {h['false_all']} in all {h['pump_days']:.0f}), merit {h['merit']}, worst 10 min {h['worst_10min']}")
        for k, v in h["kinds"].items():
            print(f"  {k:14} {v['found']:3}/{v['n']:<3} {v['rate']:.0%} {v['ci95']}  median {v['median_delay_s']} s  p90 {v['p90_delay_s']}  alarms {v['alarms_per_found']}")
        print("  ", h["confusion"], h["priorities"])
    print("winner:", winner, "best single:", result["best_single"], f"{result['seconds']} s")


if __name__ == "__main__":
    main()
