# RigSignal design

Status: written 2026-12-29, before any code or measurement. The targets in section 8 are fixed here and are not edited to match results. Results are in the [README](../README.md).

## 1. What it does

RigSignal watches 5 pump stations with 10 pumps each. Every pump reports pressure, flow, temperature and vibration once a second: 200 readings/s. The system stores every reading, decides whether an odd reading means a bad sensor or a failing pump, and raises a small number of alarms an operator can act on.

Out of scope: controlling pumps, safety functions, and pump start/stop states.

**Decisions made with the project owner:** 5 stations x 10 pumps, 1 reading/s per signal, and load levels of 1x, 10x and 50x (200, 2,000 and 10,000 readings/s).

## 2. Architecture

```mermaid
flowchart LR
  subgraph field["Simulated field"]
    SIM["Simulator (Go)<br/>1 MQTT client per station"]
  end
  TRUTH[("Truth log and<br/>sent ledger")]
  SIM -. "never read by the detector" .-> TRUTH
  SIM -- "MQTT QoS 1 + last will" --> MQ["Mosquitto"]
  MQ --> ING["Ingest (Go)<br/>validate, flag, dedupe"]
  ING -- "publisher confirms" --> RMQ{{"RabbitMQ"}}
  RMQ -- "q.storage" --> WR["Writer (Go)<br/>batch, retry"]
  RMQ -- "q.detect" --> DET["Detector (Python)<br/>detect, classify, alarm"]
  WR --> TS[("TimescaleDB")]
  WR -- "poison rows" --> DLQ["q.dead"]
  ING -- "unparseable" --> DLQ
  DET -- "alarms, journal" --> TS
  PROM["Prometheus"] -- scrapes --> ING & WR & DET & RMQ & SIM
  GRAF["Grafana"] --> PROM & TS
```

**The no-loss rule.** Each hop acknowledges the previous one only after the next has taken responsibility:

1. Ingest acknowledges MQTT only after RabbitMQ confirms the publish.
2. The writer acknowledges RabbitMQ only after the database commit.

A crash anywhere causes a repeat, never a gap. Repeats are removed downstream (section 6).

## 3. Simulator

Signals come from a shared hidden state, so they move together as they do on a real pump:

| Signal | Driven by |
|---|---|
| Flow (m3/h) | Station demand: a daily cycle plus slow random wander |
| Pressure (bar) | Pump curve: falls as flow rises |
| Temperature (degC) | Ambient plus load, with a thermal lag |
| Vibration (mm/s RMS) | Load, plus wear |

Each pump gets its own constants and noise. One seed fixes everything: pump constants, noise, faults and delivery problems. Values depend on the seed and tick number, never on the wall clock.

### Faults

| Requested fault | Sensor form | Equipment form |
|---|---|---|
| Slow drift | One signal ramps away over hours | **Bearing wear**: vibration rises, temperature follows. **Impeller wear**: flow and pressure fall together |
| Sudden spike | 1 to 5 wild samples, some physically impossible | **Blockage**: flow drops, pressure and vibration rise, for minutes |
| Stuck sensor | Value freezes exactly | None |
| Lost connection | One sensor goes silent | **Station link lost**: all 40 signals stop and the last will fires |

Every fault's true start, end, type and target goes to `truth.jsonl`. The detector container has no access to that file. A second file, the **sent ledger**, records which sequence numbers were sent, so loss can be counted exactly.

The simulator also injects seeded delivery problems: duplicates, delays (which cause reordering) and readings dropped before sending.

**Modes:** live (MQTT, real time) and file (days of data in seconds, for scoring).

## 4. Ingestion protocol

| | MQTT | Modbus TCP | OPC UA |
|---|---|---|---|
| Model | Publish/subscribe | Poll registers | Client/server with subscriptions, optional pub/sub |
| Source timestamp | In our payload | None | Built in |
| Data quality | In our payload | None | Built in |
| Lost link | Last will message | Poll timeout | Session and keep-alive |
| Poor links | Good: small, outbound connection only | Poor | Fair |
| Security | TLS, client certificates, topic ACLs | None in the base protocol | Built in, but certificates need managing |
| Typical place | Site to centre | PLC and instrument level | Plant level, between vendors |

**Recommendation: MQTT with QoS 1.** The pumps are spread across stations, so an outbound connection from each site that survives poor links matters most. QoS 1 gives at-least-once delivery, and the last will reports a dead station at once.

