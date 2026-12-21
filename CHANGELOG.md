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

## 2026-12-14 -- Running subagents dropped off the Lab floor during quiet stretches

- Caleb reported no subagent on the floor while one was running. Cause: `analytics.py` counted a subagent as running only if its transcript had been written in the last 120 s. A subagent writes nothing during a long tool call or a long generation, so it vanished (observed: opus-builder silent for 4 min, `subagents_running` 0, no `finished` flag in its meta file).
- Fix: a subagent with no `finished` flag stays running for up to `subagent_quiet_seconds` (default 1800, optional config key) of silence as long as its parent CLI process is alive; the 120 s rule still applies when the parent is gone. This also changes the `subagents_running` count on the other tabs.
- Check: fresh instance on 8799 reports the running opus-builder in `subagents_live`; floor caption "1 orchestrating 1 subagent", conduit drawn. Not checked: a subagent that is killed without a `finished` flag would linger for up to 30 min while its parent stays open.
- `lab-floor-tab` fast-forward merged into main (b4fdc26).

## 2026-12-14 -- Lab floor units: luminous cores replace the robots

- Caleb chose look A from the agent-look mockups (spec: Decision section of .claude/plans/2026-12-14_agent-look-mockups.md). Each session/subagent is now a floating core of light held by rings, and the FORM says the model family: fable = armillary of three crossed rings + floating crown halo; opus = glass bubble + heavy equatorial band; sonnet = wide flat ring system + moon; haiku = small comet core + one tight ring; gpt = solid cube in a square wire cage on a square floor pad; unknown = grey sphere, dashed ring, "?". Subagents use the same forms smaller (0.68x of a session, less detail). Previous robot version frozen at .claude/archive/2026-12-14_floor-robots/.
- True-size legibility: ring/cage strokes are non-scaling (1.4-3.6 screen px, never hairlines; 1 px only on accent rims), rings are split into back/front halves around the core, idle units keep a light rim so dim haiku/unknown stay visible. In the shrunken narrow scene strokes scale with the unit instead.
- States: working = bob, rings rock/spin, halo pulse; idle = sinks, still, dim core; needs-you = red floor glow, ripple, pillar and "!" beacon; context = arc on the unit's floor ring (amber 65, red 85); moving = glides, body leans into the direction of travel. Units rebuild when a session's family or state changes between polls. Hit box, label anchor and slot-allocator box now follow each family's real height/width.
- Floor-only family lookup adds "gpt" (#a77bff: model contains gpt/codex or matches /^o\d/, and any subagent whose type starts with "codex") and "unknown" (#8a97ab). app.js famOf and analytics.py unchanged. Orchestrator colour #c77dff (too close to gpt violet) replaced by gold #ffd166. Legend shows the six forms as icons.
- Checks (headless Chrome via CDP, own instance on 8812): node --check floor.js/app.js; no console errors in any run; live data 17 units all in the expected rooms, hover billboard + tip, click opens drawer, label toggle 0 -> 17 -> 0 (0 overlaps); injected 6 families x working/idle/needs-you + orchestrator with sonnet/haiku/codex:codex-rescue subagents: 21 units, 0 unit overlaps, no "+N", sessions 36-53 px and subagents 28-31 px tall on screen (mockups/live_cores_families.png, live: mockups/live_cores_live.png); BRIEF/REPORT packets, leave via airlock, idle -> needs-you rebuild, empty state all work; 375 px: no horizontal overflow, list fallback 10 rows; reduced motion: 21/21 units placed, 0 animations, no rAF. Frame time 10 sessions + 12 subagents at 1440: median 16.7 / p95 16.8 / worst 16.8 ms steady and during mass walking (main-thread cost 2.3 ms/frame steady, 3.6 ms during entry). Headless only; not measured on the real GPU or in Safari/Firefox.

## 2026-12-14 -- Context percentages: Fable window was the 200k default

- Caleb felt the context limits were inaccurate. The token count is right (it matches the `preTokens` recorded at each compaction to within about 1%), but Fable sessions had no window configured and fell back to `context_window_default` 200000, so most showed 100-160%.
- Evidence from transcripts (last 30 days): live Fable 5.2 sessions sit at up to 325k without compacting; 9 Fable auto-compactions fired between 201k and 366k; 20 Opus 5.5 auto-compactions (explicit `autoCompactWindow` 400000) fired between 213k and 380k.
- Change: `config.json` `context_windows` now sets claude-fable-5-2 and claude-fable-5-1 to 400000. This is an estimate, not a documented limit; an `autoCompactWindow` in ~/.claude/settings.json still overrides it.
- Caveat: auto-compaction does not fire at a fixed fill level (anywhere from ~50% to ~95% of 400k), so the percentage is "share of the window", not "time until compaction".
- Check: /api/state on 8799 now reports Fable sessions at 35-81% (was 69-163%).

## 2026-12-14 -- Multilayer Lab floor: three mockups (no code change)

- Caleb asked for a layered floor: planning board on top, worker floor in the middle, idle sessions mostly out of view in a basement, and sessions waiting on a background command kept apart from truly idle ones.
- Spec: `.claude/plans/2026-12-14_multilayer-floor-mockups.md` (five areas, 14-session scenario, acceptance list).
- Mockups in `mockups/` (scratch): `multi_A_stacked_decks`, `multi_B_cutaway`, `multi_C_camera_floor`, each `.html` + `.png` + `_basement.png`. All three have a run bay (command + elapsed time, no progress bar) and a collapsed basement strip of 54-62 px that opens on click or `?basement=open`.
- Checked from the screenshots: B is the most legible (cards sit beside their units); A and C put cards on long leader lines; C has cards over the floor and one covered floor label. In all three, opening the basement pushes the planning layer out of view.
- Not built: "waiting on background" is not a dashboard state. Transcripts record `backgroundTaskId` when a background command starts; matching that to completion is untested.
- No pick made yet; nothing in `static/` or the backend changed.
- Decision (Caleb, 2026-12-14): build concept A, stacked decks. Build spec: `.claude/plans/2026-12-14_multilayer-floor-build.md`; build not started.
- Background-run markers found in 60 recent transcripts: start is a user record with `toolUseResult.backgroundTaskId`; finish is that id inside a `<task-notification>` (queue-operation records, and user records with `origin.kind` task-notification). Not yet checked that every finish produces one.

## 2026-12-14 -- Lab floor rebuilt as stacked decks (branch floor-multilayer)

- 4b3619d: `collector.py`/`analytics.py` track open background commands per session and expose `bg_tasks` (`{id, brief, started_ts}`) in `/api/state`; new `bg_task_max_age_seconds` in `config.json`. Start = tool result with `backgroundTaskId`; finish = that id in a task-notification or a TaskStop. In the last 30 days 1 of 38 starts had no finish (transcript ended under a minute after the start).
- 2498874: `static/floor.js` + CSS rewritten: planning deck, worker floor, run bay, airlock, B1 basement strip. Placement rule: needs you -> airlock; busy delegating/thinking -> planning deck; busy on own tools -> worker floor; idle with a background run -> run bay; idle otherwise -> basement. Subagents always on the worker floor.
- Builder-reported checks: 14-session scenario places all 19 units as specified; 25-session stress has no card or unit overlaps and no horizontal scroll at 375 px; live summary counts match an independent count; rAF median 16.7 ms.
- Known gaps: a crowded station packs units small rather than showing "+N"; reduced motion not exercised in a browser; opening the basement hides the planning deck.
- Previous floor archived (untracked) in `.claude/archive/2026-12-14_floor-cores-single-deck/`. Not merged, not pushed.

## 2026-12-21 -- Commit-readiness review, backend hardening, README demo

- Four read-only subagent reviews (backend, frontend, live API, repo hygiene); brief in `.claude/plans/2026-12-21_commit-readiness-review.md`. `bg_tasks` matching held on 30 days of transcripts (329 starts; 2 left open, both older than the age cap). Live API smoke test passed on a private instance.
- `collector.py`: `line_ok()` rejects records whose shapes `ingest_line` cannot handle, with a per-line except as backstop, so one bad transcript line can no longer stall the offset and take down `/api/state` or startup. A transcript that vanishes between stat and open is skipped for that refresh.
- `server.py`: `session_detail` and `/api/calibrate` read the index under `HUB.lock`; POST origin check now needs scheme http and host:port equal to the Host header (was hostname only); negative `Content-Length` returns 400.
- `config.json`: `claude-fable-5-2` priced at $8/$40 per MTok and made the fable family fallback (was costed at the 5.1 price, $10/$50).
- README: Lab floor tab, `bg_tasks` heuristic, demo GIF `docs/lab-floor-demo.gif` (last 19 s of a screen recording, airlock cards and hover tooltips blurred). Raw `*.mov` recordings are gitignored.
- Builder-reported check: 21 of 21 (`check_fixes.py` in the session scratchpad, not kept in the repo).
- Not fixed (frontend review): with the basement open, cards for the off-screen planning deck still take label slots and their leader lines run off the top (`static/floor.js` ~1425-1500); a crowded station shrinks units before showing "+N"; `app.js:132` copy-resume command breaks on a cwd containing an apostrophe. Run bay still not seen with a live background run.
- Demo GIF re-rendered with only the three airlock cards blurred (Caleb: subagent tooltips are fine to show; they cover this repo and a public one).
