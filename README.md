# RigSignal

**Live demo (recorded, simulated data): https://rigsignal.vercel.app**

RigSignal collects simulated sensor data from 5 pump stations (50 pumps), survives failures without losing readings, tells a bad sensor from a failing pump, and raises a small number of alarms.

It is a portfolio project in Go and Python. **All data is simulated.** Every number below was measured on one laptop (Apple M1, 8 GB, Docker limited to 4 GB) and is generated from files in [`results/`](results).

![The Overview screen: 50 pumps, two with something to check](web/src/assets/app-light.png)

## Results against targets

<!-- targets -->
| Target, set before measuring | Measured |  |
|---|---|---|
| 10,000 readings/s for 5 minutes | 7,337/s over 5 minutes. Held 9,960/s or more in 3 separate minutes | **Missed** |
| 95% of readings stored within 2 s | 8 of 9 one-minute measurements. Worst: 2.2 s | **Missed** |
| 99% of readings stored within 5 s | Worst minute: 3.0 s | Met |
| Nothing lost when RabbitMQ restarts | 0 lost, in a normal restart and a kill | Met |
| At most 0.02 false alarms per pump per day | 0.0027 | Met |
| Find 95% of spikes, stuck and lost sensors | 100% | Met |
| Find 90% of slow drifts | 100% | Met |
| One alarm for a lost station | 1 alarm for 40 silent sensors | Met |
<!-- /targets -->

The short version: no failure I tested lost a reading, and its alarms are few and mostly right. It handles 50 times normal traffic for minutes, but not indefinitely on this laptop.

## Run it

Needs Docker with 4 GB of memory.

```bash
docker compose up --build
```

