# Changelog

## 2026-11-07 -- initial build

- `collector.py`: incremental indexer for main and subagent transcripts (including workflow agents under `subagents/workflows/`), live process files, desktop session records, and repo metadata. Usage is deduplicated by `message.id` (records repeat ~2.1x per message).
- `analytics.py`: API-equivalent cost, 5-hour/weekly window estimates with calibration against the app's usage card, session/project/model/subagent/tool/skill rollups, 30-day daily series, and gap-based active time (desktop sessions have no `turn_duration` records).
- `server.py`: stdlib HTTP server on 127.0.0.1 with Host/Origin guards; `/api/state`, `/api/session/<id>`, `/api/open`, `/api/calibrate`, `/api/pin`.
- `static/`: Overview, Sessions, Projects, Models & agents tabs; session detail drawer; light/dark theme.
- Checks run: context % matches the app (52/52); calibrated limit estimates matched the app 21 minutes later (5-hour 34/34, weekly 18/18); security guards return 403/404/400 as intended; no horizontal overflow at 375px.
- Known gaps: usage outside this Mac (claude.ai, phone, cloud) isn't visible, so Fable weekly can't be calibrated today; the 5-hour block start is approximate.

## 2026-12-13 -- Lab floor tab

- New fifth tab, "Lab floor" (`static/floor.js`, SVG, no dependencies): each open session is a robot that walks to the station matching its latest tool (microscope = read/search, bench = edit, sequencer = shell, library = web/skills/MCP, whiteboard = thinking, dispatch desk = delegating, front door = needs you, break room = idle). Tool-to-station table is at the top of `floor.js`.
- Orchestrator/subagent view: running subagents are small bots at their own station, tethered to their parent by a dashed line; a brief packet plays on spawn and a report packet on finish (only on real changes between polls); orchestrators carry an "xN" chip.
- `analytics.py`: sessions gain `subagents_live` (running only, capped at 12, `{id, type, model, first_ts, last_activity}`); subagent rows gain `id`. No existing keys changed.
- `.claude/launch.json`: second config `agent-dash-alt` on port 8799, for when 8765 is taken.
- Checks: no console errors, bots at expected stations with live data, drawer/tip work, loop off on other tabs, no overflow at 375px, light and dark (builder); live render re-checked in the main session on port 8799.
- Not verified: reduced-motion mode, a spawn/report from a real subagent (tested with an injected one), Safari/Firefox, more than 6 bots at one station. Name labels touch slightly when three busy bots share a station.
- Seen in passing: some sessions report context above 100% (e.g. 227k of 200k); the window default in `config.json` is probably too small for those models. Not changed.

## 2026-12-13 -- Lab floor restyle (sci-fi deck)

- Visual-only restyle of the Lab floor (`static/floor.js`, Lab floor block of `static/style.css`); behaviour, station mapping and `analytics.py` unchanged. Always-dark deck with glowing grid, angular bays ("BAY 01 // MICROSCOPE") that light up when occupied, hologram line-art props, hovering drones with a segmented context arc, beam tethers with drifting particles, data-shard packets, HUD callouts, telemetry caption with a live clock.
- Checks: no console errors, bots at the right stations, hover/click, loop off on other tabs, no overflow at 375px, deck dark under both page themes (builder); live render re-checked in the main session.
- Not verified: reduced motion, frame rate under load (not measured), Safari/Firefox, a real subagent spawn/report.
- Known rough edges: bot name labels overlap when three or more share a bay (front door, break room); haiku's amber accent is close to the amber alert colour.
- Pre-restyle copies were left in the session scratchpad only (not durable); the first version is recoverable from nothing in git, since neither version is committed yet.

## 2026-12-13 -- Lab floor label layout

- Bot labels no longer overlap in crowded bays (`static/floor.js`, `static/style.css`): bots spread across the full bay width (one row up to 4 on desktop / 3 at 375px, then two rows), titles are truncated to the space to the nearest neighbour, dense rows drop the project line and stagger titles, hover raises the full title. Bays are slightly taller.
- Fixed: a closing session's bot could stay on the floor when its slot sat exactly at the door's x position.
- Checks (builder, box-intersection test on labels, bots, bay edges): no overlaps with 1/3/5/8 bots plus 3-6 subagents in one bay, at desktop and 375px, and on live data at desktop (22 labels). Main session re-checked the live render: no console errors, labels clean.
- Not verified: live data at 375px, more than 8 bots or ~12 subagents in one bay, Safari/Firefox, reduced motion. Speech callouts can still cover labels briefly.

## 2026-12-14 -- Lab floor rebuilt as an isometric station

- Caleb found the HUD/line-art scene "too simplistic"; three static mockups were made (mockups/, untracked: A isometric station, B mission control, C cross-section habitat; brief in .claude/plans/2026-12-14_lab-floor-mockups.md) and he chose A.
- `static/floor.js` rewritten and the Lab floor block of `static/style.css` replaced: 2.5D isometric station with eight rooms (Microscopy, Fabrication, Compute core, Archive, Holo-planning, Dispatch, Airlock, Charge bay). Behaviour contract unchanged (tool-to-room table, registry by session id, subagents at their own room, hand-offs only on real changes, drawer/tip, loop only while visible). Previous version frozen at .claude/archive/2026-12-14_floor-hud/.
- New: backdrop rendered once to an image; per-room slot allocator with "+N" overflow; bots path through doors and corridors; automatic billboard labels with leader lines that degrade to compact tags when space is short; conduits routed through corridors, one colour and OR-n tag per orchestrator; a needs-you orchestrator stays at the airlock during a spawn; below 900px the scene scales and a session list appears underneath.
- Checks (builder): no console errors; live data 12 sessions in the right rooms; zero label/label and bot/bot box overlaps for 1/3/5/8 bots x 0/3/6 subagents in one room (8+6 overflows to "+2"), 10 busy sessions, and 2 orchestrators with 5 subagents; spawn and report packets follow the conduit; no overflow at 375px; reduced motion places bots without animation. Main session re-checked the live render at 1440px: bots, labels and conduit present, no console errors.
- Frame time (headless Chrome, 10 sessions + 12 subagents): median 16.7 ms, worst 83.3 ms (one frame, believed to be the per-poll relayout, not profiled). Not measured in a visible window on the real GPU.
- Not verified: light page theme around the scene, leader lines can still cross when space is tight, touch on a real device, Safari/Firefox, resize mid-walk.
- Still open from before: many sessions show context at 100% because `context_window_default` (200k) is too small for those models.

## 2026-12-14 -- Lab floor labels on hover

- Caleb found the always-on billboards too crowded. Labels are now hidden by default and a unit's billboard shows only while it is hovered; a "Labels: on hover / always" button in the tab header switches back to the full automatic layout (stored in localStorage `ad.floorLabels`). Room signs, the "!" beacons, OR-n chips and conduits stay visible.
- Checks (main session, live data at 1440px): 0 labels visible in hover mode, billboard and tip appear on hover, toggle shows all 14 and hides them again, no console errors, `node --check static/floor.js`.
