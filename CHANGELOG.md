# Changelog

## 2026-11-07 -- initial build

- `collector.py`: incremental indexer for main and subagent transcripts (including workflow agents under `subagents/workflows/`), live process files, desktop session records, and repo metadata. Usage is deduplicated by `message.id` (records repeat ~2.1x per message).
- `analytics.py`: API-equivalent cost, 5-hour/weekly window estimates with calibration against the app's usage card, session/project/model/subagent/tool/skill rollups, 30-day daily series, and gap-based active time (desktop sessions have no `turn_duration` records).
- `server.py`: stdlib HTTP server on 127.0.0.1 with Host/Origin guards; `/api/state`, `/api/session/<id>`, `/api/open`, `/api/calibrate`, `/api/pin`.
- `static/`: Overview, Sessions, Projects, Models & agents tabs; session detail drawer; light/dark theme.
- Checks run: context % matches the app (52/52); calibrated limit estimates matched the app 21 minutes later (5-hour 34/34, weekly 18/18); security guards return 403/404/400 as intended; no horizontal overflow at 375px.
- Known gaps: usage outside this Mac (claude.ai, phone, cloud) isn't visible, so Fable weekly can't be calibrated today; the 5-hour block start is approximate.