- **The app: http://localhost:8080**
- Engineering dashboards in Grafana: [pumps](http://localhost:3000/d/pumps) and [pipeline](http://localhost:3000/d/pipeline) (screenshots: [pumps](docs/img/pumps.jpg), [pipeline](docs/img/pipeline.jpg))

The first fault starts about 3 minutes in, then about one every 3 minutes. Slow faults are sped up 20 times. The true fault times are in `runs/live/truth.jsonl`.

**For a demonstration, start with a week of history instead.** This needs an empty database, so run `docker compose down -v` first. That deletes any stored data.

```bash
make demo
```

It loads seven simulated days, with alarms raised by the real detector, then carries on live. Acknowledgements in that week are signed "Simulated operator".

Alarms can also be handled from a terminal:

```bash
docker compose exec detector python -m rigdetect.alarmctl list
```

## The app

| Screen | What it answers |
|---|---|
| Overview | Is anything wrong now, and where? |
| Alarms | What happened, is it the pump or the sensor, and what should I check? Acknowledge and shelve here |
| Pumps | How has this pump behaved, against its own usual range or against another pump? |
| Stations | Is each station connected, and how do its pumps compare? |
| Data health | Can the readings be trusted right now? |
| How well it works | The measured results, including the missed targets |

- **Grey is normal.** Colour appears only for a problem, always with a symbol and a word.
- If data stops, the app says so. A page opened during a database outage shows no values, because they could be old.
- There is no sign-in. The name on an acknowledgement is whatever was typed.
- The browser never changes an alarm itself. The API queues a command, and the detector acts on it.

**Hosted version.** https://rigsignal.vercel.app shows a saved, simulated week. `npm run build:recorded` in `web/` builds the same app on a saved week with no pipeline behind it. It says it is recorded, and acknowledgements stay in the browser tab. [`web/vercel.json`](web/vercel.json) sets it up for Vercel, with `web` as the root folder.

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
  TS --> API["API (Go)"] --> WEB["Web app (React)"]
  PROM --> API
  API -- "acknowledge, shelve" --> TS
```

**No step says "got it" until the next one has the data.** Ingest acknowledges MQTT only after RabbitMQ confirms, and the writer acknowledges RabbitMQ only after the database commit. A crash causes a repeat, not a gap, and repeats are removed by a unique key.

The reasoning, including why MQTT and not Modbus TCP or OPC UA, is in the [design document](docs/DESIGN.md).

## Failure tests

Each test breaks a running pipeline at 2,000 readings/s, then compares the simulator's own record of what it sent with the database, by sequence number.

<!-- loss -->
| Failure | Outage | Sent | Stored | Lost | Dead-lettered |
|---|---|---|---|---|---|
| RabbitMQ restarted normally | 14 s | 89,967 | 89,967 | **0** | 0 |
| RabbitMQ frozen for 2 s, then killed | 23 s | 89,967 | 89,967 | **0** | 0 |
| Database killed, plus 3 bad messages | 12 s | 89,967 | 89,967 | **0** | 3 |
| **Control**: same freeze and kill, confirms off | 23 s | 89,967 | 87,330 | **2,637** | 0 |
<!-- /loss -->

The control run turns confirms off. It loses data, which shows the test can detect loss and that the confirms are what prevent it.

## Detection

Thresholds were tuned on one set of simulated days and scored on others. Every method had the same false-alarm budget: 0.02 per pump per day.

<!-- detection -->
| Fault: found, median delay | Rules | EWMA | CUSUM | Combined |
|---|---|---|---|---|
| Sensor drift | 57/60, 228 min | 60/60, 63 min | 60/60, 79 min | 60/60, 63 min |
| Bearing wear | 60/60, 52 min | 60/60, 34 min | 60/60, 49 min | 60/60, 34 min |
| Impeller wear | 60/60, 293 min | 60/60, 44 min | 60/60, 58 min | 60/60, 44 min |
| Blockage | 60/60, 15 s | 60/60, 76 s | 57/60, 2 min | 60/60, 15 s |
| Sensor spike | 60/60, 1 s | 27/60, 0 s | 27/60, 0 s | 60/60, 1 s |
| Stuck sensor | 60/60, 60 s | 60/60, 60 s | 60/60, 60 s | 60/60, 60 s |
| Lost sensor | 60/60, 14 s | 60/60, 14 s | 60/60, 14 s | 60/60, 14 s |
| Lost station | 60/60, 14 s | 60/60, 14 s | 60/60, 14 s | 60/60, 14 s |
| **False alarms per pump per day** | **0.0** (0 in 750 pump-days) | **0.0027** (2 in 750 pump-days) | **0.0** (0 in 750 pump-days) | **0.0027** (2 in 750 pump-days) |
<!-- /detection -->

**The combined method wins, so that is what runs.** It joins fixed limits and jump checks with EWMA, a running average that notices slow drift.

- **Simple rules were the best single method.** They raised no false alarms and found almost everything, but noticed slow faults hours later.
- **EWMA and CUSUM alone missed more than half of the spikes.** They are built for slow change.
- CUSUM's best setting was at the edge of the range I searched, so it may do better than shown.
- My first scoring run missed the false-alarm target. I fixed a bug, gave it more fault-free days to tune on, and scored again on new, unseen days. The first result is kept in [`detection-first-attempt.json`](results/detection-first-attempt.json).
- "Stuck", "missing" and "impossible value" checks are shared by every method.

**Bad sensor or failing pump?** Verdicts from the combined method on the same faults:

<!-- verdicts -->
| True cause | Equipment | Undetermined | Sensor | Connection | Missed |
|---|---|---|---|---|---|
| Equipment | 180 | 0 | 0 | 0 | 0 |
| Sensor | 0 | 18 | 162 | 0 | 0 |
| Connection | 0 | 0 | 0 | 120 | 0 |
<!-- /verdicts -->

"Undetermined" is deliberate. When vibration alone looks wrong it could be a bad sensor or the first sign of bearing wear, so the system asks for an inspection and doesn't guess.

**Alarm floods.** Losing a station silences 40 sensors and raises one alarm.

## Load test

1x is 200 readings/s from 50 pumps. 50x is 10,000 readings/s from 2,500 pumps. Delay is from the gateway sending a reading to the database committing it, and each figure is the worst of its minutes.

**The first bottleneck was RabbitMQ confirming messages one at a time.** At 50x, readings waiting for a confirm sat at their limit of 10,000 while ingest itself had almost nothing queued. The backlog moved into Mosquitto, which hit its memory limit, and throughput collapsed.

**The fix was to pack up to 100 readings into each message.** "baseline" below is before and "packed" is after.

**What still fails:** at 50x, five minutes is too long. In three long runs it stalled between about 3 and 5 minutes in. By then the laptop was overloaded (load average 28 to 33 on 8 cores, with the simulator alone using over 3) and ingest had stopped keeping up with its MQTT connection. I can't tell which of those causes the other without moving the load generator to a second machine. The disk was also nearly full during the 300 s run in the table. A later run with free space stalled too: [`stall-50x.txt`](results/stall-50x.txt).

<!-- load -->
| Setup | Level | Measured | Sent/s | Stored/s | p50 | p95 | p99 | Most held in Mosquitto | Detector behind |
|---|---|---|---|---|---|---|---|---|---|
| baseline | 1x | 3 x 60 s | 200 | 200 | 124 ms | 3,177 ms | 4,955 ms | 491 | 5 s |
| baseline | 10x | 3 x 60 s | 1,999 | 1,997 | 101 ms | 2,995 ms | 3,453 ms | 5,941 | 5 s |
| baseline | 50x | minute 1 | 9,987 | 4,452 | 22,511 ms | 40,191 ms | 42,847 ms | 400,515 | 8 s |
| baseline | 50x | minute 2 | 10,003 | 662 | 63,519 ms | 94,271 ms | 95,167 ms | 577,320 | 7 s |
| baseline | 50x | minute 3 | 7,794 | 102 | 125,375 ms | 165,503 ms | 165,503 ms | 663,741 | 7 s |
| packed-long | 50x | 300 s | 9,961 | 7,337 | 384 ms | 27,423 ms | 30,799 ms | 323,387 | 7 s |
| packed | 1x | 3 x 60 s | 200 | 200 | 124 ms | 131 ms | 143 ms | 71 | 5 s |
| packed | 10x | 3 x 60 s | 1,999 | 2,002 | 84 ms | 135 ms | 281 ms | 116 | 5 s |
| packed | 50x | 3 x 60 s | 9,995 | 10,029 | 461 ms | 2,191 ms | 3,003 ms | 17,813 | 5 s |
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
| `cmd/`, `internal/` | Go: simulator, ingest, writer, API |
| `web/` | React and TypeScript: the app. Some components adapted from [BoardUI](web/THIRD_PARTY.md) (MIT) |
| `detector/` | Python: detection, alarms, scoring |
| `test/` | Failure, live-versus-offline and load tests |
| `results/` | Raw measurements |
| `docs/` | [Design](docs/DESIGN.md) and the [station outage runbook](docs/RUNBOOK-station-data-stopped.md) |

| Command | What it does |
|---|---|
| `make test` | Unit tests |
| `make test-web` | Browser and accessibility tests. Needs Chrome and Node 24 |
| `make demo` | A week of history, then live |
| `make test-integration` | Failure tests, about 3 minutes |
| `make score` | Tune and score detection, about 11 minutes |
| `make load` | Load test, about 20 minutes. Deletes local data |
| `make report` | Rebuild the tables above |
