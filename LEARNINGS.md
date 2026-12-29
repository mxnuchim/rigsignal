# Learnings

- 2026-12-29 20:28 WAT: Host port 5432 is used by a local Postgres. Map TimescaleDB to 127.0.0.1:55432.
- 2026-12-29 20:28 WAT: No source found for an "80/15/5" alarm priority split in ISA-18.2. Don't cite it.
- 2026-12-29 20:42 WAT: Tag eclipse-mosquitto:2.1.4 does not exist. Images are pinned by digest instead.
- 2026-12-29 20:42 WAT: Mosquitto defaults (20 in flight, 1,000 queued) would drop readings during an outage. Raised in mosquitto.conf; the MQTT handler buffer must stay larger than max_inflight or keep-alives stall.
- 2026-12-29 20:42 WAT: A repeat that arrives before the first copy is confirmed must be forwarded, not dropped. The database key removes it.
- 2026-12-29 21:04 WAT: Six scoring workers each refitting a day of data swapped heavily on 8 GB. Fit the baseline once and share it.
- 2026-12-29 21:04 WAT: Simulated recordings filled the disk to 99%. Scoring now deletes each recording after use.
- 2026-12-29 21:04 WAT: A detector that falls behind must not use the wall clock to decide a sensor is silent, or its own backlog looks like a plant-wide outage. See Assembler.due.
- 2026-12-29 21:04 WAT: "Best setting is at the edge of the grid" means the grid is too narrow. Widen before trusting a comparison.
