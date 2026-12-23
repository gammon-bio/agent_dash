/* Agent Dash -- "Lab floor" tab, stacked-decks edition (2026-12-14).
   An exploded isometric station in layers, driven only by /api/state (polled by app.js):
     L1 PLANNING DECK   glass plate floating above: planning board + Dispatch
     L2 WORKER FLOOR    the hero plate: Microscope, Bench, Sequencer, Library (subagents + MAIN sessions)
        RUN BAY         wing of the worker plate: idle sessions waiting on a background command
        AIRLOCK         wing of the worker plate: sessions that need you
     B1 BASEMENT        truly idle sessions; a thin strip at the bottom, opened by sliding the scene up
   Every session is a luminous core (form = model family); running subagents are smaller cores on the worker
   floor, tethered to their orchestrator (tethers from the deck drop through a port and run along corridors).
   A unit changing layer rides the lift shaft. BRIEF / REPORT packets fire only on real changes between polls.

   DOM:  #floor > .flx-stage (fixed aspect, overflow hidden) > .flx-world (slides up to reveal B1)
                    > <img> static backdrop (built once per size)  > <svg> ambient lights  > <svg> dynamic
   Uses app.js globals at call time: STATE, esc, shortModel, ago, doingText, showTip, hideTip. */
(function () {
  "use strict";

  // ======================= where each session goes (spec Part 2; first match wins) =======================
  //  1. needs_action set                                                   -> AIRLOCK
  //  2. busy, latest activity is a delegating tool (Agent/Workflow/SendMessage) -> PLANNING DECK, Dispatch
  //  3. busy, plain text / thinking / task-list tools, or an unknown tool  -> PLANNING DECK, planning board
  //  4. busy, its own tool work                                            -> WORKER FLOOR at the tool's station
  //  5. idle and bg_tasks non-empty                                        -> RUN BAY
  //  6. idle otherwise                                                     -> BASEMENT
  //  Running subagents (subagents_live) are always on the WORKER FLOOR at their own station.
  function placeSession(s) {
    if (s.needs_action) return "airlock";
    if (s.status === "busy") return stationFor(s.last_activity && s.last_activity.text);
    if (Array.isArray(s.bg_tasks) && s.bg_tasks.length) return "runbay";
    return "basement";
  }
  // tool name -> station (spec: "the existing tool -> station map"). Unknown tools and plain text -> planning.
  const TOOL_STATION = {
    exec_command: "sequencer", shell: "sequencer", shell_command: "sequencer", local_shell_call: "sequencer",
    write_stdin: "sequencer", apply_patch: "bench", read_file: "microscope", list_dir: "microscope",
    grep_files: "microscope", tool_search_call: "microscope", web_search_call: "library", web_search: "library",
    spawn_agent: "dispatch", send_input: "dispatch", wait_agent: "dispatch", close_agent: "dispatch",
    Read: "microscope", Grep: "microscope", Glob: "microscope", LS: "microscope", NotebookRead: "microscope",
    ToolSearch: "microscope", LSP: "microscope",
    Edit: "bench", Write: "bench", MultiEdit: "bench", NotebookEdit: "bench",
    Bash: "sequencer", BashOutput: "sequencer", KillShell: "sequencer", KillBash: "sequencer", Monitor: "sequencer",
    PowerShell: "sequencer", TaskOutput: "sequencer", TaskStop: "sequencer",
    WebSearch: "library", WebFetch: "library", Skill: "library", ReadMcpResourceTool: "library",
    ListMcpResourcesTool: "library", SlashCommand: "library",
    TodoWrite: "planning", TaskCreate: "planning", TaskUpdate: "planning", TaskList: "planning",
    TaskGet: "planning", EnterPlanMode: "planning", ExitPlanMode: "planning", AskUserQuestion: "planning",
    Agent: "dispatch", Task: "dispatch", Workflow: "dispatch", SendMessage: "dispatch", TeamCreate: "dispatch",
  };
  const AREAS = {
    planning: { layer: "deck", label: "Planning board", hint: "thinking / planning" },
    dispatch: { layer: "deck", label: "Dispatch", hint: "delegating" },
    microscope: { layer: "floor", label: "Microscope", hint: "read / search" },
    bench: { layer: "floor", label: "Bench", hint: "edit / write" },
    sequencer: { layer: "floor", label: "Sequencer", hint: "shell commands" },
    library: { layer: "floor", label: "Library", hint: "web / skills / MCP" },
    runbay: { layer: "runbay", label: "Run bay", hint: "background runs" },
    airlock: { layer: "airlock", label: "Airlock", hint: "needs you" },
    basement: { layer: "basement", label: "Basement", hint: "dormant" },
  };
  const FLOOR_ST = new Set(["microscope", "bench", "sequencer", "library"]);
  const GRAPH_AREAS = new Set(["microscope", "bench", "sequencer", "library", "airlock", "runbay"]);
  const ALLOC_ORDER = ["airlock", "runbay", "dispatch", "planning", "microscope", "bench", "sequencer", "library"];
  const MAX_MINIS = 12;
  const NARROW_PX = 700;
  // the scene is always dark, so it uses the dark-theme family colours directly
  const MODEL = { fable: "#199e70", opus: "#3987e5", sonnet: "#d95926", haiku: "#c98500", gpt: "#a77bff", unknown: "#8a97ab" };
  const FAMS = ["fable", "opus", "sonnet", "haiku", "gpt", "unknown"];
  const NEED = "#ff4d6d", IDLE = "#7d8aa0", ACCENT = "#58c8ff";
  // run bay accent: the amber already used for "running" lights (the mockup's #9d8cff read as the gpt violet)
  const RUN = "#ffb347";
  const OR_COLS = ["#3ee8ff", "#ffd166", "#9be15d", "#ff7ab6", "#7aa2ff", "#5eead4"];
  const F_SANS = '-apple-system, "SF Pro Text", "Helvetica Neue", Arial, sans-serif';
  const F_MONO = '"SF Mono", Menlo, Consolas, monospace';
  const SVGNS = "http://www.w3.org/2000/svg";
  const RM = matchMedia("(prefers-reduced-motion: reduce)");

  function toolOf(text) {
    if (!text) return null;
    const head = String(text).split(":")[0].trim();
    if (head.includes(" · ") || head.startsWith("mcp__")) return "mcp";
    return /^[A-Za-z][A-Za-z0-9_]*$/.test(head) ? head : null;
  }
  function stationFor(text) {
    const t = toolOf(text);
    if (t === "mcp") return "library";
    return Object.prototype.hasOwnProperty.call(TOOL_STATION, t) ? TOOL_STATION[t] : "planning";
  }
  const trunc = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1).trimEnd() + "..." : s; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeIO = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const easeBack = (u) => { const c = 1.7; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };
  const projName = (p) => (p || "").split("/").filter(Boolean).pop() || "";
  const ctxShow = (p) => (p == null ? null : Math.round(clamp(p, 0, 100)));
  const gaugeCol = (p) => (p >= 85 ? "#ff5d73" : p >= 65 ? "#ffb347" : "#5fe0b0");
  function famKey(model, type) {
    if (type && /^codex/i.test(String(type))) return "gpt";
    const m = String(model || "").toLowerCase();
    for (const f of ["fable", "opus", "sonnet", "haiku"]) if (m.includes(f)) return f;
    if (m.includes("gpt") || m.includes("codex") || /^o\d/.test(m)) return "gpt";
    return "unknown";
  }
  const famCol = (model, generic, type) => (generic ? MODEL.unknown : MODEL[famKey(model, type)]);
  const idleText = (s) => (s.last_ts ? "idle " + String(ago(s.last_ts)).replace(/ ago$/, "") : "idle");
  function fmtElapsed(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 3600) return Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s";
    if (sec < 86400) return Math.floor(sec / 3600) + "h " + String(Math.floor((sec % 3600) / 60)).padStart(2, "0") + "m";
    return Math.floor(sec / 86400) + "d " + Math.floor((sec % 86400) / 3600) + "h";
  }
  function fmtChip(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 3600) return String(Math.floor(sec / 60)).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
    if (sec < 86400) return Math.floor(sec / 3600) + "h" + String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    return Math.floor(sec / 86400) + "d" + Math.floor((sec % 86400) / 3600) + "h";
  }
  const bgOf = (s) => (Array.isArray(s.bg_tasks) ? s.bg_tasks : []);
  const bgElapsed = (s) => { const t = bgOf(s)[0]; return t && t.started_ts ? Date.now() / 1000 - t.started_ts : null; };

  function hex2rgb(h) { h = h.replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.substr(i, 2), 16)); }
  function rgb2hex(r) { return "#" + r.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join(""); }
  function shade(h, f) { const r = hex2rgb(h); return f >= 1 ? rgb2hex(r.map((v) => v + (255 - v) * (f - 1))) : rgb2hex(r.map((v) => v * f)); }
  function rgba(h, a) { const r = hex2rgb(h); return `rgba(${r[0]},${r[1]},${r[2]},${a})`; }
  function mix(a, b, t) { const x = hex2rgb(a), y = hex2rgb(b); return rgb2hex(x.map((v, i) => v + (y[i] - v) * t)); }
  const dimCol = (c) => mix(c, "#3a4456", 0.45);

  function el(tag, attrs, parent) {
    const n = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function txt(parent, x, y, s, attrs) { const t = el("text", Object.assign({ x, y }, attrs || {}), parent); t.textContent = s; return t; }

  const mctx = document.createElement("canvas").getContext("2d");
  const FONT = {
    title: `600 12.5px ${F_SANS}`, sub: `500 10px ${F_SANS}`, mono: `500 10px ${F_MONO}`, chip: `800 8.5px ${F_SANS}`,
    type: `700 11px ${F_SANS}`, small: `600 11px ${F_SANS}`, smono: `500 9.5px ${F_MONO}`, big: `800 13px ${F_SANS}`,
    strip: `800 13px ${F_SANS}`, stripSub: `500 9.5px ${F_SANS}`, btn: `800 10.5px ${F_SANS}`, cellT: `700 11.5px ${F_SANS}`,
  };
  const twCache = new Map();
  function tw(s, font) {
    const k = font + "|" + s;
    let v = twCache.get(k);
    if (v == null) { mctx.font = font; v = mctx.measureText(s).width; if (twCache.size > 4000) twCache.clear(); twCache.set(k, v); }
    return v;
  }
  function fitPx(s, maxPx, font) {
    s = String(s ?? "").replace(/\s+/g, " ").trim();
    if (maxPx <= 0) return "";
    if (tw(s, font) <= maxPx) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tw(s.slice(0, mid).trimEnd() + "...", font) <= maxPx) lo = mid; else hi = mid - 1; }
    return lo > 0 ? s.slice(0, lo).trimEnd() + "..." : "...";
  }

  // ======================= geometry (world units; one isometric frame for the stacked plates) =======================
  const DECKZ = 8, RBZ = 1.4;
  const WX0 = -0.4, WX1 = 26.4, WY0 = -2.2, WY1 = 14.4; // worker plate
  const DX0 = 4, DX1 = 18.4, DY0 = -9, DY1 = -1.2; // planning deck (z = DECKZ)
  const RX0 = 27.6, RX1 = 35.2, RY0 = -0.2, RY1 = 8.2; // run bay wing (z = RBZ)
  const AX0 = 12, AX1 = 22.4, AY0 = 15.3, AY1 = 20.6; // airlock wing (z = 0)
  const SHAFT = [-1.7, -1.7]; // lift shaft column (deck -> floor -> basement)
  const RAIL_Y = -1.5; // drop rail on the floor under the deck's front edge
  const PORTS = [5.6, 8.6, 11.6, 14.6, 17.4]; // drop ports (deck front edge, straight above the rail)
  // run-bay docks (one session each; more -> "+N"), on an anti-diagonal so neighbours sit side by side on screen;
  // each dock is cabled to a machine on the back wall
  const DOCKS = [[28.7, 7.1], [30.3, 5.5], [31.9, 3.9], [33.5, 2.3]];
  const MACH_X = [28.65, 30.55, 32.45, 34.3];
  const ROOMS = {
    microscope: { x0: 0.4, y0: 0.3, x1: 12.6, y1: 6.6, hullX: 1 },
    bench: { x0: 0.4, y0: 7.4, x1: 12.6, y1: 13.7, hullX: 1 },
    sequencer: { x0: 13.4, y0: 0.3, x1: 25.6, y1: 6.6 },
    library: { x0: 13.4, y0: 7.4, x1: 25.6, y1: 13.7, dx: 4.6 },
  };
  // slot zones: candidate grid inside x0..x1 / y0..y1 (plane z) minus keep-outs (equipment, floor decals)
  const ZONES = {
    planning: { z: DECKZ, x0: 5.4, x1: 10.4, y0: -8.6, y1: -2.5, anchor: [7.8, -5.2], keep: [] },
    dispatch: { z: DECKZ, x0: 10.8, x1: 18.0, y0: -8.6, y1: -2.5, anchor: [13.6, -4.6], keep: [[10.2, -9, 13.8, -7.2], [14.5, -8.6, 16.8, -6.1]] },
    microscope: { z: 0, x0: 0.4, x1: 12.6, y0: 0.3, y1: 6.6, anchor: [6.4, 4.4], keep: [[0.3, 0.3, 1.9, 3.4], [2.4, 0.4, 7.4, 2.7], [8.2, 0.4, 12.3, 2.2], [0.3, 5.3, 6.0, 6.7]] },
    bench: { z: 0, x0: 0.4, x1: 12.6, y0: 7.4, y1: 13.7, anchor: [6.6, 11.0], keep: [[0.8, 7.4, 12.4, 9.4], [10.9, 11.9, 12.6, 13.7], [0.3, 12.4, 5.2, 13.8]] },
    sequencer: { z: 0, x0: 13.4, x1: 25.6, y0: 0.3, y1: 6.6, anchor: [18.8, 4.6], keep: [[13.7, 0.3, 24.4, 2.2], [20.5, 3.2, 23.5, 4.7], [24.0, 4.6, 25.6, 6.3], [13.3, 5.3, 19.2, 6.7]] },
    library: { z: 0, x0: 13.4, x1: 25.6, y0: 7.4, y1: 13.7, anchor: [19.6, 11.0], keep: [[13.8, 7.4, 23.6, 9.2], [22.8, 10.1, 25.1, 12.4], [14.7, 11.5, 17.0, 13.3], [17.8, 12.4, 24.0, 13.8]] },
    airlock: { z: 0, x0: 12.6, x1: 22.2, y0: 15.5, y1: 20.4, anchor: [17.8, 17.8], keep: [[11.9, 15.2, 13.5, 20.7], [13.2, 19.0, 19.0, 20.7]] },
    runbay: { z: RBZ },
  };
  // floor corridors: centre lines; nodes are intersections, area entries and the lift/ports
  const LIFT_NODE = [0.3, RAIL_Y];
  const ENTRY = { // from inside an area out to its corridor node (world points, z per point)
    microscope: { pts: [[6.5, 6.2, 0], [6.5, 6.6, 0]], node: [6.5, 7] },
    bench: { pts: [[6.5, 7.8, 0], [6.5, 7.4, 0]], node: [6.5, 7] },
    sequencer: { pts: [[19.5, 6.2, 0], [19.5, 6.6, 0]], node: [19.5, 7] },
    library: { pts: [[19.5, 7.8, 0], [19.5, 7.4, 0]], node: [19.5, 7] },
    airlock: { pts: [[17.2, 16.0, 0], [17.2, 15.3, 0]], node: [17.2, 14.9] },
    runbay: { pts: [[28.2, 3.5, RBZ], [27.6, 3.5, RBZ], [26.4, 3.5, 0]], node: [26, 3.5] },
  };
  const LINES = { v: [[13, RAIL_Y, 14.9], [26, RAIL_Y, 7]], h: [[RAIL_Y, LIFT_NODE[0], 26], [7, 6.5, 26], [14.9, 13, 17.2]] };
  const NODES = []; let DIST = null, NEXT = null;
  const nodeIdx = new Map();
  (function buildGraph() {
    const key = (x, y) => x.toFixed(2) + "," + y.toFixed(2);
    const node = (x, y) => { const k = key(x, y); if (!nodeIdx.has(k)) { nodeIdx.set(k, NODES.length); NODES.push({ x, y, v: false, h: false }); } return nodeIdx.get(k); };
    const pts = [LIFT_NODE, ...PORTS.map((x) => [x, RAIL_Y]), ...Object.values(ENTRY).map((e) => e.node)];
    for (const [x, a, b] of LINES.v) { pts.push([x, a], [x, b]); for (const [y, c, d] of LINES.h) if (y >= a && y <= b && x >= c && x <= d) pts.push([x, y]); }
    for (const [y, a, b] of LINES.h) pts.push([a, y], [b, y]);
    for (const p of pts) node(p[0], p[1]);
    const N = NODES.length;
    DIST = Array.from({ length: N }, () => new Array(N).fill(Infinity));
    NEXT = Array.from({ length: N }, () => new Array(N).fill(-1));
    for (let i = 0; i < N; i++) { DIST[i][i] = 0; NEXT[i][i] = i; }
    const link = (ids, axis) => {
      ids.sort((a, b) => (axis === "v" ? NODES[a].y - NODES[b].y : NODES[a].x - NODES[b].x));
      for (let j = 0; j + 1 < ids.length; j++) {
        const a = ids[j], b = ids[j + 1], d = Math.abs(NODES[a].x - NODES[b].x) + Math.abs(NODES[a].y - NODES[b].y);
        if (d < DIST[a][b]) { DIST[a][b] = DIST[b][a] = d; NEXT[a][b] = b; NEXT[b][a] = a; }
      }
    };
    for (const [x, a, b] of LINES.v) { const ids = NODES.map((n, i) => i).filter((i) => Math.abs(NODES[i].x - x) < 1e-6 && NODES[i].y >= a - 1e-6 && NODES[i].y <= b + 1e-6); ids.forEach((i) => (NODES[i].v = true)); link(ids, "v"); }
    for (const [y, a, b] of LINES.h) { const ids = NODES.map((n, i) => i).filter((i) => Math.abs(NODES[i].y - y) < 1e-6 && NODES[i].x >= a - 1e-6 && NODES[i].x <= b + 1e-6); ids.forEach((i) => (NODES[i].h = true)); link(ids, "h"); }
    for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (DIST[i][k] + DIST[k][j] < DIST[i][j]) { DIST[i][j] = DIST[i][k] + DIST[k][j]; NEXT[i][j] = NEXT[i][k]; }
  })();
  const nodeAt = (p) => nodeIdx.get(p[0].toFixed(2) + "," + p[1].toFixed(2));
  function graphPath(a, b) { const out = [a]; let i = a, guard = 0; if (NEXT[a][b] < 0) return [a, b]; while (i !== b && guard++ < 64) { i = NEXT[i][b]; out.push(i); } return out; }

  // ======================= layout / projection =======================
  let LAY = null;
  function makeLayout(cw, nDorm, availH) {
    const W = Math.round(clamp(cw, NARROW_PX, 2400));
    const colW = Math.round(clamp(W * 0.19, 210, 300));
    // scale: fill the width between the card columns, but keep the whole scene (strip included) in the viewport
    const S = clamp(Math.min((W - 2 * colW - 48) / 43.6, (availH - 90) / 37.2), 9, 24);
    const CX = 0.8660254 * S, HY = 0.5 * S;
    const OX = Math.round(W / 2 - 10.3 * CX);
    const OY = Math.round(16 + 14.4 * S);
    const STRIP = 56;
    const H = Math.round(OY + 22.8 * S + 18 + STRIP);
    // basement cells ("pods"): one row while they fit, shrinking to cellMin; then wrap
    const bm = 24, cellMin = 210, cellMax = 290, cellH = 60, gapY = 10;
    const availW = W - 2 * bm, n = Math.max(1, nDorm);
    const colsMax = Math.max(1, Math.floor(availW / cellMin));
    const cols = Math.min(n, colsMax);
    const cellW = Math.min(cellMax, Math.floor(availW / cols));
    const maxRows = Math.max(1, Math.floor((H - STRIP - 110) / (cellH + gapY)));
    const rows = Math.min(Math.ceil(n / cols), maxRows);
    const BH = Math.max(250, 84 + rows * (cellH + gapY) + 14);
    const SLIDE = Math.min(BH, H - STRIP - 6);
    const L = { W, H, BH, HT: H + BH, S, CX, HY, OX, OY, STRIP, colW, k0: S / 19, SLIDE,
      cells: { x0: bm + Math.floor((availW - cols * cellW) / 2), y0: H + 84, cols, rows, cellW, cellH, gapY, cap: cols * maxRows } };
    L.key = [W, Math.round(S * 100), cols, rows].join("|");
    return L;
  }
  const P = (x, y, z = 0) => [LAY.OX + (x - y) * LAY.CX, LAY.OY + (x + y) * LAY.HY - z * LAY.S];
  const pts = (a) => a.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
  const qX = (x, ya, yb, za, zb) => [P(x, ya, za), P(x, yb, za), P(x, yb, zb), P(x, ya, zb)];
  const qY = (y, xa, xb, za, zb) => [P(xa, y, za), P(xb, y, za), P(xb, y, zb), P(xa, y, zb)];
  const qZ = (z, xa, ya, xb, yb) => [P(xa, ya, z), P(xb, ya, z), P(xb, yb, z), P(xa, yb, z)];
  const RX = (r) => r * 1.2247 * LAY.S, RY = (r) => r * 0.7071 * LAY.S;
  const n2 = (v) => (Math.round(v * 100) / 100).toString();
  // fixed screen points of the lift
  const shaftX = () => P(SHAFT[0], SHAFT[1], 0)[0];
  const SP = {
    top: () => P(SHAFT[0], SHAFT[1], DECKZ + 1.3), deck: () => P(SHAFT[0], SHAFT[1], DECKZ), floor: () => P(SHAFT[0], SHAFT[1], 0),
    catwalk: () => P(4.6, SHAFT[1], DECKZ), lf: () => P(LIFT_NODE[0], LIFT_NODE[1], 0), base: () => [shaftX(), LAY.H + 44],
  };

  // ======================= static backdrop (drawn once per size into an <img>) =======================
  let sdefs = null, gradCache = {};
  const poly = (g, q, fill, extra) => el("polygon", Object.assign({ points: pts(q), fill }, extra || {}), g);
  const line3 = (g, a, b, attrs) => { const p = P(...a), q = P(...b); return el("line", Object.assign({ x1: n2(p[0]), y1: n2(p[1]), x2: n2(q[0]), y2: n2(q[1]) }, attrs), g); };
  function gradH(col) {
    const id = "gh" + col.replace("#", ""); if (gradCache[id]) return id; gradCache[id] = 1;
    const g = el("linearGradient", { id, x1: 0, x2: 1, y1: 0, y2: 0 }, sdefs);
    [[0, shade(col, 0.7)], [0.35, shade(col, 1.25)], [0.6, shade(col, 0.9)], [1, shade(col, 0.45)]].forEach(([o, c]) => el("stop", { offset: o, "stop-color": c }, g));
    return id;
  }
  function gradR(col, a) {
    const id = "gr" + col.replace("#", "") + String(a).replace(".", ""); if (gradCache[id]) return id; gradCache[id] = 1;
    const g = el("radialGradient", { id }, sdefs);
    el("stop", { offset: 0, "stop-color": col, "stop-opacity": a }, g); el("stop", { offset: 0.45, "stop-color": col, "stop-opacity": a * 0.35 }, g); el("stop", { offset: 1, "stop-color": col, "stop-opacity": 0 }, g);
    return id;
  }
  function box(g, x, y, z, w, d, h, col, o = {}) {
    const top = o.top || shade(col, 1.28), left = o.left || shade(col, 0.82), right = o.right || shade(col, 0.58);
    const sk = o.stroke || "rgba(160,200,255,0.10)";
    poly(g, qY(y + d, x, x + w, z, z + h), left, { stroke: sk, "stroke-width": 0.6 });
    poly(g, qX(x + w, y, y + d, z, z + h), right, { stroke: sk, "stroke-width": 0.6 });
    poly(g, qZ(z + h, x, y, x + w, y + d), top, { stroke: o.edge || "rgba(190,220,255,0.22)", "stroke-width": 0.7 });
  }
  function cyl(g, x, y, z, r, h, col, o = {}) {
    const S = LAY.S, [cx, cy] = P(x, y, z), top = cy - h * S, rx = RX(r), ry = RY(r);
    el("ellipse", { cx, cy, rx, ry, fill: shade(col, 0.5) }, g);
    el("rect", { x: cx - rx, y: top, width: 2 * rx, height: h * S, fill: `url(#${gradH(col)})` }, g);
    el("ellipse", { cx, cy: top, rx, ry, fill: o.top || shade(col, 1.3), stroke: o.edge || "rgba(200,230,255,.25)", "stroke-width": 0.7 }, g);
    return [cx, top];
  }
  const pool = (g, x, y, z, r, col, a) => { const [cx, cy] = P(x, y, z); return el("ellipse", { cx, cy, rx: RX(r), ry: RY(r), fill: `url(#${gradR(col, a)})` }, g); };
  function floorText(g, x, y, z, s, size, fill, weight, ls, op) {
    const [sx, sy] = P(x, y, z);
    return txt(g, 0, 0, s, { transform: `matrix(0.866,0.5,-0.866,0.5,${n2(sx)},${n2(sy)})`, fill, "font-size": n2(size), "font-weight": weight || 800, "letter-spacing": ls || 2, opacity: op || 0.85, "font-family": F_SANS });
  }
  function wallTextY(g, x, y, z, s, size, fill) { const [sx, sy] = P(x, y, z); return txt(g, 0, 0, s, { transform: `matrix(0.866,0.5,0,1,${n2(sx)},${n2(sy)})`, fill, "font-size": n2(size), "font-weight": 700, "letter-spacing": 1.5, "font-family": F_SANS }); }
  function wallTextX(g, x, y, z, s, size, fill) { const [sx, sy] = P(x, y, z); return txt(g, 0, 0, s, { transform: `matrix(0.866,-0.5,0,1,${n2(sx)},${n2(sy)})`, fill, "font-size": n2(size), "font-weight": 800, "letter-spacing": 1.5, "font-family": F_SANS }); }
  function screenY(g, y, xa, xb, za, zb, col, op) { poly(g, qY(y, xa - 0.08, xb + 0.08, za - 0.08, zb + 0.08), "#0a0f18"); return poly(g, qY(y, xa, xb, za, zb), col, { opacity: op || 0.9, filter: "url(#glowS)" }); }
  function screenX(g, x, ya, yb, za, zb, col, op) { poly(g, qX(x, ya - 0.08, yb + 0.08, za - 0.08, zb + 0.08), "#0a0f18"); return poly(g, qX(x, ya, yb, za, zb), col, { opacity: op || 0.9, filter: "url(#glowS)" }); }
  function linesY(g, y, xa, xb, za, zb, col, n) { for (let i = 0; i < n; i++) { const z = zb - 0.22 - (i * (zb - za - 0.3)) / n; const len = (0.35 + ((i * 37) % 50) / 80) * (xb - xa - 0.3); line3(g, [xa + 0.15, y, z], [xa + 0.15 + len, y, z], { stroke: col, "stroke-width": 1, opacity: 0.85 }); } }

  function buildStatic(root, amb) {
    gradCache = {};
    const S = LAY.S, K = S / 20, W = LAY.W, HT = LAY.HT, H = LAY.H;
    sdefs = el("defs", {}, root);
    sdefs.innerHTML =
      `<filter id="glowS" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur in="SourceGraphic" stdDeviation="1.1" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
      `<filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur in="SourceGraphic" stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
      `<filter id="blur6" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>` +
      `<pattern id="grate" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#0e141d"/><path d="M0 3H6M3 0V6" stroke="#18212d" stroke-width="1"/></pattern>` +
      `<pattern id="grateB" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#0a0e15"/><path d="M0 3H6M3 0V6" stroke="#121924" stroke-width="1"/></pattern>` +
      `<pattern id="stripes" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#1a1408"/><rect width="4" height="8" fill="#e0a21a"/></pattern>` +
      `<pattern id="stripesR" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#1d0a10"/><rect width="4" height="8" fill="#ff4d6d"/></pattern>` +
      `<linearGradient id="sky" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#070b16"/><stop offset=".55" stop-color="#0a1222"/><stop offset="1" stop-color="#04060b"/></linearGradient>` +
      `<linearGradient id="window" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#050a18"/><stop offset="1" stop-color="#0d1d3a"/></linearGradient>` +
      `<linearGradient id="shaftG" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#58c8ff" stop-opacity=".05"/><stop offset=".3" stop-color="#58c8ff" stop-opacity=".22"/><stop offset=".55" stop-color="#bfe9ff" stop-opacity=".08"/><stop offset="1" stop-color="#58c8ff" stop-opacity=".16"/></linearGradient>` +
      `<linearGradient id="cone" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#7fd6ff" stop-opacity=".32"/><stop offset="1" stop-color="#7fd6ff" stop-opacity="0"/></linearGradient>` +
      `<linearGradient id="deckGlass" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#16324c" stop-opacity=".9"/><stop offset=".5" stop-color="#0d1f33" stop-opacity=".86"/><stop offset="1" stop-color="#0a1626" stop-opacity=".9"/></linearGradient>` +
      `<linearGradient id="baseG" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#05080f"/><stop offset="1" stop-color="#070b14"/></linearGradient>`;
    const ambG = {};
    Object.keys(AREAS).forEach((k) => { ambG[k] = el("g", { class: "flx-amb-room", "data-room": k }, amb); });
    const ambOn = el("g", { class: "flx-amb-room on" }, amb);

    // sky + stars (upper view) and the dark basement below the fold
    el("rect", { x: 0, y: 0, width: W, height: H, fill: "url(#sky)" }, root);
    let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < Math.round((W * H) / 5400); i++) {
      const x = rnd() * W, y = rnd() * H, r = rnd() < 0.92 ? rnd() * 0.9 + 0.2 : rnd() * 1.4 + 0.8;
      el("circle", { cx: n2(x), cy: n2(y), r: n2(r), fill: "#cfe3ff", opacity: (0.12 + rnd() * 0.5).toFixed(2) }, root);
    }
    el("ellipse", { cx: W * 0.18, cy: H * 0.28, rx: W * 0.3, ry: H * 0.26, fill: `url(#${gradR("#2a3f8f", 0.2)})` }, root);
    el("ellipse", { cx: W * 0.83, cy: H * 0.8, rx: W * 0.32, ry: H * 0.3, fill: `url(#${gradR("#3a2f8f", 0.12)})` }, root);
    el("ellipse", { cx: LAY.OX + 10 * LAY.CX, cy: LAY.OY + 6 * S, rx: 30 * LAY.CX, ry: 13 * S, fill: `url(#${gradR("#1d4f8a", 0.24)})` }, root);
    basementBackdrop(root, K);
    liftShaft(root, K);
    workerPlate(root, K);
    for (const k of ["microscope", "bench", "sequencer", "library"]) { const g = el("g", {}, root); drawRoom(k, g, K); EQUIP[k](g, ambG[k], K); }
    airlock(root, ambG.airlock, K);
    runBay(root, ambG.runbay, K);
    deck(root, ambG, K);
    // occasional blinking hull lights (always on)
    for (let i = 1; i < 26; i += 2.2) { const a = P(i, WY1, -0.5); el("circle", { cx: n2(a[0]), cy: n2(a[1]), r: 1.5, fill: "#6fd3ff", class: (i | 0) % 2 ? "flx-blink" : "flx-blink d2" }, ambOn); }
    for (let i = -1; i < 14; i += 2.2) { const b = P(WX1, i, -0.5); el("circle", { cx: n2(b[0]), cy: n2(b[1]), r: 1.5, fill: "#6fd3ff", class: (i | 0) % 2 ? "flx-blink d3" : "flx-blink" }, ambOn); }
    return ambG;
  }
  function basementBackdrop(root, K) {
    const W = LAY.W, H = LAY.H, BH = LAY.BH;
    el("rect", { x: 0, y: H, width: W, height: BH, fill: "url(#baseG)" }, root);
    // back wall with dim windows and strip lights, then the floor grating
    el("rect", { x: 0, y: H, width: W, height: 62, fill: "#0d1420" }, root);
    el("rect", { x: 12, y: H + 14, width: W - 24, height: 26, rx: 2, fill: "url(#window)", stroke: "#22324a" }, root);
    for (let x = 40; x < W - 20; x += 90) el("line", { x1: x, y1: H + 14, x2: x, y2: H + 40, stroke: "#22324a", "stroke-width": 2 }, root);
    for (let x = 30; x < W - 20; x += 160) el("rect", { x, y: H + 50, width: 70, height: 2, fill: "#58c8ff", opacity: 0.3 }, root);
    el("rect", { x: 0, y: H + 62, width: W, height: BH - 62, fill: "url(#grateB)" }, root);
    el("line", { x1: 0, y1: H + 62, x2: W, y2: H + 62, stroke: "#22324a", "stroke-width": 1.2 }, root);
    txt(root, W - 24, H + 32, "B1  //  BASEMENT -- DORMANT PODS", { "text-anchor": "end", "font-size": 9, "font-weight": 800, "letter-spacing": 2.5, fill: "#4f6f92", "font-family": F_SANS });
  }
  function liftShaft(root, K) {
    const top = SP.top(), bot = SP.base(), sx = top[0], w = 19 * K;
    const g = el("g", {}, root);
    el("rect", { x: sx - w, y: top[1], width: 2 * w, height: bot[1] + 30 - top[1], fill: "url(#shaftG)", stroke: "rgba(127,214,255,.35)", "stroke-width": 1 }, g);
    for (let y = top[1] + 14; y < bot[1] + 20; y += 26) el("line", { x1: sx - w, y1: y, x2: sx + w, y2: y + 8, stroke: "rgba(127,214,255,.12)", "stroke-width": 1 }, g);
    [-1, 1].forEach((sg) => el("line", { x1: sx + sg * (w - 5), y1: top[1], x2: sx + sg * (w - 5), y2: bot[1] + 30, stroke: "#58c8ff", "stroke-width": 1, opacity: 0.35 }, g));
    el("ellipse", { cx: sx, cy: top[1], rx: w + 3, ry: 6 * K, fill: "#1c2a3d", stroke: "#7fd6ff", "stroke-width": 1.2 }, g);
    txt(g, sx, top[1] - 10, "LIFT", { "font-size": 8, "font-weight": 800, "letter-spacing": 2, fill: "#7fd6ff", "text-anchor": "middle", "font-family": F_SANS });
    // landings: catwalk to the deck, stub to the floor rail, platform in the basement
    poly(g, [P(SHAFT[0] + 0.4, SHAFT[1] - 0.4, DECKZ), P(DX0 + 0.4, SHAFT[1] - 0.4, DECKZ), P(DX0 + 0.4, SHAFT[1] + 0.4, DECKZ), P(SHAFT[0] + 0.4, SHAFT[1] + 0.4, DECKZ)], "#1d2b3e", { stroke: "#4f86a8", "stroke-width": 0.8 });
    poly(g, [P(SHAFT[0] + 0.4, SHAFT[1] - 0.3, 0), P(WX0 + 0.1, SHAFT[1] - 0.3, 0), P(WX0 + 0.1, SHAFT[1] + 0.5, 0), P(SHAFT[0] + 0.4, SHAFT[1] + 0.5, 0)], "#1d2b3e", { stroke: "#4f86a8", "stroke-width": 0.8 });
    const b = SP.base();
    el("ellipse", { cx: b[0], cy: b[1] + 8, rx: w + 14, ry: 7, fill: "#162233", stroke: "#3c6f99", "stroke-width": 1 }, g);
  }
  function workerPlate(root, K) {
    const g = el("g", {}, root);
    poly(root, [P(WX0 + 2, WY0 + 2, -6), P(WX1 + 2, WY0 + 2, -6), P(WX1 + 2, WY1 + 2, -6), P(WX0 + 2, WY1 + 2, -6)], "#000", { opacity: 0.35, filter: "url(#blur6)" });
    poly(g, [P(WX0, WY1, 0), P(WX1, WY1, 0), P(WX1 - 1.6, WY1 - 1.6, -2.6), P(WX0 + 1.6, WY1 - 1.6, -2.6)], "#121a27", { stroke: "#1d2a3c" });
    poly(g, [P(WX1, WY0, 0), P(WX1, WY1, 0), P(WX1 - 1.6, WY1 - 1.6, -2.6), P(WX1 - 1.6, WY0 + 1.6, -2.6)], "#0b111b", { stroke: "#1a2535" });
    poly(g, qY(WY1, WX0, WX1, -1, 0), "#1a2434", { stroke: "#2a3a52", "stroke-width": 0.8 });
    poly(g, qX(WX1, WY0, WY1, -1, 0), "#101825", { stroke: "#22324a", "stroke-width": 0.8 });
    for (let i = 4; i < 26; i += 5) line3(g, [i, WY1, 0], [i, WY1, -1], { stroke: "#0a0f17", "stroke-width": 1 });
    poly(g, qZ(0, WX0, WY0, WX1, WY1), "url(#grate)", { stroke: "#2b3d58", "stroke-width": 1.2 });
    // drop rail strip along the back edge, where tethers from the deck land
    poly(g, qZ(0.01, WX0, WY0, WX1, -0.05), "rgba(25,158,112,.07)", { stroke: "rgba(95,224,176,.25)", "stroke-width": 0.8 });
    // corridor guide lines (the routes units and tethers follow)
    const dash = { stroke: "#2b4a6e", "stroke-width": 0.8, "stroke-dasharray": "6 6" };
    for (const [x, a, b] of LINES.v) line3(g, [x, a, 0.01], [x, b, 0.01], dash);
    for (const [y, a, b] of LINES.h) line3(g, [a, y, 0.01], [b, y, 0.01], dash);
    // left hull wall with windows (x = WX0)
    box(g, WX0 - 0.35, WY0, 0, 0.35, WY1 - WY0, 3.2, "#243246", { top: "#3a4c66" });
    poly(g, qX(WX0 + 0.01, WY0 + 0.6, WY1 - 0.6, 1.35, 2.75), "url(#window)", { stroke: "#3d5878", "stroke-width": 1 });
    for (let i = 0; i < 30; i++) { const a = P(WX0 + 0.02, WY0 + 0.8 + ((i * 7.3) % 14.6), 1.45 + ((i * 3.7) % 1.2)); el("circle", { cx: n2(a[0]), cy: n2(a[1]), r: 0.7, fill: "#cfe3ff", opacity: 0.65 }, g); }
    for (let j = WY0 + 3; j < WY1 - 0.6; j += 3) line3(g, [WX0 + 0.02, j, 1.35], [WX0 + 0.02, j, 2.75], { stroke: "#3d5878", "stroke-width": 1.6 });
    // back rail: posts + glowing handrail, open to the deck above
    for (let x = WX0 + 0.4; x < WX1; x += 2.2) line3(g, [x, WY0, 0], [x, WY0, 0.8], { stroke: "#4f6a8c", "stroke-width": 1.2 });
    line3(g, [WX0, WY0, 0.8], [WX1, WY0, 0.8], { stroke: "#7fd6ff", "stroke-width": 1.3, opacity: 0.7, filter: "url(#glowS)" });
    el("polyline", { points: pts([P(WX0, WY1, 0), P(WX1, WY1, 0), P(WX1, WY0, 0)]), fill: "none", stroke: "#3fa6e8", "stroke-width": 1.6, opacity: 0.85, filter: "url(#glowS)" }, g);
    // floor ports under the deck's drop ports
    PORTS.forEach((x) => { const f = P(x, RAIL_Y, 0.02); el("ellipse", { cx: f[0], cy: f[1], rx: RX(0.45), ry: RY(0.45), fill: "#04140e", stroke: "#5fe0b0", "stroke-width": 1.2, filter: "url(#glowS)" }, g); });
    floorText(g, 18.8, -0.35, 0.02, "L2  WORKER FLOOR", 9 * K, "#5fe0b0", 800, 2.2, 0.85);
  }
  function drawRoom(k, g, K) {
    const r = ROOMS[k], { x0, y0, x1, y1 } = r, z = 0.015;
    poly(g, qZ(z, x0, y0, x1, y1), "#152030", { opacity: 0.92 });
    for (let i = x0 + 2; i < x1; i += 2) line3(g, [i, y0, z], [i, y1, z], { stroke: "#22304a", "stroke-width": 0.6 });
    for (let j = y0 + 2; j < y1; j += 2) line3(g, [x0, j, z], [x1, j, z], { stroke: "#22304a", "stroke-width": 0.6 });
    el("polyline", { points: pts([P(x0, y1, z), P(x1, y1, z), P(x1, y0, z)]), fill: "none", stroke: ACCENT, "stroke-width": 1.3, opacity: 0.75, filter: "url(#glowS)" }, g);
    const GH = 1.7, e = ENTRY[k], doorX = e.pts[0][0], backDoor = y0 > 7; // bottom rooms open their back wall to the corridor
    if (!r.hullX) { poly(g, qX(x0, y0, y1, z, GH), "rgba(120,200,255,0.05)", { stroke: "rgba(140,210,255,0.22)", "stroke-width": 0.6 }); line3(g, [x0, y0, GH], [x0, y1, GH], { stroke: "#9fdcff", "stroke-width": 1.1, opacity: 0.5 }); }
    const segs = backDoor ? [[x0, doorX - 0.9], [doorX + 0.9, x1]] : [[x0, x1]];
    for (const [a, b] of segs) { poly(g, qY(y0, a, b, z, GH), "rgba(120,200,255,0.05)", { stroke: "rgba(140,210,255,0.22)", "stroke-width": 0.6 }); line3(g, [a, y0, GH], [b, y0, GH], { stroke: "#9fdcff", "stroke-width": 1.1, opacity: 0.5 }); }
    for (let i = x0 + 2.4; i < x1; i += 2.4) if (!backDoor || Math.abs(i - doorX) > 0.9) line3(g, [i, y0, z], [i, y0, GH], { stroke: "rgba(160,220,255,.22)", "stroke-width": 0.8 });
    // door thresholds
    const dy = backDoor ? y0 : y1;
    line3(g, [doorX - 0.8, dy, z + 0.01], [doorX + 0.8, dy, z + 0.01], { stroke: "#9fe7ff", "stroke-width": 2.4, opacity: 0.85, filter: "url(#glowS)" });
    const dx = r.dx || 0.5;
    floorText(g, x0 + dx, y1 - 0.75, z, AREAS[k].label.toUpperCase(), 11 * K, "#7fd6ff", 800, 2.5, 0.9);
    floorText(g, x0 + dx, y1 - 0.15, z, AREAS[k].hint.toUpperCase(), 7.5 * K, "#4f86a8", 600, 1.6, 0.95);
  }
  const EQUIP = {};
  EQUIP.microscope = (g, a, K) => {
    box(g, 0.5, 0.8, 0, 1.1, 2.3, 2.8, "#2a3b52", { top: "#3f5574" });
    screenX(g, 1.61, 1.0, 2.9, 0.4, 2.6, "#0d2a3d", 0.95);
    for (let s = 0; s < 4; s++) for (let c = 0; c < 4; c++) { const p = P(1.62, 1.25 + c * 0.42, 0.7 + s * 0.5); el("circle", { cx: p[0], cy: p[1], r: 1.2, fill: ["#58c8ff", "#c98500", "#ff6fa0"][(s + c) % 3], opacity: 0.8 }, g); }
    box(g, 2.6, 0.7, 0, 4.4, 1.6, 1.1, "#26364c", { top: "#d6dfea", edge: "rgba(255,255,255,.35)" });
    const mx = 4.6, my = 1.3, mz = 1.1;
    pool(g, mx + 0.6, my + 2.0, 0, 2.6, "#58c8ff", 0.38);
    box(g, mx - 0.5, my - 0.4, mz, 1.6, 1.0, 0.3, "#3b4d66", { top: "#5b7192" });
    box(g, mx - 0.3, my - 0.3, mz + 0.3, 0.45, 0.45, 1.9, "#4e6380", { top: "#6c84a6" });
    box(g, mx - 0.3, my - 0.3, mz + 1.9, 1.3, 0.45, 0.32, "#5a7090", { top: "#7f98bb" });
    cyl(g, mx + 0.75, my - 0.1, mz + 1.3, 0.17, 0.6, "#9fb3cc");
    box(g, mx + 0.1, my - 0.4, mz + 0.72, 1.1, 0.95, 0.12, "#2c3c52", { top: "#4c6280" });
    const hs = P(mx + 0.7, my + 0.1, mz + 3.0), sp = P(mx + 0.7, my + 0.1, mz + 0.86);
    el("path", { d: `M${sp[0] - 3} ${sp[1]} L${hs[0] - 20 * K} ${hs[1] + 6 * K} L${hs[0] + 20 * K} ${hs[1] + 6 * K} L${sp[0] + 3} ${sp[1]} Z`, fill: "#58c8ff", opacity: 0.1 }, g);
    const hg = el("g", { class: "flx-holo" }, a);
    el("ellipse", { cx: hs[0], cy: hs[1], rx: 20 * K, ry: 9 * K, fill: "rgba(88,200,255,.12)", stroke: "#8fe1ff", "stroke-width": 1 }, hg);
    [[-11, -1, 6, 3], [0, 2, 8, 3.2], [10, -2, 5.5, 2.6]].forEach(([dx, dy, rx, ry], i) => { const cx = hs[0] + dx * K, cy = hs[1] + dy * K; el("ellipse", { cx, cy, rx: rx * K, ry: ry * K, fill: "rgba(255,111,160,.25)", stroke: "#ff8fb8", "stroke-width": 0.8, transform: `rotate(${-12 + i * 9} ${n2(cx)} ${n2(cy)})` }, hg); });
    box(g, 2.8, 0.8, 1.1, 1.3, 0.22, 1.0, "#1b2533");
    screenY(g, 1.03, 2.9, 4.0, 1.2, 2.0, "#0f3550", 1);
    box(g, 8.4, 0.7, 0, 3.6, 1.3, 1.05, "#25354b", { top: "#33465f" });
    box(g, 8.7, 0.75, 1.05, 3.0, 0.24, 1.25, "#1b2533");
    screenY(g, 1.0, 8.8, 11.6, 1.15, 2.2, "#0d2335", 1);
    for (let r = 0; r < 5; r++) for (let c = 0; c < 4; c++) line3(g, [8.95 + c * 0.68, 1.01, 2.05 - r * 0.19], [9.45 + c * 0.68, 1.01, 2.05 - r * 0.19], { stroke: r === 0 ? "#ffd28a" : "#9fd2ff", "stroke-width": 1, opacity: r === 0 ? 0.95 : 0.6 });
  };
  EQUIP.bench = (g, a, K) => {
    [[1.0, 7.6], [8.8, 12.2]].forEach(([x0, x1]) => {
      box(g, x0, 7.7, 0, x1 - x0, 1.35, 1.1, "#2a394e", { top: "#55677f" });
      poly(g, qY(7.65, x0 + 0.1, x1 - 0.1, 1.1, 2.45), "#17212f", { stroke: "#33465f" });
      for (let x = x0 + 0.4; x < x1 - 0.2; x += 0.8) { const p = P(x, 7.66, 2.05); el("line", { x1: p[0], y1: p[1], x2: p[0], y2: p[1] + (7 + ((x * 10) | 0) % 3 * 2) * K, stroke: "#93a6bf", "stroke-width": 1.3 }, g); }
    });
    const pp = P(2.8, 8.4, 1.1);
    pool(g, 2.8, 9.2, 0, 2.4, "#ff9a5c", 0.32);
    box(g, 2.3, 7.95, 1.1, 1.1, 0.8, 0.45, "#3a2a20", { top: "#ff9a5c", left: "#7a3c18", right: "#4a2410", edge: "#ffc49a" });
    const base = P(5.0, 8.3, 1.1); cyl(g, 5.0, 8.3, 1.1, 0.4, 0.28, "#c9d6e6");
    const j1 = [base[0], base[1] - 20 * K], j2 = [base[0] - 20 * K, base[1] - 32 * K], tip = [pp[0] + 4 * K, pp[1] - 13 * K];
    el("polyline", { points: pts([[base[0], base[1] - 5], j1, j2, tip]), fill: "none", stroke: "#e4ebf3", "stroke-width": 4.5 * K, "stroke-linejoin": "round", "stroke-linecap": "round" }, g);
    [j1, j2].forEach((j) => el("circle", { cx: j[0], cy: j[1], r: 3.3 * K, fill: "#d95926", stroke: "#2a1a10" }, g));
    el("circle", { cx: tip[0], cy: tip[1] + 2, r: 2.3, fill: "#fff6d6", class: "flx-pulse fast" }, a);
    for (let i = 0; i < 6; i++) el("line", { x1: tip[0], y1: tip[1] + 3, x2: tip[0] + Math.cos(i) * 8 * K, y2: tip[1] + (7 + Math.sin(i * 1.7) * 5) * K, stroke: "#ffd28a", "stroke-width": 0.8, class: "flx-blink d" + (i % 4) }, a);
    box(g, 10.4, 7.8, 1.1, 1.4, 0.22, 1.0, "#1b2533"); screenY(g, 8.03, 10.5, 11.7, 1.2, 2.0, "#14263a", 1); linesY(g, 8.04, 10.5, 11.7, 1.2, 2.0, "#ffb38a", 4);
    box(g, 5.9, 7.8, 1.1, 1.3, 0.22, 0.95, "#1b2533"); screenY(g, 8.03, 6.0, 7.1, 1.2, 1.95, "#14263a", 1); linesY(g, 8.04, 6.0, 7.1, 1.2, 1.95, "#9fd2ff", 3);
    box(g, 11.2, 12.2, 0, 1.1, 1.1, 0.75, "#3a3424", { top: "#5c5236" });
  };
  EQUIP.sequencer = (g, a, K) => {
    [[13.9, 15.9], [16.1, 18.1], [19.9, 21.9], [22.1, 24.1]].forEach(([x0, x1], k) => {
      pool(g, (x0 + x1) / 2, 2.6, 0, 1.3, "#2f7fd1", 0.22);
      box(g, x0, 0.5, 0, x1 - x0, 1.4, 3.6, "#1d2a3d", { top: "#33465f", left: "#16212f" });
      for (let s = 0; s < 9; s++) {
        const z = 0.35 + s * 0.36; line3(g, [x0 + 0.2, 1.91, z], [x0 + 1.4, 1.91, z], { stroke: "#0b1119", "stroke-width": 3 });
        for (let c = 0; c < 4; c++) {
          const p = P(x0 + 0.3 + c * 0.27, 1.92, z), col = (s + c + k) % 5 === 0 ? "#ffb347" : (s * c + k) % 3 === 0 ? "#58c8ff" : "#5fe0a0";
          const blink = (s + c * 2 + k) % 3 === 0;
          el("circle", { cx: n2(p[0]), cy: n2(p[1]), r: 0.9, fill: col, class: blink ? "flx-blink d" + ((s + c) % 4) : null, opacity: blink ? null : 0.75 }, blink ? a : g);
        }
      }
    });
    const c1 = P(14, 1.1, 3.6), c2 = P(19, 1.1, 4.4), c3 = P(24, 1.1, 3.6);
    el("path", { d: `M${n2(c1[0])} ${n2(c1[1])} Q${n2(c2[0])} ${n2(c2[1])} ${n2(c3[0])} ${n2(c3[1])}`, fill: "none", stroke: "#c45a2c", "stroke-width": 1.5, opacity: 0.8 }, g);
    box(g, 20.8, 3.5, 0, 2.4, 0.9, 1.05, "#25354b");
    screenY(g, 4.41, 20.95, 23.05, 0.25, 0.95, "#06130c", 1); linesY(g, 4.42, 20.95, 23.05, 0.25, 0.95, "#5fe0a0", 4);
    cyl(g, 24.8, 5.4, 0, 0.65, 2.3, "#3a5068");
    const ct = P(24.8, 5.4, 1.15); el("rect", { x: ct[0] - 3, y: ct[1] - 11 * K, width: 6, height: 20 * K, rx: 2, fill: "#58c8ff", class: "flx-pulse" }, a);
  };
  EQUIP.library = (g, a, K) => {
    for (let k = 0; k < 3; k++) {
      const x = 14.0 + k * 3.2; box(g, x, 7.6, 0, 2.8, 1.25, 3.3, "#22324a", { top: "#3a4e6c" });
      for (let s = 0; s < 5; s++) for (let c = 0; c < 6; c++) {
        const col = ["#2f7fd1", "#58c8ff", "#c98500", "#1f8f69", "#6c7cff"][(k * 7 + s * 3 + c) % 5], on = (s * 6 + c + k) % 9 === 0;
        poly(on ? a : g, qY(8.86, x + 0.17 + c * 0.42, x + 0.47 + c * 0.42, 0.35 + s * 0.58, 0.78 + s * 0.58), col, { opacity: (s + c + k) % 4 === 0 ? 0.3 : 0.85, class: on ? "flx-blink d" + ((s + c) % 4) : null });
      }
    }
    const gx = 23.9, gy = 11.2;
    cyl(g, gx, gy, 0, 0.85, 0.45, "#2a3a52", { top: "#45618a" }); pool(g, gx, gy, 0, 2.6, "#58c8ff", 0.4);
    const c = P(gx, gy, 2.0), R = 15 * K, glob = el("g", { class: "flx-holo" }, a);
    el("circle", { cx: c[0], cy: c[1], r: R, fill: "rgba(88,200,255,.10)", stroke: "#7fd6ff", "stroke-width": 1 }, glob);
    [0.35, 0.7].forEach((f) => el("ellipse", { cx: c[0], cy: c[1], rx: R * f, ry: R, fill: "none", stroke: "#7fd6ff", "stroke-width": 0.7, opacity: 0.8 }, glob));
    [-0.47, 0, 0.47].forEach((d) => el("ellipse", { cx: c[0], cy: c[1] + d * R, rx: R * Math.sqrt(1 - d * d), ry: 3 * K, fill: "none", stroke: "#7fd6ff", "stroke-width": 0.6, opacity: 0.7 }, glob));
    box(g, 15.0, 11.8, 0, 1.7, 1.1, 0.95, "#25344a"); screenY(g, 12.91, 15.15, 16.55, 0.25, 0.85, "#d95926", 0.55); linesY(g, 12.92, 15.15, 16.55, 0.25, 0.85, "#ffd2b8", 3);
  };
  function runBay(root, a, K) {
    const g = el("g", {}, root);
    [[RX0 + 0.4, RY1 - 0.4], [RX1 - 0.4, RY1 - 0.4], [RX1 - 0.4, RY0 + 0.4]].forEach(([x, y]) => box(g, x - 0.15, y - 0.15, -1.4, 0.3, 0.3, RBZ + 1.0, "#1a2434"));
    // ramp from the worker floor
    poly(g, [P(WX1, 2.4, 0), P(RX0, 2.4, RBZ), P(RX0, 4.6, RBZ), P(WX1, 4.6, 0)], "#1b2638", { stroke: "#4f6a8c", "stroke-width": 0.8 });
    for (let t = 0.15; t < 1; t += 0.17) { const x = WX1 + (RX0 - WX1) * t, z = RBZ * t; line3(g, [x, 2.4, z], [x, 4.6, z], { stroke: "#2c3c55", "stroke-width": 1 }); }
    line3(g, [WX1, 4.6, 0.7], [RX0, 4.6, RBZ + 0.7], { stroke: RUN, "stroke-width": 1.1, opacity: 0.55 });
    // slab
    poly(g, qY(RY1, RX0, RX1, RBZ - 0.55, RBZ), "#211c14", { stroke: "#5a4626", "stroke-width": 0.8 });
    poly(g, qX(RX1, RY0, RY1, RBZ - 0.55, RBZ), "#17130d", { stroke: "#4a3a20", "stroke-width": 0.8 });
    poly(g, qZ(RBZ, RX0, RY0, RX1, RY1), "url(#grate)", { stroke: "#5a4626", "stroke-width": 1 });
    poly(g, qZ(RBZ + 0.01, RX0, RY0, RX1, RY1), rgba(RUN, 0.06));
    el("polyline", { points: pts([P(RX0, RY1, RBZ), P(RX1, RY1, RBZ), P(RX1, RY0, RBZ)]), fill: "none", stroke: RUN, "stroke-width": 1.6, opacity: 0.85, filter: "url(#glowS)" }, g);
    poly(g, qY(RY0, RX0, RX1, RBZ, RBZ + 2.2), rgba(RUN, 0.05), { stroke: rgba(RUN, 0.3), "stroke-width": 0.6 });
    poly(g, qX(RX0, RY0, RY1, RBZ, RBZ + 1.2), rgba(RUN, 0.04), { stroke: rgba(RUN, 0.3), "stroke-width": 0.6 });
    line3(g, [RX0, RY0, RBZ + 2.2], [RX1, RY0, RBZ + 2.2], { stroke: "#ffd9a0", "stroke-width": 1, opacity: 0.5 });
    floorText(g, RX0 + 0.5, RY1 - 0.75, RBZ + 0.01, "RUN BAY", 10 * K, "#ffd9a0", 800, 2.5, 0.9);
    floorText(g, RX0 + 0.5, RY1 - 0.15, RBZ + 0.01, "BACKGROUND RUNS", 7 * K, "#b98a4a", 600, 1.6, 0.95);
    // docking machines: one per slot, each with a chamber window and a slowly turning rotor
    MACH_X.forEach((mxc, i) => {
      const mx = mxc - 0.75, my = 0.15, [dx, dy] = DOCKS[i];
      line3(g, [mxc, my + 1.4, RBZ + 0.02], [mxc, dy, RBZ + 0.02], { stroke: "#5a4626", "stroke-width": 2.2 });
      line3(g, [mxc, dy, RBZ + 0.02], [dx, dy, RBZ + 0.02], { stroke: "#5a4626", "stroke-width": 2.2 });
      line3(g, [mxc, my + 1.4, RBZ + 0.03], [mxc, dy, RBZ + 0.03], { stroke: RUN, "stroke-width": 0.8, opacity: 0.45 });
      line3(g, [mxc, dy, RBZ + 0.03], [dx, dy, RBZ + 0.03], { stroke: RUN, "stroke-width": 0.8, opacity: 0.45 });
      pool(g, mxc, 2.2, RBZ, 1.2, RUN, 0.16);
      box(g, mx, my, RBZ, 1.5, 1.4, 2.9, "#2a2418", { top: "#4a3f2a", left: "#231d13", right: "#18140d" });
      screenY(g, my + 1.41, mx + 0.2, mx + 1.3, RBZ + 0.9, RBZ + 2.5, "#1e1408", 1);
      const wc = P(mx + 0.75, my + 1.42, RBZ + 1.7), rr = 9 * K;
      el("ellipse", { cx: wc[0], cy: wc[1], rx: rr, ry: rr * 1.12, fill: rgba(RUN, 0.14), stroke: "#ffd9a0", "stroke-width": 1, class: "flx-pulse slow" }, a);
      const sg = el("g", { class: "flx-rotor", style: `transform-origin:${n2(wc[0])}px ${n2(wc[1])}px` }, a);
      for (let k = 0; k < 6; k++) { const t = (k * Math.PI) / 3; el("line", { x1: wc[0], y1: wc[1], x2: wc[0] + Math.cos(t) * rr * 0.8, y2: wc[1] + Math.sin(t) * rr * 0.9, stroke: "#ffe6c2", "stroke-width": 1.3, opacity: 0.8 }, sg); }
      el("circle", { cx: wc[0], cy: wc[1], r: 2.4, fill: "#fff3df" }, g);
      pool(g, dx, dy, RBZ, 1.5, RUN, 0.2);
      cyl(g, dx, dy, RBZ, 0.9, 0.14, "#2f2818", { top: "#4a3f2a", edge: "#ffd9a0" });
      const ring = P(dx, dy, RBZ + 0.15);
      el("ellipse", { cx: ring[0], cy: ring[1], rx: RX(0.85), ry: RY(0.85), fill: "none", stroke: RUN, "stroke-width": 1.4, "stroke-dasharray": "5 4", class: "flx-pulse slow" }, a);
      const lab = P(mx + 0.05, my + 1.42, RBZ + 2.65);
      txt(g, 0, 0, "D" + (i + 1), { transform: `matrix(0.866,0.5,0,1,${n2(lab[0])},${n2(lab[1])})`, "font-size": 7, "font-weight": 800, fill: "#b98a4a", "font-family": F_MONO });
    });
  }
  function airlock(root, a, K) {
    const g = el("g", {}, root);
    poly(g, qZ(0, 14.8, WY1, 19.6, AY0), "#1c1820", { stroke: "#5a3242", "stroke-width": 0.8 });
    for (let x = 15.1; x < 19.6; x += 0.7) line3(g, [x, WY1, 0.01], [x, AY0, 0.01], { stroke: "#2a1d26", "stroke-width": 1 });
    poly(g, [P(AX0, AY1, 0), P(AX1, AY1, 0), P(AX1 - 1, AY1 - 1, -1.8), P(AX0 + 1, AY1 - 1, -1.8)], "#1a1219", { stroke: "#3a2230" });
    poly(g, qY(AY1, AX0, AX1, -0.8, 0), "#2a1720", { stroke: "#5a2a3a", "stroke-width": 0.8 });
    poly(g, qX(AX1, AY0, AY1, -0.8, 0), "#1d1118", { stroke: "#4a2232", "stroke-width": 0.8 });
    poly(g, qZ(0, AX0, AY0, AX1, AY1), "#1c1820", { stroke: "#4a2a38" });
    for (let i = AX0 + 1.5; i < AX1; i += 1.5) line3(g, [i, AY0, 0.01], [i, AY1, 0.01], { stroke: "#2a1f2a", "stroke-width": 0.6 });
    pool(g, (AX0 + AX1) / 2, (AY0 + AY1) / 2, 0, 5.4, NEED, 0.3);
    poly(g, qZ(0.02, AX0, AY1 - 0.55, AX1, AY1), "url(#stripes)", { opacity: 0.6 });
    poly(g, qZ(0.02, AX1 - 0.55, AY0, AX1, AY1 - 0.55), "url(#stripes)", { opacity: 0.6 });
    el("polyline", { points: pts([P(AX0, AY1, 0), P(AX1, AY1, 0), P(AX1, AY0, 0)]), fill: "none", stroke: NEED, "stroke-width": 1.8, opacity: 0.95, filter: "url(#glowS)" }, g);
    const hy0 = 16.2, hy1 = 19.6;
    box(g, AX0 - 0.6, hy0 - 0.6, 0, 0.6, 0.6, 3.6, "#3a3540", { top: "#5a5262" });
    box(g, AX0 - 0.6, hy1, 0, 0.6, 0.6, 3.6, "#3a3540", { top: "#5a5262" });
    box(g, AX0 - 0.6, hy0 - 0.6, 3.6, 0.6, hy1 - hy0 + 1.2, 0.5, "#3a3540", { top: "#5a5262" });
    poly(g, qX(AX0 - 0.05, hy0, hy1, 0, 3.6), "url(#stripesR)", { opacity: 0.85 });
    poly(g, qX(AX0 - 0.03, hy0 + 0.3, hy1 - 0.3, 0.25, 3.35), "#141820", { stroke: "#5a5262" });
    const s0 = P(AX0 - 0.02, (hy0 + hy1) / 2, 0.3), s1 = P(AX0 - 0.02, (hy0 + hy1) / 2, 3.3);
    el("line", { x1: s0[0], y1: s0[1], x2: s1[0], y2: s1[1], stroke: NEED, "stroke-width": 1.5, class: "flx-pulse fast" }, a);
    wallTextX(g, AX0 - 0.02, hy1 - 0.5, 2.4, "HOLD", 9 * K, "#ff8fa3");
    [hy0 - 0.3, hy1 + 0.3].forEach((by) => { const b = P(AX0 - 0.3, by, 4.4); const bg = el("g", { class: "flx-pulse fast alarm" }, a); el("circle", { cx: b[0], cy: b[1], r: 13 * K, fill: NEED, opacity: 0.25 }, bg); el("circle", { cx: b[0], cy: b[1], r: 3.2, fill: "#ff9aac" }, bg); });
    floorText(g, AX0 + 1.6, AY1 - 1.0, 0.02, "AIRLOCK", 12 * K, "#ff8fa3", 900, 3, 0.95);
    floorText(g, AX0 + 1.6, AY1 - 0.4, 0.02, "NEEDS YOU", 7.5 * K, "#c86a7c", 700, 2, 0.95);
  }
  function deck(root, ambG, K) {
    const g = el("g", {}, root), z = DECKZ, th = 0.4, a = ambG.dispatch, ap = ambG.planning;
    [[DX0, DY1], [DX1, DY1], [DX1, DY0]].forEach(([x, y]) => line3(g, [x, y, z - th], [x, y, 0], { stroke: "#7fd6ff", "stroke-width": 0.8, "stroke-dasharray": "2 5", opacity: 0.28 }));
    [[DX0 + 0.6, DY1 - 0.6], [DX1 - 0.6, DY1 - 0.6], [DX1 - 0.6, DY0 + 0.6]].forEach(([x, y]) => {
      const p = P(x, y, z - th);
      el("path", { d: `M${p[0] - 4} ${p[1] + 4} L${p[0] - 15 * K} ${p[1] + 60 * K} L${p[0] + 15 * K} ${p[1] + 60 * K} L${p[0] + 4} ${p[1] + 4} Z`, fill: "url(#cone)" }, g);
      cyl(g, x, y, z - th - 0.35, 0.35, 0.35, "#2f4766", { top: "#45618a" });
    });
    poly(g, qY(DY1, DX0, DX1, z - th, z), "rgba(70,150,210,.22)", { stroke: "rgba(140,220,255,.6)", "stroke-width": 0.8 });
    poly(g, qX(DX1, DY0, DY1, z - th, z), "rgba(50,120,180,.16)", { stroke: "rgba(140,220,255,.5)", "stroke-width": 0.8 });
    poly(g, qZ(z, DX0, DY0, DX1, DY1), "url(#deckGlass)", { stroke: "#7fd6ff", "stroke-width": 1 });
    for (let x = DX0 + 1.2; x < DX1; x += 1.2) line3(g, [x, DY0, z], [x, DY1, z], { stroke: "rgba(127,214,255,.12)", "stroke-width": 0.7 });
    for (let y = DY0 + 1.2; y < DY1; y += 1.2) line3(g, [DX0, y, z], [DX1, y, z], { stroke: "rgba(127,214,255,.12)", "stroke-width": 0.7 });
    el("polyline", { points: pts([P(DX0, DY1, z), P(DX1, DY1, z), P(DX1, DY0, z)]), fill: "none", stroke: "#9fe6ff", "stroke-width": 1.8, opacity: 0.9, filter: "url(#glowS)" }, g);
    poly(g, qY(DY0, DX0, DX1, z, z + 1.0), "rgba(120,200,255,.06)", { stroke: "rgba(140,210,255,.25)", "stroke-width": 0.6 });
    line3(g, [DX0, DY0, z + 1.0], [DX1, DY0, z + 1.0], { stroke: "#9fdcff", "stroke-width": 1, opacity: 0.5 });
    line3(g, [10.6, DY0, z + 0.01], [10.6, DY1, z + 0.01], { stroke: "rgba(159,240,207,.35)", "stroke-width": 1, "stroke-dasharray": "3 5" });
    // planning board: a holo wall along x = DX0
    const by0 = DY0 + 0.5, by1 = DY1 - 0.9, bz0 = z + 0.5, bz1 = z + 3.3;
    box(g, DX0 - 0.25, by0 - 0.2, z, 0.25, by1 - by0 + 0.4, bz1 - z + 0.2, "#1d2b3e", { top: "#33465f" });
    poly(g, qX(DX0 + 0.01, by0, by1, bz0, bz1), "#0d2a2a", { opacity: 0.95, stroke: "#2f6b5f", "stroke-width": 1 });
    [[by1 - 0.3, "PLAN"], [by1 - 2.4, "RUN"], [by1 - 4.5, "REVIEW"]].forEach(([y, t], ci) => {
      wallTextX(g, DX0 + 0.02, y, bz1 - 0.25, t, 6.5 * K, "#9ff0cf");
      for (let k = 0; k < (ci === 0 ? 3 : ci === 1 ? 2 : 1); k++) { const yy = y - 0.2, zz = bz1 - 0.75 - k * 0.55; poly(g, qX(DX0 + 0.02, yy - 1.6, yy, zz - 0.38, zz), ci === 1 ? "#2a5a8a" : "#145a45", { stroke: "#5fe0b0", "stroke-width": 0.6, opacity: 0.95 }); }
    });
    const nodes = [[by1 - 0.8, bz0 + 0.55], [by1 - 2.3, bz0 + 0.35], [by1 - 2.3, bz0 + 0.85], [by1 - 4.0, bz0 + 0.55], [by1 - 5.4, bz0 + 0.55]].map(([yy, zz]) => P(DX0 + 0.03, yy, zz));
    [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4]].forEach(([p, q]) => el("line", { x1: nodes[p][0], y1: nodes[p][1], x2: nodes[q][0], y2: nodes[q][1], stroke: "#5fe0b0", "stroke-width": 1, opacity: 0.8 }, g));
    nodes.forEach((n, i) => el("circle", { cx: n[0], cy: n[1], r: 2.4, fill: i === 3 ? "#ffffff" : "#5fe0b0", class: i === 3 ? "flx-blink" : null }, i === 3 ? ap : g));
    pool(g, 7.6, -5.2, z, 3.0, "#19c98a", 0.28);
    // dispatch: console + broadcast mast
    pool(g, 14, -5, z, 3.4, "#58c8ff", 0.24);
    box(g, 10.6, -8.6, z, 3.0, 0.9, 0.9, "#26364c"); screenY(g, -7.69, 10.8, 13.4, z + 0.22, z + 0.78, "#1a6e9e", 0.75); linesY(g, -7.68, 10.8, 13.4, z + 0.22, z + 0.78, "#bfe9ff", 3);
    const tx = 15.6, ty = -7.3;
    cyl(g, tx, ty, z, 0.95, 0.35, "#2c3d55", { top: "#3e5676" });
    const top = cyl(g, tx, ty, z + 0.35, 0.22, 3.4, "#7d8ea6");
    [1.2, 2.1, 3.0].forEach((h, i) => { const c = P(tx, ty, z + 0.35 + h); el("ellipse", { cx: c[0], cy: c[1], rx: RX(0.6 - i * 0.1), ry: RY(0.6 - i * 0.1), fill: "none", stroke: "#58c8ff", "stroke-width": 1.4, class: i === 1 ? "flx-pulse fast" : "flx-pulse" }, a); });
    el("circle", { cx: top[0], cy: top[1] - 3, r: 12 * K, fill: `url(#${gradR("#7ff5c8", 0.5)})` }, g);
    el("circle", { cx: top[0], cy: top[1] - 3, r: 3, fill: "#d8fff0", class: "flx-pulse fast" }, a);
    [16, 24, 32].forEach((rr, i) => el("path", { d: `M${top[0] - rr * K} ${top[1] - 3} A${rr * K} ${rr * 0.55 * K} 0 0 1 ${top[0] + rr * K} ${top[1] - 3}`, fill: "none", stroke: "#7ff5c8", "stroke-width": 1, opacity: 0.5 - i * 0.13, class: "flx-pulse" }, a));
    // drop ports along the front edge (tethers go down here)
    PORTS.forEach((x) => { const p = P(x, RAIL_Y, z + 0.01); el("ellipse", { cx: p[0], cy: p[1], rx: RX(0.5), ry: RY(0.5), fill: "#04140e", stroke: "#5fe0b0", "stroke-width": 1.4, filter: "url(#glowS)" }, g); });
    floorText(g, DX0 + 0.6, -2.25, z + 0.01, "PLANNING BOARD", 8.5 * K, "#9ff0cf", 800, 1.8, 0.9);
    floorText(g, 11.0, -2.25, z + 0.01, "DISPATCH", 8.5 * K, "#9ff0cf", 800, 1.8, 0.9);
    const tg = P(DX1 - 0.2, DY0 + 0.4, z + 1.1);
    txt(g, tg[0] + 12, tg[1] - 6, "L1  PLANNING DECK", { "font-size": n2(10.5 * K), "font-weight": 800, "letter-spacing": 2, fill: "#9fe6ff", "font-family": F_SANS });
  }

  // ======================= scene objects =======================
  let root = null, stage = null, world = null, bgImg = null, ambSvg = null, dyn = null, listEl = null, layers = null;
  let bgUrl = null, ambRooms = {};
  let active = false, raf = 0, synced = false, quiet = false, secTimer = 0;
  const bots = new Map(); // session id -> unit
  const minis = new Map(); // subagent key -> unit
  const packets = [];
  const labels = new Map(); // key -> card record
  const markers = new Map(); // area -> +N marker
  let hoverKey = null, layoutDirty = false, dataSource = null;
  const orNum = new Map(); // session id -> orchestrator number
  let basementOpen = false;
  try { basementOpen = localStorage.getItem("ad.floorBasement") === "open"; } catch { /* ignore */ }
  try { const q = new URLSearchParams(location.search).get("basement"); if (q === "open" || q === "closed") basementOpen = q === "open"; } catch { /* ignore */ }
  const animOK = () => active && !document.hidden && !RM.matches;
  const src = () => (dataSource ? dataSource() : (typeof STATE !== "undefined" ? STATE : null));
  function openSessions() { const st = src(); return ((st && st.sessions) || []).filter((s) => s.status !== "closed" && !s.archived); }
  function stateOf(s) { return s.needs_action ? "need" : s.status === "busy" ? "busy" : "idle"; }
  const dormantCount = () => openSessions().filter((s) => placeSession(s) === "basement").length;

  function ensureScene() {
    root = document.getElementById("floor");
    if (!root) return false;
    const cw = root.clientWidth || 1000;
    const narrow = cw < NARROW_PX;
    if (!stage) {
      root.innerHTML = "";
      stage = document.createElement("div"); stage.className = "flx-stage";
      world = document.createElement("div"); world.className = "flx-world";
      bgImg = document.createElement("img"); bgImg.className = "flx-bg"; bgImg.alt = ""; bgImg.decoding = "async"; bgImg.draggable = false;
      ambSvg = document.createElementNS(SVGNS, "svg"); ambSvg.setAttribute("class", "flx-amb"); ambSvg.setAttribute("aria-hidden", "true");
      dyn = document.createElementNS(SVGNS, "svg"); dyn.setAttribute("class", "flx-dyn"); dyn.setAttribute("role", "img");
      dyn.setAttribute("aria-label", "Lab floor: live sessions in a stacked isometric station -- planning deck, worker floor, run bay, airlock, basement");
      dyn.addEventListener("pointermove", onHover);
      dyn.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") onHover(e); });
      dyn.addEventListener("pointerleave", () => { setHover(null); hideTip(); });
      dyn.addEventListener("click", onSceneClick);
      dyn.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.closest && e.target.closest(".flx-strip-btn")) { e.preventDefault(); toggleBasement(); } });
      world.append(bgImg, ambSvg, dyn);
      stage.append(world);
      listEl = document.createElement("div"); listEl.className = "flx-list";
      root.append(stage, listEl);
    }
    root.classList.toggle("narrow", narrow);
    if (narrow) { LAY = LAY ? Object.assign(LAY, { narrow: true }) : { narrow: true, key: "" }; return true; }
    const top = root.getBoundingClientRect().top + (window.scrollY || 0);
    const want = makeLayout(cw, dormantCount(), Math.max(520, (window.innerHeight || 900) - Math.max(0, top) - 14));
    if (LAY && !LAY.narrow && LAY.key === want.key && dyn.childNodes.length) return true;
    LAY = want; LAY.narrow = false;
    candCache = {};
    const vb = `0 0 ${LAY.W} ${LAY.HT}`;
    stage.style.aspectRatio = `${LAY.W} / ${LAY.H}`;
    world.style.height = ((LAY.HT / LAY.H) * 100).toFixed(4) + "%";
    applyBasement(false);
    const st = document.createElementNS(SVGNS, "svg");
    st.setAttribute("xmlns", SVGNS); st.setAttribute("viewBox", vb);
    st.setAttribute("width", LAY.W); st.setAttribute("height", LAY.HT);
    ambSvg.setAttribute("viewBox", vb); ambSvg.setAttribute("preserveAspectRatio", "none"); ambSvg.innerHTML = "";
    dyn.setAttribute("viewBox", vb); dyn.setAttribute("preserveAspectRatio", "none");
    ambRooms = buildStatic(st, ambSvg);
    const str = new XMLSerializer().serializeToString(st);
    if (bgUrl) URL.revokeObjectURL(bgUrl);
    bgUrl = URL.createObjectURL(new Blob([str], { type: "image/svg+xml" }));
    bgImg.src = bgUrl;
    // dynamic layer
    dyn.innerHTML = "";
    const d = el("defs", {}, dyn);
    {
      const stops = (g, list) => list.forEach(([o, c, a]) => el("stop", { offset: o, "stop-color": c, "stop-opacity": a == null ? 1 : a }, g));
      for (const f of FAMS) for (const k of ["busy", "idle"]) {
        const c = k === "idle" ? dimCol(MODEL[f]) : MODEL[f], ga = k === "idle" ? 0.3 : 0.6;
        stops(el("radialGradient", { id: `flxGlow-${f}-${k}` }, d), [[0, c, ga], [0.45, c, ga * 0.32], [1, c, 0]]);
        stops(el("radialGradient", { id: `flxCore-${f}-${k}`, cx: 0.38, cy: 0.34, r: 0.72 }, d), [[0, "#ffffff", k === "idle" ? 0.6 : 1], [0.22, shade(c, 1.65)], [0.62, c], [1, shade(c, 0.35)]]);
        if (f === "haiku") stops(el("linearGradient", { id: `flxTail-${f}-${k}`, x1: 0, x2: 1, y1: 1, y2: 0 }, d), [[0, shade(c, 1.45), 0.95], [0.55, c, 0.55], [1, c, 0]]);
      }
      stops(el("radialGradient", { id: "flxNeedGlow" }, d), [[0, NEED, 0.75], [0.5, NEED, 0.22], [1, NEED, 0]]);
      stops(el("linearGradient", { id: "flxPillar", x1: 0, x2: 0, y1: 0, y2: 1 }, d), [[0, NEED, 0], [0.6, NEED, 0.22], [1, NEED, 0.5]]);
      stops(el("radialGradient", { id: "flxSpec" }, d), [[0, "#ffffff", 0.9], [1, "#ffffff", 0]]);
      stops(el("radialGradient", { id: "flxShadow" }, d), [[0, "#000", 0.6], [1, "#000", 0]]);
      stops(el("linearGradient", { id: "flxLbl", x1: 0, x2: 0, y1: 0, y2: 1 }, d), [[0, "#111a2a", 0.95], [1, "#0a101b", 0.95]]);
      stops(el("linearGradient", { id: "flxStripG", x1: 0, x2: 0, y1: 0, y2: 1 }, d), [[0, "#0b1220", 0.97], [0.55, "#070b14", 0.93], [1, "#05080e", 0.97]]);
      const cols = Object.assign({}, MODEL, { need: NEED, idle: IDLE, brief: "#9ff7d6", report: "#ffe28a", run: RUN });
      for (const k in cols) stops(el("radialGradient", { id: "flxG-" + k }, d), [[0, cols[k], 0.42], [0.5, cols[k], 0.14], [1, cols[k], 0]]);
    }
    layers = {};
    ["conduits", "cells", "markers", "bots", "packets", "leaders", "labels", "strip", "hover", "empty"].forEach((k) => (layers[k] = el("g", { class: "flx-l-" + k }, dyn)));
    const eg = el("g", { class: "flx-empty", transform: `translate(${LAY.OX + 10 * LAY.CX},${LAY.OY + 6 * LAY.S})` }, layers.empty);
    el("rect", { x: -170, y: -30, width: 340, height: 56, rx: 6, fill: "#0a101b", stroke: "#2a4566" }, eg);
    txt(eg, 0, -6, "STATION OFFLINE", { "text-anchor": "middle", class: "t" });
    txt(eg, 0, 13, "no open sessions -- standby lighting", { "text-anchor": "middle", class: "s" });
    // re-attach persistent units; positions are re-derived from their slots
    for (const b of bots.values()) { layers.bots.appendChild(b.g); b.dirty = true; b.slot = null; b.path = null; }
    for (const m of minis.values()) { layers.bots.appendChild(m.g); if (m.cond) { layers.conduits.appendChild(m.cond.g); m.cond.key = ""; } m.dirty = true; m.slot = null; m.path = null; }
    for (const p of packets.splice(0)) { p.g.remove(); p.done && p.done(); }
    for (const l of labels.values()) { l.g.remove(); l.lead.remove(); }
    labels.clear();
    for (const mk of markers.values()) mk.g.remove();
    markers.clear();
    stripSig = ""; cellSig = "";
    allocate(true);
    return true;
  }

  // ======================= unit drawing: luminous cores (unchanged from the single-deck floor) =======================
  const DIMS = {
    fable: { hw: 20, top: -51, cy: -27 }, opus: { hw: 19, top: -43, cy: -26 }, sonnet: { hw: 24, top: -44, cy: -24 },
    haiku: { hw: 17, top: -45, cy: -23 }, gpt: { hw: 18, top: -44, cy: -25 }, unknown: { hw: 15, top: -36, cy: -22 },
  };
  const IDLE_LIFT = 5;
  const NSS = 'vector-effect="non-scaling-stroke"';
  function kit(f, idle) {
    const col = idle ? dimCol(MODEL[f]) : MODEL[f], k = idle ? "idle" : "busy";
    return { col, light: shade(col, 1.55), lighter: shade(col, 1.8), dark: shade(col, 0.45), glow: `url(#flxGlow-${f}-${k})`, core: `url(#flxCore-${f}-${k})`, tail: `url(#flxTail-${f}-${k})` };
  }
  const frontArc = (rx, ry) => `M${-rx} 0 A${rx} ${ry} 0 0 0 ${rx} 0`;
  const backArc = (rx, ry) => `M${-rx} 0 A${rx} ${ry} 0 0 1 ${rx} 0`;
  function ring(rx, ry, rot, cy, col, sw, op, extra) {
    op = op == null ? 1 : op; extra = extra || "";
    const t = `transform="translate(0 ${cy}) rotate(${rot})"`;
    return {
      back: `<path ${t} d="${backArc(rx, ry)}" fill="none" stroke="${col}" stroke-width="${sw}" opacity="${n2(op * 0.5)}" ${NSS} ${extra}/>`,
      front: `<path ${t} d="${frontArc(rx, ry)}" fill="none" stroke="${col}" stroke-width="${sw}" opacity="${n2(op)}" stroke-linecap="round" ${NSS} ${extra}/>`,
    };
  }
  const pivot = (cy, cls, inner) => `<g transform="translate(0 ${cy})"><g class="${cls}"><g transform="translate(0 ${-cy})">${inner}</g></g></g>`;
  function sphere(cy, r, c, idle, mini, haloR) {
    return `<circle class="flx-halo" cx="0" cy="${cy}" r="${n2(haloR || r * 2.6)}" fill="${c.glow}"/>` +
      `<circle cx="0" cy="${cy}" r="${r}" fill="${c.core}" stroke="${c.lighter}" stroke-width="1" stroke-opacity="${idle ? 0.75 : 0.35}" ${NSS}/>` +
      (mini ? "" : `<ellipse cx="${n2(-r * 0.35)}" cy="${n2(cy - r * 0.42)}" rx="${n2(r * 0.4)}" ry="${n2(r * 0.25)}" fill="url(#flxSpec)" opacity="${idle ? 0.45 : 0.8}"/>`);
  }
  function isoCube(cy, a, c, sw, solid, mini) {
    const P3 = (x, y, z) => [(x - y) * 0.866, cy + (x + y) * 0.5 - z];
    const V = [];
    for (const z of [-a, a]) for (const y of [-a, a]) for (const x of [-a, a]) V.push(P3(x, y, z));
    const pp = (ids) => ids.map((i) => n2(V[i][0]) + "," + n2(V[i][1])).join(" ");
    if (solid) {
      const f = (ids, fill) => `<polygon points="${pp(ids)}" fill="${fill}" stroke="${c.lighter}" stroke-width="1" stroke-linejoin="round" ${NSS}/>`;
      return f([4, 5, 7, 6], c.light) + f([2, 3, 7, 6], c.col) + f([1, 3, 7, 5], c.dark);
    }
    const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    let s = "";
    for (const [i, j] of E) {
      const h = i === 0 || j === 0;
      if (h && mini) continue;
      s += `<line x1="${n2(V[i][0])}" y1="${n2(V[i][1])}" x2="${n2(V[j][0])}" y2="${n2(V[j][1])}" stroke="${c.light}" stroke-width="${h ? 1 : sw}" opacity="${h ? 0.35 : 0.95}" ${h ? 'stroke-dasharray="2 2"' : ""} stroke-linecap="square" ${NSS}/>`;
    }
    if (!mini) V.forEach((p, i) => { if (i) s += `<rect x="${n2(p[0] - 1.4)}" y="${n2(p[1] - 1.4)}" width="2.8" height="2.8" fill="${c.lighter}"/>`; });
    return s;
  }
  const BODY = {
    fable(c, idle, mini) {
      const cy = DIMS.fable.cy, r = 7.5;
      const R = [ring(19, 5, 0, cy, c.light, mini ? 1.6 : 2), ring(17, 5.5, 58, cy, shade(c.col, 1.15), mini ? 1.5 : 1.8), ring(17, 5.5, -58, cy, shade(c.col, 1.15), mini ? 1.5 : 1.8)];
      const crown = `<g transform="translate(0 -45.5)"><g class="flx-bob2"><circle r="7.5" fill="${c.glow}"/>
        <path d="${backArc(9, 2.8)}" fill="none" stroke="${c.light}" stroke-width="1.5" opacity=".55" ${NSS}/>
        <path d="${frontArc(9, 2.8)}" fill="none" stroke="${c.lighter}" stroke-width="${mini ? 1.6 : 2}" stroke-linecap="round" ${NSS}/>
        ${mini ? "" : [[-6.4, 2], [6.4, 2], [0, -2.8]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.7" fill="#f4fffb"/>`).join("")}</g></g>`;
      const tether = mini ? "" : `<line x1="0" y1="${cy - r}" x2="0" y2="-43" stroke="${c.light}" stroke-width="1.2" stroke-dasharray="2 2" opacity=".7" ${NSS}/>`;
      return tether + pivot(cy, "flx-rock", R.map((x) => x.back).join("")) + sphere(cy, r, c, idle, mini) + pivot(cy, "flx-rock", R.map((x) => x.front).join("")) + crown;
    },
    opus(c, idle, mini) {
      const cy = DIMS.opus.cy, Rb = 15;
      const band = ring(18.5, 4.8, -6, cy, c.col, mini ? 3 : 3.6), inner = ring(10, 3.4, 28, cy, c.light, 1.4);
      return `<circle class="flx-halo" cx="0" cy="${cy}" r="23" fill="${c.glow}"/>` + band.back +
        `<circle cx="0" cy="${cy}" r="${Rb}" fill="${c.col}" fill-opacity="${idle ? 0.12 : 0.18}" stroke="${c.light}" stroke-opacity=".75" stroke-width="${mini ? 1.4 : 1.6}" ${NSS}/>` +
        (mini ? "" : pivot(cy, "flx-spin", inner.back + inner.front)) +
        sphere(cy, 6, c, idle, mini, 9) + band.front +
        (mini ? "" : `<path d="M${n2(-Rb * 0.72)} ${n2(cy - Rb * 0.5)} A${Rb} ${Rb} 0 0 1 ${n2(-Rb * 0.05)} ${n2(cy - Rb * 0.98)}" fill="none" stroke="#fff" stroke-width="1.6" opacity="${idle ? 0.25 : 0.5}" stroke-linecap="round" ${NSS}/>`);
    },
    sonnet(c, idle, mini) {
      const cy = DIMS.sonnet.cy;
      const r1 = ring(23, 5, -8, cy, c.col, mini ? 3 : 3.6), r2 = ring(17.5, 3.8, -8, cy, c.light, 1.4);
      const rb = mini ? r1.back : r1.back + r2.back, rf = mini ? r1.front : r1.front + r2.front;
      return pivot(cy, "flx-rock-s", rb) + sphere(cy, 7, c, idle, mini) + pivot(cy, "flx-rock-s", rf) +
        `<g transform="translate(16 ${cy - 15})"><g class="flx-bob2"><circle r="6" fill="${c.glow}"/><circle r="2.8" fill="${c.core}" stroke="${c.lighter}" stroke-width="1" stroke-opacity=".6" ${NSS}/></g></g>`;
    },
    haiku(c, idle, mini) {
      const cy = DIMS.haiku.cy, rg = ring(9.5, 2.8, -22, cy, c.light, mini ? 1.6 : 1.8);
      const tail = `<path d="M-5 ${cy + 2} C-6 ${cy - 8} 3 ${cy - 15} 15 ${cy - 21} C9 ${cy - 12} 8 ${cy - 4} 5 ${cy + 3} Z" fill="${c.tail}" stroke="${c.light}" stroke-opacity="${idle ? 0.45 : 0.6}" stroke-width="1" ${NSS}/>`;
      return tail + pivot(cy, "flx-rock", rg.back) + sphere(cy, 5.5, c, idle, mini) + pivot(cy, "flx-rock", rg.front);
    },
    gpt(c, idle, mini) {
      const cy = DIMS.gpt.cy;
      return `<polygon class="flx-halo" points="0,${cy - 19} 19,${cy} 0,${cy + 19} -19,${cy}" fill="${c.glow}"/>` +
        isoCube(cy, 8.5, c, mini ? 1.5 : 1.6, false, mini) + pivot(cy, "flx-rock2", isoCube(cy, 4.6, c, 1, true, mini));
    },
    unknown(c, idle, mini) {
      const cy = DIMS.unknown.cy, rg = ring(13, 3.6, 0, cy, c.light, 1.5, 0.95, 'stroke-dasharray="3 2.5"');
      return rg.back + sphere(cy, 7.5, c, idle, mini) + rg.front +
        `<text x="0" y="${cy + 3.3}" font-size="9.5" font-weight="800" fill="#1b2230" text-anchor="middle">?</text>`;
    },
  };
  function floorShape(f, rx, attrs) {
    if (f === "gpt") { const w = rx * 1.12, h = w * 0.5; return `<polygon points="${n2(-w)},0 0,${n2(-h)} ${n2(w)},0 0,${n2(h)}" ${attrs}/>`; }
    return `<ellipse cx="0" cy="0" rx="${rx}" ry="${n2(rx * 0.5)}" ${attrs}/>`;
  }
  // states: busy | idle | need | run (docked in the run bay: busy body, no bob, slow heavy pulse)
  function unitMarkup(f, state, mini) {
    const d = DIMS[f], idle = state === "idle", need = state === "need", run = state === "run", c = kit(f, idle);
    const fr = mini ? 13 : 15;
    let s = `<ellipse cx="2" cy="1" rx="${n2(d.hw * 0.8)}" ry="${n2(d.hw * 0.34)}" fill="url(#flxShadow)"/>`;
    if (need) s += `<g class="flx-needglow">${floorShape(f, d.hw * 1.9, 'fill="url(#flxNeedGlow)"')}</g>`;
    else s += floorShape(f, d.hw * 1.35, `fill="${run ? "url(#flxG-run)" : c.glow}" opacity="${idle ? 0.6 : 1}"`);
    const rc = need ? NEED : idle ? shade(IDLE, 1.1) : run ? RUN : c.col;
    s += floorShape(f, fr, `class="flx-ring" fill="${rgba(rc, idle ? 0.06 : 0.14)}" stroke="${rc}" stroke-width="${need ? 2.4 : 1.6}" opacity="${idle ? 0.7 : 1}" ${run ? 'stroke-dasharray="4 3"' : ""} ${NSS}`);
    if (need) s += `<g class="flx-ripple">${floorShape(f, fr, `fill="none" stroke="${NEED}" stroke-width="2" ${NSS}`)}</g>`;
    if (!mini) s += floorShape(f, fr, 'class="flx-ctx" fill="none" stroke-width="2.6" pathLength="100" stroke-linecap="round" style="display:none"');
    s += `<ellipse class="flx-ack" cx="0" cy="${d.cy}" rx="0" ry="0"/>`;
    s += `<g class="flx-lift" transform="translate(0 ${idle ? IDLE_LIFT : 0})"><g class="flx-tilt"><g class="flx-bobg">${BODY[f](c, idle, mini)}</g></g></g>`;
    if (need) {
      const y = d.top - 14;
      s += `<rect x="-6" y="${y}" width="12" height="${-y}" fill="url(#flxPillar)" opacity=".6"/>` +
        `<g transform="translate(0 ${y})"><g class="flx-beacon"><circle r="13" fill="url(#flxNeedGlow)"/>` +
        `<path d="M0 -8 L7 0 L0 8 L-7 0 Z" fill="${NEED}" stroke="#ffd0d8" stroke-width="1.2" ${NSS}/>` +
        `<text y="3.6" font-size="10" font-weight="900" fill="#fff" text-anchor="middle">!</text></g></g>`;
    }
    if (idle && !mini) s += `<g transform="translate(${n2(d.hw * 0.6)} ${d.top + 10})"><g class="flx-zz"><text x="0" y="0" font-size="8" font-weight="700" fill="#8fa0b8">z</text><text x="5" y="-6" font-size="6" font-weight="700" fill="#8fa0b8">z</text></g></g>`;
    if (!mini) s += `<g class="flx-badge" style="display:none" transform="translate(${d.hw - 6} ${d.cy - 17})"><rect x="0" y="-8" width="17" height="10" rx="3" stroke="#04120c" stroke-width=".8"/><text x="8.5" y="-0.3" font-size="7.5" font-weight="800" fill="#04120c" text-anchor="middle"></text></g>`;
    s += `<rect class="flx-hit" x="${-d.hw}" y="${d.top - (need ? 22 : 4)}" width="${2 * d.hw}" height="${-d.top + (need ? 30 : 12)}" rx="6"/>`;
    return s;
  }
  function buildUnit(o, fam, state) {
    const mini = o.kind === "sub";
    const sc = el("g", {});
    sc.innerHTML = unitMarkup(fam, state, mini);
    if (o.v && o.v.sc) o.v.sc.replaceWith(sc); else o.g.insertBefore(sc, o.g.firstChild);
    const q = (s) => sc.querySelector(s);
    o.v = { sc, ack: q(".flx-ack"), ctx: q(".flx-ctx"), badge: q(".flx-badge"), tilt: q(".flx-tilt") };
    if (o.v.badge) { o.v.badgeBg = o.v.badge.querySelector("rect"); o.v.badgeT = o.v.badge.querySelector("text"); }
    o.fam = fam; o.dims = DIMS[fam]; o.vkey = fam + "|" + state;
    for (const k of ["busy", "idle", "need", "run"]) o.g.classList.toggle(k, state === k);
    o.g.dataset.fam = fam;
    o._paint = null; o._sc = null; o._tiltSet = null; o.dirty = true;
  }
  function paintUnit(o, fam, state, orCol, nSub, ctx) {
    if (o.vkey !== fam + "|" + state) buildUnit(o, fam, state);
    const key = (orCol || "") + "|" + nSub + "|" + (ctx == null ? "" : ctx);
    if (o._paint === key) return;
    o._paint = key;
    const v = o.v;
    if (v.ctx) {
      if (ctx == null) v.ctx.style.display = "none";
      else { v.ctx.style.display = ""; v.ctx.setAttribute("stroke", gaugeCol(ctx)); v.ctx.setAttribute("stroke-dasharray", `${Math.max(1, ctx)} 100`); }
    }
    if (v.badge) {
      v.badge.style.display = orCol && nSub ? "" : "none";
      if (orCol) { v.badgeBg.setAttribute("fill", orCol); v.badgeT.textContent = "x" + nSub; }
    }
  }
  const unitState = (s, area) => (s.needs_action ? "need" : s.status === "busy" ? "busy" : area === "runbay" ? "run" : "idle");
  const unitTop = (o) => -((o.dims || DIMS.unknown).top) + (o.kind === "main" && o.s && o.s.needs_action ? 20 : 4);
  const subFam = (m) => (m.generic ? "unknown" : famKey(m.info && m.info.model, m.info && m.info.type));

  // ======================= sync with /api/state =======================
  function newBot(s) {
    const g = el("g", { class: "flx-bot" });
    const b = { kind: "main", id: s.id, key: "s:" + s.id, s, v: null, g, sx: 0, sy: 0, path: null, area: null, slot: null, slotW: null, k: LAY.k0, leaving: false, ackUntil: 0, opacity: 1, entering: synced, dirty: true, tilt: 0 };
    g.dataset.detail = s.id; g.dataset.key = b.key;
    g.style.setProperty("--d", (-Math.random() * 3).toFixed(2) + "s");
    // elapsed chip (run bay): screen-aligned, above the unit
    b.chip = el("g", { class: "flx-elchip", style: "display:none" }, g);
    b.chipBg = el("rect", { x: -19, y: -11, width: 38, height: 15, rx: 3 }, b.chip);
    b.chipT = txt(b.chip, 0, 0, "", { "text-anchor": "middle" });
    buildUnit(b, famKey(s.model), unitState(s, placeSession(s)));
    layers.bots.appendChild(g);
    if (!animOK()) b.entering = false;
    return b;
  }
  function newMini(key, parent, info, generic) {
    const g = el("g", { class: "flx-bot mini" });
    const m = { kind: "sub", key, id: key, parentId: parent.id, info, generic, v: null, g, sx: parent.sx, sy: parent.sy, path: null, area: null, slot: null, slotW: null, k: LAY.k0 * SUB_K, phase: "work", t0: performance.now(), scale: 1, opacity: 1, gone: false, cond: null, dirty: true, tilt: 0 };
    g.dataset.detail = parent.id; g.dataset.key = "m:" + key;
    g.style.setProperty("--d", (-Math.random() * 3).toFixed(2) + "s");
    buildUnit(m, subFam(m), "busy");
    layers.bots.appendChild(g);
    return m;
  }
  function sync() {
    const open = openSessions();
    const seen = new Set();
    for (const s of open) {
      let b = bots.get(s.id);
      if (!b) { b = newBot(s); bots.set(s.id, b); }
      b.s = s;
      if (b.leaving) { b.leaving = false; b.exiting = false; b.path = null; b.opacity = 1; b.slot = null; b.dirty = true; }
      b.want = placeSession(s);
      seen.add(s.id);
    }
    for (const b of bots.values()) if (!seen.has(b.id) && !b.leaving) { b.leaving = true; b.want = null; }
    syncMinis(open);
    const orch = new Set();
    for (const m of minis.values()) if (!m.generic && !m.gone && bots.has(m.parentId) && !bots.get(m.parentId).leaving) orch.add(m.parentId);
    for (const s of open) if ((s.subagents_running || 0) > 0 || (s.subagents_live || []).length) orch.add(s.id);
    for (const id of [...orNum.keys()]) if (!orch.has(id)) orNum.delete(id);
    for (const id of [...orch].sort()) if (!orNum.has(id)) { const used = new Set(orNum.values()); let n = 1; while (used.has(n)) n++; orNum.set(id, n); }
    for (const b of bots.values()) {
      if (b.leaving) continue;
      const n = orNum.get(b.id) || 0;
      const nSub = [...minis.values()].filter((m) => m.parentId === b.id && !m.gone).length || (b.s.subagents_running || 0);
      paintUnit(b, famKey(b.s.model), unitState(b.s, b.want), n ? OR_COLS[(n - 1) % OR_COLS.length] : null, n ? nSub : 0, ctxShow(b.s.ctx_pct));
    }
    for (const m of minis.values()) paintUnit(m, subFam(m), "busy", null, 0, null);
    if (dyn) dyn.classList.toggle("lights-off", open.length === 0);
    if (stage) stage.classList.toggle("lights-off", open.length === 0);
    synced = true; quiet = false;
    allocate(false);
  }
  function syncMinis(open) {
    const now = performance.now();
    const seen = new Set();
    for (const s of open) {
      const parent = bots.get(s.id);
      const live = Array.isArray(s.subagents_live) ? s.subagents_live : null;
      const list = live
        ? live.slice(0, MAX_MINIS).map((a, i) => ({ key: s.id + "/" + (a.id || (a.type || "agent") + "#" + i), info: a, generic: false }))
        : Array.from({ length: Math.min(s.subagents_running || 0, MAX_MINIS) }, (_, i) => ({ key: s.id + "/gen#" + i, info: null, generic: true }));
      for (const it of list) {
        let m = minis.get(it.key);
        if (!m) {
          m = newMini(it.key, parent, it.info, it.generic);
          minis.set(it.key, m);
          if (!it.generic && synced && !quiet && animOK() && !parent.leaving) { m.phase = "await"; m.opacity = 0; m.t0 = now; }
          else { m.phase = "work"; m.opacity = 1; m.scale = 1; m.snapNext = true; }
        }
        m.info = it.info || m.info;
        m.gone = false;
        // subagents always work on the worker floor; a subagent that is thinking or delegating (no floor tool)
        // keeps its last floor station, or reads at the Microscope when it never had one
        const st = it.generic ? null : stationFor(m.info && m.info.last_activity && m.info.last_activity.text);
        m.want = FLOOR_ST.has(st) ? st : (FLOOR_ST.has(m.want) ? m.want : "microscope");
        seen.add(it.key);
      }
    }
    for (const m of minis.values()) {
      if (seen.has(m.key) || m.gone) continue;
      m.gone = true;
      const parent = bots.get(m.parentId);
      if (m.generic || !animOK() || !parent || parent.leaving || m.phase === "await") startFade(m, now);
      else m.reportWanted = true;
    }
  }
  function startFade(m, now) { if (!animOK()) { removeMini(m); return; } m.phase = "fade"; m.t0 = now; }
  function removeMini(m) {
    m.g.remove(); if (m.cond) m.cond.g.remove();
    const l = labels.get(m.g.dataset.key); if (l) { l.g.remove(); l.lead.remove(); labels.delete(m.g.dataset.key); }
    minis.delete(m.key);
    layoutDirty = true;
  }

  // ======================= slot allocation (automatic; no per-unit coordinates) =======================
  // Greedy placement in screen space per area: candidates on a 0.5-unit grid of the area's plane (minus
  // keep-outs), nearest to the area's gathering point first, no two unit boxes overlapping (across areas too).
  // If an area cannot fit everyone, units shrink a step; at the smallest size the rest become a "+N" stack.
  // Run bay: one unit per docking machine. Basement: pods in rows that shrink, then wrap.
  const LEVELS = [1.0, 0.9, 0.8, 0.7, 0.62];
  const SUB_K = 0.72;
  const BASE_K = 0.6;
  let candCache = {};
  function unitBox(sx, sy, k, o) { const d = (o && o.dims) || DIMS.unknown, t = -d.top + 4; return { x: sx - d.hw * k, y: sy - t * k, w: 2 * d.hw * k, h: (t + 8) * k }; }
  const boxHit = (a, b, pad) => !(a.x + a.w + pad <= b.x || b.x + b.w + pad <= a.x || a.y + a.h + pad <= b.y || b.y + b.h + pad <= a.y);
  function zoneCands(k) {
    if (candCache[k]) return candCache[k];
    const z = ZONES[k], out = [];
    if (k === "runbay") DOCKS.forEach(([x, y], i) => out.push({ w: [x, y, RBZ], s: P(x, y, RBZ + 0.15), d: i }));
    else {
      const an = P(z.anchor[0], z.anchor[1], z.z);
      for (let u = z.x0 + 0.7; u <= z.x1 - 0.6 + 1e-6; u += 0.5) for (let v = z.y0 + 0.8; v <= z.y1 - 0.4 + 1e-6; v += 0.5) {
        if (z.keep.some(([a, b, c, d]) => u > a - 0.5 && u < c + 0.5 && v > b - 0.5 && v < d + 0.5)) continue;
        const s = P(u, v, z.z);
        out.push({ w: [u, v, z.z], s, d: Math.hypot(s[0] - an[0], s[1] - an[1]) });
      }
    }
    out.sort((a, b) => a.d - b.d);
    return (candCache[k] = out);
  }
  function allocate(snap) {
    if (!LAY || LAY.narrow) return;
    const groups = {};
    const add = (k, kind, o) => ((groups[k] = groups[k] || { mains: [], subs: [] })[kind]).push(o);
    for (const b of bots.values()) if (!b.leaving && b.want) add(b.want, "mains", b);
    for (const m of minis.values()) if (m.phase !== "fade" && m.want && !(m.gone && !m.reportWanted && m.phase !== "report")) add(m.want, "subs", m);
    const placed = [];
    const k0 = LAY.k0;
    for (const ak of ALLOC_ORDER) {
      const grp = groups[ak];
      if (!grp) { setMarker(ak, []); continue; }
      grp.mains.sort((a, b) => (a.id < b.id ? -1 : 1));
      grp.subs.sort((a, b) => (a.key < b.key ? -1 : 1));
      const cands = zoneCands(ak);
      const levels = ak === "runbay" ? [LEVELS[0]] : LEVELS;
      let result = null;
      for (let li = 0; li < levels.length; li++) {
        const km = levels[li] * k0, ks = km * SUB_K;
        const local = [], res = new Map(), hidden = [], used = new Set();
        const tryPlace = (o, k) => {
          if (o.slotW && o.area === ak && o.slotK === k) {
            const ci = cands.findIndex((c) => c.w[0] === o.slotW[0] && c.w[1] === o.slotW[1]);
            if (ci >= 0 && !used.has(ci)) { const bx = unitBox(cands[ci].s[0], cands[ci].s[1], k, o); if (!placed.some((p) => boxHit(p, bx, 1)) && !local.some((p) => boxHit(p, bx, 1))) { local.push(bx); used.add(ci); res.set(o, cands[ci]); return true; } }
          }
          for (let ci = 0; ci < cands.length; ci++) {
            if (used.has(ci)) continue;
            const c = cands[ci], bx = unitBox(c.s[0], c.s[1], k, o);
            if (ak !== "runbay" && (placed.some((p) => boxHit(p, bx, 1)) || local.some((p) => boxHit(p, bx, 1)))) continue;
            local.push(bx); used.add(ci); res.set(o, c); return true;
          }
          return false;
        };
        for (const b of grp.mains) if (!tryPlace(b, km)) hidden.push(b);
        for (const m of grp.subs) if (!tryPlace(m, ks)) hidden.push(m);
        if (!hidden.length || li === levels.length - 1) { result = { local, res, hidden, km, ks }; break; }
      }
      placed.push(...result.local);
      for (const o of [...grp.mains, ...grp.subs]) {
        const k = o.kind === "main" ? result.km : result.ks;
        const c = result.res.get(o);
        o.hiddenFull = !c;
        if (!c) { setDest(o, ak, null, markerPt(ak), k, snap); continue; }
        setDest(o, ak, c.w, c.s, k, snap);
      }
      setMarker(ak, result.hidden);
    }
    allocBasement(groups.basement ? groups.basement.mains : [], snap);
    for (const b of bots.values()) if (b.leaving && !b.exiting) { b.exiting = true; startLeave(b); }
    layoutDirty = true;
  }
  // a unit's new destination: area + world point (null in the basement) + screen point + scale
  function setDest(o, area, w, s, k, snap) {
    const same = o.area === area && o.slot && Math.abs(o.slot[0] - s[0]) + Math.abs(o.slot[1] - s[1]) < 0.01;
    const kChanged = o.k !== k;
    o.k = k; o.slotK = k;
    if (o.hiddenFull) o.g.style.display = "none"; else if (o.g.style.display === "none") o.g.style.display = "";
    if (same && !snap && !o.snapNext) { if (kChanged) o.dirty = true; return; }
    const from = { area: o.area, w: o.slotW, s: o.slot };
    o.area = area; o.slotW = w; o.slot = s;
    if (snap || o.snapNext || !animOK() || !from.area || !from.s) {
      if (o.kind === "main" && o.entering && animOK() && synced && !snap) { o.entering = false; startWalk(o, [SP.top(), ...routeScreen("lift", null, null, area, w, s).slice(1)], true, false); }
      else { o.sx = s[0]; o.sy = s[1]; o.path = null; o.entering = false; }
      o.snapNext = false; o.dirty = true;
      return;
    }
    if (o.kind === "sub" && (o.phase === "await" || o.phase === "pop")) { o.sx = s[0]; o.sy = s[1]; o.path = null; o.dirty = true; return; }
    const r = routeScreen(from.area, from.w, from.s, area, w, s);
    r[0] = [o.sx, o.sy];
    startWalk(o, r, false, false);
  }
  function markerPt(ak) {
    if (ak === "runbay") return P(RX1 - 0.9, RY1 - 0.9, RBZ);
    const z = ZONES[ak]; return P(z.x1 - 0.6, z.y1 - 0.5, z.z);
  }
  function setMarker(ak, hidden) {
    let mk = markers.get(ak);
    if (!hidden.length) { if (mk) { mk.g.remove(); markers.delete(ak); } return; }
    if (!mk) {
      const g = el("g", { class: "flx-more" + (ak === "airlock" ? " need" : ak === "runbay" ? " run" : "") }, layers.markers);
      mk = { g, bg: el("rect", { rx: 9, height: 18 }, g), t: txt(g, 0, 0, "", { "text-anchor": "middle" }) };
      markers.set(ak, mk);
    }
    mk.hidden = hidden;
    const p = markerPt(ak), s = "+" + hidden.length, w = tw(s, FONT.small) + 16;
    mk.g.setAttribute("transform", `translate(${p[0].toFixed(1)},${(p[1] - 10).toFixed(1)})`);
    mk.bg.setAttribute("x", -w / 2); mk.bg.setAttribute("y", -12); mk.bg.setAttribute("width", w);
    mk.t.setAttribute("y", 1.5); mk.t.textContent = s;
    mk.g.dataset.key = "more:" + ak;
    mk.box = { x: p[0] - w / 2, y: p[1] - 22, w, h: 18 };
    mk.pt = [p[0], p[1] - 22];
  }
  // basement pods: dormant sessions, most recently active first
  let basementList = [];
  function allocBasement(list, snap) {
    list.sort((a, b) => (b.s.last_ts || 0) - (a.s.last_ts || 0) || (a.id < b.id ? -1 : 1));
    const C = LAY.cells, cap = list.length > C.cap ? C.cap - 1 : C.cap;
    basementList = list;
    list.forEach((b, i) => {
      if (i >= cap) { b.hiddenFull = true; setDest(b, "basement", null, SP.base(), BASE_K * LAY.k0, snap); return; }
      b.hiddenFull = false;
      const c = i % C.cols, r = Math.floor(i / C.cols);
      const x = C.x0 + c * C.cellW + 32, y = C.y0 + r * (C.cellH + C.gapY) + C.cellH - 12;
      setDest(b, "basement", null, [x, y], BASE_K * LAY.k0, snap);
    });
  }

  // ======================= routes (screen polylines) =======================
  // floor-graph route between two world points in graph areas; lane offset shifts corridor points
  function graphRoute(aArea, aw, bArea, bw, off) {
    off = off || 0;
    const ea = ENTRY[aArea], eb = ENTRY[bArea];
    const pa = nodeAt(ea.node), pb = nodeAt(eb.node);
    const out = [];
    if (aw) out.push(aw);
    out.push(...ea.pts);
    for (const i of graphPath(pa, pb)) { const n = NODES[i]; out.push([n.x + (n.v ? off : 0), n.y + (n.h ? off : 0), 0]); }
    out.push(...eb.pts.slice().reverse());
    if (bw) out.push(bw);
    return out;
  }
  const toS = (w) => P(w[0], w[1], w[2] || 0);
  // screen points from an area point out to the lift's floor point
  function toLift(area, w) {
    if (area === "basement") return [SP.base(), SP.floor()];
    if (area === "lift") return [SP.floor()];
    if (AREAS[area] && AREAS[area].layer === "deck") return [SP.catwalk(), SP.deck(), SP.floor()];
    const g = graphRoute(area, null, area, null).slice(0, ENTRY[area].pts.length); // area chain only
    const out = g.map(toS);
    const ni = nodeAt(ENTRY[area].node), li = nodeAt(LIFT_NODE);
    for (const i of graphPath(ni, li)) out.push(P(NODES[i].x, NODES[i].y, 0));
    out.push(SP.floor());
    return out;
  }
  function routeScreen(aArea, aw, aS, bArea, bw, bS) {
    let out;
    const layer = (a) => (AREAS[a] ? AREAS[a].layer : a);
    if (aArea === bArea || (layer(aArea) === "deck" && layer(bArea) === "deck")) out = [aS, bS];
    else if (GRAPH_AREAS.has(aArea) && GRAPH_AREAS.has(bArea)) out = graphRoute(aArea, aw, bArea, bw).map(toS);
    else if (aArea === "lift" && layer(bArea) === "deck") out = [SP.top(), SP.deck(), SP.catwalk(), bS];
    else {
      const up = toLift(aArea, aw), down = toLift(bArea, bw).reverse();
      out = [aS || SP.floor(), ...up, ...down.slice(1), bS];
    }
    const res = [];
    for (const p of out) if (p && (!res.length || Math.hypot(p[0] - res[res.length - 1][0], p[1] - res[res.length - 1][1]) > 0.5)) res.push(p);
    return res;
  }

  // ======================= movement =======================
  function startWalk(o, ptsS, entering, leaving) {
    if (!animOK() || ptsS.length < 2) { const e = ptsS[ptsS.length - 1]; if (e) { o.sx = e[0]; o.sy = e[1]; } o.path = null; o.dirty = true; return; }
    const segs = [0];
    for (let i = 1; i < ptsS.length; i++) segs.push(segs[i - 1] + Math.hypot(ptsS[i][0] - ptsS[i - 1][0], ptsS[i][1] - ptsS[i - 1][1]));
    const len = segs[segs.length - 1];
    if (len < 1) { o.sx = ptsS[ptsS.length - 1][0]; o.sy = ptsS[ptsS.length - 1][1]; o.path = null; o.dirty = true; return; }
    // a layer change (it rides the lift) takes 1-2 s; a move inside a layer 0.7-1.6 s
    const viaLift = ptsS.some((p) => Math.abs(p[0] - shaftX()) < 0.5);
    const dur = viaLift ? clamp(len / 0.55, 1000, 2000) : clamp(len / 0.45, 700, 1600);
    o.path = { pts: ptsS, segs, len, t0: performance.now(), dur, entering, leaving };
    if (entering) { o.sx = ptsS[0][0]; o.sy = ptsS[0][1]; o.opacity = 0; }
    o.entering = false;
  }
  function startLeave(b) {
    const r = b.area ? [[b.sx, b.sy], ...toLift(b.area, b.slotW)] : [[b.sx, b.sy]];
    b.area = null; b.slot = null; b.slotW = null;
    if (!animOK() || r.length < 2) { b.path = null; b.gone = true; return; }
    startWalk(b, r, false, true);
  }
  function stepPath(o, now) {
    const p = o.path;
    if (!p) return false;
    const u = clamp((now - p.t0) / p.dur, 0, 1), e = easeIO(u), dist = e * p.len;
    let i = 1; while (i < p.segs.length - 1 && p.segs[i] < dist) i++;
    const s0 = p.segs[i - 1], s1 = p.segs[i], f = s1 > s0 ? (dist - s0) / (s1 - s0) : 1;
    o.sx = p.pts[i - 1][0] + (p.pts[i][0] - p.pts[i - 1][0]) * f;
    o.sy = p.pts[i - 1][1] + (p.pts[i][1] - p.pts[i - 1][1]) * f;
    if (p.entering) o.opacity = clamp(u * 5, 0, 1);
    if (p.leaving) o.opacity = clamp((1 - u) * 4, 0, 1);
    o.dirty = true;
    if (u >= 1) { o.path = null; if (p.leaving) o.gone = true; return false; }
    return true;
  }

  // ======================= subagent phases (hand-offs) =======================
  function stepMini(m, now) {
    const parent = bots.get(m.parentId);
    if (m.popT != null) { const u = clamp((now - m.popT) / 420, 0, 1); m.scale = easeBack(u); m.dirty = true; if (u >= 1) m.popT = null; }
    switch (m.phase) {
      case "await": {
        m.opacity = 0;
        const ready = parent && !parent.path && !m.path && m.slot && m.cond && m.cond.ok;
        if (ready) { m.phase = "brief"; sendPacket("brief", m, () => { m.phase = "work"; m.opacity = 1; m.popT = performance.now(); m.scale = 0; }); }
        else if (!parent || now - m.t0 > 6000) { m.phase = "work"; m.opacity = 1; m.popT = now; m.scale = 0; }
        break;
      }
      case "work":
        stepPath(m, now);
        if (m.reportWanted && parent && !parent.path && !m.path && m.cond && m.cond.ok) {
          m.reportWanted = false; m.phase = "report";
          sendPacket("report", m, () => { if (parent) parent.ackUntil = performance.now() + 700; startFade(m, performance.now()); });
        } else if (m.reportWanted && (!parent || parent.leaving || now - m.t0 > 60000)) { m.reportWanted = false; startFade(m, now); }
        break;
      case "fade": {
        const u = clamp((now - m.t0) / 500, 0, 1);
        m.opacity = 1 - u; m.scale = 1 - 0.4 * u; m.dirty = true;
        if (u >= 1) { removeMini(m); return; }
        break;
      }
    }
  }

  // ======================= tethers + packets =======================
  const LANES = [-0.32, 0.32, -0.12, 0.12, -0.52, 0.52];
  function tetherScreen(parent, m, n) {
    const off = LANES[(n - 1) % LANES.length];
    const pa = parent.area, sub = m.area;
    if (pa === sub) return [parent.slot, m.slot];
    let head = [], fromNode;
    if (AREAS[pa].layer === "deck") {
      const px = PORTS[(n - 1) % PORTS.length];
      head = [parent.slot, P(px, RAIL_Y, DECKZ + 0.02), P(px, RAIL_Y, 0.03)];
      fromNode = nodeAt([px, RAIL_Y]);
    } else if (pa === "basement") {
      head = [SP.floor()];
      fromNode = nodeAt(LIFT_NODE);
    } else {
      head = [parent.slot, ...ENTRY[pa].pts.map(toS)];
      fromNode = nodeAt(ENTRY[pa].node);
    }
    const mid = graphPath(fromNode, nodeAt(ENTRY[sub].node)).map((i) => { const nd = NODES[i]; return P(nd.x + (nd.v ? off : 0), nd.y + (nd.h ? off : 0), 0.03); });
    const tail = [...ENTRY[sub].pts.slice().reverse().map(toS), m.slot];
    const out = [];
    for (const p of [...head, ...mid, ...tail]) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 0.5) out.push(p);
    return out;
  }
  function updateConduits() {
    for (const m of minis.values()) {
      const parent = bots.get(m.parentId);
      const n = parent && orNum.get(parent.id);
      const show = !m.generic && parent && n && parent.slot && m.slot && parent.area && m.area && !parent.leaving && !m.hiddenFull;
      if (!show) { if (m.cond) { m.cond.g.style.display = "none"; m.cond.ok = false; } continue; }
      if (!m.cond) {
        const g = el("g", { class: "flx-cond" }, layers.conduits);
        m.cond = { g, under: el("path", { class: "u" }, g), wide: el("path", { class: "w" }, g), core: el("path", { class: "c" }, g), dash: el("path", { class: "d" }, g), key: "" };
      }
      const col = OR_COLS[(n - 1) % OR_COLS.length];
      const moving = !!(parent.path || m.path);
      const key = parent.area + "|" + parent.slot.join() + "|" + m.slot.join() + "|" + n + "|" + LAY.key + "|" + (parent.hiddenFull ? 1 : 0);
      if (m.cond.key !== key) {
        m.cond.key = key;
        const sp = tetherScreen(parent.hiddenFull ? Object.assign({}, parent, { slot: markers.get(parent.area) ? markers.get(parent.area).pt : parent.slot }) : parent, m, n);
        const d = "M" + sp.map((q) => q[0].toFixed(1) + " " + q[1].toFixed(1)).join(" L");
        for (const k of ["under", "wide", "core", "dash"]) m.cond[k].setAttribute("d", d);
        m.cond.wide.setAttribute("stroke", col); m.cond.core.setAttribute("stroke", col);
        const segs = [0]; for (let i = 1; i < sp.length; i++) segs.push(segs[i - 1] + Math.hypot(sp[i][0] - sp[i - 1][0], sp[i][1] - sp[i - 1][1]));
        m.cond.sp = sp; m.cond.segs = segs;
      }
      m.cond.ok = !moving;
      m.cond.g.style.display = "";
      const op = moving ? "0" : (m.phase === "fade" ? (m.opacity * 0.9).toFixed(2) : "1");
      if (m.cond._op !== op) { m.cond.g.style.opacity = op; m.cond._op = op; }
    }
  }
  function sendPacket(kind, m, done) {
    if (!animOK() || !m.cond || !m.cond.sp || m.cond.sp.length < 2) { done && done(); return; }
    const g = el("g", { class: "flx-packet " + kind }, layers.packets);
    const c = kind === "brief" ? "#9ff7d6" : "#ffe28a";
    el("circle", { r: 10, fill: `url(#flxG-${kind})` }, g);
    el("rect", { x: -5, y: -3.2, width: 10, height: 6.4, rx: 2, fill: c, stroke: "#fff", "stroke-width": 0.8 }, g);
    const lab = kind === "brief" ? "BRIEF v" : "REPORT ^";
    el("rect", { x: 7, y: -15, width: tw(lab, `800 8px ${F_MONO}`) + 10, height: 12, rx: 3, fill: "#0a121c", stroke: c, "stroke-width": 0.8 }, g);
    txt(g, 12, -6, lab, { "font-size": 8, "font-weight": 800, "letter-spacing": 1, fill: c, "font-family": F_MONO });
    const len = m.cond.segs[m.cond.segs.length - 1];
    packets.push({ g, m, kind, t0: performance.now(), dur: clamp(len / 0.32, 800, 2600), done });
  }
  function stepPackets(now) {
    for (let i = packets.length - 1; i >= 0; i--) {
      const p = packets[i], cd = p.m.cond, u = clamp((now - p.t0) / p.dur, 0, 1);
      if (cd && cd.sp) {
        const e = easeIO(u), L = cd.segs[cd.segs.length - 1], dist = (p.kind === "brief" ? e : 1 - e) * L;
        let j = 1; while (j < cd.segs.length - 1 && cd.segs[j] < dist) j++;
        const s0 = cd.segs[j - 1], s1 = cd.segs[j], f = s1 > s0 ? (dist - s0) / (s1 - s0) : 1;
        p.g.setAttribute("transform", `translate(${(cd.sp[j - 1][0] + (cd.sp[j][0] - cd.sp[j - 1][0]) * f).toFixed(1)},${(cd.sp[j - 1][1] + (cd.sp[j][1] - cd.sp[j - 1][1]) * f).toFixed(1)})`);
      }
      if (u >= 1) { p.g.remove(); packets.splice(i, 1); p.done && p.done(); }
    }
  }

  // ======================= cards =======================
  // Margin-column cards, width = the column width. Each kind has degradation levels (smaller when a column is
  // crowded). Airlock and run-bay cards are always shown; the rest follow the labels toggle.
  const LV_MAX = { main: 2, need: 2, run: 2, sub: 1 };
  function ckind(o) { return o.kind === "sub" ? "sub" : o.area === "airlock" ? "need" : o.area === "runbay" ? "run" : "main"; }
  function cprio(o) { const k = ckind(o); return k === "need" ? 0 : k === "run" ? 1 : k === "sub" ? 4 : AREAS[o.area] && AREAS[o.area].layer === "deck" ? 2 : 3; }
  function specFor(o, level) { const k = ckind(o); return k === "sub" ? subSpec(o, level) : k === "need" ? needSpec(o, level) : k === "run" ? runSpec(o, level) : mainSpec(o, level); }
  function cardFrame(g, w, h, sc, o) {
    o = o || {};
    el("rect", { x: 1.5, y: 3, width: w, height: h, rx: 5, fill: "#000", opacity: 0.35 }, g);
    el("rect", { x: 0, y: 0, width: w, height: h, rx: 5, fill: o.bg || "url(#flxLbl)", stroke: rgba(sc, o.dim ? 0.38 : 0.72), "stroke-width": o.thick || 1 }, g);
    el("rect", { x: 0, y: 0, width: 3, height: h, rx: 1.5, fill: sc }, g);
    if (h > 24) el("path", { d: `M${w - 10} 0 H${w} V10`, fill: "none", stroke: sc, "stroke-width": 1.4, opacity: 0.9 }, g);
  }
  function chipTo(g, x, y, s, col, outline) {
    const w = tw(s, FONT.chip) + 10;
    el("rect", { x, y, width: w, height: outline ? 12 : 13, rx: 3, fill: outline ? "none" : col, stroke: outline ? col : "none", "stroke-width": 1 }, g);
    txt(g, x + 5, y + (outline ? 9 : 9.5), s, { class: "lt-chip", fill: outline ? shade(col, 1.25) : "#04120c" });
    return w;
  }
  function gauge(g, x, y, w, p) {
    el("rect", { x, y, width: w, height: 4, rx: 2, fill: "#1a2536" }, g);
    if (p != null) el("rect", { x, y, width: Math.max(2, (w * p) / 100), height: 4, rx: 2, fill: gaugeCol(p) }, g);
    for (let t = 1; t < 10; t++) el("line", { x1: x + (w * t) / 10, y1: y, x2: x + (w * t) / 10, y2: y + 4, stroke: "#0a101b", "stroke-width": 0.8 }, g);
  }
  function projLine(g, x, y, s, col, extra, maxW) {
    const proj = projName(s.project), model = shortModel(s.model) || famKey(s.model);
    const t = txt(g, x, y, "", { class: "lt-sub" });
    const a = el("tspan", {}, t), b = el("tspan", { fill: col, "font-weight": 700 }, t);
    const room = maxW - tw(model + (extra || ""), FONT.sub) - tw("  /  ", FONT.sub);
    a.textContent = fitPx(proj, Math.max(30, room), FONT.sub) + "  /  "; b.textContent = model;
    if (extra) { const c = el("tspan", { fill: "#6f86a3" }, t); c.textContent = extra; }
  }
  function mainSpec(o, level) {
    const s = o.s, col = famCol(s.model), w = LAY.colW, n = orNum.get(o.id);
    const chip = n ? "OR-" + n : FLOOR_ST.has(o.area) ? "MAIN" : null;
    const chipCol = n ? OR_COLS[(n - 1) % OR_COLS.length] : shade(col, 1.3);
    const chipW = chip ? tw(chip, FONT.chip) + 10 + 6 : 0;
    const pct = ctxShow(s.ctx_pct);
    const act = "> " + ((s.last_activity && s.last_activity.text) || doingText(s) || "working");
    if (level >= 2) {
      const right = pct == null ? "" : pct + "%";
      const t = fitPx(s.title || "(untitled)", w - 24 - chipW - tw(right, FONT.smono) - 10, FONT.small);
      return { w, h: 22, draw(g) {
        cardFrame(g, w, 22, col);
        let x = 12; if (chip) x += chipTo(g, x, 4.5, chip, chipCol, !n) + 6;
        txt(g, x, 15, t, { class: "lt-small" });
        txt(g, w - 10, 15, right, { class: "lt-smono", "text-anchor": "end", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
      } };
    }
    const title = fitPx(s.title || "(untitled)", w - 34 - chipW, FONT.title);
    const actT = fitPx(act, w - 22, FONT.mono);
    if (level === 1) return { w, h: 36, draw(g) {
      cardFrame(g, w, 36, col);
      let x = 12; if (chip) x += chipTo(g, x, 5, chip, chipCol, !n) + 6;
      txt(g, x, 16, title, { class: "lt-title" });
      txt(g, 12, 30, actT, { class: "lt-mono", fill: shade(col, 1.45) });
      el("circle", { cx: w - 14, cy: 12, r: 3, fill: col, class: "flx-pulse" }, g);
    } };
    return { w, h: 62, draw(g) {
      cardFrame(g, w, 62, col);
      let x = 12; if (chip) x += chipTo(g, x, 5, chip, chipCol, !n) + 6;
      txt(g, x, 16, title, { class: "lt-title" });
      projLine(g, 12, 30, s, col, "  --  " + AREAS[o.area].label, w - 24);
      gauge(g, 12, 37, 90, pct);
      txt(g, 108, 41.5, pct == null ? "ctx --" : `ctx ${pct}%`, { class: "lt-mono", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
      txt(g, 12, 55, actT, { class: "lt-mono", fill: shade(col, 1.45) });
      el("circle", { cx: w - 14, cy: 12, r: 3, fill: col, class: "flx-pulse" }, g);
    } };
  }
  function needSpec(o, level) {
    const s = o.s, col = famCol(s.model), w = LAY.colW, pct = ctxShow(s.ctx_pct);
    const ask = s.needs_action || "waiting for you";
    if (level >= 2) {
      const t = fitPx(s.title || "(untitled)", w - 40, FONT.small);
      return { w, h: 22, draw(g) { cardFrame(g, w, 22, NEED, { bg: "#1a0c14" }); txt(g, 12, 15, t, { class: "lt-small" }); el("path", { d: `M${w - 12} 5 l5 6 -5 6 -5 -6 z`, fill: NEED }, g); } };
    }
    const title = fitPx(s.title || "(untitled)", w - 34, FONT.big);
    const askT = fitPx(ask, w - 24 - tw("NEEDS YOU  ", FONT.mono), FONT.mono);
    const line = (g, y) => { const t = txt(g, 12, y, "", { class: "lt-mono" }); const a = el("tspan", { fill: NEED, "font-weight": 800 }, t); a.textContent = "NEEDS YOU  "; const b = el("tspan", { fill: "#ffc2cd" }, t); b.textContent = askT; };
    if (level === 1) return { w, h: 36, draw(g) { cardFrame(g, w, 36, NEED, { bg: "#1a0c14", thick: 1.4 }); txt(g, 12, 16, title, { class: "lt-big" }); line(g, 30); el("circle", { cx: w - 14, cy: 12, r: 3.5, fill: NEED, class: "flx-pulse fast" }, g); } };
    return { w, h: 60, draw(g) {
      cardFrame(g, w, 60, NEED, { bg: "#1a0c14", thick: 1.6 });
      txt(g, 12, 17, title, { class: "lt-big" });
      projLine(g, 12, 31, s, col, "", w - 140);
      gauge(g, w - 122, 27, 58, pct);
      txt(g, w - 10, 31.5, pct == null ? "ctx --" : `ctx ${pct}%`, { class: "lt-smono", "text-anchor": "end", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
      line(g, 50);
      el("circle", { cx: w - 14, cy: 12, r: 3.5, fill: NEED, class: "flx-pulse fast" }, g);
    } };
  }
  function runSpec(o, level) {
    const s = o.s, col = famCol(s.model), w = LAY.colW, pct = ctxShow(s.ctx_pct);
    const tasks = bgOf(s), el0 = bgElapsed(s), n = tasks.length;
    const elT = el0 == null ? "--" : fmtElapsed(el0);
    const jobs = n === 1 ? "1 background job" : n + " background jobs";
    if (level >= 2) {
      const t = fitPx(s.title || "(untitled)", w - 34 - tw("00h 00m", FONT.smono), FONT.small);
      return { w, h: 22, draw(g) { cardFrame(g, w, 22, RUN, { bg: "#17120a" }); txt(g, 12, 15, t, { class: "lt-small" }); txt(g, w - 10, 15, elT, { class: "lt-smono flx-el", "text-anchor": "end", fill: "#ffe2b8" }); } };
    }
    const title = fitPx(s.title || "(untitled)", w - 34, FONT.title);
    if (level === 1) return { w, h: 36, draw(g) {
      cardFrame(g, w, 36, RUN, { bg: "#17120a" });
      txt(g, 12, 16, title, { class: "lt-title" });
      const t = txt(g, 12, 30, "", { class: "lt-mono" }); const a = el("tspan", { fill: RUN, "font-weight": 800 }, t); a.textContent = "ELAPSED "; const b = el("tspan", { fill: "#fff1dd", class: "flx-el" }, t); b.textContent = elT; const c = el("tspan", { fill: "#b9a27e" }, t); c.textContent = "  " + (n > 1 ? n + " jobs" : "1 job");
    } };
    const brief = fitPx("$ " + String((tasks[0] && tasks[0].brief) || "background command").replace(/^Bash:\s*/, ""), w - 24, FONT.mono);
    return { w, h: 74, draw(g) {
      cardFrame(g, w, 74, RUN, { bg: "#17120a" });
      txt(g, 12, 17, title, { class: "lt-title" });
      projLine(g, 12, 31, s, col, "", w - 140);
      gauge(g, w - 122, 27, 58, pct);
      txt(g, w - 10, 31.5, pct == null ? "ctx --" : `ctx ${pct}%`, { class: "lt-smono", "text-anchor": "end", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
      txt(g, 12, 48, brief, { class: "lt-mono", fill: "#ffe2b8" });
      el("circle", { cx: 17, cy: 61.5, r: 5, fill: "none", stroke: RUN, "stroke-width": 1.3 }, g);
      el("line", { x1: 17, y1: 61.5, x2: 17, y2: 58, stroke: "#ffe2b8", "stroke-width": 1.3, "stroke-linecap": "round", class: "flx-hand" }, g);
      txt(g, 27, 65, "ELAPSED", { class: "lt-chip", fill: RUN, "letter-spacing": 1.2 });
      txt(g, 27 + tw("ELAPSED", FONT.chip) + 14, 65, elT, { class: "lt-mono flx-el", fill: "#fff1dd", "font-weight": 700 });
      txt(g, w - 10, 65, jobs, { class: "lt-smono", "text-anchor": "end", fill: "#b9a27e" });
    } };
  }
  function subSpec(o, level) {
    const parent = bots.get(o.parentId), n = parent && orNum.get(parent.id);
    const col = MODEL[subFam(o)], w = LAY.colW;
    const chip = n ? "OR-" + n : null, chipW = chip ? tw(chip, FONT.chip) + 10 + 8 : 0;
    const type = fitPx(o.generic ? "subagent" : (o.info && o.info.type) || "agent", w - 24 - chipW, FONT.type);
    const chipAt = (g, y) => { if (chip) chipTo(g, 14 + tw(type, FONT.type), y, chip, OR_COLS[(n - 1) % OR_COLS.length], true); };
    if (level >= 1) return { w, h: 18, draw(g) { cardFrame(g, w, 18, col); txt(g, 10, 12.8, type, { class: "lt-type", fill: shade(col, 1.35) }); chipAt(g, 3); } };
    const act = fitPx("> " + ((o.info && o.info.last_activity && o.info.last_activity.text) || "starting"), w - 20, FONT.mono);
    return { w, h: 34, draw(g) { cardFrame(g, w, 34, col); txt(g, 10, 14.5, type, { class: "lt-type", fill: shade(col, 1.35) }); chipAt(g, 4.5); txt(g, 10, 28, act, { class: "lt-mono", fill: "#c7d3e3" }); } };
  }
  function labelSig(o) {
    if (o.kind === "sub") return [o.info && o.info.type, o.info && o.info.last_activity && o.info.last_activity.text, o.info && o.info.model, orNum.get(o.parentId)].join("|");
    const s = o.s, t = bgOf(s)[0];
    return [o.area, s.title, s.project, s.model, stateOf(s), ctxShow(s.ctx_pct), s.needs_action, s.last_activity && s.last_activity.text, orNum.get(o.id), t && t.brief, t && t.started_ts, bgOf(s).length].join("|");
  }
  // anchor = screen point just above a unit (labels anchor to the target slot, so they do not chase walkers)
  function anchorOf(o, atTarget) {
    if (o.hiddenFull && o.area && markers.get(o.area)) return markers.get(o.area).pt;
    const p = atTarget && o.slot ? o.slot : [o.sx, o.sy];
    return [p[0], p[1] - unitTop(o) * o.k * (o.kind === "sub" ? Math.max(0.001, o.scale) : 1)];
  }
  // margin columns: cards are stacked by anchor height on the side nearer to their unit (airlock -> left,
  // run bay -> right), shrunk level by level (lowest priority first) and dropped last if a column is full
  function layoutLabels() {
    layoutDirty = false;
    if (!LAY || LAY.narrow) { for (const l of labels.values()) { l.g.style.display = "none"; l.lead.style.display = "none"; } return; }
    // with the basement open the world is slid up by SLIDE: keep cards inside the part still on screen
    const W = LAY.W, top = 8 + (basementOpen ? LAY.SLIDE : 0), bottom = LAY.H - LAY.STRIP - 8, gap = 6;
    const items = { left: [], right: [] };
    const want = (o) => {
      if (!o.area || o.area === "basement") return false;
      if (o.kind === "main" && (o.area === "airlock" || o.area === "runbay")) return true;
      if (labelMode !== "always") return false;
      return o.kind === "main" || (!o.generic && o.phase !== "fade" && !o.hiddenFull);
    };
    for (const b of bots.values()) if (!b.leaving && b.slot && want(b)) items[side(b)].push(mkItem(b));
    for (const m of minis.values()) if (m.slot && want(m)) items[side(m)].push(mkItem(m));
    const seen = new Set();
    for (const sd of ["left", "right"]) {
      const list = items[sd].sort((a, b) => a.ay - b.ay || (a.key < b.key ? -1 : 1));
      const sum = () => list.reduce((a, it) => a + it.h, 0) + gap * Math.max(0, list.length - 1);
      while (sum() > bottom - top) {
        let c = null;
        for (const it of list) if (it.lv < LV_MAX[it.kind] && (!c || it.prio > c.prio || (it.prio === c.prio && (it.lv < c.lv || (it.lv === c.lv && it.ay > c.ay))))) c = it;
        if (!c) break;
        c.lv++; c.sp = specFor(c.o, c.lv); c.h = c.sp.h;
      }
      while (sum() > bottom - top && list.length) {
        let c = list[0];
        for (const it of list) if (it.prio > c.prio || (it.prio === c.prio && it.ay > c.ay)) c = it;
        list.splice(list.indexOf(c), 1);
      }
      let y = top;
      for (const it of list) { it.y = Math.max(clamp(it.ay - it.h / 2, top, bottom - it.h), y); y = it.y + it.h + gap; }
      let lim = bottom;
      for (let i = list.length - 1; i >= 0; i--) { const it = list[i]; if (it.y + it.h > lim) it.y = lim - it.h; lim = it.y - gap; }
      const x = sd === "left" ? 8 : W - 8 - LAY.colW;
      for (const it of list) { seen.add(it.key); placeLabel(it, x, sd); }
    }
    for (const [key, l] of labels) if (!seen.has(key)) { l.g.remove(); l.lead.remove(); labels.delete(key); }
    renderHover();
  }
  function side(o) { if (o.area === "airlock") return "left"; if (o.area === "runbay") return "right"; return anchorOf(o, true)[0] < LAY.W / 2 ? "left" : "right"; }
  function mkItem(o) { const sp = specFor(o, 0), a = anchorOf(o, true); return { o, key: o.g.dataset.key, kind: ckind(o), prio: cprio(o), lv: 0, sp, h: sp.h, ay: a[1], ax: a[0] }; }
  function placeLabel(it, x, sd) {
    const o = it.o, key = it.key;
    let l = labels.get(key);
    if (!l) {
      l = { key, o, g: el("g", { class: "flx-label" }, layers.labels), lead: el("g", { class: "flx-lead" }, layers.leaders), sig: "", fresh: true };
      l.line = el("polyline", { fill: "none" }, l.lead); l.dot1 = el("circle", { r: 2.2 }, l.lead); l.dot2 = el("circle", { r: 2.2 }, l.lead);
      l.g.dataset.detail = o.kind === "sub" ? o.parentId : o.id; l.g.dataset.key = key;
      labels.set(key, l);
    }
    l.o = o; l.placed = true; l.side = sd; l.g.style.display = ""; l.lead.style.display = "";
    l.tx = x; l.ty = it.y; l.w = it.sp.w; l.h = it.h; l.level = it.lv;
    if (!animOK() || l.fresh) { l.cx = l.tx; l.cy = l.ty; }
    l.fresh = false;
    const sig = it.lv + "|" + it.sp.w + "|" + labelSig(o);
    if (sig !== l.sig) { l.sig = sig; l.g.textContent = ""; it.sp.draw(l.g); }
    const kind = ckind(o);
    const sc = kind === "need" ? NEED : kind === "run" ? RUN : o.kind === "sub" ? (orNum.get(o.parentId) ? OR_COLS[(orNum.get(o.parentId) - 1) % OR_COLS.length] : MODEL[subFam(o)]) : famCol(o.s.model);
    l.line.setAttribute("stroke", sc); l.dot1.setAttribute("fill", sc); l.dot2.setAttribute("fill", sc);
    l.lead.style.opacity = kind === "sub" ? "0.75" : "0.9";
    l.dirty = true;
  }
  function drawLabels() {
    for (const l of labels.values()) {
      if (!l.placed) continue;
      const o = l.o;
      if (l.cx !== l.tx || l.cy !== l.ty) {
        if (!animOK()) { l.cx = l.tx; l.cy = l.ty; }
        else { const k = 0.18; l.cx += (l.tx - l.cx) * k; l.cy += (l.ty - l.cy) * k; if (Math.abs(l.tx - l.cx) + Math.abs(l.ty - l.cy) < 0.4) { l.cx = l.tx; l.cy = l.ty; } }
        l.dirty = true;
      }
      const vis = o.opacity > 0.02 && (o.g.style.display !== "none" || o.hiddenFull);
      const op = vis ? (o.kind === "sub" ? Math.min(1, o.opacity) : 1) : 0;
      if (l._op !== op) { l.g.style.opacity = op; l.lead.style.display = op ? "" : "none"; l._op = op; }
      if (!l.dirty) continue;
      l.dirty = false;
      l.g.setAttribute("transform", `translate(${l.cx.toFixed(1)},${l.cy.toFixed(1)})`);
      const a = anchorOf(o, false);
      const ex = l.side === "left" ? l.cx + l.w : l.cx, ey = clamp(a[1], l.cy + 6, l.cy + l.h - 6);
      // leader: from the card's inner edge, a short horizontal stub, then straight to the unit
      const sx = l.side === "left" ? ex + 10 : ex - 10;
      l.line.setAttribute("points", `${ex.toFixed(1)},${ey.toFixed(1)} ${sx.toFixed(1)},${ey.toFixed(1)} ${a[0].toFixed(1)},${a[1].toFixed(1)}`);
      l.dot1.setAttribute("cx", a[0].toFixed(1)); l.dot1.setAttribute("cy", a[1].toFixed(1));
      l.dot2.setAttribute("cx", ex.toFixed(1)); l.dot2.setAttribute("cy", ey.toFixed(1));
    }
  }
  // hover: the card of the unit under the pointer (or an outline round its column card)
  function renderHover() {
    const hl = layers && layers.hover;
    if (!hl) return;
    hl.textContent = "";
    if (!hoverKey || !LAY || LAY.narrow) return;
    const o = objOfKey(hoverKey);
    if (!o || o.kind === "more" || o.kind === "dorm" || !o.area || o.area === "basement") return;
    const l = labels.get(hoverKey);
    if (l && l.placed) { el("rect", { x: l.cx - 3, y: l.cy - 3, width: l.w + 6, height: l.h + 6, rx: 7, fill: "none", stroke: "#e8f6ff", "stroke-width": 1, opacity: 0.7 }, hl); return; }
    const sp = specFor(o, 0), a = anchorOf(o, false);
    const x = clamp(a[0] - sp.w / 2, 4, LAY.W - sp.w - 4), y = clamp(a[1] - 18 - sp.h, 4 + LAY.SLIDE * (basementOpen ? 1 : 0), LAY.HT - sp.h - 4);
    const g = el("g", { class: "flx-label hov", transform: `translate(${x.toFixed(1)},${y.toFixed(1)})` }, hl);
    g.dataset.detail = o.kind === "sub" ? o.parentId : o.id; g.dataset.key = hoverKey;
    el("rect", { x: -3, y: -3, width: sp.w + 6, height: sp.h + 6, rx: 7, fill: "none", stroke: "#e8f6ff", "stroke-width": 1, opacity: 0.6 }, g);
    sp.draw(g);
  }
  function objOfKey(k) {
    if (!k) return null;
    if (k.startsWith("s:")) return bots.get(k.slice(2));
    if (k.startsWith("m:")) return minis.get(k.slice(2));
    if (k.startsWith("more:")) return { kind: "more", room: k.slice(5) };
    if (k.startsWith("d:")) return { kind: "dorm", id: k.slice(2) };
    return null;
  }

  // ======================= basement: strip (collapsed) and pods (open) =======================
  let stripSig = "", cellSig = "";
  function renderStrip() {
    if (!LAY || LAY.narrow || !layers) return;
    const dorm = basementList.filter((b) => !b.leaving);
    const sig = [LAY.key, basementOpen, ...dorm.map((b) => b.id + ":" + b.fam + ":" + ctxShow(b.s.ctx_pct))].join("|");
    if (sig === stripSig) return;
    stripSig = sig;
    const g = layers.strip; g.textContent = "";
    const W = LAY.W, y0 = LAY.H - LAY.STRIP, h = LAY.STRIP;
    const sg = el("g", { class: "flx-strip" }, g);
    el("rect", { x: 0, y: y0, width: W, height: h, fill: "url(#flxStripG)" }, sg);
    el("rect", { x: 0.5, y: y0 + 0.5, width: W - 1, height: h - 1, fill: "none", stroke: "#24405f", class: "flx-strip-face" }, sg);
    for (let x = 0; x < W; x += 40) el("rect", { x, y: y0, width: 20, height: 2.5, fill: "#e0a21a", opacity: 0.35 }, sg);
    el("line", { x1: 0, y1: y0, x2: W, y2: y0, stroke: "#58c8ff", "stroke-width": 1, opacity: 0.5 }, sg);
    el("rect", { x: 16, y: y0 + 11, width: 30, height: 16, rx: 3, fill: IDLE }, sg);
    txt(sg, 31, y0 + 23, "B1", { "text-anchor": "middle", class: "flx-strip-code" });
    const head = `B1 -- ${dorm.length} dormant`;
    txt(sg, 54, y0 + 23.5, head, { class: "flx-strip-t" });
    txt(sg, 54, y0 + 41, "BASEMENT  //  idle sessions, out of the way", { class: "flx-strip-s" });
    // open / close button
    const bw = 172, bx = W - bw - 18, by = y0 + 15;
    const btn = el("g", { class: "flx-strip-btn", role: "button", tabindex: "0", "aria-pressed": basementOpen ? "true" : "false", "aria-label": basementOpen ? "Close the basement" : "Open the basement" }, sg);
    el("rect", { x: bx, y: by, width: bw, height: 26, rx: 4 }, btn);
    txt(btn, bx + bw / 2, by + 17, basementOpen ? "CLOSE BASEMENT  ^" : "OPEN BASEMENT  v", { "text-anchor": "middle" });
    // tiny dormant cores: family colour + ctx tick, titles on hover
    const x0 = Math.max(54 + tw(head, FONT.strip), 54 + tw("BASEMENT  //  idle sessions, out of the way", FONT.stripSub)) + 34;
    const hint = basementOpen ? "click the strip again to close" : "titles on hover";
    const x1 = bx - tw(hint, `italic 500 9px ${F_SANS}`) - 26;
    const avail = Math.max(0, x1 - x0);
    const step = clamp(avail / Math.max(1, dorm.length), 15, 34);
    const fit = Math.min(dorm.length, Math.max(0, Math.floor((avail - (dorm.length * step > avail ? 26 : 0)) / step)));
    const r = step >= 26 ? 1 : step / 26;
    dorm.slice(0, fit).forEach((b, i) => {
      const cx = x0 + i * step + step / 2, cy = y0 + 30, s = b.s, f = b.fam, col = MODEL[f], pct = ctxShow(s.ctx_pct);
      const u = el("g", { class: "flx-dorm" }, sg);
      u.dataset.key = "d:" + b.id; u.dataset.detail = b.id;
      el("ellipse", { cx, cy: cy + 7 * r, rx: 10 * r, ry: 4 * r, fill: "#0e1622", stroke: "#2a3a52", "stroke-width": 0.8 }, u);
      el("circle", { cx, cy: cy - 2, r: 9 * r, fill: `url(#flxGlow-${f}-idle)` }, u);
      el("circle", { cx, cy: cy - 2, r: 4.6 * r, fill: `url(#flxCore-${f}-idle)` }, u);
      el("ellipse", { cx, cy: cy - 2, rx: 7.5 * r, ry: 2.2 * r, fill: "none", stroke: dimCol(col), "stroke-width": 1 }, u);
      const tx = cx + 10 * r + 1;
      el("rect", { x: tx, y: cy - 10, width: 3, height: 16, rx: 1, fill: "#1a2536" }, u);
      if (pct != null) el("rect", { x: tx, y: (cy + 6 - (16 * pct) / 100).toFixed(1), width: 3, height: ((16 * pct) / 100).toFixed(1), rx: 1, fill: gaugeCol(pct), opacity: 0.85 }, u);
      el("rect", { x: cx - step / 2, y: cy - 16, width: step, height: 30, fill: "transparent" }, u);
    });
    if (fit < dorm.length) txt(sg, x0 + fit * step + 4, y0 + 34, "+" + (dorm.length - fit), { class: "flx-strip-more" });
    txt(sg, x1 + 10, y0 + 33, hint, { class: "flx-strip-hint" });
  }
  function renderCells() {
    if (!LAY || LAY.narrow || !layers) return;
    const C = LAY.cells;
    const list = basementList.filter((b) => !b.leaving);
    const shown = list.filter((b) => !b.hiddenFull), extra = list.length - shown.length;
    const sig = [LAY.key, extra, ...shown.map((b) => [b.id, b.s.title, b.s.project, b.s.model, ctxShow(b.s.ctx_pct), idleText(b.s)].join("~"))].join("|");
    if (sig === cellSig) return;
    cellSig = sig;
    const g = layers.cells; g.textContent = "";
    const cell = (i) => ({ x: C.x0 + (i % C.cols) * C.cellW, y: C.y0 + Math.floor(i / C.cols) * (C.cellH + C.gapY) });
    shown.forEach((b, i) => {
      const { x, y } = cell(i), w = C.cellW - 10, h = C.cellH, s = b.s, col = famCol(s.model), pct = ctxShow(s.ctx_pct);
      const cg = el("g", { class: "flx-cell", transform: `translate(${x},${y})` }, g);
      cg.dataset.key = "s:" + b.id; cg.dataset.detail = b.id;
      el("rect", { x: 0, y: 0, width: w, height: h, rx: 5, fill: "#0b111c", stroke: rgba(IDLE, 0.4) }, cg);
      el("rect", { x: 0, y: 0, width: 3, height: h, rx: 1.5, fill: IDLE }, cg);
      // pod: a dim cradle the unit sleeps in
      el("ellipse", { cx: 32, cy: h - 12, rx: 20, ry: 7, fill: "#121c2a", stroke: "#3c6f99", "stroke-width": 1 }, cg);
      el("ellipse", { cx: 32, cy: h - 12, rx: 14, ry: 4.5, fill: "none", stroke: rgba("#4fd2ff", 0.4), "stroke-width": 1 }, cg);
      const tx = 62, tw0 = w - tx - 10;
      const it = idleText(s), itW = tw(it, FONT.smono);
      txt(cg, tx, 17, fitPx(s.title || "(untitled)", tw0 - itW - 8, FONT.cellT), { class: "lt-cell" });
      txt(cg, w - 8, 17, it, { class: "lt-smono", "text-anchor": "end", fill: "#8f9bb0" });
      projLine(cg, tx, 32, s, shade(col, 1.1), "", tw0);
      gauge(cg, tx, 40, Math.min(80, tw0 - 60), pct);
      txt(cg, tx + Math.min(80, tw0 - 60) + 6, 44.5, pct == null ? "ctx --" : `ctx ${pct}%`, { class: "lt-smono", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
    });
    if (extra > 0) {
      const { x, y } = cell(shown.length);
      const cg = el("g", { class: "flx-cell more", transform: `translate(${x},${y})` }, g);
      el("rect", { x: 0, y: 0, width: C.cellW - 10, height: C.cellH, rx: 5, fill: "#0b111c", stroke: rgba(IDLE, 0.4), "stroke-dasharray": "4 3" }, cg);
      txt(cg, (C.cellW - 10) / 2, C.cellH / 2 + 4, `+${extra} more dormant`, { class: "lt-cell", "text-anchor": "middle" });
    }
  }
  function applyBasement(animate) {
    if (!world || !LAY || LAY.narrow) return;
    if (!animate) { world.classList.add("noanim"); requestAnimationFrame(() => requestAnimationFrame(() => world && world.classList.remove("noanim"))); }
    world.style.transform = basementOpen ? `translateY(${(-(LAY.SLIDE / LAY.HT) * 100).toFixed(4)}%)` : "";
    if (root) root.classList.toggle("bopen", basementOpen);
  }
  function toggleBasement(force) {
    basementOpen = typeof force === "boolean" ? force : !basementOpen;
    try { localStorage.setItem("ad.floorBasement", basementOpen ? "open" : "closed"); } catch { /* ignore */ }
    applyBasement(!RM.matches);
    stripSig = ""; layoutDirty = true;
    if (!animOK() && LAY && !LAY.narrow) frame(performance.now());
    renderStrip();
    setHover(null); hideTip();
  }
  function onSceneClick(e) {
    const t = e.target;
    if (!t.closest) return;
    if (t.closest(".flx-dorm")) return; // a dormant core opens the drawer (app.js click delegate)
    if (t.closest(".flx-strip")) toggleBasement();
  }

  // ======================= per-frame =======================
  let depthSig = "", lastSec = -1;
  const RANK = { basement: 0, floor: 1, runbay: 1, airlock: 1, deck: 2 };
  function frame(now) {
    if (!LAY || LAY.narrow || !dyn) return;
    for (const b of [...bots.values()]) {
      stepPath(b, now);
      if (b.leaving && b.exiting && !b.path) {
        b.g.remove(); bots.delete(b.id);
        const l = labels.get(b.key); if (l) { l.g.remove(); l.lead.remove(); labels.delete(b.key); }
        for (const m of minis.values()) if (m.parentId === b.id) removeMini(m);
        layoutDirty = true; continue;
      }
      drawUnit(b, now);
    }
    for (const m of [...minis.values()]) { stepMini(m, now); if (minis.has(m.key)) drawUnit(m, now); }
    updateConduits();
    stepPackets(now);
    if (layoutDirty) layoutLabels();
    drawLabels();
    const sec = Math.floor(Date.now() / 1000);
    if (sec !== lastSec) { lastSec = sec; tickSecond(); }
    const list = [...bots.values(), ...minis.values()].sort((a, b) => (a.key === hoverKey) - (b.key === hoverKey) || (RANK[AREAS[a.area] ? AREAS[a.area].layer : "floor"] || 1) - (RANK[AREAS[b.area] ? AREAS[b.area].layer : "floor"] || 1) || a.sy - b.sy);
    const sig = list.map((o) => o.key).join(",");
    if (sig !== depthSig) { depthSig = sig; for (const o of list) layers.bots.appendChild(o.g); }
    const busy = new Set();
    for (const b of bots.values()) if (!b.path && b.area && b.area !== "basement") busy.add(b.area);
    for (const m of minis.values()) if (!m.path && m.area) busy.add(m.area);
    for (const k in ambRooms) { const g = ambRooms[k], on = busy.has(k); if (g._on !== on) { g.classList.toggle("on", on); g._on = on; } }
  }
  function drawUnit(o, now) {
    const ack = o.v.ack;
    if (o.kind === "main" && now < o.ackUntil) {
      const k = (o.ackUntil - now) / 700;
      ack.setAttribute("rx", (14 + (1 - k) * 18).toFixed(1)); ack.setAttribute("ry", ((14 + (1 - k) * 18) * 0.45).toFixed(1));
      ack.style.opacity = (k * 0.9).toFixed(2); o.dirty = true; o._ack = true;
    } else if (o._ack) { ack.setAttribute("rx", 0); ack.setAttribute("ry", 0); o._ack = false; }
    if (!o.dirty && !o.tilt) return;
    o.dirty = false;
    const sc = o.k * (o.kind === "sub" ? Math.max(0.001, o.scale) : 1);
    o.g.setAttribute("transform", `translate(${o.sx.toFixed(1)},${o.sy.toFixed(1)})`);
    const scs = sc.toFixed(3);
    if (o._sc !== scs) { o.v.sc.setAttribute("transform", `scale(${scs})`); o._sc = scs; }
    let want = 0;
    if (o.path && animOK()) { const dx = o.sx - (o._px == null ? o.sx : o._px); if (Math.abs(dx) > 0.05) o._dir = Math.sign(dx); want = (o._dir || 0) * 9; }
    o._px = o.sx;
    o.tilt = Math.abs(want - o.tilt) < 0.15 ? want : o.tilt + (want - o.tilt) * 0.2;
    if (!animOK()) o.tilt = 0;
    const ts = o.tilt.toFixed(1);
    if (o._tiltSet !== ts) { o.v.tilt.setAttribute("transform", ts === "0.0" ? "" : `rotate(${ts} 0 ${o.dims.cy})`); o._tiltSet = ts; }
    const op = o.opacity;
    if (o._op !== op) { o.g.style.opacity = op >= 1 ? "" : op.toFixed(2); o._op = op; }
    o.g.classList.toggle("moving", !!o.path);
    if (o.chip) {
      const on = o.area === "runbay" && !o.path && !o.hiddenFull && bgElapsed(o.s) != null;
      if (o._chipOn !== on) { o.chip.style.display = on ? "" : "none"; o._chipOn = on; if (on) updateChip(o); }
      const cy = (-unitTop(o) - 12) * o.k;
      if (on && o._chipY !== cy) { o.chip.setAttribute("transform", `translate(0 ${cy.toFixed(1)})`); o._chipY = cy; }
    }
    const l = labels.get(o.g.dataset.key);
    if (l) l.dirty = true;
  }
  function updateChip(b) {
    const e = bgElapsed(b.s); if (e == null) return;
    const t = fmtChip(e); if (b.chipT.textContent === t) return;
    b.chipT.textContent = t;
    const w = Math.ceil(tw(t, `700 9.5px ${F_MONO}`)) + 10;
    b.chipBg.setAttribute("x", -w / 2); b.chipBg.setAttribute("width", w);
  }
  // once a second: elapsed timers on the run bay (chips and cards), even when the rAF loop is off
  function tickSecond() {
    for (const b of bots.values()) if (b._chipOn) updateChip(b);
    for (const l of labels.values()) {
      if (!l.placed || l.o.kind !== "main" || l.o.area !== "runbay") continue;
      const e = bgElapsed(l.o.s); if (e == null) continue;
      const s = fmtElapsed(e);
      l.g.querySelectorAll(".flx-el").forEach((t) => { if (t.textContent !== s) t.textContent = s; });
      const hand = l.g.querySelector(".flx-hand");
      if (hand) { const a = ((e % 60) / 60) * 2 * Math.PI; hand.setAttribute("x2", (17 + Math.sin(a) * 3.6).toFixed(2)); hand.setAttribute("y2", (61.5 - Math.cos(a) * 3.6).toFixed(2)); }
    }
  }

  // ======================= hover tip =======================
  function setHover(key) { if (key === hoverKey) return; hoverKey = key; depthSig = ""; renderHover(); }
  function onHover(e) {
    const g = e.target.closest && e.target.closest(".flx-bot,.flx-label,.flx-more,.flx-cell,.flx-dorm");
    if (!g || !g.dataset.key) { if (hoverKey) { setHover(null); hideTip(); } return; }
    const key = g.dataset.key;
    setHover(key);
    const o = objOfKey(key);
    if (!o) return;
    if (o.kind === "more") {
      const mk = markers.get(o.room);
      const names = mk ? mk.hidden.map((u) => (u.kind === "main" ? u.s.title : (u.info && u.info.type) || "subagent")) : [];
      showTip(e, `<div class="t">${esc(AREAS[o.room].label)} -- ${names.length} more</div>${names.slice(0, 12).map((n) => `<div class="fl-tip-doing">${esc(trunc(n, 60))}</div>`).join("")}`);
      return;
    }
    const b = o.kind === "dorm" ? bots.get(o.id) : o;
    if (!b) return;
    if (b.kind === "main") {
      const s = b.s, pct = ctxShow(s.ctx_pct);
      const st = s.needs_action ? "needs you" : s.status === "busy" ? "working" : b.area === "runbay" ? "background run" : "idle " + ago(s.last_ts);
      const bg = bgOf(s);
      const bgRows = b.area === "runbay" && bg.length ? `<div class="r"><span>elapsed</span><span>${esc(fmtElapsed(bgElapsed(s) || 0))}</span></div><div class="r"><span>jobs</span><span>${bg.length}</span></div>` : "";
      const doing = b.area === "runbay" && bg.length ? "$ " + String(bg[0].brief || "").replace(/^Bash:\s*/, "") : s.needs_action || doingText(s);
      showTip(e, `<div class="t">${esc(s.title)}</div>
        <div class="r"><span>${s.provider === "codex" ? "Codex" : "Claude"}</span><span>${esc(shortModel(s.model))}${s.effort ? " · " + esc(s.effort) : ""}</span></div>
        <div class="r"><span>status</span><span>${esc(st)}</span></div>
        <div class="r"><span>context</span><span>${pct == null ? "--" : pct + "%"}</span></div>${bgRows}
        ${orNum.get(s.id) ? `<div class="r"><span>orchestrator</span><span>OR-${orNum.get(s.id)}</span></div>` : ""}
        ${s.subagents_running ? `<div class="r"><span>subagents</span><span>${s.subagents_running}</span></div>` : ""}
        <div class="fl-tip-doing">${esc(trunc(doing, 220))}</div>
        <div class="fl-tip-foot">${esc(projName(s.project))} · ${esc(b.area ? AREAS[b.area].label : "")} · click for details</div>`);
    } else {
      const p = bots.get(b.parentId), a = b.info || {};
      showTip(e, `<div class="t">${esc(b.generic ? "subagent" : a.type || "subagent")}</div>
        <div class="r"><span>model</span><span>${esc(b.generic ? "?" : shortModel(a.model))}</span></div>
        ${p && orNum.get(p.id) ? `<div class="r"><span>orchestrator</span><span>OR-${orNum.get(p.id)}</span></div>` : ""}
        <div class="fl-tip-doing">${esc(b.generic ? "(details need the updated server)" : trunc((a.last_activity && a.last_activity.text) || "starting", 200))}</div>
        <div class="fl-tip-foot">for: ${esc(p ? trunc(p.s.title, 60) : "?")} · ${esc(b.area ? AREAS[b.area].label : "")}</div>`);
    }
  }

  // ======================= label mode: "hover" (default) or "always" =======================
  let labelMode = "hover";
  try { labelMode = localStorage.getItem("ad.floorLabels") === "always" ? "always" : "hover"; } catch { /* ignore */ }
  function syncLabelBtn() {
    const b = document.getElementById("floor-labels");
    if (!b) return;
    b.textContent = labelMode === "hover" ? "Labels: on hover" : "Labels: always";
    b.setAttribute("aria-pressed", labelMode === "always" ? "true" : "false");
    b.title = "Airlock and run-bay cards are always shown; this toggles the cards of everyone else";
  }
  document.addEventListener("click", (e) => {
    if (!e.target.closest || !e.target.closest("#floor-labels")) return;
    labelMode = labelMode === "hover" ? "always" : "hover";
    try { localStorage.setItem("ad.floorLabels", labelMode); } catch { /* ignore */ }
    syncLabelBtn();
    layoutDirty = true;
    if (active && src() && dyn && LAY && !LAY.narrow) frame(performance.now());
  });
  syncLabelBtn();

  // ======================= caption, legend, narrow list =======================
  function counts(open) {
    const c = { working: 0, bg: 0, need: 0, dormant: 0, orch: 0, subs: 0 };
    for (const s of open) {
      const a = placeSession(s);
      if (a === "airlock") c.need++; else if (a === "runbay") c.bg++; else if (a === "basement") c.dormant++; else c.working++;
      if ((s.subagents_running || 0) > 0) { c.orch++; c.subs += s.subagents_running; }
    }
    return c;
  }
  function renderCaption() {
    const cap = document.getElementById("floor-caption");
    const leg = document.getElementById("floor-legend");
    const st = src();
    if (leg) {
      if (!leg.dataset.done && dyn && dyn.querySelector("defs")) {
        leg.dataset.done = "1";
        const FORM = { fable: "armillary + crown", opus: "glass bubble + band", sonnet: "wide rings + moon", haiku: "comet + tight ring", gpt: "/ codex -- cube in a cage", unknown: "grey sphere, dashed ring, ?" };
        const icon = (f) => `<svg class="flx-k-unit" viewBox="-27 -54 54 62" width="26" height="30" aria-hidden="true">${floorShape(f, 15, `fill="${rgba(MODEL[f], 0.14)}" stroke="${MODEL[f]}" stroke-width="1.6"`)}${BODY[f](kit(f, false), false, false)}</svg>`;
        leg.innerHTML = `<div class="flx-key flx-forms">${FAMS.map((f) => `<span>${icon(f)}<span><b style="color:${shade(MODEL[f], 1.3)}">${f}</b> ${FORM[f]}</span></span>`).join("")}</div>
          <div class="flx-key"><span><span class="flx-k-ring"></span>working -- full-size core at its station (MAIN on the floor)</span><span><span class="flx-k-cond"></span>subagent -- small core, tether to its OR-n</span>
          <span><span class="flx-k-run"></span>background run -- docked in the run bay, slow pulse, ELAPSED</span><span><span class="flx-k-need"></span>needs you -- red beacon in the airlock</span>
          <span><span class="flx-k-idle"></span>dormant -- B1 strip: a dot + ctx tick</span><span><span class="flx-k-pkt"></span>BRIEF down / REPORT up</span><span class="muted">floor arc = context: amber 65%, red 85% -- click a unit for details</span></div>
          <div class="flx-zones" id="flx-zones"></div>`;
      }
      const z = leg.querySelector("#flx-zones");
      if (z && st) {
        const cnt = {};
        for (const s of openSessions()) { const a = placeSession(s); cnt[a] = (cnt[a] || 0) + 1; }
        for (const m of minis.values()) if (!m.gone && m.want) cnt[m.want] = (cnt[m.want] || 0) + 1;
        const html = ["planning", "dispatch", "microscope", "bench", "sequencer", "library", "runbay", "airlock", "basement"].map((k) => `<span class="flx-zone${cnt[k] ? " on" : ""}${k === "airlock" && cnt[k] ? " alert" : ""}${k === "runbay" && cnt[k] ? " run" : ""}"><b>${AREAS[k].label.toUpperCase()}</b><i>${AREAS[k].hint}</i><em>${cnt[k] || 0}</em></span>`).join("");
        if (z._html !== html) { z.innerHTML = html; z._html = html; }
      }
    }
    if (!cap) return;
    if (!st) { cap.textContent = "loading..."; return; }
    const open = openSessions();
    if (!open.length) { cap.textContent = "no open sessions"; return; }
    const c = counts(open);
    const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    let t = `${c.working} working, ${c.bg} on background runs, ${c.need} need${c.need === 1 ? "s" : ""} you, ${c.dormant} dormant`;
    t += ` -- ${c.orch} orchestrating ${pl(c.subs, "subagent", "subagents")}`;
    cap.textContent = t;
  }
  function renderList() {
    if (!listEl) return;
    if (!LAY || !LAY.narrow) { if (listEl.innerHTML) { listEl.innerHTML = ""; listEl._html = ""; } return; }
    const open = openSessions();
    const by = { deck: [], floor: [], runbay: [], airlock: [], basement: [] };
    for (const s of open) { const a = placeSession(s); by[AREAS[a].layer].push([s, a]); }
    const subsOf = (s) => (Array.isArray(s.subagents_live) ? s.subagents_live : []);
    const row = (s, a, extra) => {
      const pct = ctxShow(s.ctx_pct), st = stateOf(s), cls = a === "runbay" ? "run" : st;
      const status = a === "runbay" ? `${fmtElapsed(bgElapsed(s) || 0)} elapsed · ${bgOf(s).length} job${bgOf(s).length === 1 ? "" : "s"}` : st === "need" ? "needs you" : st === "busy" ? "working" : idleText(s);
      return `<button class="flx-row ${cls}" data-detail="${esc(s.id)}"><span class="dot" style="background:${famCol(s.model)}"></span>
        <span class="tt">${esc(s.title || "(untitled)")}</span><span class="rm">${esc(AREAS[a].label)}</span>
        <span class="st">${s.provider === "codex" ? "Codex · " : ""}${esc(status)}${pct == null ? "" : " · " + pct + "%"}</span>${extra || ""}</button>`;
    };
    const subLine = (s) => { const l = subsOf(s); return l.length ? `<span class="sb">${l.map((m) => `${esc(m.type || "agent")} @ ${esc(AREAS[(() => { const k = stationFor(m.last_activity && m.last_activity.text); return FLOOR_ST.has(k) ? k : "microscope"; })()].label)}`).join(", ")}</span>` : ""; };
    const sec = (title, cls, rows) => `<div class="flx-sec ${cls}"><div class="flx-sec-h">${title}</div>${rows || `<div class="muted flx-empty-row">none</div>`}</div>`;
    const floorSubs = open.filter((s) => subsOf(s).length).map((s) => `<div class="flx-subrow">${esc((s.title || "").slice(0, 40))}: ${subsOf(s).length} subagent${subsOf(s).length === 1 ? "" : "s"}</div>`).join("");
    let html = sec("L1 -- Planning deck", "deck", by.deck.map(([s, a]) => row(s, a, subLine(s))).join(""));
    html += sec("L2 -- Worker floor", "floor", by.floor.map(([s, a]) => row(s, a, subLine(s))).join("") + floorSubs);
    html += sec("Run bay -- background runs", "runbay", by.runbay.map(([s, a]) => row(s, a, `<span class="sb">$ ${esc(String((bgOf(s)[0] || {}).brief || "").replace(/^Bash:\s*/, ""))}</span>`)).join(""));
    html += sec("Airlock -- needs you", "airlock", by.airlock.map(([s, a]) => row(s, a, `<span class="sb">${esc(s.needs_action || "")}</span>`)).join(""));
    html += `<details class="flx-sec basement"${basementOpen ? " open" : ""}><summary class="flx-sec-h">B1 -- Basement: ${by.basement.length} dormant</summary>${by.basement.map(([s, a]) => row(s, a)).join("")}</details>`;
    if (listEl._html !== html) {
      listEl.innerHTML = html; listEl._html = html;
      const d = listEl.querySelector("details.basement");
      if (d) d.addEventListener("toggle", () => { if (d.open !== basementOpen) { basementOpen = d.open; try { localStorage.setItem("ad.floorBasement", basementOpen ? "open" : "closed"); } catch { /* ignore */ } } });
    }
  }

  // ======================= loop =======================
  function tick(now) { raf = 0; frame(now); if (animOK()) raf = requestAnimationFrame(tick); }
  function kick() {
    const on = animOK() && LAY && !LAY.narrow;
    if (on) { if (!raf) raf = requestAnimationFrame(tick); }
    else if (raf) { cancelAnimationFrame(raf); raf = 0; }
    const sec = active && !document.hidden && LAY && !LAY.narrow && !on;
    if (sec && !secTimer) secTimer = setInterval(tickSecond, 1000);
    else if (!sec && secTimer) { clearInterval(secTimer); secTimer = 0; }
  }
  function settleAll() {
    for (const p of packets.splice(0)) { p.g.remove(); p.done && p.done(); }
    for (const m of [...minis.values()]) {
      if (m.gone || m.phase === "fade") { removeMini(m); continue; }
      m.phase = "work"; m.opacity = 1; m.scale = 1; m.popT = null;
      if (m.path) { const e = m.path.pts[m.path.pts.length - 1]; m.sx = e[0]; m.sy = e[1]; m.path = null; }
      m.dirty = true;
    }
    for (const b of [...bots.values()]) {
      if (b.leaving) { b.g.remove(); bots.delete(b.id); const l = labels.get(b.key); if (l) { l.g.remove(); l.lead.remove(); labels.delete(b.key); } continue; }
      if (b.path) { const e = b.path.pts[b.path.pts.length - 1]; b.sx = e[0]; b.sy = e[1]; b.path = null; }
      b.entering = false; b.opacity = 1; b.dirty = true;
    }
    if (LAY && !LAY.narrow) allocate(true);
  }
  function renderFloor() {
    renderCaption();
    if (!active || !src()) return;
    if (!ensureScene()) return;
    if (LAY && LAY.narrow) { renderList(); kick(); return; }
    sync();
    renderStrip(); renderCells();
    renderCaption();
    renderList();
    if (!animOK()) { settleAll(); frame(performance.now()); }
    kick();
  }
  function floorSetActive(on) {
    if (on === active) { if (on) kick(); return; }
    active = on;
    if (!on) {
      kick();
      if (hoverKey) hideTip();
      setHover(null);
      quiet = true;
      settleAll();
      return;
    }
    renderFloor();
    kick();
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) { quiet = true; settleAll(); } kick(); });
  if (RM.addEventListener) RM.addEventListener("change", () => { settleAll(); if (active && LAY && !LAY.narrow) frame(performance.now()); kick(); });
  if (window.ResizeObserver) {
    let rt = 0;
    const ro = new ResizeObserver(() => {
      clearTimeout(rt);
      rt = setTimeout(() => { if (active && src() && stage) renderFloor(); }, 150);
    });
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (active && src() && stage) renderFloor(); }, 150); });
    const start = () => { const r = document.getElementById("floor"); if (r) ro.observe(r); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }

  // ======================= debug / test hooks =======================
  function check() {
    const lab = [...labels.values()].filter((l) => l.placed && l.g.style.display !== "none").map((l) => ({ key: l.key, x: l.tx, y: l.ty, w: l.w, h: l.h, level: l.level }));
    let labelOverlaps = 0; const lp = [];
    for (let i = 0; i < lab.length; i++) for (let j = i + 1; j < lab.length; j++) if (boxHit(lab[i], lab[j], 0)) { labelOverlaps++; lp.push([lab[i].key, lab[j].key]); }
    const us = [...bots.values(), ...minis.values()].filter((o) => o.slot && !o.hiddenFull && o.area && o.area !== "basement" && !(o.kind === "main" && o.leaving)).map((o) => ({ key: o.key, r: unitBox(o.slot[0], o.slot[1], o.k, o) }));
    let botOverlaps = 0; const bp = [];
    for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) if (boxHit(us[i].r, us[j].r, 0)) { botOverlaps++; bp.push([us[i].key, us[j].key]); }
    const units = [...bots.values()].filter((b) => !b.leaving).map((b) => ({ id: b.id, kind: "main", area: b.area, want: placeSession(b.s), hidden: !!b.hiddenFull, state: b.vkey }))
      .concat([...minis.values()].filter((m) => !m.gone).map((m) => ({ id: m.key, kind: "sub", parent: m.parentId, area: m.area, hidden: !!m.hiddenFull, tether: !!(m.cond && m.cond.g.style.display !== "none") })));
    const plusN = {}; for (const [k, m] of markers) plusN[k] = m.hidden.length;
    return { labels: lab.length, labelOverlaps, overlapPairs: lp, labelsOut: LAY && LAY.W ? lab.filter((l) => l.x < 0 || l.y < (basementOpen ? LAY.SLIDE : 0) || l.x + l.w > LAY.W || l.y + l.h > LAY.H - LAY.STRIP).length : 0, units, botOverlaps, botPairs: bp, plusN, levels: lab.reduce((a, l) => ((a[l.level] = (a[l.level] || 0) + 1), a), {}), basementOpen, layout: LAY && LAY.W && { W: LAY.W, H: LAY.H, BH: LAY.BH, S: LAY.S, STRIP: LAY.STRIP, colW: LAY.colW, workerTop: P(WX0, WY0, 3.2)[1], workerBottom: P(WX1, WY1, -1)[1] } };
  }
  window.renderFloor = renderFloor;
  window.floorSetActive = floorSetActive;
  window.__floorDebug = {
    bots, minis, packets, labels, markers, stationFor, placeSession, counts: () => counts(openSessions()), check,
    get layout() { return LAY; }, get raf() { return raf; }, get labelMode() { return labelMode; },
    setSource(fn) { dataSource = fn; if (active) renderFloor(); },
    settle() { settleAll(); frame(performance.now()); },
    frame() { frame(performance.now()); },
    basement(open) { toggleBasement(!!open); },
    timeFrame(n) { const t0 = performance.now(); for (let i = 0; i < (n || 100); i++) { for (const b of bots.values()) b.dirty = true; for (const m of minis.values()) m.dirty = true; layoutDirty = true; frame(performance.now()); } return (performance.now() - t0) / (n || 100); },
  };
})();