MQTT defines no payload, so we define one with a source time, sequence number and boot id. On a real site, instruments would still speak Modbus or OPC UA to a gateway, and the gateway would publish MQTT. Sparkplug B is worth considering then, because it standardises the payload.

```json
{"st":"S01","pu":"P03","sg":"pressure","ts":1798572381000,"pub":1798572381004,"boot":1798572000123,"seq":381,"v":6.42}
```

`ts` is when the value was measured, and `pub` is when the gateway sent it. The difference separates gateway buffering from pipeline delay.

## 5. Buffering and storage

### RabbitMQ

| Queue | Type | When full | Why |
|---|---|---|---|
| `q.storage` | Durable quorum | Rejects publishes, so ingest slows and Mosquitto holds the backlog | Storage must be complete |
| `q.detect` | Durable, bounded | Drops the oldest, counted by a metric | Detecting on stale data has no value |
| `q.dead` | Durable quorum | Kept for a person to inspect | Evidence |

**Why a queue at all?** At 200 readings/s ingest could write straight to the database. The queue earns its place by letting storage and detection fail, restart and fall behind independently.

### TimescaleDB

- `readings` is a hypertable partitioned by time, unique on `(sensor_id, ts)`. It holds the value, quality, reasons, sequence number and the source, publish and ingest times.
- `readings_1m` is a continuous aggregate for dashboards.
- Compression starts after 1 day and raw data is dropped after 30 days. Both are configurable.
- `alarms` holds current state and `alarm_journal` every state change.

### Writer failures

| Failure | Response |
|---|---|
| Database down or timing out | Hold the batch and retry with backoff. **Never** dead-letter: the data is good |
| One row the database refuses | Split the batch until the bad row is alone, dead-letter it, commit the rest |
| Writer crash | RabbitMQ redelivers and the unique key removes repeats |

## 6. Late, duplicate, out-of-order and missing readings

| Case | Storage | Detection |
|---|---|---|
| **Late** | Always stored under its source time, flagged `late` past 10 s | Ignored for live alarms after 5 s |
| **Duplicate** | Removed by ingest's sequence window, then by the unique key | Never seen, or overwrites the same value |
| **Out of order** | Order doesn't matter: rows are keyed by source time | Held up to 5 s so each second is assembled in order |
| **Missing** | A gap in sequence numbers. Never filled with invented values | No data for 15 s raises a sensor or link fault |

Two details matter:

- Ingest marks a reading as seen only **after** RabbitMQ confirms it. Marking on arrival would make a retry after a failed publish look like a duplicate, silently losing it.
- Ingest's window is in memory and is lost on restart. The database key is the real guarantee; the window saves work.

**Quality flag**, following the OPC idea of good, uncertain and bad:

| Quality | Reasons |
|---|---|
| GOOD | Passed every check |
| UNCERTAIN | Source clock ahead of ours by more than 5 s |
| BAD | Value missing, or outside the instrument's physical range |

BAD readings are stored, because an impossible value is evidence of a sensor fault. Only messages that can't be parsed go to `q.dead`.

## 7. Detection

### Bad sensor or failing pump?

A failing pump obeys physics: it disturbs several linked signals. A failing sensor disturbs one.

| Evidence | Verdict |
|---|---|
| Impossible value, frozen value or silence on one signal | **Sensor** |
| All signals silent on a pump or station | **Connection**, not 4 or 40 sensor faults |
| One signal jumps and returns within seconds | **Sensor** glitch |
| Two or more linked signals leave normal together | **Equipment** |
| Pressure, flow or temperature alone leaves normal and stays there | **Sensor suspect** |
| Vibration alone leaves normal and stays there | **Undetermined, inspect** |

The last row is deliberate. Early bearing wear shows in vibration before temperature, so calling it a sensor fault could dismiss a real failure. A verdict is updated as evidence arrives.

### Methods compared

| Method | How it works |
|---|---|
| **Rules** | Per-pump fixed limits, plus rate of change |
| **EWMA** | Smoothed difference from expected value |
| **CUSUM** | Accumulated small differences from expected value |
| **Combined** | Rules plus the better statistical method |

*Expected value* comes from a baseline fitted on fault-free commissioning data: each signal as a function of the station's median flow and temperature. The median across 10 pumps follows the daily cycle but is hardly moved by one bad pump. Without it, normal demand changes would look like drift.

