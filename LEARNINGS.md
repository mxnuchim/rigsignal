# Learnings

- 2026-12-29 20:28 WAT: Host port 5432 is used by a local Postgres. Map TimescaleDB to 127.0.0.1:55432.
- 2026-12-29 20:28 WAT: No source found for an "80/15/5" alarm priority split in ISA-18.2. Don't cite it.
- 2026-12-29 20:42 WAT: Tag eclipse-mosquitto:2.1.4 does not exist. Images are pinned by digest instead.
- 2026-12-29 20:42 WAT: Mosquitto defaults (20 in flight, 1,000 queued) would drop readings during an outage. Raised in mosquitto.conf; the MQTT handler buffer must stay larger than max_inflight or keep-alives stall.
- 2026-12-29 20:42 WAT: A repeat that arrives before the first copy is confirmed must be forwarded, not dropped. The database key removes it.
