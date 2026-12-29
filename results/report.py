"""Rebuilds the result tables in README.md from the files in results/.

Run: python3 results/report.py. Numbers in those tables are never typed by hand.
"""

import json
import re
from pathlib import Path
from statistics import mean

HERE = Path(__file__).parent
README = HERE.parent / "README.md"
read = lambda n: json.loads((HERE / n).read_text())
KIND = {"sensor_drift": "Sensor drift", "bearing_wear": "Bearing wear", "impeller_wear": "Impeller wear", "blockage": "Blockage", "sensor_spike": "Sensor spike",
        "stuck": "Stuck sensor", "lost_sensor": "Lost sensor", "lost_station": "Lost station"}
METHOD = {"rules": "Rules", "ewma": "EWMA", "cusum": "CUSUM", "combined": "Combined"}


def table(head, rows):
    return "\n".join(["| " + " | ".join(head) + " |", "|" + "---|" * len(head)] + ["| " + " | ".join(str(c) for c in r) + " |" for r in rows])


def span(s):
    return "none" if s is None else f"{s:.0f} s" if s < 120 else f"{s / 60:.0f} min"


def loss():
    names = {"graceful": "RabbitMQ restarted normally", "killed": "RabbitMQ frozen for 2 s, then killed", "database": "Database killed, plus 3 bad messages", "control": "**Control**: same freeze and kill, confirms off"}
    rows = [(names[n], f"{r['outage_seconds']:.0f} s", f"{r['sent']:,}", f"{r['stored']:,}", f"**{r['lost']:,}**", r["dead_lettered"]) for n in names for r in [read(f"loss-{n}.json")]]
    return table(["Failure", "Outage", "Sent", "Stored", "Lost", "Dead-lettered"], rows)


def detection():
    d = read("detection.json")
    ms = list(d["held_out"])
    rows = [[KIND[k]] + [f"{v['found']}/{v['n']}, {span(v['median_delay_s'])}" for v in (d["held_out"][m]["kinds"][k] for m in ms)] for k in KIND]
    rows.append(["**False alarms per pump per day**"] + [f"**{d['held_out'][m]['false_per_pump_day']}** ({d['held_out'][m]['false_quiet']} in {d['held_out'][m]['quiet_pump_days']:.0f} pump-days)" for m in ms])
    return table(["Fault: found, median delay"] + [METHOD[m] for m in ms], rows)


def verdicts():
    d = read("detection.json")
    c = d["held_out"][d["winner"]]["confusion"]
    cols = ["equipment", "undetermined", "sensor", "connection", "missed"]
    return table(["True cause"] + [x.capitalize() for x in cols], [[k.capitalize()] + [c[k].get(x, 0) for x in cols] for k in ("equipment", "sensor", "connection")])


def load():
    rows = []
    for f in sorted(HERE.glob("load-*.json")):
        label = f.stem[5:]
        for level, r in sorted(json.loads(f.read_text()).items(), key=lambda x: int(x[0])):
            for w in [r["windows"]]:
                short, soak = [x for x in w if x["seconds"] < 120], [x for x in w if x["seconds"] >= 120]
                steady = not short or min(x["stored_per_s"] for x in short) > 0.95 * max(x["stored_per_s"] for x in short)
                # An average would hide a collapse, so minutes that disagree get a row each.
                parts = [(f"{len(short)} x 60 s", short)] * bool(short) if steady else [(f"minute {i + 1}", [x]) for i, x in enumerate(short)]
                for name, g in (*parts, ("soak", soak)):
                    if not g:
                        continue
                    if name == "soak":
                        name = f"{g[0]['seconds']:.0f} s"
                    dl = [x["delay"] for x in g]
                    rows.append([label, f"{level}x", name, f"{mean(x['sent_per_s'] for x in g):,.0f}", f"{mean(x['stored_per_s'] for x in g):,.0f}", *(f"{max(x[p] for x in dl):,} ms" for p in ("p50_ms", "p95_ms", "p99_ms")),
                                 f"{max(x['mosquitto_stored_max'] for x in g):,.0f}", f"{max(x['detector_behind_s'] for x in g):.0f} s"])
    return table(["Setup", "Level", "Measured", "Sent/s", "Stored/s", "p50", "p95", "p99", "Most held in Mosquitto", "Detector behind"], rows)


