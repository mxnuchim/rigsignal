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
    names = {"graceful": "RabbitMQ restarted normally", "killed": "RabbitMQ killed (SIGKILL)", "database": "Database killed, plus 3 bad messages", "control": "**Control**: RabbitMQ killed, confirms off"}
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
                steady = min(x["stored_per_s"] for x in short) > 0.95 * max(x["stored_per_s"] for x in short)
                # An average would hide a collapse, so minutes that disagree get a row each.
                parts = [(f"{len(short)} x 60 s", short)] if steady else [(f"minute {i + 1}", [x]) for i, x in enumerate(short)]
                for name, g in (*parts, ("soak", soak)):
                    if not g:
                        continue
                    if name == "soak":
                        name = f"{g[0]['seconds']:.0f} s"
                    dl = [x["delay"] for x in g]
                    rows.append([label, f"{level}x", name, f"{mean(x['sent_per_s'] for x in g):,.0f}", f"{mean(x['stored_per_s'] for x in g):,.0f}", *(f"{max(x[p] for x in dl):,} ms" for p in ("p50_ms", "p95_ms", "p99_ms")),
                                 f"{max(x['mosquitto_stored_max'] for x in g):,.0f}", f"{max(x['detector_behind_s'] for x in g):.0f} s"])
    return table(["Setup", "Level", "Measured", "Sent/s", "Stored/s", "p50", "p95", "p99", "Most held in Mosquitto", "Detector behind"], rows)


def main():
    text = README.read_text()
    for name, fn in dict(loss=loss, detection=detection, verdicts=verdicts, load=load).items():
        text, n = re.subn(rf"(<!-- {name} -->\n).*?(<!-- /{name} -->)", lambda m: m[1] + fn() + "\n" + m[2], text, flags=re.S)
        assert n == 1, f"marker {name} missing"
    README.write_text(text)


if __name__ == "__main__":
    main()