Stuck, missing and impossible checks are shared by every method, so the comparison is really about drift and process upsets.

### Alarm design

ISA-18.2 treats an alarm as something that needs a timely operator response. What needs no operator response goes to a maintenance list instead.

| Technique | Use here |
|---|---|
| **Deadband** | An alarm sets at its limit and clears only when the value is well back inside |
| **On-delay** | The condition must persist before the alarm is raised |
| **Off-delay** | The condition must stay clear before the alarm returns to normal, which stops chattering |
| **Priority** | From consequence and time available to respond |
| **Grouping** | Station link, then pump, then signal. A parent suppresses its children by design, and they stay in the journal |
| **States** | Unacknowledged, acknowledged, returned unacknowledged, normal, shelved with a time limit |

| Priority | Example | Expected response |
|---|---|---|
| High | Equipment fault with several signals abnormal | Act now |
| Medium | Station link lost; vibration abnormal alone | Investigate this shift |
| Low | Sensor suspect, stuck or silent | Maintenance list |

**Reference performance figures.** Published summaries of ISA-18.2 give about 150 alarms per operator per day as very likely acceptable and 300 as the most that is manageable, more than 10 alarms in 10 minutes as a flood, less than 1% of time in flood, and no chattering alarms ([Chemical Engineering](https://www.chemengonline.com/alarm-management-numbers/), [Emerson](https://d1-live.emerson.com/documents/automation/article-alarm-management-by-numbers-deltav-en-38292.pdf)). I used these summaries, not the standard itself. Deadbands, delays and the priority mix are this project's own choices, not values from the standard.

## 8. Targets

| Measure | Target | How it is measured |
|---|---|---|
| Throughput | 10,000 readings/s for 5 minutes, queue not growing | Rows committed, and queue depth |
| End-to-end delay | p95 under 2 s, p99 under 5 s | Gateway publish to database commit, every reading |
| Loss after a RabbitMQ restart | 0 readings | Sent ledger against the database, by sequence number |
| False alarms | At most 0.02 per pump per day (1 a day for 50 pumps) | Fault-free simulated days |
| Detection: spike, stuck, lost connection | At least 95% | Truth log |
| Detection: drift | At least 90% | Truth log |
| Alarm load | One alarm for a lost station | Live test |

**Rules for honest results**

- Thresholds are tuned on one set of seeds and scored on others.
- Every method gets the same false-alarm budget. The winner detects more within it, with delay as tie-breaker.
- The restart test has a control run with confirms and persistence off. If the control loses nothing, the test can't detect loss and its zero means nothing.
- Load levels are run one at a time: three 60-second measurements each, plus a 5-minute run at 50x for the sustained target.
- The load generator's own rate is checked, so its limit isn't blamed on the pipeline.

## 9. Milestones

| # | Deliverable | Done when |
|---|---|---|
| 1 | This document | Targets fixed |
| 2 | Simulator | Same seed gives identical output |
| 3 | Ingest, writer, Compose | One command brings up a working pipeline |
| 4 | Restart test | Exact loss count, with a control that does lose data |
| 5 | Detection and alarms | One lost station raises one alarm |
| 6 | Scoring | Methods compared on unseen seeds |
| 7 | Metrics and dashboards | Pipeline and pump views working |
| 8 | Load test | First bottleneck shown by evidence |
| 9 | Runbook and README | Runbook commands tried on a real outage |

## 10. Risks

| Risk | Handling |
|---|---|
| The same author writes simulator and detector, so scores flatter the method | Stated in the README; held-out seeds; no simulator constants in the detector |
| 8 GB laptop runs everything | Memory limits per container; results claimed for this machine only |
| Single broker and database | A lost disk loses data. Real deployments need replication |
| Mosquitto keeps its queue in memory between saves | A Mosquitto crash can lose up to one save interval. Listed as a limitation |

## Changes made after measuring

The targets above are unchanged. These parts of the design are not as first written:

| Change | Why |
|---|---|
| Ingest packs up to 100 readings into one RabbitMQ message, waiting at most 10 ms | At 50x, one message per reading was the first bottleneck: readings waited for RabbitMQ to confirm them |
| RabbitMQ queue limits are in bytes, not messages | A message now holds between 1 and 100 readings |