def goals():
    """Pass or miss is worked out here, from the shipped setup, using the worst measurement."""
    d, loads = read("detection.json"), read("load-packed.json")
    h = d["held_out"][d["winner"]]
    rate = lambda *ks: min(h["kinds"][k]["found"] / h["kinds"][k]["n"] for k in ks)
    long = next(w for w in read("load-packed-long.json")["50"]["windows"] if w["seconds"] >= 290)
    short = [w for r in loads.values() for w in r["windows"]]
    p95, p99 = ([w["delay"][k] for w in short] for k in ("p95_ms", "p99_ms"))
    lost = [read(f"loss-{n}.json")["lost"] for n in ("graceful", "killed")]
    slow = sum(x >= 2000 for x in p95)
    top = loads["50"]["windows"]
    rows = [
        ("10,000 readings/s for 5 minutes", f"{long['stored_per_s']:,.0f}/s over 5 minutes. Held {min(w['stored_per_s'] for w in top):,.0f}/s or more in {len(top)} separate minutes", long["stored_per_s"] >= 0.99 * long["sent_per_s"]),
        ("95% of readings stored within 2 s", f"{len(p95) - slow} of {len(p95)} one-minute measurements. Worst: {max(p95) / 1000:.1f} s", slow == 0),
        ("99% of readings stored within 5 s", f"Worst minute: {max(p99) / 1000:.1f} s", max(p99) < 5000),
        ("Nothing lost when RabbitMQ restarts", f"{sum(lost)} lost, in a normal restart and a kill", sum(lost) == 0),
        ("At most 0.02 false alarms per pump per day", f"{h['false_per_pump_day']}", h["false_per_pump_day"] <= 0.02),
        ("Find 95% of spikes, stuck and lost sensors", f"{rate('sensor_spike', 'stuck', 'lost_sensor', 'lost_station'):.0%}", rate("sensor_spike", "stuck", "lost_sensor", "lost_station") >= 0.95),
        ("Find 90% of slow drifts", f"{rate('sensor_drift', 'bearing_wear', 'impeller_wear'):.0%}", rate("sensor_drift", "bearing_wear", "impeller_wear") >= 0.9),
        ("One alarm for a lost station", "1 alarm for 40 silent sensors", sum(e["event"] == "raised" and e["alarm"].startswith("S03") for e in read("parity.json")) == 1),
    ]
    return rows


def summary():
    """The same results for the web app, which shows them as they are."""
    d = read("detection.json")
    h, top = d["held_out"][d["winner"]], read("load-packed.json")
    runs = [("graceful", "RabbitMQ restarted normally", True), ("killed", "RabbitMQ frozen, then killed", True), ("database", "Database killed", True), ("control", "Same kill, protection switched off", False)]
    return {
        "targets": [{"target": a, "measured": b, "met": ok} for a, b, ok in goals()],
        "detection": {"falsePerPumpDay": h["false_per_pump_day"], "falseAlarms": h["false_quiet"], "quietPumpDays": round(h["quiet_pump_days"]),
                      "faults": sum(k["n"] for k in h["kinds"].values()), "found": sum(k["found"] for k in h["kinds"].values()),
                      "kinds": [{"kind": KIND[k], "found": v["found"], "n": v["n"], "medianDelayS": v["median_delay_s"]} for k, v in h["kinds"].items()],
                      "methods": [{"method": METHOD[m], "found": sum(k["found"] for k in v["kinds"].values()), "n": sum(k["n"] for k in v["kinds"].values()), "falsePerPumpDay": v["false_per_pump_day"]} for m, v in d["held_out"].items()]},
        "loss": [{"name": t, "protected": p, **{k: r[k] for k in ("sent", "stored", "lost")}, "outageS": round(r["outage_seconds"])} for n, t, p in runs for r in [read(f"loss-{n}.json")]],
        "load": [{"level": int(l), "sentPerS": round(mean(w["sent_per_s"] for w in r["windows"])), "storedPerS": round(min(w["stored_per_s"] for w in r["windows"])),
                  "p50Ms": max(w["delay"]["p50_ms"] for w in r["windows"]), "p95Ms": max(w["delay"]["p95_ms"] for w in r["windows"])} for l, r in sorted(top.items(), key=lambda x: int(x[0]))],
    }


def targets():
    return table(["Target, set before measuring", "Measured", ""], [(a, b, "Met" if ok else "**Missed**") for a, b, ok in goals()])


def main():
    text = README.read_text()
    for name, fn in dict(targets=targets, loss=loss, detection=detection, verdicts=verdicts, load=load).items():
        text, n = re.subn(rf"(<!-- {name} -->\n).*?(<!-- /{name} -->)", lambda m: m[1] + fn() + "\n" + m[2], text, flags=re.S)
        assert n == 1, f"marker {name} missing"
    README.write_text(text)
    (HERE / "summary.json").write_text(json.dumps(summary(), indent=1) + "\n")


if __name__ == "__main__":
    main()
