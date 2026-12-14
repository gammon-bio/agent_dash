/* Agent Dash -- "Lab floor" tab, isometric station edition.
   Every open session is a luminous core (form = model family) in a 2.5D research station; it walks (along corridors, through doors)
   to the room matching what it is doing right now (from /api/state, polled by app.js). Running
   subagents are smaller units in their own rooms, linked to their orchestrator by floor conduits; a
   BRIEF packet travels the conduit on spawn and a REPORT packet on finish, fired only on real changes
   between polls. Billboard labels are placed automatically into free space with leader lines.

   Layers (all share one viewBox):  <img> static backdrop (hull, rooms, equipment; built once per size)
                                    <svg> ambient lights (CSS opacity/transform only, no filters)
                                    <svg> dynamic: conduits, packets, bots, leaders, labels, hover card
   Uses app.js globals at call time: STATE, esc, famOf, shortModel, ago, doingText, showTip, hideTip. */
(function () {
  "use strict";

  // ---------------- tables ----------------
  const STATIONS = {
    microscope: { label: "Microscopy", hint: "read / search" },
    bench: { label: "Fabrication", hint: "edit / write" },
    sequencer: { label: "Compute core", hint: "shell commands" },
    library: { label: "Archive", hint: "web / skills / MCP" },
    whiteboard: { label: "Holo-planning", hint: "thinking / planning" },
    dispatch: { label: "Dispatch", hint: "delegating" },
    door: { label: "Airlock", hint: "needs you" },
    breakroom: { label: "Charge bay", hint: "idle -- docked" },
  };
  // tool name -> station. Unknown tools and plain assistant text -> whiteboard; any MCP tool -> library.
  const TOOL_STATION = {
    Read: "microscope", Grep: "microscope", Glob: "microscope", LS: "microscope", NotebookRead: "microscope",
    ToolSearch: "microscope", LSP: "microscope",
    Edit: "bench", Write: "bench", MultiEdit: "bench", NotebookEdit: "bench",
    Bash: "sequencer", BashOutput: "sequencer", KillShell: "sequencer", KillBash: "sequencer", Monitor: "sequencer",
    PowerShell: "sequencer", TaskOutput: "sequencer", TaskStop: "sequencer",
    WebSearch: "library", WebFetch: "library", Skill: "library", ReadMcpResourceTool: "library",
    ListMcpResourcesTool: "library", SlashCommand: "library",
    TodoWrite: "whiteboard", TaskCreate: "whiteboard", TaskUpdate: "whiteboard", TaskList: "whiteboard",
    TaskGet: "whiteboard", EnterPlanMode: "whiteboard", ExitPlanMode: "whiteboard", AskUserQuestion: "whiteboard",
    Agent: "dispatch", Task: "dispatch", Workflow: "dispatch", SendMessage: "dispatch", TeamCreate: "dispatch",
  };
  const MAX_MINIS = 12;
  const SLEEPY_S = 600;
  const NARROW_PX = 900;
  // the scene is always dark, so it uses the dark-theme family colours directly
  // Floor-only family table (app.js famOf/analytics.py are untouched): adds "gpt" (GPT / Codex) and a grey "unknown".
  const MODEL = { fable: "#199e70", opus: "#3987e5", sonnet: "#d95926", haiku: "#c98500", gpt: "#a77bff", unknown: "#8a97ab" };
  const FAMS = ["fable", "opus", "sonnet", "haiku", "gpt", "unknown"];
  const NEED = "#ff4d6d", IDLE = "#7d8aa0", ACCENT = "#58c8ff";
  // orchestrator colours (badge, OR-n chip, conduit). Gold replaces the old #c77dff, which read as the gpt violet.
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
    return (t && TOOL_STATION[t]) || "whiteboard";
  }
  function sessionStation(s) {
    if (s.needs_action) return "door";
    if (s.status !== "busy") return "breakroom";
    return stationFor(s.last_activity && s.last_activity.text);
  }
  const trunc = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1).trimEnd() + "..." : s; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeIO = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const easeBack = (u) => { const c = 1.7; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };
  const projName = (p) => (p || "").split("/").filter(Boolean).pop() || "";
  const ctxShow = (p) => (p == null ? null : Math.round(clamp(p, 0, 100)));
  const gaugeCol = (p) => (p >= 85 ? "#ff5d73" : p >= 65 ? "#ffb347" : "#5fe0b0");
  // model family as drawn on the floor; a subagent whose type starts with "codex" is gpt whatever its relay model is
  function famKey(model, type) {
    if (type && /^codex/i.test(String(type))) return "gpt";
    const m = String(model || "").toLowerCase();
    for (const f of ["fable", "opus", "sonnet", "haiku"]) if (m.includes(f)) return f;
    if (m.includes("gpt") || m.includes("codex") || /^o\d/.test(m)) return "gpt";
    return "unknown";
  }
  const famCol = (model, generic, type) => (generic ? MODEL.unknown : MODEL[famKey(model, type)]);
  const idleText = (s) => (s.last_ts ? "idle " + String(ago(s.last_ts)).replace(/ ago$/, "") : "idle");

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

  // text measurement (canvas, same fonts as the SVG text)
  const mctx = document.createElement("canvas").getContext("2d");
  const FONT = {
    title: `600 12.5px ${F_SANS}`, sub: `500 10px ${F_SANS}`, mono: `500 10px ${F_MONO}`, chip: `800 8.5px ${F_SANS}`,
    type: `700 11px ${F_SANS}`, small: `600 11px ${F_SANS}`, smono: `500 9.5px ${F_MONO}`,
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
    if (tw(s, font) <= maxPx) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tw(s.slice(0, mid).trimEnd() + "...", font) <= maxPx) lo = mid; else hi = mid - 1; }
    return lo > 0 ? s.slice(0, lo).trimEnd() + "..." : "...";
  }

  // ---------------- station geometry (world units; rooms 10x10 on a 12-unit grid) ----------------
  // doors: [side, absolute coordinate along that side]; N = y0 edge, W = x0 edge, S = y1 edge, E = x1 edge.
  // keep: keep-out rectangles in room-local units (equipment footprints); anchor: where crowds gather.
  const ROOMS = {
    breakroom: { x: 1, y: 1, w: 22, d: 10, hullX: 1, hullY: 1, doors: [["S", 6], ["S", 18], ["E", 6]], anchor: [12, 6], keep: [[0, 0, 1.6, 10], [1.6, 0, 22, 2.4]] },
    library: { x: 25, y: 1, w: 10, d: 10, hullY: 1, doors: [["W", 6], ["S", 30]], anchor: [5, 6.5], keep: [[0, 0, 10, 2.3], [0, 6.0, 1.7, 9.8], [7.2, 2.3, 9.8, 4.9]] },
    whiteboard: { x: 1, y: 13, w: 10, d: 10, hullX: 1, doors: [["N", 6], ["E", 18], ["S", 6]], anchor: [6.5, 7], keep: [[0, 0, 0.6, 10], [2.0, 1.8, 6.4, 6.2]] },
    dispatch: { x: 13, y: 13, w: 10, d: 10, doors: [["N", 18], ["W", 18], ["E", 18], ["S", 18]], anchor: [6, 7.6], keep: [[0.3, 0.3, 3.3, 2.0], [7.5, 0.3, 9.2, 3.5], [3.2, 2.4, 6.8, 6.0]] },
    sequencer: { x: 25, y: 13, w: 10, d: 10, doors: [["N", 30], ["W", 18], ["S", 30]], anchor: [5.5, 6.8], keep: [[0, 0, 4.3, 2.3], [5.7, 0, 10, 2.3], [1.1, 2.3, 4.1, 3.9], [7.9, 2.4, 9.8, 4.4]] },
    microscope: { x: 1, y: 25, w: 10, d: 10, hullX: 1, doors: [["N", 3], ["E", 30]], anchor: [5.5, 6.8], keep: [[0, 0, 1.4, 3.6], [2.6, 0.2, 9.6, 3.0]] },
    bench: { x: 13, y: 25, w: 10, d: 10, doors: [["W", 30], ["E", 30]], anchor: [5, 6.8], keep: [[0.4, 0.3, 9.4, 3.1], [8.3, 3.1, 9.8, 4.6]] },
    door: { x: 25, y: 25, w: 10, d: 10, alert: 1, doors: [["N", 26.6], ["W", 30]], anchor: [5, 6.6], keep: [[2.8, 0, 9.0, 2.0], [8.5, 2.7, 9.9, 4.1]] },
  };
  const ROOM_ORDER = ["breakroom", "library", "whiteboard", "dispatch", "sequencer", "microscope", "bench", "door"];
  const PODS = [0, 1, 2, 3, 4, 5].map((i) => [ROOMS.breakroom.x + 2.6 + i * 3.3, ROOMS.breakroom.y + 2.3]);
  const ROOM_Z = 0.55;
  const GANG = { x0: 35, x1: 41.4, y: 30, half: 0.95 };
  const OUTSIDE = [41.2, 30], AIR_IN = [34.0, 30];

  function roomAt(x, y) {
    for (const k of ROOM_ORDER) { const r = ROOMS[k]; if (x >= r.x - 1e-6 && x <= r.x + r.w + 1e-6 && y >= r.y - 1e-6 && y <= r.y + r.d + 1e-6) return k; }
    return null;
  }
  function zAt(x, y) {
    if (x >= 34.4 && Math.abs(y - GANG.y) <= GANG.half + 0.05) return ROOM_Z;
    const k = roomAt(x, y);
    if (!k) return 0;
    const r = ROOMS[k];
    const d = Math.min(x - r.x, r.x + r.w - x, y - r.y, r.y + r.d - y);
    return ROOM_Z * clamp(d / 0.6, 0, 1);
  }

  // corridor graph: corridor centre lines x=12, x=24, y=12, y=24; nodes = intersections + door exits
  const DOORS = []; // {room, side, out:[x,y], edge:[x,y], inner:[x,y]}
  const NODES = []; // {x,y,v:bool(on vertical line),h:bool}
  let DIST = null, NEXT = null;
  (function buildGraph() {
    const key = (x, y) => x.toFixed(2) + "," + y.toFixed(2);
    const idx = new Map();
    const node = (x, y, v, h) => { const k = key(x, y); if (!idx.has(k)) { idx.set(k, NODES.length); NODES.push({ x, y, v: false, h: false }); } const n = NODES[idx.get(k)]; n.v = n.v || v; n.h = n.h || h; return idx.get(k); };
    [12, 24].forEach((a) => [12, 24].forEach((b) => node(a, b, true, true)));
    for (const k of ROOM_ORDER) {
      const r = ROOMS[k];
      for (const [side, at] of r.doors) {
        let out, edge, inner, vline;
        if (side === "N") { edge = [at, r.y]; out = [at, r.y - 1]; inner = [at, r.y + 1]; vline = false; }
        if (side === "S") { edge = [at, r.y + r.d]; out = [at, r.y + r.d + 1]; inner = [at, r.y + r.d - 1]; vline = false; }
        if (side === "W") { edge = [r.x, at]; out = [r.x - 1, at]; inner = [r.x + 1, at]; vline = true; }
        if (side === "E") { edge = [r.x + r.w, at]; out = [r.x + r.w + 1, at]; inner = [r.x + r.w - 1, at]; vline = true; }
        const n = node(out[0], out[1], vline, !vline);
        DOORS.push({ room: k, side, out, edge, inner, node: n });
      }
    }
    const N = NODES.length;
    DIST = Array.from({ length: N }, () => new Array(N).fill(Infinity));
    NEXT = Array.from({ length: N }, () => new Array(N).fill(-1));
    for (let i = 0; i < N; i++) { DIST[i][i] = 0; NEXT[i][i] = i; }
    const lines = [];
    [12, 24].forEach((c) => { lines.push(NODES.map((n, i) => i).filter((i) => Math.abs(NODES[i].x - c) < 1e-6).sort((a, b) => NODES[a].y - NODES[b].y)); });
    [12, 24].forEach((c) => { lines.push(NODES.map((n, i) => i).filter((i) => Math.abs(NODES[i].y - c) < 1e-6).sort((a, b) => NODES[a].x - NODES[b].x)); });
    for (const ln of lines) for (let j = 0; j + 1 < ln.length; j++) {
      const a = ln[j], b = ln[j + 1];
      const d = Math.abs(NODES[a].x - NODES[b].x) + Math.abs(NODES[a].y - NODES[b].y);
      DIST[a][b] = DIST[b][a] = d; NEXT[a][b] = b; NEXT[b][a] = a;
    }
    for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (DIST[i][k] + DIST[k][j] < DIST[i][j]) { DIST[i][j] = DIST[i][k] + DIST[k][j]; NEXT[i][j] = NEXT[i][k]; }
    }
  })();
  const md = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // ways onto the corridor graph from a point: through each door of its room, or straight onto the nearest corridor
  function access(p) {
    const k = roomAt(p[0], p[1]);
    if (k) return DOORS.filter((d) => d.room === k).map((d) => ({ node: d.node, door: d, cost: md(p, d.inner) + 2 }));
    const out = [];
    NODES.forEach((n, i) => {
      if ((n.v && Math.abs(p[0] - n.x) < 1.3) || (n.h && Math.abs(p[1] - n.y) < 1.3)) out.push({ node: i, snap: true, cost: md(p, [n.x, n.y]) });
    });
    if (!out.length) NODES.forEach((n, i) => out.push({ node: i, snap: true, cost: md(p, [n.x, n.y]) * 1.5 }));
    return out;
  }
  // route between two floor points; returns [{x,y,z,ox,oy}] (z is explicit so conduits can step at door edges;
  // ox/oy say along which axis a lane offset may shift the point)
  function route(A, B) {
    const ka = roomAt(A[0], A[1]), kb = roomAt(B[0], B[1]);
    const P0 = { x: A[0], y: A[1], z: zAt(A[0], A[1]), ox: 0, oy: 0 }, P1 = { x: B[0], y: B[1], z: zAt(B[0], B[1]), ox: 0, oy: 0 };
    if (ka && ka === kb) {
      // same room: an L-shaped run along the floor
      return [P0, { x: B[0], y: A[1], z: ROOM_Z, ox: 0, oy: 0 }, P1];
    }
    let best = null;
    for (const a of access(A)) for (const b of access(B)) {
      const c = a.cost + DIST[a.node][b.node] + b.cost;
      if (!best || c < best.c) best = { c, a, b };
    }
    if (!best || !isFinite(best.c)) return [P0, P1];
    const pts = [P0];
    const doorPts = (d, rev) => {
      const tang = d.side === "N" || d.side === "S" ? [1, 0] : [0, 1];
      const seq = [
        { x: d.inner[0], y: d.inner[1], z: ROOM_Z, ox: tang[0], oy: tang[1] },
        { x: d.edge[0], y: d.edge[1], z: ROOM_Z, ox: tang[0], oy: tang[1] },
        { x: d.edge[0], y: d.edge[1], z: 0.02, ox: tang[0], oy: tang[1] },
      ];
      return rev ? seq.reverse() : seq;
    };
    if (best.a.door) pts.push(...doorPts(best.a.door, false));
    // graph path
    let i = best.a.node; const j = best.b.node;
    const nodePt = (n) => ({ x: NODES[n].x, y: NODES[n].y, z: 0.02, ox: NODES[n].v ? 1 : 0, oy: NODES[n].h ? 1 : 0 });
    if (best.a.snap) { const n = NODES[i]; pts.push({ x: n.v && Math.abs(A[0] - n.x) < 1.3 ? n.x : A[0], y: n.h && Math.abs(A[1] - n.y) < 1.3 ? n.y : A[1], z: 0.02, ox: n.v ? 1 : 0, oy: n.h ? 1 : 0 }); }
    pts.push(nodePt(i));
    let guard = 0;
    while (i !== j && guard++ < 64) { i = NEXT[i][j]; if (i < 0) break; pts.push(nodePt(i)); }
    if (best.b.door) pts.push(...doorPts(best.b.door, true));
    else if (best.b.snap) { const n = NODES[j]; pts.push({ x: n.v && Math.abs(B[0] - n.x) < 1.3 ? n.x : B[0], y: n.h && Math.abs(B[1] - n.y) < 1.3 ? n.y : B[1], z: 0.02, ox: n.v ? 1 : 0, oy: n.h ? 1 : 0 }); }
    pts.push(P1);
    // drop consecutive duplicates
    return pts.filter((p, k) => k === 0 || Math.abs(p.x - pts[k - 1].x) + Math.abs(p.y - pts[k - 1].y) + Math.abs(p.z - pts[k - 1].z) > 1e-4);
  }
  function walkRoute(A, B, entering, leaving) {
    let r;
    if (entering) r = [{ x: OUTSIDE[0], y: OUTSIDE[1] }, ...route(AIR_IN, B)];
    else if (leaving) r = [...route(A, AIR_IN), { x: OUTSIDE[0], y: OUTSIDE[1] }];
    else if (A[0] > 34.4 && Math.abs(A[1] - GANG.y) < 1.2) r = [{ x: A[0], y: A[1] }, ...route(AIR_IN, B)];
    else r = route(A, B);
    const pts = [];
    for (const p of r) if (!pts.length || Math.hypot(p.x - pts[pts.length - 1][0], p.y - pts[pts.length - 1][1]) > 1e-3) pts.push([p.x, p.y]);
    return pts;
  }

  // ---------------- projection / layout ----------------
  let LAY = null;
  function makeLayout(cw) {
    const narrow = cw < NARROW_PX;
    const W = narrow ? 1200 : Math.round(clamp(cw, 900, 2400));
    const S = clamp((W * 0.70) / 62.35, 9.5, 17);
    const CX = 0.8660254 * S, HY = 0.5 * S;
    const OX = Math.round(W / 2), OY = Math.round(72 + 3.6 * S);
    const H = Math.round(OY + 36 * S + 4.6 * S + 96);
    const L = { narrow, W, H, S, CX, HY, OX, OY, k0: S / 16 };
    if (narrow) {
      const x0 = OX - 37 * CX - 8, x1 = OX + 42 * CX + 8, y0 = OY - 4.2 * S, y1 = OY + 36 * S + 4.6 * S;
      L.vb = [x0, y0, x1 - x0, y1 - y0];
    } else L.vb = [0, 0, W, H];
    return L;
  }
  const P = (x, y, z = 0) => [LAY.OX + (x - y) * LAY.CX, LAY.OY + (x + y) * LAY.HY - z * LAY.S];
  const pts = (a) => a.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
  const qX = (x, ya, yb, za, zb) => [P(x, ya, za), P(x, yb, za), P(x, yb, zb), P(x, ya, zb)];
  const qY = (y, xa, xb, za, zb) => [P(xa, y, za), P(xb, y, za), P(xb, y, zb), P(xa, y, zb)];
  const qZ = (z, xa, ya, xb, yb) => [P(xa, ya, z), P(xb, ya, z), P(xb, yb, z), P(xa, yb, z)];
  const RX = (r) => r * 1.2247 * LAY.S, RY = (r) => r * 0.7071 * LAY.S;

  // ---------------- static backdrop (drawn once per size into an <img>) ----------------
  let gradCache = {};
  function buildStatic(root, amb) {
    gradCache = {};
    const S = LAY.S;
    const defs = el("defs", {}, root);
    const adefs = el("defs", {}, amb);
    const poly = (g, q, fill, extra) => el("polygon", Object.assign({ points: pts(q), fill }, extra || {}), g);
    const gradH = (col) => {
      const id = "gh" + col.replace("#", ""); if (gradCache[id]) return id; gradCache[id] = 1;
      const g = el("linearGradient", { id, x1: 0, x2: 1, y1: 0, y2: 0 }, defs);
      [[0, shade(col, 0.7)], [0.35, shade(col, 1.25)], [0.6, shade(col, 0.9)], [1, shade(col, 0.45)]].forEach(([o, c]) => el("stop", { offset: o, "stop-color": c }, g));
      return id;
    };
    const gradR = (col, a, d) => {
      const id = "gr" + col.replace("#", "") + String(a).replace(".", "") + (d === adefs ? "a" : ""); if (gradCache[id]) return id; gradCache[id] = 1;
      const g = el("radialGradient", { id }, d || defs);
      el("stop", { offset: 0, "stop-color": col, "stop-opacity": a }, g);
      el("stop", { offset: 0.45, "stop-color": col, "stop-opacity": a * 0.35 }, g);
      el("stop", { offset: 1, "stop-color": col, "stop-opacity": 0 }, g);
      return id;
    };
    const filt = (id, sd) => {
      const f = el("filter", { id, x: "-60%", y: "-60%", width: "220%", height: "220%" }, defs);
      el("feGaussianBlur", { in: "SourceGraphic", stdDeviation: sd, result: "b" }, f);
      const m = el("feMerge", {}, f); el("feMergeNode", { in: "b" }, m); el("feMergeNode", { in: "SourceGraphic" }, m);
    };
    filt("glowS", 1.1); filt("glow", 2.2);
    { const f = el("filter", { id: "blur6", x: "-50%", y: "-50%", width: "200%", height: "200%" }, defs); el("feGaussianBlur", { stdDeviation: 6 }, f); }
    { const g = el("linearGradient", { id: "sky", x1: 0, x2: 0, y1: 0, y2: 1 }, defs); [[0, "#070b16"], [0.55, "#0a1222"], [1, "#04060b"]].forEach(([o, c]) => el("stop", { offset: o, "stop-color": c }, g)); }
    { const p = el("pattern", { id: "stripes", width: 8, height: 8, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs); el("rect", { width: 8, height: 8, fill: "#1a1408" }, p); el("rect", { width: 4, height: 8, fill: "#e0a21a" }, p); }
    { const p = el("pattern", { id: "grate", width: 6, height: 6, patternUnits: "userSpaceOnUse" }, defs); el("rect", { width: 6, height: 6, fill: "#0e141d" }, p); el("path", { d: "M0 3H6M3 0V6", stroke: "#18212d", "stroke-width": 1 }, p); }
    { const g = el("linearGradient", { id: "window", x1: 0, x2: 0, y1: 0, y2: 1 }, defs); el("stop", { offset: 0, "stop-color": "#050a18" }, g); el("stop", { offset: 1, "stop-color": "#0d1d3a" }, g); }
    const box = (g, x, y, z, w, d, h, col, o = {}) => {
      const top = o.top || shade(col, 1.28), left = o.left || shade(col, 0.82), right = o.right || shade(col, 0.58);
      const sk = o.stroke || "rgba(160,200,255,0.10)";
      poly(g, qY(y + d, x, x + w, z, z + h), left, { stroke: sk, "stroke-width": 0.6 });
      poly(g, qX(x + w, y, y + d, z, z + h), right, { stroke: sk, "stroke-width": 0.6 });
      poly(g, qZ(z + h, x, y, x + w, y + d), top, { stroke: o.edge || "rgba(190,220,255,0.22)", "stroke-width": 0.7 });
    };
    const cyl = (g, x, y, z, r, h, col, o = {}) => {
      const [cx, cy] = P(x, y, z), top = cy - h * S, rx = RX(r), ry = RY(r);
      el("ellipse", { cx, cy, rx, ry, fill: shade(col, 0.5) }, g);
      el("rect", { x: cx - rx, y: top, width: 2 * rx, height: h * S, fill: `url(#${gradH(col)})` }, g);
      el("ellipse", { cx, cy: top, rx, ry, fill: o.top || shade(col, 1.3), stroke: o.edge || "rgba(200,230,255,.25)", "stroke-width": 0.7 }, g);
      return [cx, top];
    };
    const pool = (g, x, y, z, r, col, a) => { const [cx, cy] = P(x, y, z); return el("ellipse", { cx, cy, rx: RX(r), ry: RY(r), fill: `url(#${gradR(col, a)})` }, g); };
    const floorText = (g, x, y, z, s, size, fill, weight, ls, op) => {
      const [sx, sy] = P(x, y, z);
      return txt(g, 0, 0, s, { transform: `matrix(0.866,0.5,-0.866,0.5,${sx.toFixed(1)},${sy.toFixed(1)})`, fill, "font-size": size, "font-weight": weight || 700, "letter-spacing": ls || 2, "font-family": F_SANS, opacity: op || 1 });
    };
    const wallTextY = (g, x, y, z, s, size, fill) => { const [sx, sy] = P(x, y, z); return txt(g, 0, 0, s, { transform: `matrix(0.866,0.5,0,1,${sx.toFixed(1)},${sy.toFixed(1)})`, fill, "font-size": size, "font-weight": 700, "letter-spacing": 1.5, "font-family": F_SANS }); };
    const wallTextX = (g, x, y, z, s, size, fill) => { const [sx, sy] = P(x, y, z); return txt(g, 0, 0, s, { transform: `matrix(0.866,-0.5,0,1,${sx.toFixed(1)},${sy.toFixed(1)})`, fill, "font-size": size, "font-weight": 700, "letter-spacing": 1.5, "font-family": F_SANS }); };
    const screenY = (g, y, xa, xb, za, zb, col, op) => { poly(g, qY(y, xa - 0.08, xb + 0.08, za - 0.08, zb + 0.08), "#0a0f18"); return poly(g, qY(y, xa, xb, za, zb), col, { opacity: op || 0.9, filter: "url(#glowS)" }); };
    const screenX = (g, x, ya, yb, za, zb, col, op) => { poly(g, qX(x, ya - 0.08, yb + 0.08, za - 0.08, zb + 0.08), "#0a0f18"); return poly(g, qX(x, ya, yb, za, zb), col, { opacity: op || 0.9, filter: "url(#glowS)" }); };
    const linesY = (g, y, xa, xb, za, zb, col, n) => { for (let i = 0; i < n; i++) { const z = zb - 0.25 - (i * (zb - za - 0.3)) / n; const len = (0.35 + ((i * 37) % 50) / 80) * (xb - xa - 0.3); const a = P(xa + 0.15, y, z), b = P(xa + 0.15 + len, y, z); el("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: col, "stroke-width": 1, opacity: 0.85 }, g); } };
    const W = LAY.W, H = LAY.H;
    const ambG = {};
    ROOM_ORDER.forEach((k) => { ambG[k] = el("g", { class: "flx-amb-room", "data-room": k }, amb); });
    const amb1 = el("g", { class: "flx-amb-room on" }, amb);

    // sky
    el("rect", { x: -2000, y: -2000, width: W + 4000, height: H + 4000, fill: "url(#sky)" }, root);
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < Math.round((W * H) / 5200); i++) {
      const x = rnd() * W, y = rnd() * H, r = rnd() < 0.92 ? rnd() * 0.9 + 0.2 : rnd() * 1.4 + 0.8;
      el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: r.toFixed(2), fill: "#cfe3ff", opacity: (0.15 + rnd() * 0.55).toFixed(2) }, root);
    }
    el("ellipse", { cx: W * 0.2, cy: H * 0.3, rx: W * 0.3, ry: H * 0.27, fill: `url(#${gradR("#2a3f8f", 0.2)})` }, root);
    el("ellipse", { cx: W * 0.82, cy: H * 0.8, rx: W * 0.32, ry: H * 0.3, fill: `url(#${gradR("#145a63", 0.16)})` }, root);
    el("circle", { cx: W * 1.04, cy: H * 1.62, r: H * 0.9, fill: "#060b14", stroke: "#2a6fb0", "stroke-width": 2, opacity: 0.95 }, root);
    el("ellipse", { cx: LAY.OX, cy: LAY.OY + 20 * S, rx: 36 * LAY.CX, ry: 20 * S, fill: `url(#${gradR("#1d4f8a", 0.26)})` }, root);

    // hull
    const D0 = -0.6, D1 = 36.6;
    poly(root, [P(D0 + 1.5, D0 + 1.5, -6), P(D1 + 1.5, D0 + 1.5, -6), P(D1 + 1.5, D1 + 1.5, -6), P(D0 + 1.5, D1 + 1.5, -6)], "#000", { opacity: 0.35, filter: "url(#blur6)" });
    poly(root, [P(D0, D1, 0), P(D1, D1, 0), P(D1 - 2, D1 - 2, -3.2), P(D0 + 2, D1 - 2, -3.2)], "#121a27", { stroke: "#1d2a3c" });
    poly(root, [P(D1, D0, 0), P(D1, D1, 0), P(D1 - 2, D1 - 2, -3.2), P(D1 - 2, D0 + 2, -3.2)], "#0b111b", { stroke: "#1a2535" });
    poly(root, [P(D0, D1, 0), P(D1, D1, 0), P(D1, D1, -1.1), P(D0, D1, -1.1)], "#1a2434", { stroke: "#2a3a52", "stroke-width": 0.8 });
    poly(root, [P(D1, D0, 0), P(D1, D1, 0), P(D1, D1, -1.1), P(D1, D0, -1.1)], "#101825", { stroke: "#22324a", "stroke-width": 0.8 });
    for (let i = 4; i < 36; i += 6) {
      el("polyline", { points: pts([P(i, D1, 0), P(i, D1, -1.1)]), stroke: "#0a0f17", "stroke-width": 1 }, root);
      el("polyline", { points: pts([P(D1, i, 0), P(D1, i, -1.1)]), stroke: "#070b12", "stroke-width": 1 }, root);
    }
    for (let i = 1, n = 0; i < 36; i += 2.5, n++) {
      const a = P(i, D1, -0.55), b = P(D1, i, -0.55);
      el("circle", { cx: a[0], cy: a[1], r: 1.6, fill: "#6fd3ff", class: n % 3 ? "flx-blink" : "flx-blink d2" }, amb1);
      el("circle", { cx: b[0], cy: b[1], r: 1.6, fill: i > 30 ? "#ff5a6e" : "#6fd3ff", class: n % 2 ? "flx-blink d3" : "flx-blink" }, amb1);
    }
    // deck (walkway grating), corridor guides, cable trays
    poly(root, qZ(0, D0, D0, D1, D1), "url(#grate)", { stroke: "#2b3d58", "stroke-width": 1.2 });
    [12, 24].forEach((c) => {
      el("polyline", { points: pts([P(c, D0, 0), P(c, D1, 0)]), fill: "none", stroke: "#2b4a6e", "stroke-width": 0.8, "stroke-dasharray": "6 6" }, root);
      el("polyline", { points: pts([P(D0, c, 0), P(D1, c, 0)]), fill: "none", stroke: "#2b4a6e", "stroke-width": 0.8, "stroke-dasharray": "6 6" }, root);
    });
    const tray = (x0, y0, x1, y1) => {
      const w = x1 - x0 || 0.35, d = y1 - y0 || 0.35;
      box(root, x0, y0, 0, w, d, 0.18, "#1d2735", { top: "#2a3646" });
      ["#2f7fd1", "#c45a2c", "#1f8f69"].forEach((c, i) => {
        const o = 0.08 + i * 0.1;
        const a = w > d ? P(x0, y0 + o, 0.19) : P(x0 + o, y0, 0.19), b = w > d ? P(x1, y0 + o, 0.19) : P(x0 + o, y1, 0.19);
        el("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: c, "stroke-width": 0.9, opacity: 0.75 }, root);
      });
    };
    tray(0.2, 11.15, 36, 11.5); tray(0.2, 23.15, 36, 23.5); tray(11.15, 0.2, 11.5, 36); tray(23.15, 0.2, 23.5, 36);

    // rooms
    for (const k of ROOM_ORDER) {
      const r = ROOMS[k], g = el("g", {}, root), z = ROOM_Z, x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.d;
      const base = r.alert ? "#1d1a22" : "#1a2433";
      poly(g, qY(y1, x0, x1, 0, z), shade(base, 0.85), { stroke: "#2a3950", "stroke-width": 0.6 });
      poly(g, qX(x1, y0, y1, 0, z), shade(base, 0.6), { stroke: "#223047", "stroke-width": 0.6 });
      poly(g, qZ(z, x0, y0, x1, y1), r.alert ? "#1c1820" : "#172131");
      for (let i = x0 + 2; i < x1; i += 2) el("polyline", { points: pts([P(i, y0, z), P(i, y1, z)]), stroke: "#22304a", "stroke-width": 0.6 }, g);
      for (let j = y0 + 2; j < y1; j += 2) el("polyline", { points: pts([P(x0, j, z), P(x1, j, z)]), stroke: "#22304a", "stroke-width": 0.6 }, g);
      const ec = r.alert ? NEED : ACCENT;
      el("polyline", { points: pts([P(x0, y1, z), P(x1, y1, z), P(x1, y0, z)]), fill: "none", stroke: ec, "stroke-width": 1.4, opacity: 0.8, filter: "url(#glowS)" }, g);
      el("polyline", { points: pts([P(x0, y1, z * 0.35), P(x1, y1, z * 0.35), P(x1, y0, z * 0.35)]), fill: "none", stroke: ec, "stroke-width": 0.7, opacity: 0.35 }, g);
      // door thresholds (all sides)
      for (const [side, at] of r.doors) {
        const a = side === "N" || side === "S" ? [P(at - 0.8, side === "N" ? y0 : y1, z + 0.01), P(at + 0.8, side === "N" ? y0 : y1, z + 0.01)] : [P(side === "W" ? x0 : x1, at - 0.8, z + 0.01), P(side === "W" ? x0 : x1, at + 0.8, z + 0.01)];
        el("line", { x1: a[0][0], y1: a[0][1], x2: a[1][0], y2: a[1][1], stroke: "#9fe7ff", "stroke-width": 2.4, opacity: 0.85, filter: "url(#glowS)" }, g);
      }
      // back walls: solid hull or glass partitions with door gaps
      const WH = 3.4, GH = 2.0, T = 0.35;
      const glass = (side) => {
        const doorAts = r.doors.filter((d) => d[0] === side).map((d) => d[1]);
        const from = side === "W" ? y0 : x0, to = side === "W" ? y1 : x1;
        const segs = []; let s0 = from;
        doorAts.sort((a, b) => a - b).forEach((a) => { segs.push([s0, a - 0.8]); s0 = a + 0.8; });
        segs.push([s0, to]);
        for (const [a, b] of segs) {
          if (b - a < 0.05) continue;
          const q = side === "W" ? qX(x0, a, b, z, z + GH) : qY(y0, a, b, z, z + GH);
          poly(g, q, "rgba(120,200,255,0.06)", { stroke: "rgba(140,210,255,0.25)", "stroke-width": 0.6 });
          const t0 = side === "W" ? P(x0, a, z + GH) : P(a, y0, z + GH), t1 = side === "W" ? P(x0, b, z + GH) : P(b, y0, z + GH);
          el("line", { x1: t0[0], y1: t0[1], x2: t1[0], y2: t1[1], stroke: "#9fdcff", "stroke-width": 1.2, opacity: 0.55 }, g);
        }
        for (const a of doorAts) for (const e of [a - 0.8, a + 0.8]) {
          const p0 = side === "W" ? P(x0, e, z) : P(e, y0, z), p1 = side === "W" ? P(x0, e, z + GH + 0.2) : P(e, y0, z + GH + 0.2);
          el("line", { x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1], stroke: "#7fd6ff", "stroke-width": 2, opacity: 0.8 }, g);
        }
      };
      if (r.hullX) box(g, x0 - T, y0 - (r.hullY ? T : 0), z, T, r.d + (r.hullY ? T : 0), WH, "#243246", { top: "#3a4c66" }); else glass("W");
      if (r.hullY) box(g, x0, y0 - T, z, r.w, T, WH, "#243246", { top: "#3a4c66", left: "#1b2738" }); else glass("N");
      floorText(g, x0 + 0.6, y1 - 0.7, z + 0.01, STATIONS[k].label.toUpperCase(), Math.max(8, 10.5 * LAY.k0), r.alert ? "#ff8fa3" : "#7fd6ff", 800, 2.5, 0.85);
      floorText(g, x0 + 0.6, y1 - 0.05, z + 0.01, STATIONS[k].hint.toUpperCase(), Math.max(6.5, 7.5 * LAY.k0), r.alert ? "#c86a7c" : "#4f86a8", 600, 1.6, 0.9);
      EQUIP[k](g, ambG[k], r);
    }
    // gangway to the outer hatch (enter / leave)
    {
      const g = el("g", {}, root), y0 = GANG.y - GANG.half, y1 = GANG.y + GANG.half;
      box(g, GANG.x0, y0, 0, GANG.x1 - GANG.x0, y1 - y0, ROOM_Z, "#1c2533", { top: "#202c3d" });
      poly(g, qZ(ROOM_Z + 0.01, GANG.x0, y0 + 0.4, GANG.x1, y1 - 0.4), "url(#stripes)", { opacity: 0.22 });
      [y0, y1].forEach((yy) => el("polyline", { points: pts([P(GANG.x0, yy, ROOM_Z + 0.5), P(GANG.x1, yy, ROOM_Z + 0.5)]), fill: "none", stroke: "#7fd6ff", "stroke-width": 1, opacity: 0.6 }, g));
      for (let x = GANG.x0 + 0.8; x < GANG.x1; x += 1.4) {
        const a = P(x, y1, ROOM_Z + 0.05);
        el("circle", { cx: a[0], cy: a[1], r: 1.4, fill: "#ffb347", class: "flx-chase", style: `animation-delay:${((x - GANG.x0) * 0.12).toFixed(2)}s` }, amb1);
      }
      const hx = GANG.x1 - 0.2;
      box(g, hx, y0 - 0.3, ROOM_Z, 0.35, 0.3, 2.6, "#3a3540", { top: "#5a5262" });
      box(g, hx, y1, ROOM_Z, 0.35, 0.3, 2.6, "#3a3540", { top: "#5a5262" });
      box(g, hx, y0 - 0.3, ROOM_Z + 2.6, 0.35, y1 - y0 + 0.6, 0.35, "#3a3540", { top: "#5a5262" });
      const t = P(hx, GANG.y, ROOM_Z + 3.2);
      txt(g, t[0], t[1], "AIRLOCK", { "font-size": 8, "font-weight": 800, "letter-spacing": 2, fill: "#ff8fa3", "text-anchor": "middle", "font-family": F_SANS });
    }
    return ambG;
  }

  // ---------------- equipment ----------------
  // Each function draws static parts into g and animated light parts (CSS classes, no filters) into a.
  const EQUIP = {};
  function eqKit(g) {
    const S = LAY.S;
    const poly = (q, fill, extra) => el("polygon", Object.assign({ points: pts(q), fill }, extra || {}), g);
    return { S, poly };
  }
  function boxTo(g, x, y, z, w, d, h, col, o = {}) {
    const top = o.top || shade(col, 1.28), left = o.left || shade(col, 0.82), right = o.right || shade(col, 0.58);
    const sk = "rgba(160,200,255,0.10)";
    el("polygon", { points: pts(qY(y + d, x, x + w, z, z + h)), fill: left, stroke: sk, "stroke-width": 0.6 }, g);
    el("polygon", { points: pts(qX(x + w, y, y + d, z, z + h)), fill: right, stroke: sk, "stroke-width": 0.6 }, g);
    el("polygon", { points: pts(qZ(z + h, x, y, x + w, y + d)), fill: top, stroke: o.edge || "rgba(190,220,255,0.22)", "stroke-width": 0.7 }, g);
  }
  function cylTo(g, x, y, z, r, h, col, o = {}) {
    const S = LAY.S, [cx, cy] = P(x, y, z), top = cy - h * S, rx = RX(r), ry = RY(r);
    const id = "gh" + col.replace("#", "");
    if (!gradCache[id]) {
      gradCache[id] = 1;
      const defs = g.ownerSVGElement ? g.ownerSVGElement.querySelector("defs") : g.closest("svg").querySelector("defs");
      const lg = el("linearGradient", { id, x1: 0, x2: 1, y1: 0, y2: 0 }, defs);
      [[0, shade(col, 0.7)], [0.35, shade(col, 1.25)], [0.6, shade(col, 0.9)], [1, shade(col, 0.45)]].forEach(([o2, c]) => el("stop", { offset: o2, "stop-color": c }, lg));
    }
    el("ellipse", { cx, cy, rx, ry, fill: shade(col, 0.5) }, g);
    el("rect", { x: cx - rx, y: top, width: 2 * rx, height: h * S, fill: `url(#${id})` }, g);
    el("ellipse", { cx, cy: top, rx, ry, fill: o.top || shade(col, 1.3), stroke: o.edge || "rgba(200,230,255,.25)", "stroke-width": 0.7 }, g);
    return [cx, top];
  }
  function poolTo(g, x, y, z, r, col, a) {
    const svgRoot = g.closest("svg"), defs = svgRoot.querySelector("defs");
    const id = "gr" + col.replace("#", "") + String(a).replace(".", "") + (svgRoot.classList.contains("flx-amb") ? "a" : "");
    if (!svgRoot.querySelector("#" + id)) {
      const rg = el("radialGradient", { id }, defs);
      el("stop", { offset: 0, "stop-color": col, "stop-opacity": a }, rg);
      el("stop", { offset: 0.45, "stop-color": col, "stop-opacity": a * 0.35 }, rg);
      el("stop", { offset: 1, "stop-color": col, "stop-opacity": 0 }, rg);
    }
    const [cx, cy] = P(x, y, z);
    return el("ellipse", { cx, cy, rx: RX(r), ry: RY(r), fill: `url(#${id})` }, g);
  }
  function scrY(g, y, xa, xb, za, zb, col, op) { el("polygon", { points: pts(qY(y, xa - 0.08, xb + 0.08, za - 0.08, zb + 0.08)), fill: "#0a0f18" }, g); return el("polygon", { points: pts(qY(y, xa, xb, za, zb)), fill: col, opacity: op || 0.9, filter: "url(#glowS)" }, g); }
  function scrX(g, x, ya, yb, za, zb, col, op) { el("polygon", { points: pts(qX(x, ya - 0.08, yb + 0.08, za - 0.08, zb + 0.08)), fill: "#0a0f18" }, g); return el("polygon", { points: pts(qX(x, ya, yb, za, zb)), fill: col, opacity: op || 0.9, filter: "url(#glowS)" }, g); }
  function linY(g, y, xa, xb, za, zb, col, n) { for (let i = 0; i < n; i++) { const z = zb - 0.25 - (i * (zb - za - 0.3)) / n; const len = (0.35 + ((i * 37) % 50) / 80) * (xb - xa - 0.3); const a = P(xa + 0.15, y, z), b = P(xa + 0.15 + len, y, z); el("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: col, "stroke-width": 1, opacity: 0.85 }, g); } }
  const Z = ROOM_Z;

  EQUIP.breakroom = (g, a, r) => {
    const S = LAY.S;
    el("polygon", { points: pts(qY(r.y, r.x + 1, r.x + r.w - 1, Z + 1.4, Z + 3.0)), fill: "url(#window)", stroke: "#3d5878", "stroke-width": 1 }, g);
    for (let i = 0; i < 26; i++) { const p = P(r.x + 1.3 + ((i * 7.3) % 19.4), r.y, Z + 1.55 + ((i * 3.7) % 1.3)); el("circle", { cx: p[0], cy: p[1], r: 0.7, fill: "#cfe3ff", opacity: 0.7 }, g); }
    for (let i = r.x + 5; i < r.x + r.w - 1; i += 4) { const p0 = P(i, r.y, Z + 1.4), p1 = P(i, r.y, Z + 3.0); el("line", { x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1], stroke: "#3d5878", "stroke-width": 1.6 }, g); }
    const wt = P(r.x + 1.2, r.y, Z + 3.25);
    txt(g, 0, 0, "CHARGE BAY  //  PODS 01-06", { transform: `matrix(0.866,0.5,0,1,${wt[0].toFixed(1)},${wt[1].toFixed(1)})`, fill: "#7fb4d8", "font-size": Math.max(7, 8 * LAY.k0), "font-weight": 700, "letter-spacing": 1.5, "font-family": F_SANS });
    for (let j = 0; j < 3; j++) {
      boxTo(g, r.x, r.y + 0.6 + j * 1.4, Z, 0.8, 1.2, 2.6, "#2a3a50", { top: "#3c4f6a" });
      const c = P(r.x + 0.81, r.y + 1.2 + j * 1.4, Z + 2.2);
      el("circle", { cx: c[0], cy: c[1], r: 1.4, fill: j === 1 ? "#ffb347" : "#5fe0a0", class: "flx-blink d" + j }, a);
    }
    boxTo(g, r.x, r.y + 6.0, Z, 1.2, 3.2, 1.1, "#2b384b", { top: "#4a5d78" });
    cylTo(g, r.x + 0.6, r.y + 7.0, Z + 1.1, 0.3, 0.5, "#8a6a52");
    cylTo(g, r.x + 0.6, r.y + 8.2, Z + 1.1, 0.25, 0.35, "#d9e2ec");
    PODS.forEach(([px, py], i) => {
      poolTo(g, px, py + 0.4, Z, 1.8, "#4fc3ff", 0.32);
      cylTo(g, px, py, Z, 1.15, 0.2, "#2c3b50", { top: "#3f5676" });
      const ring = P(px, py, Z + 0.21);
      el("ellipse", { cx: ring[0], cy: ring[1], rx: RX(0.95), ry: RY(0.95), fill: "none", stroke: "#4fd2ff", "stroke-width": 1.4, class: "flx-pulse" }, a);
      const b0 = P(px - 0.2, py - 1.4, Z), w = RX(1.0), k = LAY.k0;
      el("path", { d: `M${b0[0] - w} ${b0[1]} V${b0[1] - 62 * k} Q${b0[0]} ${b0[1] - 86 * k} ${b0[0] + w} ${b0[1] - 62 * k} V${b0[1]} Z`, fill: "#1e2a3a", stroke: "#3c5372", "stroke-width": 1 }, g);
      el("path", { d: `M${b0[0] - w + 5 * k} ${b0[1] - 6 * k} V${b0[1] - 60 * k} Q${b0[0]} ${b0[1] - 79 * k} ${b0[0] + w - 5 * k} ${b0[1] - 60 * k} V${b0[1] - 6 * k}`, fill: "none", stroke: "#4fd2ff", "stroke-width": 1, opacity: 0.5 }, g);
      el("rect", { x: b0[0] - 3 * k, y: b0[1] - 56 * k, width: 6 * k, height: 40 * k, rx: 2, fill: "#0c131d", stroke: "#2f4560" }, g);
      el("rect", { x: b0[0] - 2 * k, y: b0[1] - 54 * k, width: 4 * k, height: 37 * k, rx: 1.5, fill: "#5fe0a0", class: "flx-charge", style: `animation-delay:${i * 0.4}s` }, a);
      txt(g, b0[0], b0[1] - 66 * k, "0" + (i + 1), { "font-size": 7, fill: "#7fb4d8", "text-anchor": "middle", "font-weight": 700, "font-family": F_MONO });
    });
  };
  EQUIP.library = (g, a, r) => {
    for (let k = 0; k < 3; k++) {
      const x = r.x + 0.6 + k * 3.1;
      boxTo(g, x, r.y + 0.4, Z, 2.6, 1.3, 3.6, "#22324a", { top: "#3a4e6c" });
      for (let s = 0; s < 5; s++) for (let c = 0; c < 6; c++) {
        const col = ["#2f7fd1", "#58c8ff", "#c98500", "#1f8f69", "#6c7cff"][(k * 7 + s * 3 + c) % 5];
        const on = (s * 6 + c + k) % 9 === 0;
        el("polygon", { points: pts(qY(r.y + 1.71, x + 0.17 + c * 0.38, x + 0.45 + c * 0.38, Z + 0.4 + s * 0.62, Z + 0.85 + s * 0.62)), fill: col, opacity: (s + c + k) % 4 === 0 ? 0.3 : 0.85, class: on ? "flx-blink d" + ((s + c) % 4) : null }, on ? a : g);
      }
    }
    boxTo(g, r.x + 0.3, r.y + 6.2, Z, 1.0, 3.2, 2.2, "#1f2d42", { top: "#33476a" });
    for (let s = 0; s < 3; s++) scrX(g, r.x + 1.31, r.y + 6.5, r.y + 9.1, Z + 0.35 + s * 0.65, Z + 0.75 + s * 0.65, s === 1 ? "#1f8f69" : "#2f7fd1", 0.55);
    const gx = r.x + 8.4, gy = r.y + 3.6;
    cylTo(g, gx, gy, Z, 0.8, 0.5, "#2a3a52", { top: "#45618a" });
    poolTo(g, gx, gy, Z, 2.4, "#58c8ff", 0.42);
    const c = P(gx, gy, Z + 2.2), k0 = LAY.k0, R = 15 * k0;
    el("path", { d: `M${c[0] - 12 * k0} ${c[1] + 24 * k0} L${c[0]} ${c[1] + 12 * k0} L${c[0] + 12 * k0} ${c[1] + 24 * k0} Z`, fill: "#58c8ff", opacity: 0.12 }, g);
    const glob = el("g", { class: "flx-holo" }, a);
    el("circle", { cx: c[0], cy: c[1], r: R, fill: "rgba(88,200,255,.10)", stroke: "#7fd6ff", "stroke-width": 1 }, glob);
    [0.35, 0.7].forEach((f) => el("ellipse", { cx: c[0], cy: c[1], rx: R * f, ry: R, fill: "none", stroke: "#7fd6ff", "stroke-width": 0.7, opacity: 0.8 }, glob));
    [-0.5, 0, 0.5].forEach((d) => el("ellipse", { cx: c[0], cy: c[1] + d * R, rx: R * Math.sqrt(1 - d * d), ry: R * 0.2, fill: "none", stroke: "#7fd6ff", "stroke-width": 0.6, opacity: 0.7 }, glob));
    el("circle", { cx: c[0] + R * 0.4, cy: c[1] - R * 0.3, r: 2, fill: "#fff" }, glob);
  };
  EQUIP.whiteboard = (g, a, r) => {
    el("polygon", { points: pts(qX(r.x + 0.01, r.y + 1.2, r.y + 8.8, Z + 1.0, Z + 3.1)), fill: "#0a1220", stroke: "#3a5478", "stroke-width": 1 }, g);
    el("polygon", { points: pts(qX(r.x + 0.02, r.y + 1.4, r.y + 8.6, Z + 1.15, Z + 2.95)), fill: "#0f2a40", opacity: 0.95 }, g);
    const nodes = [[7.9, 2.6], [6.1, 2.1], [6.1, 1.5], [4.2, 2.5], [4.2, 1.6], [2.4, 2.1]].map(([yy, zz]) => P(r.x + 0.03, r.y + yy, Z + zz));
    [[0, 1], [0, 2], [1, 3], [2, 4], [3, 5], [4, 5]].forEach(([p, q]) => el("line", { x1: nodes[p][0], y1: nodes[p][1], x2: nodes[q][0], y2: nodes[q][1], stroke: "#5fe0b0", "stroke-width": 1, opacity: 0.8 }, g));
    nodes.forEach((n, i) => el("rect", { x: n[0] - 5, y: n[1] - 3, width: 10, height: 6, rx: 1.5, fill: i === 5 ? "#199e70" : "#123a33", stroke: "#5fe0b0", "stroke-width": 0.8, class: i === 5 ? "flx-blink" : null }, i === 5 ? a : g));
    const wt = P(r.x + 0.03, r.y + 8.4, Z + 2.75);
    txt(g, 0, 0, "PLAN BOARD", { transform: `matrix(0.866,-0.5,0,1,${wt[0].toFixed(1)},${wt[1].toFixed(1)})`, fill: "#9ff0cf", "font-size": 7, "font-weight": 700, "letter-spacing": 1.5, "font-family": F_SANS });
    const tx = r.x + 4.2, ty = r.y + 4.0;
    poolTo(g, tx, ty, Z, 3.2, "#19c98a", 0.36);
    cylTo(g, tx, ty, Z, 0.5, 0.7, "#2a3a50");
    cylTo(g, tx, ty, Z + 0.7, 1.9, 0.22, "#2f4058", { top: "#24384e", edge: "#5fe0b0" });
    const tc = P(tx, ty, Z + 0.93), k0 = LAY.k0;
    el("ellipse", { cx: tc[0], cy: tc[1], rx: RX(1.65), ry: RY(1.65), fill: "rgba(25,158,112,.25)", stroke: "#5fe0b0", "stroke-width": 1, class: "flx-pulse" }, a);
    const hg = el("g", { class: "flx-holo" }, a);
    el("path", { d: `M${tc[0] - RX(1.5)} ${tc[1]} L${tc[0] - 20 * k0} ${tc[1] - 44 * k0} L${tc[0] + 20 * k0} ${tc[1] - 44 * k0} L${tc[0] + RX(1.5)} ${tc[1]} Z`, fill: "#19c98a", opacity: 0.08 }, hg);
    const hp = [[-14, -40], [2, -52], [16, -38], [-4, -28], [10, -24]].map(([dx, dy]) => [tc[0] + dx * k0, tc[1] + dy * k0]);
    [[0, 1], [1, 2], [0, 3], [3, 4], [2, 4], [1, 3]].forEach(([p, q]) => el("line", { x1: hp[p][0], y1: hp[p][1], x2: hp[q][0], y2: hp[q][1], stroke: "#7ff5c8", "stroke-width": 0.9 }, hg));
    hp.forEach((p, i) => el("circle", { cx: p[0], cy: p[1], r: i === 1 ? 3 : 2.2, fill: i === 1 ? "#ffffff" : "#7ff5c8" }, hg));
  };
  EQUIP.dispatch = (g, a, r) => {
    const tx = r.x + 5, ty = r.y + 4.2, k0 = LAY.k0;
    poolTo(g, tx, ty, Z, 4.0, "#58c8ff", 0.3);
    poolTo(g, tx, ty, Z, 2.0, "#19c98a", 0.32);
    boxTo(g, r.x + 0.6, r.y + 0.6, Z, 2.4, 1.1, 1.0, "#26364c");
    scrY(g, r.y + 1.71, r.x + 0.8, r.x + 2.8, Z + 0.25, Z + 0.85, "#1a6e9e", 0.7);
    linY(g, r.y + 1.72, r.x + 0.8, r.x + 2.8, Z + 0.25, Z + 0.85, "#bfe9ff", 3);
    boxTo(g, r.x + 7.8, r.y + 0.6, Z, 1.1, 2.6, 1.0, "#26364c");
    scrX(g, r.x + 8.91, r.y + 0.8, r.y + 3.0, Z + 0.25, Z + 0.85, "#1a6e9e", 0.6);
    cylTo(g, tx, ty, Z, 1.6, 0.5, "#2c3d55", { top: "#3e5676" });
    cylTo(g, tx, ty, Z + 0.5, 1.05, 0.35, "#33475f");
    const top = cylTo(g, tx, ty, Z + 0.85, 0.32, 4.6, "#7d8ea6");
    [1.8, 3.0, 4.2].forEach((h, i) => { const c = P(tx, ty, Z + 0.85 + h); el("ellipse", { cx: c[0], cy: c[1], rx: RX(0.85 - i * 0.15), ry: RY(0.85 - i * 0.15), fill: "none", stroke: "#58c8ff", "stroke-width": 1.6, class: i === 1 ? "flx-pulse fast" : "flx-pulse" }, a); });
    const dc = P(tx, ty, Z + 4.0);
    el("path", { d: `M${dc[0] + 3 * k0} ${dc[1]} q${16 * k0} ${-14 * k0} ${30 * k0} ${-4 * k0} q${-10 * k0} ${14 * k0} ${-30 * k0} ${4 * k0} z`, fill: "#c9d6e6", stroke: "#7e90aa", "stroke-width": 1 }, g);
    const ag = el("g", { class: "flx-pulse fast" }, a);
    el("circle", { cx: top[0], cy: top[1] - 3, r: 12 * k0, fill: "#7ff5c8", opacity: 0.18 }, ag);
    el("circle", { cx: top[0], cy: top[1] - 3, r: 3.2, fill: "#d8fff0" }, ag);
    [20, 30, 40].forEach((rr, i) => el("path", { d: `M${top[0] - rr * k0} ${top[1] - 3} A${rr * k0} ${rr * 0.55 * k0} 0 0 1 ${top[0] + rr * k0} ${top[1] - 3}`, fill: "none", stroke: "#7ff5c8", "stroke-width": 1, opacity: 0.5 - i * 0.13, class: "flx-pulse" }, a));
  };
  EQUIP.sequencer = (g, a, r) => {
    [0.3, 2.3, 5.9, 7.9].forEach((ux, k) => {
      const x = r.x + ux;
      poolTo(g, x + 0.9, r.y + 2.6, Z, 1.3, "#2f7fd1", 0.25);
      boxTo(g, x, r.y + 0.4, Z, 1.8, 1.4, 3.8, "#1d2a3d", { top: "#33465f", left: "#16212f" });
      for (let s = 0; s < 9; s++) {
        const zz = Z + 0.35 + s * 0.38, p0 = P(x + 0.2, r.y + 1.81, zz), p1 = P(x + 1.25, r.y + 1.81, zz);
        el("line", { x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1], stroke: "#0b1119", "stroke-width": 3 }, g);
        for (let c = 0; c < 4; c++) {
          const p = P(x + 0.3 + c * 0.25, r.y + 1.82, zz), col = (s + c + k) % 5 === 0 ? "#ffb347" : (s * c + k) % 3 === 0 ? "#58c8ff" : "#5fe0a0";
          const blink = (s + c * 2 + k) % 3 === 0;
          el("circle", { cx: p[0], cy: p[1], r: 0.9, fill: col, class: blink ? "flx-blink d" + ((s + c) % 4) : null, opacity: blink ? null : 0.75 }, blink ? a : g);
        }
      }
    });
    boxTo(g, r.x + 1.4, r.y + 2.6, Z, 2.4, 1.0, 1.05, "#25354b");
    scrY(g, r.y + 3.61, r.x + 1.55, r.x + 3.65, Z + 0.25, Z + 0.95, "#06130c", 1);
    linY(g, r.y + 3.62, r.x + 1.55, r.x + 3.65, Z + 0.25, Z + 0.95, "#5fe0a0", 4);
    cylTo(g, r.x + 8.8, r.y + 3.4, Z, 0.7, 2.4, "#3a5068");
    const ct = P(r.x + 8.8, r.y + 3.4, Z + 1.2);
    el("rect", { x: ct[0] - 3, y: ct[1] - 12, width: 6, height: 22, rx: 2, fill: "#58c8ff", class: "flx-pulse" }, a);
  };
  EQUIP.microscope = (g, a, r) => {
    boxTo(g, r.x, r.y + 0.6, Z, 1.2, 2.6, 3.0, "#2a3b52", { top: "#3f5574" });
    scrX(g, r.x + 1.21, r.y + 0.8, r.y + 3.0, Z + 0.4, Z + 2.8, "#0d2a3d", 0.95);
    for (let s = 0; s < 4; s++) for (let c = 0; c < 5; c++) { const p = P(r.x + 1.22, r.y + 1.1 + c * 0.4, Z + 0.7 + s * 0.55); el("circle", { cx: p[0], cy: p[1], r: 1.2, fill: ["#58c8ff", "#c98500", "#ff6fa0"][(s + c) % 3], opacity: 0.8 }, g); }
    boxTo(g, r.x + 2.8, r.y + 0.6, Z, 6.4, 2.0, 1.15, "#26364c", { top: "#d6dfea", edge: "rgba(255,255,255,.35)" });
    const mx = r.x + 5.6, my = r.y + 1.4, mz = Z + 1.15;
    poolTo(g, mx + 0.8, my + 2.2, Z, 2.8, "#58c8ff", 0.4);
    boxTo(g, mx - 0.5, my - 0.4, mz, 1.6, 1.1, 0.3, "#3b4d66", { top: "#5b7192" });
    boxTo(g, mx - 0.3, my - 0.3, mz + 0.3, 0.45, 0.45, 2.0, "#4e6380", { top: "#6c84a6" });
    boxTo(g, mx - 0.3, my - 0.3, mz + 2.0, 1.3, 0.45, 0.35, "#5a7090", { top: "#7f98bb" });
    cylTo(g, mx + 0.75, my - 0.1, mz + 1.35, 0.18, 0.65, "#9fb3cc");
    boxTo(g, mx + 0.1, my - 0.4, mz + 0.75, 1.1, 1.0, 0.12, "#2c3c52", { top: "#4c6280" });
    const hs = P(mx + 0.7, my + 0.1, mz + 3.2), sp = P(mx + 0.7, my + 0.1, mz + 0.9), k0 = LAY.k0;
    el("path", { d: `M${sp[0] - 3} ${sp[1]} L${hs[0] - 22 * k0} ${hs[1] + 6 * k0} L${hs[0] + 22 * k0} ${hs[1] + 6 * k0} L${sp[0] + 3} ${sp[1]} Z`, fill: "#58c8ff", opacity: 0.1 }, g);
    const hg = el("g", { class: "flx-holo" }, a);
    el("ellipse", { cx: hs[0], cy: hs[1], rx: 22 * k0, ry: 10 * k0, fill: "rgba(88,200,255,.12)", stroke: "#8fe1ff", "stroke-width": 1 }, hg);
    [[-12, -1, 7, 3.2], [0, 2, 9, 3.4], [11, -2, 6, 2.8]].forEach(([dx, dy, rx, ry], i) => {
      const cx = hs[0] + dx * k0, cy = hs[1] + dy * k0;
      el("ellipse", { cx, cy, rx: rx * k0, ry: ry * k0, fill: "rgba(255,111,160,.25)", stroke: "#ff8fb8", "stroke-width": 0.8, transform: `rotate(${-12 + i * 9} ${cx} ${cy})` }, hg);
      el("circle", { cx: cx + 1, cy, r: 1.4, fill: "#cfe9ff" }, hg);
    });
    boxTo(g, r.x + 3.2, r.y + 0.7, Z + 1.15, 1.6, 0.25, 1.1, "#1b2533");
    scrY(g, r.y + 0.96, r.x + 3.3, r.x + 4.7, Z + 1.25, Z + 2.15, "#0f3550", 1);
    boxTo(g, r.x + 7.6, r.y + 0.9, Z + 1.15, 1.2, 0.7, 0.3, "#384a63");
    for (let c = 0; c < 4; c++) { const p = P(r.x + 7.8 + c * 0.28, r.y + 1.2, Z + 1.45); el("rect", { x: p[0] - 1, y: p[1] - 7, width: 2, height: 7, fill: ["#ff8fb8", "#58c8ff", "#c98500", "#5fe0a0"][c], opacity: 0.85 }, g); }
  };
  EQUIP.bench = (g, a, r) => {
    boxTo(g, r.x + 0.8, r.y + 0.8, Z, 8.2, 1.9, 1.1, "#2a394e", { top: "#55677f" });
    el("polygon", { points: pts(qY(r.y + 0.75, r.x + 0.9, r.x + 8.9, Z + 1.1, Z + 2.6)), fill: "#17212f", stroke: "#33465f" }, g);
    for (let i = 0; i < 9; i++) { const p = P(r.x + 1.3 + i * 0.85, r.y + 0.76, Z + 2.1); el("line", { x1: p[0], y1: p[1], x2: p[0], y2: p[1] + 8 + (i % 3) * 2, stroke: "#93a6bf", "stroke-width": 1.4 }, g); }
    const pp = P(r.x + 3.0, r.y + 1.7, Z + 1.1), k0 = LAY.k0;
    poolTo(g, r.x + 3.0, r.y + 2.6, Z, 2.4, "#ff9a5c", 0.33);
    boxTo(g, r.x + 2.4, r.y + 1.2, Z + 1.1, 1.2, 0.9, 0.5, "#3a2a20", { top: "#ff9a5c", left: "#7a3c18", right: "#4a2410", edge: "#ffc49a" });
    const base = P(r.x + 5.2, r.y + 1.6, Z + 1.1);
    cylTo(g, r.x + 5.2, r.y + 1.6, Z + 1.1, 0.45, 0.3, "#c9d6e6");
    const j1 = [base[0], base[1] - 22 * k0], j2 = [base[0] - 22 * k0, base[1] - 34 * k0], tip = [pp[0] + 4 * k0, pp[1] - 14 * k0];
    el("polyline", { points: pts([[base[0], base[1] - 5], j1, j2, tip]), fill: "none", stroke: "#e4ebf3", "stroke-width": 5 * k0, "stroke-linejoin": "round", "stroke-linecap": "round" }, g);
    [j1, j2].forEach((j) => el("circle", { cx: j[0], cy: j[1], r: 3.6 * k0, fill: "#d95926", stroke: "#2a1a10" }, g));
    el("circle", { cx: tip[0], cy: tip[1] + 2, r: 2.6, fill: "#fff6d6", class: "flx-pulse fast" }, a);
    for (let i = 0; i < 6; i++) el("line", { x1: tip[0], y1: tip[1] + 3, x2: tip[0] + Math.cos(i) * 9, y2: tip[1] + 3 + Math.sin(i * 1.7) * 6 + 4, stroke: "#ffd28a", "stroke-width": 0.8, class: "flx-blink d" + (i % 4) }, a);
    boxTo(g, r.x + 7.2, r.y + 1.0, Z + 1.1, 1.4, 0.25, 1.0, "#1b2533");
    scrY(g, r.y + 1.26, r.x + 7.3, r.x + 8.5, Z + 1.2, Z + 2.0, "#14263a", 1);
    linY(g, r.y + 1.27, r.x + 7.3, r.x + 8.5, Z + 1.2, Z + 2.0, "#ffb38a", 4);
    boxTo(g, r.x + 8.5, r.y + 3.2, Z, 1.2, 1.2, 0.8, "#3a3424", { top: "#5c5236" });
  };
  EQUIP.door = (g, a, r) => {
    poolTo(g, r.x + 5, r.y + 5, Z, 5.0, NEED, 0.26);
    el("polygon", { points: pts(qZ(Z + 0.01, r.x + 2.2, r.y + 8.3, r.x + 8.4, r.y + 9.3)), fill: "url(#stripes)", opacity: 0.55 }, g);
    const hx0 = r.x + 3.6, hx1 = r.x + 8.2, hy = r.y + 0.6;
    boxTo(g, hx0 - 0.7, hy, Z, 0.7, 1.0, 3.8, "#3a3540", { top: "#5a5262" });
    boxTo(g, hx1, hy, Z, 0.7, 1.0, 3.8, "#3a3540", { top: "#5a5262" });
    boxTo(g, hx0 - 0.7, hy, Z + 3.8, hx1 - hx0 + 1.4, 1.0, 0.6, "#3a3540", { top: "#5a5262" });
    el("polygon", { points: pts(qY(hy + 0.5, hx0, hx1, Z, Z + 3.8)), fill: "url(#stripes)", opacity: 0.9 }, g);
    el("polygon", { points: pts(qY(hy + 0.52, hx0 + 0.35, hx1 - 0.35, Z + 0.3, Z + 3.5)), fill: "#141820", stroke: "#5a5262" }, g);
    const s0 = P((hx0 + hx1) / 2, hy + 0.53, Z + 0.3), s1 = P((hx0 + hx1) / 2, hy + 0.53, Z + 3.5);
    el("line", { x1: s0[0], y1: s0[1], x2: s1[0], y2: s1[1], stroke: NEED, "stroke-width": 1.5, class: "flx-pulse fast" }, a);
    const wt = P(hx0 + 0.45, hy + 0.53, Z + 2.55);
    txt(g, 0, 0, "HOLD", { transform: `matrix(0.866,0.5,0,1,${wt[0].toFixed(1)},${wt[1].toFixed(1)})`, fill: "#ff8fa3", "font-size": 9, "font-weight": 800, "letter-spacing": 1.5, "font-family": F_SANS });
    [[hx0 - 0.35, hy + 0.5], [hx1 + 0.35, hy + 0.5]].forEach(([bx, by]) => {
      const b = P(bx, by, Z + 4.6);
      const bg = el("g", { class: "flx-pulse fast alarm" }, a);
      el("circle", { cx: b[0], cy: b[1], r: 13 * LAY.k0, fill: NEED, opacity: 0.25 }, bg);
      el("circle", { cx: b[0], cy: b[1], r: 3.4, fill: "#ff9aac" }, bg);
    });
    boxTo(g, r.x + 8.8, r.y + 3.0, Z, 0.8, 0.8, 1.6, "#2c2a33");
    scrY(g, r.y + 3.81, r.x + 8.9, r.x + 9.5, Z + 0.9, Z + 1.45, NEED, 0.8);
  };

  // ---------------- state ----------------
  let root = null, stage = null, bgImg = null, ambSvg = null, dyn = null, listEl = null, layers = null;
  let bgUrl = null, ambRooms = {};
  let active = false, raf = 0, lastT = 0, synced = false, quiet = false;
  const bots = new Map(); // session id -> bot
  const minis = new Map(); // subagent key -> mini
  const packets = [];
  const labels = new Map(); // key -> label record
  const markers = new Map(); // room -> +N marker
  let hoverKey = null, layoutDirty = false, dataSource = null;
  const orNum = new Map(); // session id -> OR number
  const animOK = () => active && !document.hidden && !RM.matches;
  const src = () => (dataSource ? dataSource() : (typeof STATE !== "undefined" ? STATE : null));

  function ensureScene() {
    root = document.getElementById("floor");
    if (!root) return false;
    const cw = root.clientWidth || 1000;
    const narrow = cw < NARROW_PX;
    const want = narrow ? 1200 : Math.round(clamp(cw, 900, 2400));
    if (LAY && stage && root.contains(stage) && LAY.narrow === narrow && LAY.W === want) return true;
    LAY = makeLayout(cw);
    if (!stage) {
      root.innerHTML = "";
      stage = document.createElement("div");
      stage.className = "flx-stage";
      bgImg = document.createElement("img");
      bgImg.className = "flx-bg"; bgImg.alt = ""; bgImg.decoding = "async"; bgImg.draggable = false;
      ambSvg = document.createElementNS(SVGNS, "svg"); ambSvg.setAttribute("class", "flx-amb"); ambSvg.setAttribute("aria-hidden", "true");
      dyn = document.createElementNS(SVGNS, "svg"); dyn.setAttribute("class", "flx-dyn"); dyn.setAttribute("role", "img");
      dyn.setAttribute("aria-label", "Lab floor: live sessions as floating luminous cores in an isometric station");
      dyn.addEventListener("pointermove", onHover);
      dyn.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") onHover(e); });
      dyn.addEventListener("pointerleave", () => { setHover(null); hideTip(); });
      stage.append(bgImg, ambSvg, dyn);
      listEl = document.createElement("div");
      listEl.className = "flx-list";
      root.append(stage, listEl);
    }
    const vb = LAY.vb.map((v) => v.toFixed(1)).join(" ");
    stage.style.aspectRatio = `${LAY.vb[2].toFixed(1)} / ${LAY.vb[3].toFixed(1)}`;
    root.classList.toggle("narrow", LAY.narrow);
    // static backdrop -> rasterised once into an <img>
    const st = document.createElementNS(SVGNS, "svg");
    st.setAttribute("xmlns", SVGNS);
    st.setAttribute("viewBox", vb);
    st.setAttribute("width", LAY.vb[2].toFixed(0)); st.setAttribute("height", LAY.vb[3].toFixed(0));
    ambSvg.setAttribute("viewBox", vb); ambSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    ambSvg.innerHTML = "";
    dyn.setAttribute("viewBox", vb); dyn.setAttribute("preserveAspectRatio", "xMidYMid meet");
    // equipment helpers look up <defs> through the DOM, so build attached (hidden) and detach afterwards
    const holder = document.createElement("div"); holder.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
    holder.appendChild(st); document.body.appendChild(holder);
    ambRooms = buildStatic(st, ambSvg);
    holder.remove();
    const str = new XMLSerializer().serializeToString(st);
    if (bgUrl) URL.revokeObjectURL(bgUrl);
    bgUrl = URL.createObjectURL(new Blob([str], { type: "image/svg+xml" }));
    bgImg.src = bgUrl;
    // dynamic layers
    dyn.innerHTML = "";
    const d = el("defs", {}, dyn);
    {
      // luminous-core gradients: one set per family and state, shared by every unit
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
      const sh = el("radialGradient", { id: "flxShadow" }, d); el("stop", { offset: 0, "stop-color": "#000", "stop-opacity": 0.6 }, sh); el("stop", { offset: 1, "stop-color": "#000", "stop-opacity": 0 }, sh);
      const lb = el("linearGradient", { id: "flxLbl", x1: 0, x2: 0, y1: 0, y2: 1 }, d); el("stop", { offset: 0, "stop-color": "#111a2a", "stop-opacity": 0.95 }, lb); el("stop", { offset: 1, "stop-color": "#0a101b", "stop-opacity": 0.95 }, lb);
      const cols = Object.assign({}, MODEL, { need: NEED, idle: IDLE, brief: "#9ff7d6", report: "#ffe28a" });
      for (const k in cols) { const rg = el("radialGradient", { id: "flxG-" + k }, d); el("stop", { offset: 0, "stop-color": cols[k], "stop-opacity": 0.42 }, rg); el("stop", { offset: 0.5, "stop-color": cols[k], "stop-opacity": 0.14 }, rg); el("stop", { offset: 1, "stop-color": cols[k], "stop-opacity": 0 }, rg); }
    }
    layers = {};
    ["conduits", "markers", "bots", "packets", "leaders", "labels", "hover", "empty"].forEach((k) => (layers[k] = el("g", { class: "flx-l-" + k }, dyn)));
    const eg = el("g", { class: "flx-empty", transform: `translate(${LAY.OX},${LAY.OY + 18 * LAY.S})` }, layers.empty);
    el("rect", { x: -170, y: -30, width: 340, height: 56, rx: 6, fill: "#0a101b", stroke: "#2a4566" }, eg);
    txt(eg, 0, -6, "DECK OFFLINE", { "text-anchor": "middle", class: "t" });
    txt(eg, 0, 13, "no open sessions -- standby lighting", { "text-anchor": "middle", class: "s" });
    // re-attach persistent objects (world coordinates survive a re-layout)
    for (const b of bots.values()) { layers.bots.appendChild(b.g); b.dirty = true; }
    for (const m of minis.values()) { layers.bots.appendChild(m.g); if (m.cond) layers.conduits.appendChild(m.cond.g); m.dirty = true; }
    for (const p of packets.splice(0)) p.done && p.done();
    for (const l of labels.values()) { l.g.remove(); l.lead.remove(); }
    labels.clear();
    for (const mk of markers.values()) mk.g.remove();
    markers.clear();
    allocate(true);
    return true;
  }

  // ---------------- unit drawing: luminous cores ----------------
  // Each agent is a floating core of light held by rings; the FORM says the family (fable armillary + crown,
  // opus glass bubble + heavy band, sonnet wide flat rings + moon, haiku small comet + tight ring, gpt cube in a
  // square cage on a square pad, unknown grey sphere + dashed ring + "?"). Local units: floor contact at (0,0),
  // up is -y; the whole unit is scaled by o.k. Ring strokes use non-scaling strokes (screen px) so they never
  // thin to hairlines at true size; rings are split into back/front halves so the core sits inside them.
  // Animation is CSS transform/opacity only; gradients are shared per family+state (flxGlow/flxCore/flxTail).
  const DIMS = {
    fable: { hw: 20, top: -51, cy: -27 },
    opus: { hw: 19, top: -43, cy: -26 },
    sonnet: { hw: 24, top: -44, cy: -24 },
    haiku: { hw: 17, top: -45, cy: -23 },
    gpt: { hw: 18, top: -44, cy: -25 },
    unknown: { hw: 15, top: -36, cy: -22 },
  };
  const IDLE_LIFT = 5; // idle units sink this far (local units)
  const n2 = (v) => (Math.round(v * 100) / 100).toString();
  const NSS = 'vector-effect="non-scaling-stroke"';
  function kit(f, idle) {
    const col = idle ? dimCol(MODEL[f]) : MODEL[f], k = idle ? "idle" : "busy";
    return { col, light: shade(col, 1.55), lighter: shade(col, 1.8), dark: shade(col, 0.45), glow: `url(#flxGlow-${f}-${k})`, core: `url(#flxCore-${f}-${k})`, tail: `url(#flxTail-${f}-${k})` };
  }
  const frontArc = (rx, ry) => `M${-rx} 0 A${rx} ${ry} 0 0 0 ${rx} 0`;
  const backArc = (rx, ry) => `M${-rx} 0 A${rx} ${ry} 0 0 1 ${rx} 0`;
  // one orbit ring: back half (dimmer) drawn before the core, front half after
  function ring(rx, ry, rot, cy, col, sw, op, extra) {
    op = op == null ? 1 : op; extra = extra || "";
    const t = `transform="translate(0 ${cy}) rotate(${rot})"`;
    return {
      back: `<path ${t} d="${backArc(rx, ry)}" fill="none" stroke="${col}" stroke-width="${sw}" opacity="${n2(op * 0.5)}" ${NSS} ${extra}/>`,
      front: `<path ${t} d="${frontArc(rx, ry)}" fill="none" stroke="${col}" stroke-width="${sw}" opacity="${n2(op)}" stroke-linecap="round" ${NSS} ${extra}/>`,
    };
  }
  // wrap content so a CSS rotation pivots on the core (the CSS transform origin is the local origin)
  const pivot = (cy, cls, inner) => `<g transform="translate(0 ${cy})"><g class="${cls}"><g transform="translate(0 ${-cy})">${inner}</g></g></g>`;
  function sphere(cy, r, c, idle, mini, haloR) {
    return `<circle class="flx-halo" cx="0" cy="${cy}" r="${n2(haloR || r * 2.6)}" fill="${c.glow}"/>` +
      `<circle cx="0" cy="${cy}" r="${r}" fill="${c.core}" stroke="${c.lighter}" stroke-width="1" stroke-opacity="${idle ? 0.75 : 0.35}" ${NSS}/>` +
      (mini ? "" : `<ellipse cx="${n2(-r * 0.35)}" cy="${n2(cy - r * 0.42)}" rx="${n2(r * 0.4)}" ry="${n2(r * 0.25)}" fill="url(#flxSpec)" opacity="${idle ? 0.45 : 0.8}"/>`);
  }
  // isometric cube centred on (0,cy), half-size a: wire cage or solid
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
      const h = i === 0 || j === 0; // edges meeting the hidden back vertex
      if (h && mini) continue;
      s += `<line x1="${n2(V[i][0])}" y1="${n2(V[i][1])}" x2="${n2(V[j][0])}" y2="${n2(V[j][1])}" stroke="${c.light}" stroke-width="${h ? 1 : sw}" opacity="${h ? 0.35 : 0.95}" ${h ? 'stroke-dasharray="2 2"' : ""} stroke-linecap="square" ${NSS}/>`;
    }
    if (!mini) V.forEach((p, i) => { if (i) s += `<rect x="${n2(p[0] - 1.4)}" y="${n2(p[1] - 1.4)}" width="2.8" height="2.8" fill="${c.lighter}"/>`; });
    return s;
  }
  // family bodies (everything that floats). Returns markup; state and mini are baked in, so a unit is rebuilt
  // when its family or state changes (at most once per poll).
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
  // floor footprint: gpt stands on a square (diamond) pad, the orb families on a round one
  function floorShape(f, rx, attrs) {
    if (f === "gpt") { const w = rx * 1.12, h = w * 0.5; return `<polygon points="${n2(-w)},0 0,${n2(-h)} ${n2(w)},0 0,${n2(h)}" ${attrs}/>`; }
    return `<ellipse cx="0" cy="0" rx="${rx}" ry="${n2(rx * 0.5)}" ${attrs}/>`;
  }
  // markup for a whole unit (inside the scale group)
  function unitMarkup(f, state, mini) {
    const d = DIMS[f], idle = state === "idle", need = state === "need", c = kit(f, idle);
    const fr = mini ? 13 : 15; // floor ring radius
    let s = `<ellipse cx="2" cy="1" rx="${n2(d.hw * 0.8)}" ry="${n2(d.hw * 0.34)}" fill="url(#flxShadow)"/>`;
    if (need) s += `<g class="flx-needglow">${floorShape(f, d.hw * 1.9, 'fill="url(#flxNeedGlow)"')}</g>`;
    else s += floorShape(f, d.hw * 1.35, `fill="${c.glow}" opacity="${idle ? 0.6 : 1}"`);
    const rc = need ? NEED : idle ? shade(IDLE, 1.1) : c.col;
    s += floorShape(f, fr, `class="flx-ring" fill="${rgba(rc, idle ? 0.06 : 0.14)}" stroke="${rc}" stroke-width="${need ? 2.4 : 1.6}" opacity="${idle ? 0.7 : 1}" ${NSS}`);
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
  // (re)build the inside of a unit's group for its family + state; the outer group keeps position and dataset
  function buildUnit(o, fam, state) {
    const mini = o.kind === "sub";
    const sc = el("g", {});
    sc.innerHTML = unitMarkup(fam, state, mini);
    if (o.v && o.v.sc) o.v.sc.replaceWith(sc); else o.g.appendChild(sc);
    const q = (s) => sc.querySelector(s);
    o.v = { sc, ack: q(".flx-ack"), ctx: q(".flx-ctx"), badge: q(".flx-badge"), tilt: q(".flx-tilt") };
    if (o.v.badge) { o.v.badgeBg = o.v.badge.querySelector("rect"); o.v.badgeT = o.v.badge.querySelector("text"); }
    o.fam = fam; o.dims = DIMS[fam]; o.vkey = fam + "|" + state;
    o.g.classList.toggle("busy", state === "busy"); o.g.classList.toggle("idle", state === "idle"); o.g.classList.toggle("need", state === "need");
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
  // the hover/top of a unit above its floor point, in local units (labels anchor here; beacon adds space)
  const unitTop = (o) => -((o.dims || DIMS.unknown).top) + (o.kind === "main" && stateOf(o.s) === "need" ? 20 : 4);
  // ---------------- sync with /api/state ----------------
  function openSessions() { const st = src(); return ((st && st.sessions) || []).filter((s) => s.status !== "closed" && !s.archived); }
  function stateOf(s) { return s.needs_action ? "need" : s.status === "busy" ? "busy" : "idle"; }
  const subFam = (m) => (m.generic ? "unknown" : famKey(m.info && m.info.model, m.info && m.info.type));

  function newBot(s, idx) {
    const g = el("g", { class: "flx-bot" });
    const b = { kind: "main", id: s.id, key: "s:" + s.id, s, v: null, g, wx: OUTSIDE[0], wy: OUTSIDE[1], path: null, station: null, slot: null, k: LAY.k0, leaving: false, ackUntil: 0, opacity: 1, enterDelay: synced ? 0 : idx * 120, entering: true, dirty: true, tilt: 0 };
    b.g.dataset.detail = s.id; b.g.dataset.key = b.key;
    b.g.style.setProperty("--d", (-Math.random() * 3).toFixed(2) + "s");
    buildUnit(b, famKey(s.model), stateOf(s));
    layers.bots.appendChild(b.g);
    if (!animOK()) b.entering = false;
    return b;
  }
  function newMini(key, parent, info, generic) {
    const g = el("g", { class: "flx-bot mini" });
    const m = { kind: "sub", key, id: key, parentId: parent.id, info, generic, v: null, g, wx: parent.wx, wy: parent.wy, path: null, station: null, slot: null, k: LAY.k0 * SUB_K, phase: "work", t0: performance.now(), scale: 1, opacity: 1, gone: false, cond: null, dirty: true, placed: false, tilt: 0 };
    m.g.dataset.detail = parent.id; m.g.dataset.key = "m:" + key;
    m.g.style.setProperty("--d", (-Math.random() * 3).toFixed(2) + "s");
    buildUnit(m, subFam(m), "busy");
    layers.bots.appendChild(m.g);
    return m;
  }

  function sync() {
    const open = openSessions();
    const seen = new Set();
    open.forEach((s, i) => {
      let b = bots.get(s.id);
      if (!b) { b = newBot(s, i); bots.set(s.id, b); }
      b.s = s;
      if (b.leaving) { b.leaving = false; b.exiting = false; b.path = null; b.opacity = 1; b.slot = null; b.dirty = true; }
      b.station = sessionStation(s);
      seen.add(s.id);
    });
    for (const b of bots.values()) if (!seen.has(b.id) && !b.leaving) { b.leaving = true; b.station = null; }
    syncMinis(open);
    // orchestrator numbers: lowest free number, kept while the session keeps orchestrating
    const orch = new Set();
    for (const m of minis.values()) if (!m.generic && bots.has(m.parentId) && !bots.get(m.parentId).leaving) orch.add(m.parentId);
    for (const s of open) if ((s.subagents_running || 0) > 0 || (s.subagents_live || []).length) orch.add(s.id);
    for (const id of [...orNum.keys()]) if (!orch.has(id)) orNum.delete(id);
    for (const id of [...orch].sort()) if (!orNum.has(id)) { const used = new Set(orNum.values()); let n = 1; while (used.has(n)) n++; orNum.set(id, n); }
    for (const b of bots.values()) {
      const n = orNum.get(b.id) || 0;
      const nSub = [...minis.values()].filter((m) => m.parentId === b.id && !m.gone).length || (b.s.subagents_running || 0);
      paintUnit(b, famKey(b.s.model), stateOf(b.s), n ? OR_COLS[(n - 1) % OR_COLS.length] : null, n ? nSub : 0, ctxShow(b.s.ctx_pct));
    }
    for (const m of minis.values()) paintUnit(m, subFam(m), "busy", null, 0, null);
    if (dyn) dyn.classList.toggle("lights-off", open.length === 0);
    if (stage) stage.classList.toggle("lights-off", open.length === 0);
    synced = true;
    quiet = false;
    allocate(false);
  }

  function syncMinis(open) {
    const now = performance.now();
    const seen = new Set();
    for (const s of open) {
      const parent = bots.get(s.id);
      const live = Array.isArray(s.subagents_live) ? s.subagents_live : null;
      let list;
      if (live) list = live.slice(0, MAX_MINIS).map((a, i) => ({ key: s.id + "/" + (a.id || (a.type || "agent") + "#" + i), info: a, generic: false }));
      else list = Array.from({ length: Math.min(s.subagents_running || 0, MAX_MINIS) }, (_, i) => ({ key: s.id + "/gen#" + i, info: null, generic: true }));
      for (const it of list) {
        let m = minis.get(it.key);
        if (!m) {
          m = newMini(it.key, parent, it.info, it.generic);
          minis.set(it.key, m);
          // a subagent that appeared between polls gets a BRIEF hand-off along its conduit
          if (!it.generic && synced && !quiet && animOK() && !parent.leaving) { m.phase = "await"; m.opacity = 0; m.t0 = now; }
          else { m.phase = "work"; m.opacity = 1; m.scale = 1; m.snapNext = true; }
        }
        m.info = it.info || m.info;
        m.gone = false;
        m.station = it.generic ? parent.station || "breakroom" : stationFor(m.info && m.info.last_activity && m.info.last_activity.text);
        seen.add(it.key);
      }
    }
    for (const m of minis.values()) {
      if (seen.has(m.key) || m.gone) continue;
      m.gone = true;
      const parent = bots.get(m.parentId);
      if (m.generic || !animOK() || !parent || parent.leaving || m.phase === "await") startFade(m, now);
      else m.reportWanted = true; // sent once both ends stand still (see stepMini)
    }
  }
  function startFade(m, now) { if (!animOK()) { removeMini(m); return; } m.phase = "fade"; m.t0 = now; }
  function removeMini(m) {
    m.g.remove(); if (m.cond) m.cond.g.remove();
    const l = labels.get(m.g.dataset.key); if (l) { l.g.remove(); l.lead.remove(); labels.delete(m.g.dataset.key); }
    minis.delete(m.key);
    layoutDirty = true;
  }

  // ---------------- room slot allocator ----------------
  // Greedy placement in screen space: candidates on a 0.5-unit floor grid (minus equipment keep-outs),
  // nearest to the room's gathering point first, no two unit boxes overlapping (also across rooms).
  // If a room cannot fit everyone, units shrink a step; at the smallest size the rest become "+N".
  const LEVELS = [1.18, 1.04, 0.92, 0.82, 0.72];
  const SUB_K = 0.68; // subagents: the same forms, smaller (~0.6-0.7x of a session; 28-34 px tall at 1440)
  // screen box of a unit standing at (sx,sy): its family's width and height (from DIMS), not a fixed robot box
  function unitBox(sx, sy, k, o) { const d = (o && o.dims) || DIMS.unknown, t = -d.top + 4; return { x: sx - d.hw * k, y: sy - t * k, w: 2 * d.hw * k, h: (t + 8) * k }; }
  const boxHit = (a, b, pad) => !(a.x + a.w + pad <= b.x || b.x + b.w + pad <= a.x || a.y + a.h + pad <= b.y || b.y + b.h + pad <= a.y);
  const candCache = {};
  function roomCands(k) {
    if (candCache[k]) return candCache[k];
    const r = ROOMS[k], out = [];
    for (let u = 0.8; u <= r.w - 0.8 + 1e-6; u += 0.5) for (let v = 0.9; v <= r.d - 0.6 + 1e-6; v += 0.5) {
      if (r.keep.some(([a, b, c, d]) => u > a - 0.55 && u < c + 0.55 && v > b - 0.55 && v < d + 0.55)) continue;
      out.push([r.x + u, r.y + v]);
    }
    if (k === "breakroom") PODS.forEach((p) => out.push([p[0], p[1], 1]));
    return (candCache[k] = out);
  }
  function allocate(snap) {
    if (!LAY) return;
    const groups = {};
    for (const b of bots.values()) if (b.station) (groups[b.station] = groups[b.station] || { mains: [], subs: [] }).mains.push(b);
    for (const m of minis.values()) if (m.phase !== "fade" && m.station && !(m.gone && !m.reportWanted && m.phase !== "report")) (groups[m.station] = groups[m.station] || { mains: [], subs: [] }).subs.push(m);
    const placed = []; // boxes of every unit placed so far
    const k0 = LAY.k0;
    for (const rk of ROOM_ORDER) {
      for (const mk of [markers.get(rk)]) if (mk) mk.hidden = [];
      const grp = groups[rk];
      if (!grp) { setMarker(rk, []); continue; }
      grp.mains.sort((a, b) => (a.id < b.id ? -1 : 1));
      grp.subs.sort((a, b) => (a.key < b.key ? -1 : 1));
      const r = ROOMS[rk];
      const an = P(r.x + r.anchor[0], r.y + r.anchor[1], ROOM_Z);
      const cands = roomCands(rk).map((c) => { const s = P(c[0], c[1], ROOM_Z); return { w: c, s, d: Math.hypot(s[0] - an[0], s[1] - an[1]) - (c[2] ? 2000 : 0) }; }).sort((a, b) => a.d - b.d);
      let result = null;
      for (let li = 0; li < LEVELS.length; li++) {
        const km = LEVELS[li] * k0, ks = km * SUB_K;
        const local = [], res = new Map(), hidden = [];
        const tryPlace = (o, k, podOK) => {
          // keep the current slot when it still fits
          if (o.slot && o.slotRoom === rk && o.slotK === k) {
            const s = P(o.slot[0], o.slot[1], ROOM_Z), bx = unitBox(s[0], s[1], k, o);
            if (!placed.some((p) => boxHit(p, bx, 1)) && !local.some((p) => boxHit(p, bx, 1))) { local.push(bx); res.set(o, o.slot); return true; }
          }
          for (const c of cands) {
            if (c.w[2] && !podOK) continue;
            const bx = unitBox(c.s[0], c.s[1], k, o);
            if (placed.some((p) => boxHit(p, bx, 1)) || local.some((p) => boxHit(p, bx, 1))) continue;
            local.push(bx); res.set(o, c.w); return true;
          }
          return false;
        };
        for (const b of grp.mains) if (!tryPlace(b, km, rk === "breakroom")) hidden.push(b);
        for (const m of grp.subs) if (!tryPlace(m, ks, false)) hidden.push(m);
        if (!hidden.length || li === LEVELS.length - 1) { result = { local, res, hidden, km, ks }; break; }
      }
      placed.push(...result.local);
      for (const o of [...grp.mains, ...grp.subs]) {
        const k = o.kind === "main" ? result.km : result.ks;
        const w = result.res.get(o);
        o.hiddenFull = !w;
        if (!w) continue;
        if (o.g.style.display === "none") o.g.style.display = "";
        const changed = !o.slot || o.slotRoom !== rk || Math.abs(o.slot[0] - w[0]) + Math.abs(o.slot[1] - w[1]) > 1e-6;
        o.slot = w; o.slotRoom = rk; o.slotK = k; o.k = k;
        if (changed || snap) retarget(o, snap || o.snapNext);
        o.snapNext = false;
      }
      setMarker(rk, result.hidden);
    }
    for (const b of bots.values()) if (b.leaving && !b.exiting) { b.exiting = true; b.slot = null; b.slotRoom = null; startWalk(b, null, false, true); }
    layoutDirty = true;
  }
  function setMarker(rk, hidden) {
    let mk = markers.get(rk);
    if (!hidden.length) { if (mk) { mk.g.remove(); markers.delete(rk); } return; }
    if (!mk) {
      const g = el("g", { class: "flx-more" }, layers.markers);
      mk = { g, bg: el("rect", { rx: 9, height: 18 }, g), t: txt(g, 0, 0, "", { "text-anchor": "middle" }) };
      markers.set(rk, mk);
    }
    mk.hidden = hidden;
    const r = ROOMS[rk], p = P(r.x + r.w - 0.9, r.y + r.d - 0.9, ROOM_Z);
    const s = "+" + hidden.length;
    const w = tw(s, FONT.small) + 16;
    mk.g.setAttribute("transform", `translate(${p[0].toFixed(1)},${(p[1] - 10).toFixed(1)})`);
    mk.bg.setAttribute("x", -w / 2); mk.bg.setAttribute("y", -12); mk.bg.setAttribute("width", w);
    mk.t.setAttribute("y", 1.5); mk.t.textContent = s;
    mk.g.dataset.key = "more:" + rk;
    mk.box = { x: p[0] - w / 2, y: p[1] - 22, w, h: 18 };
    for (const o of hidden) { o.g.style.display = "none"; }
  }

  // ---------------- movement ----------------
  function retarget(o, snap) {
    if (!o.slot) return;
    if (o.kind === "main" && o.hiddenFull) o.g.style.display = "none"; else if (!o.hiddenFull) o.g.style.display = "";
    if (snap || !animOK()) { o.wx = o.slot[0]; o.wy = o.slot[1]; o.path = null; o.entering = false; o.dirty = true; return; }
    if (o.kind === "sub" && (o.phase === "await" || o.phase === "pop")) { o.wx = o.slot[0]; o.wy = o.slot[1]; o.path = null; o.dirty = true; return; }
    startWalk(o, o.slot, o.kind === "main" && o.entering, false);
  }
  function startWalk(o, target, entering, leaving) {
    const from = [o.wx, o.wy];
    if (!animOK()) { if (target) { o.wx = target[0]; o.wy = target[1]; } o.path = null; o.dirty = true; return; }
    const ptsW = walkRoute(from, target, entering, leaving);
    if (entering) { o.wx = OUTSIDE[0]; o.wy = OUTSIDE[1]; ptsW[0] = [OUTSIDE[0], OUTSIDE[1]]; }
    const segs = [0];
    for (let i = 1; i < ptsW.length; i++) segs.push(segs[i - 1] + Math.hypot(ptsW[i][0] - ptsW[i - 1][0], ptsW[i][1] - ptsW[i - 1][1]));
    const len = segs[segs.length - 1];
    if (len < 0.05) { o.path = null; if (target) { o.wx = target[0]; o.wy = target[1]; } o.dirty = true; return; }
    const dur = clamp((len / 8.5) * 1000, 900, 3600);
    o.path = { pts: ptsW, segs, len, t0: performance.now() + (o.enterDelay || 0), dur, entering, leaving };
    o.enterDelay = 0;
    o.entering = false;
  }
  function stepPath(o, now) {
    const p = o.path;
    if (!p) return false;
    if (now < p.t0) { if (p.entering) { o.opacity = 0; } return true; }
    const u = clamp((now - p.t0) / p.dur, 0, 1), e = easeIO(u), dist = e * p.len;
    let i = 1; while (i < p.segs.length - 1 && p.segs[i] < dist) i++;
    const s0 = p.segs[i - 1], s1 = p.segs[i], f = s1 > s0 ? (dist - s0) / (s1 - s0) : 1;
    o.wx = p.pts[i - 1][0] + (p.pts[i][0] - p.pts[i - 1][0]) * f;
    o.wy = p.pts[i - 1][1] + (p.pts[i][1] - p.pts[i - 1][1]) * f;
    if (p.entering) o.opacity = clamp(u * 6, 0, 1);
    if (p.leaving) o.opacity = clamp((1 - u) * 6, 0, 1);
    o.dirty = true;
    if (u >= 1) { o.path = null; return false; }
    return true;
  }
  function screenOf(o) { return P(o.wx, o.wy, zAt(o.wx, o.wy)); }

  // ---------------- subagent phases (hand-offs) ----------------
  function stepMini(m, now) {
    const parent = bots.get(m.parentId);
    if (m.popT != null) { const u = clamp((now - m.popT) / 420, 0, 1); m.scale = easeBack(u); m.dirty = true; if (u >= 1) m.popT = null; }
    switch (m.phase) {
      case "await": {
        m.opacity = 0;
        const ready = parent && !parent.path && !m.path && m.slot && m.cond && m.cond.ok;
        if (ready) { m.phase = "brief"; sendPacket("brief", m, () => { m.phase = "work"; m.opacity = 1; m.popT = performance.now(); m.scale = 0; parent && (parent.ackUntil = 0); }); }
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

  // ---------------- conduits + packets ----------------
  function updateConduits() {
    const lanes = {};
    for (const m of minis.values()) {
      const parent = bots.get(m.parentId);
      const n = parent && orNum.get(parent.id);
      const show = !m.generic && parent && n && parent.slot && m.slot && !parent.leaving && !m.hiddenFull && !parent.hiddenFull;
      if (!show) { if (m.cond) m.cond.g.style.display = "none"; if (m.cond) m.cond.ok = false; continue; }
      if (!m.cond) {
        const g = el("g", { class: "flx-cond" }, layers.conduits);
        m.cond = { g, under: el("path", { class: "u" }, g), wide: el("path", { class: "w" }, g), core: el("path", { class: "c" }, g), dash: el("path", { class: "d" }, g), key: "" };
      }
      const col = OR_COLS[(n - 1) % OR_COLS.length];
      const moving = !!(parent.path || m.path);
      const key = parent.slot.join() + "|" + m.slot.join() + "|" + n + "|" + LAY.W;
      if (m.cond.key !== key) {
        m.cond.key = key;
        const off = [-0.42, 0.42, -0.14, 0.14, -0.7, 0.7][(n - 1) % 6];
        const rt = route(parent.slot, m.slot).map((p) => ({ x: p.x + p.ox * off, y: p.y + p.oy * off, z: p.z + 0.02 }));
        const sp = rt.map((p) => P(p.x, p.y, p.z));
        const d = "M" + sp.map((q) => q[0].toFixed(1) + " " + q[1].toFixed(1)).join(" L");
        for (const k of ["under", "wide", "core", "dash"]) m.cond[k].setAttribute("d", d);
        m.cond.wide.setAttribute("stroke", col); m.cond.core.setAttribute("stroke", col);
        const segs = [0]; for (let i = 1; i < sp.length; i++) segs.push(segs[i - 1] + Math.hypot(sp[i][0] - sp[i - 1][0], sp[i][1] - sp[i - 1][1]));
        m.cond.sp = sp; m.cond.segs = segs; m.cond.col = col;
      }
      m.cond.ok = !moving;
      m.cond.g.style.display = "";
      m.cond.g.style.opacity = moving ? "0" : (m.phase === "fade" ? (m.opacity * 0.9).toFixed(2) : "1");
    }
  }
  function sendPacket(kind, m, done) {
    if (!animOK() || !m.cond || !m.cond.sp || m.cond.sp.length < 2) { done && done(); return; }
    const g = el("g", { class: "flx-packet " + kind }, layers.packets);
    const c = kind === "brief" ? "#9ff7d6" : "#ffe28a";
    el("circle", { r: 10, fill: `url(#flxG-${kind})` }, g);
    el("rect", { x: -5, y: -3.2, width: 10, height: 6.4, rx: 2, fill: c, stroke: "#fff", "stroke-width": 0.8 }, g);
    const lab = kind === "brief" ? "BRIEF" : "REPORT";
    el("rect", { x: 7, y: -15, width: tw(lab, `800 8px ${F_MONO}`) + 10, height: 12, rx: 3, fill: "#0a121c", stroke: c, "stroke-width": 0.8 }, g);
    txt(g, 12, -6, lab, { "font-size": 8, "font-weight": 800, "letter-spacing": 1, fill: c, "font-family": F_MONO });
    const len = m.cond.segs[m.cond.segs.length - 1];
    packets.push({ g, m, kind, t0: performance.now(), dur: clamp(len / 0.32, 800, 2600), done });
  }
  function stepPackets(now) {
    for (let i = packets.length - 1; i >= 0; i--) {
      const p = packets[i];
      const cd = p.m.cond;
      const u = clamp((now - p.t0) / p.dur, 0, 1);
      if (cd && cd.sp) {
        const e = easeIO(u), L = cd.segs[cd.segs.length - 1], dist = (p.kind === "brief" ? e : 1 - e) * L;
        let j = 1; while (j < cd.segs.length - 1 && cd.segs[j] < dist) j++;
        const s0 = cd.segs[j - 1], s1 = cd.segs[j], f = s1 > s0 ? (dist - s0) / (s1 - s0) : 1;
        const x = cd.sp[j - 1][0] + (cd.sp[j][0] - cd.sp[j - 1][0]) * f, y = cd.sp[j - 1][1] + (cd.sp[j][1] - cd.sp[j - 1][1]) * f;
        p.g.setAttribute("transform", `translate(${x.toFixed(1)},${y.toFixed(1)})`);
      }
      if (u >= 1) { p.g.remove(); packets.splice(i, 1); p.done && p.done(); }
    }
  }

  // ---------------- labels ----------------
  // Billboard specs per degradation level. Each returns {w,h,draw(g)}; level 0 is the full billboard.
  function statusCol(o) { return o.kind === "sub" ? MODEL[subFam(o)] : stateOf(o.s) === "need" ? NEED : stateOf(o.s) === "idle" ? IDLE : famCol(o.s.model); }
  function specFor(o, level) {
    if (o.kind === "sub") return subSpec(o, level);
    const st = stateOf(o.s);
    if (st === "idle") return idleSpec(o, level);
    return fullSpec(o, level);
  }
  const LV_MAX = { full: 3, idle: 1, sub: 2 };
  function lkind(o) { return o.kind === "sub" ? "sub" : stateOf(o.s) === "idle" ? "idle" : "full"; }
  function orChip(n) { return n ? "OR-" + n : null; }
  function fullSpec(o, level) {
    const s = o.s, st = stateOf(s), col = famCol(s.model), sc = st === "need" ? NEED : col;
    const n = orNum.get(o.id), chip = orChip(n), chipW = chip ? tw(chip, FONT.chip) + 10 : 0;
    const title = fitPx(s.title || "(untitled)", 230, FONT.title);
    const proj = projName(s.project), model = shortModel(s.model) || famKey(s.model);
    const pct = ctxShow(s.ctx_pct);
    const actMax = level === 0 ? 300 : 180;
    const act = st === "need" ? fitPx(s.needs_action || "waiting for you", actMax - tw("NEEDS YOU  ", FONT.mono), FONT.mono) : fitPx("> " + ((s.last_activity && s.last_activity.text) || doingText(s) || "working"), actMax, FONT.mono);
    if (level >= 3) {
      const t = fitPx(s.title || "(untitled)", 150, FONT.small), right = pct == null ? "" : pct + "%";
      const w = 22 + (chip ? chipW + 4 : 0) + tw(t, FONT.small) + 10 + tw(right, FONT.smono) + 10;
      return { w, h: 22, draw(g) {
        card(g, w, 22, sc, st !== "idle");
        let x = 12; if (chip) { chipTo(g, x, 5, chip, OR_COLS[(n - 1) % OR_COLS.length]); x += chipW + 4; }
        txt(g, x, 15, t, { class: "lt-small" });
        if (st === "need") el("path", { d: `M${w - 10} 6 l4 5 -4 5 -4 -5 z`, fill: NEED }, g);
        else txt(g, w - 10, 15, right, { class: "lt-smono", "text-anchor": "end", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
      } };
    }
    const showProj = level < 2;
    const projStr = proj + "  /  ";
    const w = Math.max(tw(title, FONT.title) + (chip ? chipW + 6 : 0) + 16, showProj ? tw(projStr + model, FONT.sub) : 0, 160, tw(st === "need" ? "NEEDS YOU  " + act : act, FONT.mono)) + 24;
    const h = showProj ? 62 : 50;
    return { w, h, draw(g) {
      card(g, w, h, sc, true);
      let x = 12;
      if (chip) { chipTo(g, x, 6, chip, OR_COLS[(n - 1) % OR_COLS.length]); x += chipW + 6; }
      txt(g, x, 17, title, { class: "lt-title" });
      let y = 17;
      if (showProj) { y = 31; const t2 = txt(g, 12, y, "", { class: "lt-sub" }); const a = el("tspan", {}, t2); a.textContent = projStr; const b = el("tspan", { fill: col, "font-weight": 700 }, t2); b.textContent = model; }
      gauge(g, 12, y + 6, 90, pct);
      txt(g, 108, y + 10.5, pct == null ? "ctx --" : `ctx ${pct}%`, { class: "lt-mono", fill: pct == null ? "#7f8da3" : gaugeCol(pct) });
      const t = txt(g, 12, y + 24.5, "", { class: "lt-mono" });
      if (st === "need") { const a = el("tspan", { fill: NEED, "font-weight": 800 }, t); a.textContent = "NEEDS YOU  "; const b = el("tspan", { fill: "#ffc2cd" }, t); b.textContent = act; }
      else { t.textContent = act; t.setAttribute("fill", shade(col, 1.45)); }
      el("circle", { cx: w - 14, cy: 15, r: 3, fill: sc, class: st === "need" ? "flx-pulse fast" : "flx-pulse" }, g);
    } };
  }
  function idleSpec(o, level) {
    const s = o.s, col = famCol(s.model);
    const t = fitPx(s.title || "(untitled)", level ? 90 : 150, FONT.small), it = idleText(s);
    const pct = ctxShow(s.ctx_pct);
    const w = 24 + tw(t, FONT.small) + 10 + tw(it, FONT.smono) + (pct == null ? 0 : tw("  " + pct + "%", FONT.smono)) + 12;
    return { w, h: 22, draw(g) {
      card(g, w, 22, IDLE, false);
      el("circle", { cx: 12, cy: 11, r: 3.5, fill: col }, g);
      txt(g, 21, 15, t, { class: "lt-small", fill: "#aab6c8" });
      const tt = txt(g, w - 10, 15, "", { class: "lt-smono", "text-anchor": "end", fill: "#8f9bb0" });
      const a = el("tspan", {}, tt); a.textContent = it;
      if (pct != null) { const b = el("tspan", { fill: gaugeCol(pct) }, tt); b.textContent = "  " + pct + "%"; }
    } };
  }
  function subSpec(o, level) {
    const parent = bots.get(o.parentId), n = parent && orNum.get(parent.id);
    const col = MODEL[subFam(o)];
    const type = fitPx(o.generic ? "subagent" : (o.info && o.info.type) || "agent", 150, FONT.type);
    const chip = orChip(n), chipW = chip ? tw(chip, FONT.chip) + 10 : 0;
    const act = fitPx("> " + ((o.info && o.info.last_activity && o.info.last_activity.text) || "starting"), level === 0 ? 240 : 150, FONT.mono);
    const top = tw(type, FONT.type) + (chip ? chipW + 8 : 0);
    if (level >= 2) {
      const w = top + 20;
      return { w, h: 18, draw(g) { card(g, w, 18, col, true); txt(g, 10, 12.8, type, { class: "lt-type", fill: shade(col, 1.35) }); if (chip) chipTo(g, 14 + tw(type, FONT.type), 3, chip, OR_COLS[(n - 1) % OR_COLS.length], true); } };
    }
    const w = Math.max(top, tw(act, FONT.mono)) + 20;
    return { w, h: 34, draw(g) {
      card(g, w, 34, col, true);
      txt(g, 10, 14.5, type, { class: "lt-type", fill: shade(col, 1.35) });
      if (chip) chipTo(g, 14 + tw(type, FONT.type), 4.5, chip, OR_COLS[(n - 1) % OR_COLS.length], true);
      txt(g, 10, 28, act, { class: "lt-mono", fill: "#c7d3e3" });
    } };
  }
  function card(g, w, h, sc, lit) {
    el("rect", { x: 1.5, y: 3, width: w, height: h, rx: 5, fill: "#000", opacity: 0.35 }, g);
    el("rect", { x: 0, y: 0, width: w, height: h, rx: 5, fill: "url(#flxLbl)", stroke: rgba(sc, lit ? 0.7 : 0.35), "stroke-width": 1 }, g);
    el("rect", { x: 0, y: 0, width: 3, height: h, rx: 1.5, fill: sc }, g);
    if (h > 24) el("path", { d: `M${w - 10} 0 H${w} V10`, fill: "none", stroke: sc, "stroke-width": 1.4, opacity: 0.9 }, g);
  }
  function chipTo(g, x, y, s, col, outline) {
    const w = tw(s, FONT.chip) + 10;
    el("rect", { x, y, width: w, height: outline ? 12 : 13, rx: 3, fill: outline ? "none" : col, stroke: outline ? col : "none", "stroke-width": 1 }, g);
    txt(g, x + 5, y + (outline ? 9 : 9.5), s, { class: "lt-chip", fill: outline ? shade(col, 1.25) : "#04120c" });
  }
  function gauge(g, x, y, w, p) {
    el("rect", { x, y, width: w, height: 4, rx: 2, fill: "#1a2536" }, g);
    if (p != null) el("rect", { x, y, width: Math.max(2, (w * p) / 100), height: 4, rx: 2, fill: gaugeCol(p) }, g);
    for (let t = 1; t < 10; t++) el("line", { x1: x + (w * t) / 10, y1: y, x2: x + (w * t) / 10, y2: y + 4, stroke: "#0a101b", "stroke-width": 0.8 }, g);
  }

  // anchor (screen point above a unit) at its TARGET slot, so labels do not chase walking bots
  function anchorOf(o, atTarget) {
    const w = atTarget && o.slot ? o.slot : [o.wx, o.wy];
    const s = P(w[0], w[1], atTarget && o.slot ? ROOM_Z : zAt(w[0], w[1]));
    const k = o.k;
    return [s[0], s[1] - unitTop(o) * k];
  }
  function priorityOf(o) {
    if (o.kind === "sub") return 3;
    const st = stateOf(o.s);
    return st === "need" ? 0 : st === "idle" ? 4 : orNum.get(o.id) ? 1 : 2;
  }
  const segHit = (a, b, c, d) => {
    const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
  };
  function segRect(a, b, r) {
    const inside = (p) => p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h;
    if (inside(a) || inside(b)) return true;
    const c = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
    for (let i = 0; i < 4; i++) if (segHit(a, b, c[i], c[(i + 1) % 4])) return true;
    return false;
  }
  function attachPt(r, a) { return [clamp(a[0], r.x + 6, r.x + r.w - 6), a[1] <= r.y ? r.y : a[1] >= r.y + r.h ? r.y + r.h : (a[1] < r.y + r.h / 2 ? r.y : r.y + r.h)]; }

  function layoutLabels() {
    layoutDirty = false;
    if (!LAY || LAY.narrow || labelMode === "hover") { for (const l of labels.values()) { l.g.style.display = "none"; l.lead.style.display = "none"; } return; }
    const W = LAY.W, H = LAY.H;
    const units = [];
    for (const b of bots.values()) if (!b.leaving && b.slot && !b.hiddenFull) units.push(b);
    for (const m of minis.values()) if (!m.generic && m.slot && !m.hiddenFull && m.phase !== "fade") units.push(m);
    units.sort((a, b) => priorityOf(a) - priorityOf(b) || (a.key < b.key ? -1 : 1));
    // obstacles: every unit at its target slot, +N markers
    const unitBoxes = units.map((o) => { const s = P(o.slot[0], o.slot[1], ROOM_Z); return { o, r: unitBox(s[0], s[1], o.k, o) }; });
    for (const b of bots.values()) if (!units.includes(b) && b.slot && !b.hiddenFull) { const s = P(b.slot[0], b.slot[1], ROOM_Z); unitBoxes.push({ o: b, r: unitBox(s[0], s[1], b.k, b) }); }
    const markBoxes = [...markers.values()].map((m) => m.box).filter(Boolean);
    const topBand = LAY.OY - 3.8 * LAY.S; // above the charge bay's back wall
    const placedR = [], placedS = [];
    const seen = new Set();
    for (const o of units) {
      const key = o.g.dataset.key; seen.add(key);
      const kind = lkind(o), a = anchorOf(o, true);
      let best = null;
      for (let lv = 0; lv <= LV_MAX[kind]; lv++) {
        if (best && best.cost < (lv) * 170) break;
        const sp = specFor(o, lv), w = sp.w, h = sp.h;
        for (const [x, y] of candidates(a, w, h, kind, topBand, o)) {
          if (x < 4 || y < 4 || x + w > W - 4 || y + h > H - 4) continue;
          const r = { x, y, w, h };
          if (placedR.some((p) => boxHit(p, r, 5))) continue;
          const at = attachPt(r, a);
          let cost = Math.hypot(at[0] - a[0], at[1] - a[1]) + lv * 170;
          if (best && cost >= best.cost) continue;
          for (const ub of unitBoxes) if (boxHit(ub.r, r, 2)) cost += ub.o === o ? 2500 : 420;
          if (best && cost >= best.cost) continue;
          for (const mb of markBoxes) if (boxHit(mb, r, 2)) cost += 300;
          for (const s of placedS) { if (segHit(a, at, s[0], s[1])) cost += 230; if (segRect(s[0], s[1], r)) cost += 180; }
          for (const p of placedR) if (segRect(a, at, p)) cost += 380;
          if (kind === "idle" && y + h > topBand + 30) cost += 900;
          else if (kind !== "idle") cost += 320 * onStation(r);
          if (!best || cost < best.cost) best = { cost, x, y, w, h, lv, sp, at };
        }
      }
      let l = labels.get(key);
      if (!best) { if (l) { l.g.style.display = "none"; l.lead.style.display = "none"; l.placed = false; } continue; }
      placedR.push({ x: best.x, y: best.y, w: best.w, h: best.h });
      placedS.push([a, best.at]);
      if (!l) {
        l = { key, o, g: el("g", { class: "flx-label" }, layers.labels), lead: el("g", { class: "flx-lead" }, layers.leaders), cx: best.x, cy: best.y, sig: "" };
        l.line = el("line", {}, l.lead); l.dot1 = el("circle", { r: 2 }, l.lead); l.dot2 = el("circle", { r: 2 }, l.lead);
        l.g.dataset.detail = o.kind === "sub" ? o.parentId : o.id; l.g.dataset.key = key;
        labels.set(key, l);
      }
      l.o = o; l.placed = true; l.g.style.display = ""; l.lead.style.display = "";
      l.tx = best.x; l.ty = best.y; l.w = best.w; l.h = best.h; l.level = best.lv;
      if (!animOK() || l.fresh !== false) { l.cx = best.x; l.cy = best.y; }
      l.fresh = false;
      const sig = best.lv + "|" + best.w.toFixed(1) + "|" + labelSig(o);
      if (sig !== l.sig) { l.sig = sig; l.g.textContent = ""; best.sp.draw(l.g); }
      const sc = o.kind === "sub" ? (orNum.get(o.parentId) ? OR_COLS[(orNum.get(o.parentId) - 1) % OR_COLS.length] : statusCol(o)) : statusCol(o);
      l.line.setAttribute("stroke", sc); l.dot1.setAttribute("fill", sc); l.dot2.setAttribute("fill", sc);
      l.lead.style.opacity = o.kind === "main" && stateOf(o.s) === "idle" ? "0.55" : "0.9";
      l.dirty = true;
    }
    for (const [key, l] of labels) if (!seen.has(key)) { l.g.remove(); l.lead.remove(); labels.delete(key); }
    renderHover();
  }
  function labelSig(o) {
    if (o.kind === "sub") return [o.info && o.info.type, o.info && o.info.last_activity && o.info.last_activity.text, o.info && o.info.model, orNum.get(o.parentId)].join("|");
    const s = o.s; return [s.title, s.project, s.model, stateOf(s), ctxShow(s.ctx_pct), s.needs_action, s.last_activity && s.last_activity.text, orNum.get(o.id), stateOf(s) === "idle" ? idleText(s) : ""].join("|");
  }
  // fraction of a rectangle that sits over the station (sampled), so billboards prefer the margins
  function onStation(r) {
    let n = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const sx = r.x + (r.w * (i + 0.5)) / 3, sy = r.y + (r.h * (j + 0.5)) / 3;
      const d = (sx - LAY.OX) / LAY.CX, sm = (sy - LAY.OY) / LAY.HY;
      const x = (sm + d) / 2, y = (sm - d) / 2;
      if (x > -1 && y > -1 && x < 37 && y < 37) n++;
    }
    return n / 9;
  }
  function candidates(a, w, h, kind, topBand, o) {
    const out = [], W = LAY.W, H = LAY.H;
    const [ax, ay] = a;
    if (kind === "idle") {
      for (let row = 0; row < 3; row++) { const y = 8 + row * (h + 7); if (y + h > topBand + 30) break; for (let x = 8; x + w < W - 8; x += 12) out.push([x, y]); }
    }
    for (const dy of [12, 30, 54, 84, 120, 160]) for (const f of [0.5, 0.2, 0.8, 0.04, 0.96]) out.push([ax - w * f, ay - dy - h]);
    for (const dy of [-h / 2, -h - 6, 10, 30]) { out.push([ax + 22, ay + dy]); out.push([ax - 22 - w, ay + dy]); }
    const by = ay + (unitTop(o) + 6) * o.k;
    for (const dy of [8, 30, 56]) for (const f of [0.5, 0.15, 0.85]) out.push([ax - w * f, by + dy]);
    for (let y = 8; y + h < H - 8; y += 10) { out.push([8, y]); out.push([W - 8 - w, y]); }
    for (let x = 8; x + w < W - 8; x += 14) { out.push([x, 8]); out.push([x, H - 8 - h]); out.push([x, 8 + h + 8]); out.push([x, H - 2 * h - 16]); }
    return out;
  }

  function renderHover() {
    const hl = layers && layers.hover;
    if (!hl) return;
    hl.textContent = "";
    if (!hoverKey || !LAY || LAY.narrow) return;
    const o = objOfKey(hoverKey);
    if (!o || o.kind === "more") return;
    const sp = specFor(o, 0);
    const l = labelMode === "hover" ? null : labels.get(hoverKey);
    const a = anchorOf(o, false);
    let x = l && l.placed ? l.cx : a[0] - sp.w / 2, y = l && l.placed ? l.cy : a[1] - 24 - sp.h;
    x = clamp(x, 4, LAY.W - sp.w - 4); y = clamp(y, 4, LAY.H - sp.h - 4);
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
    return null;
  }

  // ---------------- per-frame ----------------
  let depthSig = "";
  function frame(now) {
    if (!LAY || !dyn) return;
    lastT = now;
    for (const b of [...bots.values()]) {
      stepPath(b, now);
      if (b.leaving && b.exiting && !b.path) { b.g.remove(); bots.delete(b.id); const l = labels.get(b.key); if (l) { l.g.remove(); l.lead.remove(); labels.delete(b.key); } for (const m of minis.values()) if (m.parentId === b.id) removeMini(m); layoutDirty = true; continue; }
      drawUnit(b, now);
    }
    for (const m of [...minis.values()]) { stepMini(m, now); if (minis.has(m.key)) drawUnit(m, now); }
    updateConduits();
    stepPackets(now);
    if (layoutDirty) layoutLabels();
    drawLabels(now);
    // depth: further back (smaller x+y) first; the hovered unit last
    const list = [...bots.values(), ...minis.values()].sort((a, b) => (a.key === hoverKey) - (b.key === hoverKey) || (a.wx + a.wy) - (b.wx + b.wy));
    const sig = list.map((o) => o.key).join(",");
    if (sig !== depthSig) { depthSig = sig; for (const o of list) layers.bots.appendChild(o.g); }
    // rooms with someone busy light up their equipment animation
    const busy = new Set(), occ = new Set();
    for (const b of bots.values()) if (!b.path && b.slotRoom) { occ.add(b.slotRoom); if (stateOf(b.s) !== "idle") busy.add(b.slotRoom); }
    for (const m of minis.values()) if (!m.path && m.slotRoom) { occ.add(m.slotRoom); busy.add(m.slotRoom); }
    for (const k in ambRooms) { const g = ambRooms[k], on = busy.has(k) || (k === "breakroom" && occ.has(k)); if (g._on !== on) { g.classList.toggle("on", on); g._on = on; } }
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
    const s = screenOf(o);
    const sc = o.k * (o.kind === "sub" ? Math.max(0.001, o.scale) : 1);
    o.g.setAttribute("transform", `translate(${s[0].toFixed(1)},${s[1].toFixed(1)})`);
    const scs = sc.toFixed(3);
    if (o._sc !== scs) { o.v.sc.setAttribute("transform", `scale(${scs})`); o._sc = scs; }
    // gliding: the body leans into the direction of travel (no legs), and eases back upright on arrival
    let want = 0;
    if (o.path && animOK()) { const dx = s[0] - (o._sx == null ? s[0] : o._sx); if (Math.abs(dx) > 0.05) o._dir = Math.sign(dx); want = (o._dir || 0) * 9; }
    o._sx = s[0];
    o.tilt = Math.abs(want - o.tilt) < 0.15 ? want : o.tilt + (want - o.tilt) * 0.2;
    if (!animOK()) o.tilt = 0;
    const ts = o.tilt.toFixed(1);
    if (o._tiltSet !== ts) { o.v.tilt.setAttribute("transform", ts === "0.0" ? "" : `rotate(${ts} 0 ${o.dims.cy})`); o._tiltSet = ts; }
    const op = o.opacity;
    if (o._op !== op) { o.g.style.opacity = op >= 1 ? "" : op.toFixed(2); o._op = op; }
    o.g.classList.toggle("moving", !!o.path);
    const l = labels.get(o.g.dataset.key);
    if (l) l.dirty = true;
  }
  function drawLabels(now) {
    for (const l of labels.values()) {
      if (!l.placed) continue;
      const o = l.o;
      if (l.cx !== l.tx || l.cy !== l.ty) {
        if (!animOK()) { l.cx = l.tx; l.cy = l.ty; }
        else { const k = 0.18; l.cx += (l.tx - l.cx) * k; l.cy += (l.ty - l.cy) * k; if (Math.abs(l.tx - l.cx) + Math.abs(l.ty - l.cy) < 0.4) { l.cx = l.tx; l.cy = l.ty; } }
        l.dirty = true;
      }
      const vis = o.opacity > 0.02 && o.g.style.display !== "none";
      const op = vis ? (o.kind === "sub" ? Math.min(1, o.opacity) : 1) : 0;
      if (l._op !== op) { l.g.style.opacity = op; l.lead.style.display = op ? "" : "none"; l._op = op; }
      if (!l.dirty) continue;
      l.dirty = false;
      l.g.setAttribute("transform", `translate(${l.cx.toFixed(1)},${l.cy.toFixed(1)})`);
      const a = anchorOf(o, false), r = { x: l.cx, y: l.cy, w: l.w, h: l.h }, at = attachPt(r, a);
      l.line.setAttribute("x1", a[0].toFixed(1)); l.line.setAttribute("y1", a[1].toFixed(1));
      l.line.setAttribute("x2", at[0].toFixed(1)); l.line.setAttribute("y2", at[1].toFixed(1));
      l.dot1.setAttribute("cx", a[0].toFixed(1)); l.dot1.setAttribute("cy", a[1].toFixed(1));
      l.dot2.setAttribute("cx", at[0].toFixed(1)); l.dot2.setAttribute("cy", at[1].toFixed(1));
    }
  }

  // ---------------- hover tip ----------------
  function setHover(key) { if (key === hoverKey) return; hoverKey = key; depthSig = ""; renderHover(); }
  function onHover(e) {
    const g = e.target.closest && e.target.closest(".flx-bot,.flx-label,.flx-more");
    if (!g) { if (hoverKey) { setHover(null); hideTip(); } return; }
    const key = g.dataset.key;
    setHover(key);
    const o = objOfKey(key);
    if (!o) return;
    if (o.kind === "more") {
      const mk = markers.get(o.room);
      const names = mk ? mk.hidden.map((u) => u.kind === "main" ? u.s.title : (u.info && u.info.type) || "subagent") : [];
      showTip(e, `<div class="t">${esc(STATIONS[o.room].label)} -- ${names.length} more</div>${names.slice(0, 12).map((n) => `<div class="fl-tip-doing">${esc(trunc(n, 60))}</div>`).join("")}`);
      return;
    }
    if (o.kind === "main") {
      const s = o.s;
      const st = s.needs_action ? "needs you" : s.status === "busy" ? "working" : "idle " + ago(s.last_ts);
      const pct = ctxShow(s.ctx_pct);
      const room = STATIONS[o.slotRoom || o.station] ? STATIONS[o.slotRoom || o.station].label : "";
      showTip(e, `<div class="t">${esc(s.title)}</div>
        <div class="r"><span>model</span><span>${esc(shortModel(s.model))}${s.effort ? " · " + esc(s.effort) : ""}</span></div>
        <div class="r"><span>status</span><span>${esc(st)}</span></div>
        <div class="r"><span>context</span><span>${pct == null ? "--" : pct + "%"}</span></div>
        ${orNum.get(s.id) ? `<div class="r"><span>orchestrator</span><span>OR-${orNum.get(s.id)}</span></div>` : ""}
        ${s.subagents_running ? `<div class="r"><span>subagents</span><span>${s.subagents_running}</span></div>` : ""}
        <div class="fl-tip-doing">${esc(trunc(s.needs_action || doingText(s), 220))}</div>
        <div class="fl-tip-foot">${esc(projName(s.project))} · ${esc(room)} · click for details</div>`);
    } else {
      const p = bots.get(o.parentId), a = o.info || {};
      showTip(e, `<div class="t">${esc(o.generic ? "subagent" : a.type || "subagent")}</div>
        <div class="r"><span>model</span><span>${esc(o.generic ? "?" : shortModel(a.model))}</span></div>
        ${p && orNum.get(p.id) ? `<div class="r"><span>orchestrator</span><span>OR-${orNum.get(p.id)}</span></div>` : ""}
        <div class="fl-tip-doing">${esc(o.generic ? "(details need the updated server)" : trunc((a.last_activity && a.last_activity.text) || "starting", 200))}</div>
        <div class="fl-tip-foot">for: ${esc(p ? trunc(p.s.title, 60) : "?")}</div>`);
    }
  }

  // ---------------- label mode: "hover" (default) shows a unit's billboard only while hovered; "always" lays them all out ----------------
  let labelMode = "hover";
  try { labelMode = localStorage.getItem("ad.floorLabels") === "always" ? "always" : "hover"; } catch { /* ignore */ }
  function syncLabelBtn() {
    const b = document.getElementById("floor-labels");
    if (!b) return;
    b.textContent = labelMode === "hover" ? "Labels: on hover" : "Labels: always";
    b.setAttribute("aria-pressed", labelMode === "always" ? "true" : "false");
  }
  document.addEventListener("click", (e) => {
    if (!e.target.closest || !e.target.closest("#floor-labels")) return;
    labelMode = labelMode === "hover" ? "always" : "hover";
    try { localStorage.setItem("ad.floorLabels", labelMode); } catch { /* ignore */ }
    syncLabelBtn();
    layoutDirty = true;
    if (active && src() && stage) frame(performance.now());
  });
  syncLabelBtn();

  // ---------------- caption, legend, narrow list ----------------
  function renderCaption() {
    const cap = document.getElementById("floor-caption");
    const leg = document.getElementById("floor-legend");
    const st = src();
    if (leg) {
      if (!leg.dataset.done && dyn) {
        // gradients come from the scene's <defs> (document-wide ids), so the key is built once the scene exists
        leg.dataset.done = "1";
        const FORM = { fable: "armillary + crown", opus: "glass bubble + band", sonnet: "wide rings + moon", haiku: "comet + tight ring", gpt: "/ codex -- cube in a cage", unknown: "grey sphere, dashed ring, ?" };
        const icon = (f) => `<svg class="flx-k-unit" viewBox="-27 -54 54 62" width="26" height="30" aria-hidden="true">${floorShape(f, 15, `fill="${rgba(MODEL[f], 0.14)}" stroke="${MODEL[f]}" stroke-width="1.6"`)}${BODY[f](kit(f, false), false, false)}</svg>`;
        leg.innerHTML = `<div class="flx-key flx-forms">${FAMS.map((f) => `<span>${icon(f)}<span><b style="color:${shade(MODEL[f], 1.3)}">${f === "gpt" ? "gpt" : f}</b> ${FORM[f]}</span></span>`).join("")}</div>
          <div class="flx-key"><span><span class="flx-k-ring"></span>working -- bobs, rings rock, halo pulses</span><span><span class="flx-k-need"></span>needs you -- red beacon, waits in the airlock</span>
          <span><span class="flx-k-idle"></span>idle -- sinks, rings still, core dims; docked in the charge bay</span><span><span class="flx-k-cond"></span>conduit -- orchestrator (OR-n) to subagent</span>
          <span><span class="flx-k-pkt"></span>BRIEF out / REPORT back</span><span class="muted">floor arc = context: amber 65%, red 85% -- click a unit for details</span></div>
          <div class="flx-zones" id="flx-zones"></div>`;
      }
      const z = leg.querySelector("#flx-zones");
      if (z && st) {
        const cnt = {};
        for (const b of bots.values()) if (!b.leaving && b.station) cnt[b.station] = (cnt[b.station] || 0) + 1;
        for (const m of minis.values()) if (!m.gone && m.station) cnt[m.station] = (cnt[m.station] || 0) + 1;
        const html = ["microscope", "bench", "sequencer", "library", "whiteboard", "dispatch", "door", "breakroom"].map((k) => `<span class="flx-zone${cnt[k] ? " on" : ""}${k === "door" && cnt[k] ? " alert" : ""}"><b>${STATIONS[k].label.toUpperCase()}</b><i>${STATIONS[k].hint}</i><em>${cnt[k] || 0}</em></span>`).join("");
        if (z._html !== html) { z.innerHTML = html; z._html = html; }
      }
    }
    if (!cap) return;
    if (!st) { cap.textContent = "loading..."; return; }
    const open = openSessions();
    const needs = open.filter((s) => s.needs_action).length;
    const work = open.filter((s) => !s.needs_action && s.status === "busy").length;
    const idle = open.length - needs - work;
    const orch = open.filter((s) => (s.subagents_running || 0) > 0);
    const subs = orch.reduce((a, s) => a + s.subagents_running, 0);
    const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    let t = open.length ? `${work} working, ${idle} idle, ${needs} need${needs === 1 ? "s" : ""} you` : "no open sessions";
    if (subs) t += ` -- ${orch.length} orchestrating ${pl(subs, "subagent", "subagents")}`;
    cap.textContent = t;
  }
  function renderList() {
    if (!listEl) return;
    if (!LAY || !LAY.narrow) { if (listEl.innerHTML) listEl.innerHTML = ""; return; }
    const open = openSessions();
    const rank = { need: 0, busy: 1, idle: 2 };
    const rows = open.slice().sort((a, b) => rank[stateOf(a)] - rank[stateOf(b)]).map((s) => {
      const st = stateOf(s), room = STATIONS[sessionStation(s)].label, pct = ctxShow(s.ctx_pct);
      const subs = [...minis.values()].filter((m) => m.parentId === s.id && !m.gone && !m.generic);
      return `<button class="flx-row ${st}" data-detail="${esc(s.id)}"><span class="dot" style="background:${famCol(s.model)}"></span>
        <span class="tt">${esc(s.title || "(untitled)")}</span><span class="rm">${esc(room)}</span>
        <span class="st">${st === "need" ? "needs you" : st === "busy" ? "working" : esc(idleText(s))}${pct == null ? "" : " · " + pct + "%"}</span>
        ${subs.length ? `<span class="sb">${subs.map((m) => `${esc((m.info && m.info.type) || "agent")} @ ${esc(STATIONS[m.station] ? STATIONS[m.station].label : "")}`).join(", ")}</span>` : ""}</button>`;
    }).join("");
    const html = rows || `<div class="muted">no open sessions</div>`;
    if (listEl._html !== html) { listEl.innerHTML = html; listEl._html = html; }
  }

  // ---------------- loop ----------------
  function tick(now) { raf = 0; frame(now); if (animOK()) raf = requestAnimationFrame(tick); }
  function kick() {
    if (animOK()) { if (!raf) { lastT = 0; raf = requestAnimationFrame(tick); } }
    else if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }
  function settleAll() {
    for (const p of packets.splice(0)) { p.g.remove(); p.done && p.done(); }
    for (const m of [...minis.values()]) {
      if (m.gone || m.phase === "fade") { removeMini(m); continue; }
      m.phase = "work"; m.opacity = 1; m.scale = 1; m.popT = null;
      if (m.path) { const e = m.path.pts[m.path.pts.length - 1]; m.wx = e[0]; m.wy = e[1]; m.path = null; }
      m.dirty = true;
    }
    for (const b of [...bots.values()]) {
      if (b.leaving) { b.g.remove(); bots.delete(b.id); const l = labels.get(b.key); if (l) { l.g.remove(); l.lead.remove(); labels.delete(b.key); } continue; }
      if (b.path) { const e = b.path.pts[b.path.pts.length - 1]; b.wx = e[0]; b.wy = e[1]; b.path = null; }
      b.entering = false; b.opacity = 1; b.dirty = true;
    }
    if (LAY) allocate(true);
  }

  function renderFloor() {
    renderCaption();
    if (!active || !src()) return;
    if (!ensureScene()) return;
    sync();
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
      quiet = true; // next activation resyncs without replaying hand-offs that happened while hidden
      settleAll();
      return;
    }
    renderFloor();
    kick();
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) { quiet = true; settleAll(); } kick(); });
  if (RM.addEventListener) RM.addEventListener("change", () => { settleAll(); if (active && LAY) frame(performance.now()); kick(); });
  if (window.ResizeObserver) {
    let rt = 0;
    const ro = new ResizeObserver(() => {
      clearTimeout(rt);
      rt = setTimeout(() => { if (active && src() && stage) { ensureScene(); renderList(); layoutDirty = true; frame(performance.now()); } }, 150);
    });
    const start = () => { const r = document.getElementById("floor"); if (r) ro.observe(r); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }

  // ---------------- debug / test hooks ----------------
  function check() {
    const lab = [...labels.values()].filter((l) => l.placed && l.g.style.display !== "none").map((l) => ({ key: l.key, x: l.tx, y: l.ty, w: l.w, h: l.h, level: l.level }));
    let labelOverlaps = 0; const lp = [];
    for (let i = 0; i < lab.length; i++) for (let j = i + 1; j < lab.length; j++) if (boxHit(lab[i], lab[j], 0)) { labelOverlaps++; lp.push([lab[i].key, lab[j].key]); }
    const us = [...bots.values(), ...minis.values()].filter((o) => o.slot && !o.hiddenFull && !(o.kind === "main" && o.leaving)).map((o) => { const s = P(o.slot[0], o.slot[1], ROOM_Z); return { key: o.key, r: unitBox(s[0], s[1], o.k, o) }; });
    let botOverlaps = 0; const bp = [];
    for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) if (boxHit(us[i].r, us[j].r, 0)) { botOverlaps++; bp.push([us[i].key, us[j].key]); }
    let labelOnBot = 0;
    for (const l of lab) for (const u of us) if (boxHit(l, u.r, 0)) labelOnBot++;
    const levels = {}; lab.forEach((l) => (levels[l.level] = (levels[l.level] || 0) + 1));
    const unlabeled = [...bots.values(), ...minis.values()].filter((o) => o.slot && !o.hiddenFull && !o.generic && !(labels.get(o.g.dataset.key) || {}).placed).length;
    const hidden = [...markers.values()].reduce((a, m) => a + m.hidden.length, 0);
    return { labels: lab.length, labelOverlaps, overlapPairs: lp, units: us.length, botOverlaps, botPairs: bp, labelOnBot, levels, unlabeled, hiddenPlusN: hidden };
  }
  window.renderFloor = renderFloor;
  window.floorSetActive = floorSetActive;
  window.__floorDebug = {
    bots, minis, packets, labels, markers, stationFor, sessionStation, route, check,
    get layout() { return LAY; }, get raf() { return raf; },
    setSource(fn) { dataSource = fn; if (active) renderFloor(); },
    settle() { settleAll(); frame(performance.now()); },
    frame() { frame(performance.now()); },
  };
})();
