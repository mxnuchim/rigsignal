# Execution log

- 2026-12-29 20:28 WAT: Checked machine (M1, 8 GB, Docker 4 GB, 8.8 GB disk free after image pulls). Port 5432 taken, so TimescaleDB uses 55432.
- 2026-12-29 20:28 WAT: git init; pulled base images; wrote docs/DESIGN.md with targets fixed before measurement.
- 2026-12-29 20:42 WAT: Simulator (repeatable by hash), ingest, writer, schema and compose stack built; pipeline ran end to end first time.
- 2026-12-29 20:42 WAT: Loss tests at 2,000 readings/s: graceful 0 lost, SIGKILL 0 lost, database outage 0 lost with exactly 3 bad messages dead-lettered, control (no confirms) 80 lost.
- 2026-12-29 20:49 WAT: Detection engine and alarm logic written, 10 tests pass. Scoring run started.
- 2026-12-29 20:49 WAT: User queued the next phase: product UI overhaul (landing page + web app). Plan it for approval AFTER load test, runbook and README. ui-ux-pro-max skill was already installed; 21st MCP added at user scope.
- 2026-12-29 21:04 WAT: First scoring attempt missed the false-alarm budget for rules and combined (0.038 on held-out seeds). Fixed a level-reset bug after outages, widened the grid, tripled fault-free tuning days, moved to fresh held-out seeds 4001-4005. Kept the first result in results/detection-first-attempt.json.
- 2026-12-29 21:04 WAT: Written, not yet run: live detector, alarmctl, Prometheus rules, Grafana dashboards, load test, runbook, report generator.
- 2026-12-29 21:08 WAT: UI phase research: BoardUI free components are MIT source copies (React 19, Tailwind 4, React Aria); charts, data tables and dashboard blocks are paid Pro. 21st MCP needs the user to sign in via /mcp.
- 2026-12-29 21:48 WAT: Live-versus-offline parity check passed: 7 injected faults, 7 alarms; one lost station raised one alarm.
- 2026-12-29 21:48 WAT: Baseline 50x: 9,987 sent/s but 4,452, 662 and 102 stored/s in three successive minutes. Unconfirmed readings sat at the 10,000 in-flight limit while ingest's own backlog was 8, so RabbitMQ confirms are the first bottleneck. Mosquitto then hit its 256 MB memory limit and throughput collapsed.
- 2026-12-29 21:48 WAT: Fix written: ingest packs up to 100 readings into one RabbitMQ message (PUBLISH_BATCH). Queue limits, alerts and dashboards now use bytes, since messages hold a varying number of readings.
- 2026-12-29 22:54 WAT: Packed messages hold 50x for three separate minutes (at least 9,960 stored/s) but not for five minutes: 7,337/s over 300 s. Stalls start 190 to 290 s in, with ingest behind on its MQTT socket and the laptop overloaded. Reported as missed. Loss tests, 1x and 10x repeated on the final build.
- 2026-12-29 23:05 WAT: Final build checked: Go and Python unit tests, 4 loss tests, live-versus-offline check and a clean default start (healthy in 26 s) all pass. Default run now starts its first fault at 3 minutes. Next: UI overhaul plan for approval, then the interview.
- 2026-12-30 00:06 WAT: UI phase. Go API (cmd/api, internal/api), history loader, recorder, and the React app (web/) with introduction, Overview, Alarms, Pumps, Stations, Data health and results pages.
- 2026-12-30 00:06 WAT: Web checks: 14 unit tests, 18 browser tests (10 are layout, contrast and accessibility scans at 5 widths in both themes) and 2 live tests that compare the screen with the database. All pass.
- 2026-12-30 00:06 WAT: Failure checks by hand: database stopped (page says "Not up to date", fresh page shows no values), all pumps silent, one station silent (one alarm, cleared on return).
- 2026-12-30 00:06 WAT: User created github.com/mxnuchim/rigsignal and asked for a Vercel deployment. Remote added. Nothing pushed yet: the repository is public and commits carry a personal email.
