# RigSignal

RigSignal collects simulated sensor data from 5 pump stations (50 pumps), survives failures without losing readings, tells a bad sensor from a failing pump, and raises a small number of alarms.

It is a portfolio project in Go and Python. **All data is simulated.** Every number below was measured on one laptop (Apple M1, 8 GB, Docker limited to 4 GB) and is generated from files in [`results/`](results).

![Pumps dashboard](docs/img/pumps.jpg)

## Results against targets

<!-- targets -->
<!-- /targets -->

The short version: it loses nothing, and its alarms are few and mostly right. It handles 50 times normal traffic for minutes, but not indefinitely on this laptop.

## Run it

Needs Docker with 4 GB of memory.

```bash
docker compose up --build
```

- Pumps: http://localhost:3000/d/pumps
- Pipeline: http://localhost:3000/d/pipeline

The default run injects faults quickly so there is something to see within a few minutes. The true fault times are in `runs/live/truth.jsonl`.

See and acknowledge alarms:

```bash
docker compose exec detector python -m rigdetect.alarmctl list
```

## How it works

```mermaid
flowchart LR
  SIM["Simulator (Go)"] -- "MQTT QoS 1" --> MQ["Mosquitto"]
  MQ --> ING["Ingest (Go)<br/>validate, flag, dedupe"]
  ING -- "publisher confirms" --> RMQ{{"RabbitMQ"}}
  RMQ --> WR["Writer (Go)<br/>batch, retry"] --> TS[("TimescaleDB")]
  RMQ --> DET["Detector (Python)<br/>detect, classify, alarm"] --> TS
  WR -- "bad rows" --> DLQ["Dead-letter queue"]
  PROM["Prometheus"] --> GRAF["Grafana"]
  TS --> GRAF
```

**No step says "got it" until the next one has the data.** Ingest acknowledges MQTT only after RabbitMQ confirms, and the writer acknowledges RabbitMQ only after the database commit. A crash causes a repeat, not a gap, and repeats are removed by a unique key.

The reasoning, including why MQTT and not Modbus TCP or OPC UA, is in the [design document](docs/DESIGN.md).

## Failure tests

Each test breaks a running pipeline at 2,000 readings/s, then compares the simulator's own record of what it sent with the database, by sequence number.

<!-- loss -->
<!-- /loss -->

The control run turns confirms off. It loses data, which shows the test can detect loss and that the confirms are what prevent it.

## Detection

Thresholds were tuned on one set of simulated days and scored on others. Every method had the same false-alarm budget: 0.02 per pump per day.

<!-- detection -->
<!-- /detection -->

**The combined method wins, so that is what runs.** It joins fixed limits and jump checks with EWMA, a running average that notices slow drift.

- **Simple rules were the best single method.** They raised no false alarms and found almost everything, but noticed slow faults hours later.
- **EWMA and CUSUM alone missed more than half of the spikes.** They are built for slow change.
- CUSUM's best setting was at the edge of the range I searched, so it may do better than shown.
- My first scoring run missed the false-alarm target. I fixed a bug, gave it more fault-free days to tune on, and scored again on new, unseen days. The first result is kept in [`detection-first-attempt.json`](results/detection-first-attempt.json).
- "Stuck", "missing" and "impossible value" checks are shared by every method.

**Bad sensor or failing pump?** Verdicts from the combined method on the same faults:

<!-- verdicts -->
<!-- /verdicts -->

"Undetermined" is deliberate. When vibration alone looks wrong it could be a bad sensor or the first sign of bearing wear, so the system asks for an inspection and doesn't guess.

**Alarm floods.** Losing a station silences 40 sensors and raises one alarm.

## Load test

1x is 200 readings/s from 50 pumps. 50x is 10,000 readings/s from 2,500 pumps. Delay is from the gateway sending a reading to the database committing it, and each figure is the worst of its minutes.

**The first bottleneck was RabbitMQ confirming messages one at a time.** At 50x, readings waiting for a confirm sat at their limit of 10,000 while ingest itself had almost nothing queued. The backlog moved into Mosquitto, which hit its memory limit, and throughput collapsed.

**The fix was to pack up to 100 readings into each message.** "baseline" below is before and "packed" is after.

**What still fails:** at 50x, five minutes is too long. In three long runs it stalled between about 3 and 5 minutes in. By then the laptop was overloaded (load average 28 to 33 on 8 cores, with the simulator alone using over 3) and ingest had stopped keeping up with its MQTT connection. I can't tell which of those causes the other without moving the load generator to a second machine. The disk was also nearly full during the 300 s run in the table. A later run with free space stalled too: [`stall-50x.txt`](results/stall-50x.txt).

<!-- load -->
<!-- /load -->

## Limitations

- **I wrote both the simulator and the detector.** The scores show the method works on this model of a pump, not on real pumps. Real data has start-ups, valve changes, maintenance and faults nobody planned for.
- Pumps never stop or start. On a real site that is a main cause of false alarms.
- The baseline is learned from one fault-free day. A real one needs months, covering seasons and operating modes.
- One node each of Mosquitto, RabbitMQ and TimescaleDB. A lost disk loses data.
- Mosquitto saves its queue every 10 seconds, so a Mosquitto crash can lose the last few seconds. I did not test this.
- The load generator ran on the same laptop as the pipeline, which had little free memory. Some slow minutes are probably the laptop, but they are reported as measured.
- I used published summaries of ISA-18.2, not the standard itself.

## What a real deployment still needs

**Security.** This stack has none: MQTT accepts anyone, passwords are in `compose.yaml`, and nothing is encrypted. It only listens on this computer. A deployment needs:

- TLS everywhere, and a certificate per gateway so one can be revoked
- Topic permissions, so a station can publish only as itself
- Secrets kept outside the repository, and a login per operator so acknowledgements can be trusted
- Signed images, patching and an audit log

**Separation from control networks.** This system only watches. It must never be a path into the equipment that runs the pumps.

- Follow the zones and conduits idea in IEC 62443. Keep the control network, a buffer zone (DMZ) and the business network apart.
- Put the gateway's broker in the DMZ. Connections go outward from the control side, and nothing reaches back in.
- Where the risk justifies it, use a data diode so data can physically only leave.
- Never use these alarms as a safety function. Trips and shutdowns belong in the safety system.

**Operations.** Replicated brokers and database, tested backups, synchronised clocks on every gateway, an alarm philosophy agreed with operators, and a review of each alarm before it goes live.

## Repository

| Path | What it is |
|---|---|
| `cmd/`, `internal/` | Go: simulator, ingest, writer |
| `detector/` | Python: detection, alarms, scoring |
| `test/` | Failure, live-versus-offline and load tests |
| `results/` | Raw measurements |
| `docs/` | [Design](docs/DESIGN.md) and the [station outage runbook](docs/RUNBOOK-station-data-stopped.md) |

| Command | What it does |
|---|---|
| `make test` | Unit tests |
| `make test-integration` | Failure tests, about 3 minutes |
| `make score` | Tune and score detection, about 11 minutes |
| `make load` | Load test, about 20 minutes. Deletes local data |
| `make report` | Rebuild the tables above |
