"""Writes the Grafana dashboards. Run: python3 deploy/grafana/build.py"""

import json
from pathlib import Path

HERE = Path(__file__).parent / "dashboards"
# Validated categorical order for dark surfaces, then reserved status colours.
BLUE, ORANGE, AQUA, YELLOW = "#338ced", "#e76624", "#00a888", "#d28e05"
GOOD, WARN, BAD = "#0aac23", "#d28e05", "#eb6263"
PROM, SQL = {"type": "prometheus", "uid": "prom"}, {"type": "postgres", "uid": "tsdb"}
ids = iter(range(1, 999))


def target(q, legend, ds, table=False):
    if ds is PROM:
        return {"refId": legend or "A", "expr": q, "legendFormat": legend, "datasource": ds}
    return {"refId": "A", "rawSql": q, "rawQuery": True, "format": "table" if table else "time_series", "datasource": ds}


def panel(kind, title, about, x, y, w, h, targets, unit="short", ds=PROM, colors=(), steps=None, **options):
    color = {"mode": "thresholds"} if kind in ("stat", "state-timeline") else {"mode": "fixed", "fixedColor": colors[0] if colors else BLUE}
    many = options.pop("many", False)  # one line per station: Grafana's palette and a legend
    if many:
        color = {"mode": "palette-classic"}
    custom = {"lineWidth": 2, "fillOpacity": 0, "showPoints": "never", "spanNulls": False, "axisSoftMin": options.pop("soft_min", None)} if kind == "timeseries" else {}
    p = {"id": next(ids), "type": kind, "title": title, "description": about, "datasource": ds, "gridPos": {"x": x, "y": y, "w": w, "h": h},
         "targets": [target(q, n, ds, kind == "table") for n, q in targets],
         "fieldConfig": {"defaults": {"unit": unit, "color": color, "custom": custom,
                                      "thresholds": {"mode": "absolute", "steps": steps or [{"color": GOOD, "value": None}]}}, "overrides": []},
         "options": options}
    if kind == "timeseries":
        p["options"] = {"tooltip": {"mode": "multi", "sort": "desc"}, "legend": {"showLegend": many or len(targets) > 1, "displayMode": "list", "placement": "bottom"}}
        for (name, _), c in zip(targets, colors):
            p["fieldConfig"]["overrides"].append({"matcher": {"id": "byName", "options": name}, "properties": [{"id": "color", "value": {"mode": "fixed", "fixedColor": c}}]})
    if kind == "stat":
        p["options"] = {"reduceOptions": {"calcs": ["lastNotNull"]}, "colorMode": "value", "graphMode": "none", "textMode": "value"}
    return p


def limits(*pairs):
    return [{"color": GOOD, "value": None}] + [{"color": c, "value": v} for v, c in pairs]


def board(uid, title, panels, variables=(), refresh="5s", span="now-15m"):
    (HERE / f"{uid}.json").write_text(json.dumps({
        "uid": uid, "title": title, "panels": panels, "schemaVersion": 39, "refresh": refresh, "time": {"from": span, "to": "now"},
        "timezone": "browser", "editable": False, "graphTooltip": 1, "templating": {"list": list(variables)},
        "links": [{"title": t, "type": "link", "url": f"/d/{u}", "keepTime": True} for u, t in (("pipeline", "Pipeline"), ("pumps", "Pumps")) if u != uid]}, indent=1) + "\n")


