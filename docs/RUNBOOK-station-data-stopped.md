# Runbook: data has stopped arriving from station X

**You are here because** a "Station link lost" alarm is open, Prometheus shows `StationSilent`, or a station's charts have gone flat.

**First, tell the control room.** While data is missing nobody can see that station's pumps through this system. They must use local readings until it is back.

Replace `S03` with your station in every command. Run them from the project folder.

## 1. One station, or all of them?

```bash
curl -s localhost:2111/metrics | awk -v now=$(date +%s) '/^station_online/ {print} /^station_last/ {print $1, int(now-$2) " s ago"}'
```

| You see | Go to |
|---|---|
| `S03` alone is `0`, or its last reading alone is over 60 s old | Step 2 |
| Every station is old, or this command fails | Step 4: the fault is ours, not the station's |

## 2. Is the station's link down?

| `station_online` for S03 | Meaning | Do this |
|---|---|---|
| `0` | The gateway lost its connection. The broker sent its last will | Call the site. Check gateway power, then the router or cellular link |
| `1`, but readings are old | The gateway is connected but sending nothing | Step 3 |

## 3. Is anything arriving at the broker?

This listens for 10 seconds:

```bash
docker compose exec mosquitto mosquitto_sub -t 'rigsignal/v1/S03/#' -v -W 10
```

| You see | Meaning | Do this |
|---|---|---|
| Only a `status` line, or nothing | The gateway isn't sending | Site: restart the gateway's polling, then check its link to the instruments |
| Readings, with an old `ts` | The gateway is sending its backlog, or its clock is wrong | Backlog: wait, it catches up. Clock: fix time sync on site |
| Readings, with a current `ts` | The station is fine | Step 4 |

## 4. Where in our pipeline does it stop?

```bash
docker compose ps
docker compose exec rabbitmq rabbitmqctl -q list_queues name messages consumers
curl -s localhost:2111/metrics | grep -E '^ingest_(connected|unconfirmed)'
curl -s localhost:2112/metrics | grep -E '^writer_(connected|db_retries)'
```

| You see | Meaning | Do this |
|---|---|---|
| A service not `Up` | It stopped | `docker compose up -d <service>`, then read `docker compose logs --tail 50 <service>` |
| `ingest_connected{to="rabbitmq"} 0` | RabbitMQ is unreachable. Readings wait in Mosquitto | Restart RabbitMQ. Don't restart Mosquitto: it is holding the data |
| `q.storage` growing, `writer_connected{to="timescaledb"} 0` | The database is down. Readings wait in RabbitMQ | Restore the database. The writer resumes by itself |
| `q.dead` above 0 | Messages were refused | Look at them in the RabbitMQ console before deleting anything |

## 5. Confirm it is fixed

```bash
docker compose exec timescaledb psql -U rig rigsignal -c "SELECT max(ts) AS newest, now() - max(ts) AS age FROM readings JOIN sensors ON id = sensor_id WHERE station = 'S03' AND ts > now() - interval '1 day'"
```

- `age` should be a few seconds and stay there.
- The link alarm clears about 30 seconds after data returns. Acknowledge it: `docker compose exec detector python -m rigdetect.alarmctl ack 'S03#link' --who <name>`
- Gateways send their backlog after a cut, so the gap should fill in. If it doesn't, record the start and end of the gap in the log.

**Escalate** if a station is dark for more than 30 minutes, if two or more stations go at once, or if `mosquitto_sys{name="dropped"}` is above 0, which means readings are being lost.
