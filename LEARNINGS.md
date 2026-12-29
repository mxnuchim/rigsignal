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
- 2026-12-29 21:48 WAT: RabbitMQ cost is per message, not per byte. One reading per message capped confirms below 10,000/s here; pack readings instead of adding publishers.
- 2026-12-29 21:48 WAT: A stack left up by run.py --keep fills the disk at 10,000 readings/s. Always bring it down. Docker returns freed space to macOS only after about 30 s.
- 2026-12-29 21:48 WAT: One unreadable message on q.detect crashed the detector on every redelivery. live.parse now skips and counts bad lines.
- 2026-12-29 21:48 WAT: The load generator was OOM-killed at 50x: 250 stations x 60,000-slot buffers. Now 4,000 slots each.
- 2026-12-29 21:48 WAT: MQTT last wills carry no time. The detector stores the second a station went offline, or alarms are stamped before the outage.
- 2026-12-29 21:48 WAT: Grafana SQL panels need quotes around $__interval and a datasource timeInterval of 1s.
- 2026-12-29 21:48 WAT: In scoring, a median delay of 0 s is falsy in Python and was read as "never found". Compare with None.
- 2026-12-29 22:54 WAT: After packing, a plain SIGKILL rarely caught a message in flight and the control run lost nothing, so its zero proved nothing. The test now freezes RabbitMQ for 2 s first; the control loses 2,637.
- 2026-12-29 22:54 WAT: Mosquitto's save interval and in-flight window are not the cause of the 50x stall. All four settings drained a 200,000 backlog at 13,000/s or more. Look at the receiver's socket queue first: unread data there means the client is slow, not the broker.