q = lambda p, s="pipeline_delay_seconds": f"histogram_quantile({p}, sum by (le) (rate({s}_bucket[1m])))"
board("pipeline", "RigSignal: pipeline", [
    panel("stat", "Stored per second", "New rows committed to TimescaleDB.", 0, 0, 4, 4, [("a", "rate(writer_rows_committed_total[30s])")], "none"),
    panel("stat", "Delay (95%)", "Gateway publish to database commit. Target: under 2 s.", 4, 0, 4, 4, [("a", q(0.95))], "s", steps=limits((1, WARN), (2, BAD))),
    panel("stat", "Storage queue", "Data waiting for the database. Should stay near zero. 1 MB is about 5,000 readings.", 8, 0, 4, 4, [("a", 'rabbitmq_queue_messages_bytes{queue="q.storage"}')], "decbytes", steps=limits((2e6, WARN), (20e6, BAD))),
    panel("stat", "Dead letters", "Messages set aside for a person to inspect.", 12, 0, 4, 4, [("a", 'rabbitmq_queue_messages{queue="q.dead"}')], steps=limits((1, BAD))),
    panel("stat", "MQTT drops", "Any number above zero means readings were lost.", 16, 0, 4, 4, [("a", 'mosquitto_sys{name="dropped"}')], steps=limits((1, BAD))),
    panel("stat", "Services down", "Services Prometheus cannot reach.", 20, 0, 4, 4, [("a", 'count(up{job!="simulator"} == 0) or vector(0)')], steps=limits((1, BAD))),
    panel("timeseries", "Readings per second at each stage", "The lines should sit on top of each other. A gap shows where data is held up.", 0, 4, 12, 8,
          [("Sent by stations", "rate(sim_readings_sent_total[30s])"), ("Confirmed by RabbitMQ", "rate(ingest_confirmed_total[30s])"), ("Stored", "rate(writer_rows_committed_total[30s])")], "none", colors=(BLUE, ORANGE, AQUA), soft_min=0),
    panel("timeseries", "Delay from station to database", "Gateway publish to database commit.", 12, 4, 12, 8, [("Half of readings", q(0.5)), ("95%", q(0.95)), ("99%", q(0.99))], "s", colors=(BLUE, ORANGE, AQUA), soft_min=0),
    panel("timeseries", "Data waiting in RabbitMQ", "Storage never drops. Detection drops the oldest when full.", 0, 12, 12, 8,
          [("Storage", 'rabbitmq_queue_messages_bytes{queue="q.storage"}'), ("Detection", 'rabbitmq_queue_messages_bytes{queue="q.detect"}')], "decbytes", colors=(BLUE, ORANGE), soft_min=0),
    panel("timeseries", "Repeats and retries per second", "Repeats are normal after a reconnect. Retries mean something is failing.", 12, 12, 12, 8,
          [("Repeats removed by ingest", "rate(ingest_duplicates_total[1m])"), ("Repeats removed by database", "rate(writer_rows_repeated_total[1m])"),
           ("Publish retries", "rate(ingest_publish_retries_total[1m])"), ("Database retries", "rate(writer_db_retries_total[1m])")], colors=(BLUE, ORANGE, AQUA, YELLOW), soft_min=0),
    panel("timeseries", "Time since last reading, by station", "Over 60 s: follow the runbook in docs/.", 0, 20, 12, 8, [("{{station}}", "time() - station_last_reading_timestamp_seconds")], "s", soft_min=0, many=True),
    panel("timeseries", "Detector delay", "Age of the second just processed. About 6 s is normal, because it waits for late readings.", 12, 20, 12, 8, [("Behind real time", "detector_behind_seconds")], "s", colors=(BLUE,), soft_min=0),
])

var = lambda name, label, sql: {"name": name, "label": label, "type": "query", "datasource": SQL, "query": sql, "definition": sql, "refresh": 1, "sort": 1}
sig = lambda s: [("value", f"SELECT time_bucket('$__interval', r.ts) AS time, avg(r.value) AS \"{s}\" FROM readings r JOIN sensors s ON s.id = r.sensor_id"
                  f" WHERE s.station = '$station' AND s.pump = '$pump' AND s.signal = '{s}' AND r.quality = 0 AND $__timeFilter(r.ts) GROUP BY 1 ORDER BY 1")]
