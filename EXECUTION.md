# Execution log

- 2026-12-29 20:28 WAT: Checked machine (M1, 8 GB, Docker 4 GB, 8.8 GB disk free after image pulls). Port 5432 taken, so TimescaleDB uses 55432.
- 2026-12-29 20:28 WAT: git init; pulled base images; wrote docs/DESIGN.md with targets fixed before measurement.
- 2026-12-29 20:42 WAT: Simulator (repeatable by hash), ingest, writer, schema and compose stack built; pipeline ran end to end first time.
- 2026-12-29 20:42 WAT: Loss tests at 2,000 readings/s: graceful 0 lost, SIGKILL 0 lost, database outage 0 lost with exactly 3 bad messages dead-lettered, control (no confirms) 80 lost.