prio = {"id": "mappings", "value": [{"type": "value", "options": {"high": {"text": "▲ High", "color": BAD, "index": 0}, "medium": {"text": "● Medium", "color": WARN, "index": 1}, "low": {"text": "▽ Low", "color": BLUE, "index": 2}}}]}
alarms = panel("table", "Open alarms", "Highest priority first. Low priority is the maintenance list.", 0, 0, 16, 9, [("a", """SELECT priority AS "Priority", station AS "Station", coalesce(pump, 'all') AS "Pump", message AS "What is wrong",
 CASE WHEN shelved_until IS NOT NULL THEN 'shelved' WHEN state = 'returned' THEN 'cleared, not seen' ELSE state END AS "State", raised_at AS "Raised"
 FROM alarms WHERE state <> 'normal' ORDER BY (state = 'returned'), array_position(ARRAY['high','medium','low'], priority), raised_at DESC LIMIT 100""")], ds=SQL)
alarms["fieldConfig"]["overrides"] = [{"matcher": {"id": "byName", "options": "Priority"}, "properties": [prio, {"id": "custom.cellOptions", "value": {"type": "color-text"}}, {"id": "custom.width", "value": 110}]},
                                      {"matcher": {"id": "byName", "options": "What is wrong"}, "properties": [{"id": "custom.width", "value": 370}]},
                                      {"matcher": {"id": "byName", "options": "State"}, "properties": [{"id": "custom.width", "value": 150}]},
                                      {"matcher": {"id": "byName", "options": "Raised"}, "properties": [{"id": "unit", "value": "dateTimeFromNow"}]},
                                      {"matcher": {"id": "byName", "options": "Station"}, "properties": [{"id": "custom.width", "value": 80}]},
                                      {"matcher": {"id": "byName", "options": "Pump"}, "properties": [{"id": "custom.width", "value": 70}]}]
links = panel("state-timeline", "Station links", "Green: online. Red: link down. From MQTT birth and last-will messages.", 16, 0, 8, 9, [("{{station}}", "station_online")], steps=[{"color": BAD, "value": None}, {"color": GOOD, "value": 1}])
links["options"] = {"showValue": "never", "mergeValues": True, "legend": {"showLegend": False}}
links["fieldConfig"]["defaults"]["mappings"] = [{"type": "value", "options": {"0": {"text": "Link down", "color": BAD}, "1": {"text": "Online", "color": GOOD}}}]
quality = panel("timeseries", "Readings marked bad, per minute: $station $pump", "Impossible or empty values. They are stored but left out of the charts above.", 0, 25, 12, 7,
                [("a", """SELECT time_bucket('1 minute', r.ts) AS time, count(*) FILTER (WHERE r.quality = 2) AS "Bad readings" FROM readings r JOIN sensors s ON s.id = r.sensor_id
 WHERE s.station = '$station' AND s.pump = '$pump' AND $__timeFilter(r.ts) GROUP BY 1 ORDER BY 1""")], ds=SQL, soft_min=0)
rate = panel("timeseries", "Alarms raised, per 10 minutes, all stations", "More than 10 in 10 minutes is a flood for one operator.", 12, 25, 12, 7,
             [("a", """SELECT time_bucket('10 minutes', at) AS time, count(*) AS "Alarms raised" FROM alarm_journal WHERE event = 'raised' AND $__timeFilter(at) GROUP BY 1 ORDER BY 1""")], ds=SQL, soft_min=0)
board("pumps", "RigSignal: pumps", [alarms, links,
    panel("timeseries", "Discharge pressure (bar): $station $pump", "Good readings only.", 0, 9, 12, 8, sig("pressure"), "pressurebar", ds=SQL),
    panel("timeseries", "Flow (m³/h): $station $pump", "Good readings only.", 12, 9, 12, 8, sig("flow"), "none", ds=SQL),
    panel("timeseries", "Temperature (°C): $station $pump", "Good readings only.", 0, 17, 12, 8, sig("temperature"), "celsius", ds=SQL),
    panel("timeseries", "Vibration (mm/s RMS): $station $pump", "Good readings only.", 12, 17, 12, 8, sig("vibration"), "none", ds=SQL),
    quality, rate],
    [var("station", "Station", "SELECT DISTINCT station FROM sensors ORDER BY 1"), var("pump", "Pump", "SELECT DISTINCT pump FROM sensors WHERE station = '$station' ORDER BY 1")])
