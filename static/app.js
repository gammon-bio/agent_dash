/* Agent Dash front end. Vanilla JS, no dependencies. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const FAMILIES = ["opus", "sonnet", "fable", "haiku", "other"]; // fixed order = fixed color slot
const famOf = (m) => FAMILIES.find((f) => (m || "").toLowerCase().includes(f)) || "other";
const famColor = (f) => `var(--s-${f})`;
const shortModel = (m) => (m || "?").replace(/^claude-/, "");

const fmtTok = (n) => {
  n = n || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + "k";
  return String(n);
};
const fmtUsd = (n) => {
  if (n == null) return "–";
  if (n >= 1000) return "$" + (n / 1000).toFixed(1) + "k";
  if (n >= 100) return "$" + n.toFixed(0);
  if (n >= 1) return "$" + n.toFixed(2);
  if (n > 0) return "$" + n.toFixed(3);
  return "$0";
};
const fmtH = (h) => (h >= 10 ? h.toFixed(0) : h >= 1 ? h.toFixed(1) : (h * 60).toFixed(0) + "m").replace(/(\d)$/, "$1h").replace(/mh$/, "m");
function ago(ts) {
  if (!ts) return "–";
  const s = Date.now() / 1000 - ts;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 86400 * 30) return Math.floor(s / 86400) + "d ago";
  return new Date(ts * 1000).toLocaleDateString();
}
function until(ts) {
  if (!ts) return "–";
  let s = ts - Date.now() / 1000;
  if (s <= 0) return "now";
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
const clockTime = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const shortPath = (p) => (p || "").replace(/^\/Users\/[^/]+/, "~");

let STATE = null;
const UI = {
  tab: localGet("tab", "overview"),
  sessRange: localGet("sessRange", "live"),
  useRange: localGet("useRange", "7d"),
  sort: { k: "last_ts", asc: false },
  q: "",
  archived: false,
  drawer: null,
  focusProject: null,
};
function localGet(k, d) { try { return localStorage.getItem("ad." + k) ?? d; } catch { return d; } }
function localSet(k, v) { try { localStorage.setItem("ad." + k, v); } catch { /* ignore */ } }

// ---------------- data ----------------
async function load() {
  try {
    const r = await fetch("/api/state", { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    STATE = await r.json();
    STATE.sessions.forEach((s) => (s.total_cost = s.cost == null ? null : s.cost + s.sub_cost));
    $("#pulse").className = "pulse ok";
    $("#updated").textContent = "updated " + clockTime(STATE.generated_at);
    render();
  } catch (e) {
    $("#pulse").className = "pulse err";
    $("#updated").textContent = "server unreachable";
  }
}

async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("on"), 1800);
}

// ---------------- render ----------------
function render() {
  if (!STATE) return;
  renderUsage();
  renderKpis();
  renderLive();
  renderDaily();
  renderStrip();
  renderSessions();
  renderProjects();
  renderBreakdowns();
  if (window.renderFloor) window.renderFloor();
}

function providerTag(s) {
  return s.provider === "codex"
    ? '<span class="tag" title="Status inferred from recent local rollouts">Codex</span>'
    : '<span class="tag">Claude</span>';
}
function statusPill(s) {
  if (s.needs_action) return `<span class="pill needs" title="${esc(s.needs_action)}"><span class="dot"></span>needs you</span>`;
  const label = { busy: "working", idle: "idle", closed: "closed" }[s.status];
  return `<span class="pill ${s.status}"><span class="dot"></span>${label}</span>`;
}
function ctxBar(s) {
  if (!s.ctx_tokens) return `<span class="muted">–</span>`;
  if (s.ctx_pct == null) return `<span class="muted">${fmtTok(s.ctx_tokens)} tokens</span>`;
  const p = Math.min(100, s.ctx_pct);
  const cls = p >= 85 ? "crit" : p >= 65 ? "warn" : "";
  return `<div class="ctx" title="${fmtTok(s.ctx_tokens)} of ${fmtTok(s.ctx_window)} context window${s.compactions ? `, compacted ${s.compactions}×` : ""}"><div class="meter ${cls}"><span style="width:${p}%"></span></div><span class="num">${p.toFixed(0)}%</span></div>`;
}
function modelTag(m, effort) {
  if (!m) return "";
  return `<span class="tag"><span class="mdot" style="background:${famColor(famOf(m))}"></span>${esc(shortModel(m))}${effort ? " · " + esc(effort) : ""}</span>`;
}
function doingText(s) {
  // while working, the latest action is the freshest signal; otherwise the app's own status line
  if (s.status === "busy" && s.last_activity && s.last_activity.text) return "Now: " + s.last_activity.text;
  return s.status_detail || s.wrap_up || s.away_summary || (s.last_activity && s.last_activity.text) || s.last_text || "";
}
function resumeButton(s) {
  const id = s.provider === "codex" ? s.id.slice("codex-".length) : s.id;
  if (!/^[0-9a-f-]{36}$/.test(id) || s.archived && s.provider === "codex") return "";
  const cwd = s.cwd ? "cd -- '" + s.cwd.replaceAll("'", "'\\''") + "' && " : "";
  const cmd = s.provider === "codex" ? "codex resume " : "claude --resume ";
  return `<button class="btn" data-copy="${esc(cwd + cmd + id)}" title="Copy a terminal command that resumes this session">Copy resume</button>`;
}
function actionButtons(s, compact, drawer = false) {
  const b = [];
  if (s.local_id) b.push(`<button class="btn go" data-open="app" data-id="${s.id}" title="Open this session in the Claude desktop app">Open ↗</button>`);
  if (!s.local_id || drawer) b.push(resumeButton(s));
  if (!compact && s.cwd) b.push(`<button class="btn" data-open="folder" data-id="${s.id}" title="Reveal the working folder in Finder">Folder</button>`);
  if (!drawer) b.push(`<button class="btn" data-detail="${s.id}">Details</button>`);
  return b.join("");
}

function renderUsage() {
  const u = STATE.usage;
  const cards = u.windows.map((w) => {
    const pct = w.est_pct;
    const cls = pct >= 90 ? "crit" : pct >= 70 ? "warn" : "";
    const resets = w.resets ? `resets in ~${until(w.resets)}` : "no active block";
    const meter = pct != null
      ? `<div class="meter ${cls}"><span style="width:${Math.min(100, pct)}%"></span></div>`
      : `<div class="meter"><span style="width:0"></span></div>`;
    const headline = pct != null ? `~${pct.toFixed(0)}%` : fmtUsd(w.cost);
    const sub = pct != null
      ? `${fmtUsd(w.cost)} API-equiv. · ${fmtTok(w.tokens)} tok`
      : w.tokens ? `${fmtTok(w.tokens)} tokens · <button class="linkish" data-cal>calibrate for %</button>`
      : `none on this Mac this window`;
    const cal = w.calibrated_at ? `<span title="calibrated ${new Date(w.calibrated_at * 1000).toLocaleString()} at ${w.calibrated_pct}%">est.</span>` : "";
    return `<div class="ucard"><div class="lbl"><span>${esc(w.label)}</span>${cal}</div><div class="big num">${headline}</div>${meter}<div class="sub">${sub}</div><div class="sub">${resets}</div></div>`;
  });
  cards.push(`<div class="ucard"><div class="lbl"><span>Burn rate</span><button class="linkish" data-cal>calibrate</button></div><div class="big num">${fmtUsd(u.burn_per_hour)}<span class="muted" style="font-size:13px">/h</span></div><div class="sub">API-equivalent usage in the last 60 min, this Mac only.</div><div class="sub">Percentages are estimates; claude.ai and phone usage aren't visible here.</div></div>`);
  $("#usage-row").innerHTML = cards.join("");
}

function renderKpis() {
  const ss = STATE.sessions.filter((s) => !s.archived);
  const live = ss.filter((s) => s.status !== "closed");
  const busy = live.filter((s) => s.status === "busy");
  const needs = ss.filter((s) => s.needs_action && s.status !== "closed");
  const today = STATE.daily[STATE.daily.length - 1];
  const todayCost = Object.values(today.cost).reduce((a, b) => a + b, 0);
  const wk = STATE.daily.slice(-7).reduce((a, d) => a + Object.values(d.cost).reduce((x, y) => x + y, 0), 0);
  const subsRunning = ss.reduce((a, s) => a + (s.subagents_running || 0), 0);
  const k = [
    [live.length, "open sessions"],
    [busy.length, "working now"],
    [needs.length, "waiting on you"],
    [subsRunning, "subagents running"],
    [fmtUsd(todayCost), "Claude $ today"],
    [fmtH(STATE.daily.slice(-7).reduce((a, d) => a + d.active_h, 0)), "active, last 7 days"],
  ];
  $("#kpis").innerHTML = k.map(([v, l]) => `<div class="kpi"><div class="v num">${v}</div><div class="l">${l}</div></div>`).join("");
  void wk;
}

function sessionCard(s) {
  const proj = s.project ? s.project.split("/").pop() : "";
  const lp = s.last_prompt ? `<div class="prompt"><b>You:</b> ${esc(s.last_prompt)}</div>` : "";
  const pr = s.pr ? `<a class="tag" href="${esc(s.pr.url)}" target="_blank" rel="noopener">PR #${s.pr.number}</a>` : "";
  return `<div class="card ${s.status}">
    <div class="row">${statusPill(s)}${providerTag(s)}<div class="title" data-detail="${s.id}" title="${esc(s.title)}">${esc(s.title)}</div></div>
    <div class="row"><span class="proj" title="${esc(s.cwd)}">${esc(proj)}${s.branch && s.branch !== "HEAD" ? " · " + esc(s.branch) : ""}</span>${modelTag(s.model, s.effort)}${pr}</div>
    <div class="doing">${esc(doingText(s))}</div>
    ${lp}
    ${ctxBar(s)}
    <div class="stats"><span>${ago(s.last_ts)}</span><span>${fmtTok(s.tokens)} tok</span><span>${fmtUsd(s.total_cost)}</span>${s.subagents ? `<span>${s.subagents} subagents${s.subagents_running ? ` (${s.subagents_running} running)` : ""}</span>` : ""}</div>
    <div class="foot">${actionButtons(s)}</div>
  </div>`;
}

function renderLive() {
  const live = STATE.sessions.filter((s) => s.status !== "closed" && !s.archived);
  live.sort((a, b) => (b.status === "busy") - (a.status === "busy") || !!b.needs_action - !!a.needs_action || (b.last_ts || 0) - (a.last_ts || 0));
  $("#live-note").textContent = live.length ? `${live.length} open · Codex status is inferred from recent activity` : "";
  $("#live").innerHTML = live.length ? live.map(sessionCard).join("") : `<div class="empty">No live sessions. Recent sessions are on the Sessions tab.</div>`;
}

// ---------------- charts ----------------
const tip = document.createElement("div");
tip.className = "tip";
document.body.appendChild(tip);
function showTip(e, html) {
  tip.innerHTML = html;
  tip.style.display = "block";
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + w > innerWidth - 8) x = e.clientX - w - 14;
  if (y + h > innerHeight - 8) y = e.clientY - h - 14;
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}
const hideTip = () => (tip.style.display = "none");

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function barChart(el, data, { stacks, valueFmt, tipRows }) {
  // data: [{label, parts:{key:value}}], stacks: ordered keys
  const W = el.clientWidth || 600, H = el.clientHeight || 190;
  const m = { l: 40, r: 6, t: 8, b: 20 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const totals = data.map((d) => stacks.reduce((a, k) => a + (d.parts[k] || 0), 0));
  const max = niceMax(Math.max(...totals, 0));
  const bw = iw / data.length;
  const barW = Math.max(3, Math.min(22, bw - 2));
  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
  for (let i = 0; i <= 4; i++) {
    const y = m.t + ih - (ih * i) / 4;
    svg += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/><text class="axis" x="${m.l - 6}" y="${y + 3}" text-anchor="end">${valueFmt((max * i) / 4)}</text>`;
  }
  data.forEach((d, i) => {
    const x = m.l + i * bw + (bw - barW) / 2;
    let y = m.t + ih;
    const segs = stacks.filter((k) => d.parts[k] > 0);
    segs.forEach((k, j) => {
      const h = (d.parts[k] / max) * ih;
      const top = j === segs.length - 1;
      const gap = j > 0 ? 2 : 0; // 2px surface gap between stacked segments
      const hh = Math.max(0, h - gap);
      y -= h;
      if (top && hh > 4) {
        const r = Math.min(4, barW / 2);
        svg += `<path d="M${x},${y + gap + hh} V${y + gap + r} Q${x},${y + gap} ${x + r},${y + gap} H${x + barW - r} Q${x + barW},${y + gap} ${x + barW},${y + gap + r} V${y + gap + hh} Z" fill="${famColor(k) || "var(--accent)"}"/>`;
      } else {
        svg += `<rect x="${x}" y="${y + gap}" width="${barW}" height="${hh}" fill="${famColor(k)}"/>`;
      }
    });
    const every = Math.ceil(data.length / 8);
    if ((i % every === 0 && data.length - 1 - i >= every / 2) || i === data.length - 1) {
      svg += `<text class="axis" x="${x + barW / 2}" y="${H - 4}" text-anchor="middle">${esc(d.label)}</text>`;
    }
    svg += `<rect class="hit" data-i="${i}" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" fill="transparent"/>`;
  });
  svg += `</svg>`;
  el.innerHTML = svg;
  $$(".hit", el).forEach((r) => {
    r.addEventListener("mousemove", (e) => showTip(e, tipRows(data[+r.dataset.i], totals[+r.dataset.i])));
    r.addEventListener("mouseleave", hideTip);
  });
}

function renderDaily() {
  const daily = STATE.daily;
  const fams = FAMILIES.filter((f) => daily.some((d) => d.cost[f] > 0));
  const label = (day) => { const [, mo, dd] = day.split("-"); return `${+mo}/${+dd}`; };
  barChart($("#chart-daily"), daily.map((d) => ({ label: label(d.day), day: d.day, parts: d.cost })), {
    stacks: fams,
    valueFmt: (v) => "$" + +v.toFixed(2),
    tipRows: (d, t) => `<div class="t">${d.day}</div>` + fams.filter((f) => d.parts[f]).map((f) => `<div class="r"><span><span class="mdot" style="background:${famColor(f)}"></span>${f}</span><span>${fmtUsd(d.parts[f])}</span></div>`).join("") + `<div class="r"><span>total</span><span>${fmtUsd(t)}</span></div>`,
  });
  $("#legend-daily").innerHTML = fams.map((f) => `<span><span class="mdot" style="background:${famColor(f)}"></span>${f}</span>`).join("");
  barChart($("#chart-active"), daily.map((d) => ({ label: label(d.day), day: d.day, parts: { opus: d.active_h } })), {
    stacks: ["opus"],
    valueFmt: (v) => +v.toFixed(2) + "h",
    tipRows: (d) => `<div class="t">${d.day}</div><div class="r"><span>active</span><span>${fmtH(d.parts.opus)}</span></div>`,
  });
}

function spark(values, w = 120, h = 26) {
  const max = Math.max(...values, 0) || 1;
  const bw = w / values.length;
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${values.map((v, i) => {
    const bh = v > 0 ? Math.max(1.5, (v / max) * h) : 0;
    return `<rect x="${i * bw + 0.5}" y="${h - bh}" width="${Math.max(1, bw - 1.5)}" height="${bh}" rx="1" fill="var(--accent)"/>`;
  }).join("")}</svg>`;
}

// ---------------- projects ----------------
function renderStrip() {
  const main = STATE.projects.filter((p) => p.main);
  $("#main-projects-strip").innerHTML = main.map((p) => `
    <div class="mini" data-proj="${esc(p.root)}">
      <div class="n"><span>${p.pinned ? "★ " : ""}${esc(p.name)}</span>${p.busy ? `<span class="pill busy"><span class="dot"></span>${p.busy}</span>` : p.live ? `<span class="pill idle">${p.live} open</span>` : ""}</div>
      <div class="p">${esc(p.purpose || shortPath(p.root))}</div>
      <div class="s"><span>${fmtH(p.active_h_7d)} / 7d · Claude ${fmtUsd(p.cost_7d)}</span>${spark(p.spark, 90, 22)}</div>
    </div>`).join("");
}

function projectCard(p) {
  const sess = STATE.sessions.filter((s) => s.project === p.root && !s.archived);
  const live = sess.filter((s) => s.status !== "closed");
  const recent = sess.filter((s) => s.status === "closed").slice(0, Math.max(0, 5 - live.length));
  const srow = (s) => `<div class="srow">${statusPill(s)}${providerTag(s)}<span class="t" data-detail="${s.id}" title="${esc(doingText(s))}">${esc(s.title)}</span><span class="d">${ago(s.last_ts)}</span>${s.local_id ? `<button class="btn" data-open="app" data-id="${s.id}">Open ↗</button>` : ""}</div>`;
  const chips = (label, arr, fmt) => arr.length ? `<div class="chips"><span class="k">${label}</span>${arr.map(([k, v]) => `<span class="tag">${fmt ? fmt(k) : esc(k)} <span class="muted">${v}</span></span>`).join("")}</div>` : "";
  const latestDoing = live[0] || sess[0];
  return `<div class="pcard" id="proj-${cssId(p.root)}">
    <div class="hd"><button class="star ${p.pinned ? "on" : ""}" data-pin="${esc(p.root)}" title="${p.pinned ? "Unpin" : "Pin as main project"}">★</button><h3>${esc(p.name)}</h3>
      ${p.remote ? `<a class="tag" href="${esc(p.remote)}" target="_blank" rel="noopener">repo ↗</a>` : ""}
      ${p.open_questions ? `<span class="pill needs">${p.open_questions} open question${p.open_questions > 1 ? "s" : ""}</span>` : ""}
      <span style="margin-left:auto">${spark(p.spark, 130, 28)}</span></div>
    <div class="path">${esc(shortPath(p.root))}</div>
    <div class="purpose">${p.purpose ? esc(p.purpose) : `<span class="muted">No README or CLAUDE.md summary found.</span>`}</div>
    ${p.changelog ? `<div class="chips"><span class="k">latest changelog</span><span>${esc(p.changelog)}</span></div>` : ""}
    <div class="nums">
      <div><b>${fmtH(p.active_h_7d)}</b><span>active, 7d</span></div>
      <div><b>${fmtH(p.active_h_30d)}</b><span>active, 30d</span></div>
      <div><b>${fmtUsd(p.cost_30d)}</b><span>Claude $, 30d</span></div>
      <div><b>${fmtTok(p.tokens_30d)}</b><span>tokens, 30d</span></div>
    </div>
    ${latestDoing && doingText(latestDoing) ? `<div class="chips"><span class="k">latest</span><span>${esc(doingText(latestDoing))}</span></div>` : ""}
    ${chips("models", p.models, (k) => `<span class="mdot" style="background:${famColor(famOf(k))}"></span>${esc(shortModel(k))}`)}
    ${chips("subagents", p.agents)}
    ${chips("skills", p.skills)}
    <div class="slist">${live.map(srow).join("")}${recent.map(srow).join("")}${!sess.length ? `<span class="muted">No sessions on record.</span>` : ""}</div>
  </div>`;
}
const cssId = (s) => (s || "").replace(/[^a-zA-Z0-9]/g, "_");

function renderProjects() {
  const main = STATE.projects.filter((p) => p.main || p.root === UI.focusProject);
  $("#main-projects").innerHTML = main.map(projectCard).join("") || `<div class="empty">No project activity in the last 30 days.</div>`;
  $("#proj-table tbody").innerHTML = STATE.projects.map((p) => `<tr>
    <td><button class="star ${p.pinned ? "on" : ""}" data-pin="${esc(p.root)}">★</button></td>
    <td><div class="ttl" data-proj="${esc(p.root)}">${esc(p.name)}</div><div class="sub">${esc(shortPath(p.root))}</div></td>
    <td class="purpose">${esc(p.purpose || "")}</td>
    <td class="r num">${p.sessions.length}${p.live ? ` <span class="muted">(${p.live} open)</span>` : ""}</td>
    <td class="r num">${fmtH(p.active_h_7d)}</td><td class="r num">${fmtH(p.active_h_30d)}</td>
    <td class="r num">${fmtUsd(p.cost_30d)}</td><td>${spark(p.spark, 110, 20)}</td><td class="r muted">${ago(p.last_ts)}</td></tr>`).join("");
}

function gotoProject(root) {
  UI.focusProject = root; // non-main projects get a card on demand
  renderProjects();
  setTab("projects");
  const el = document.getElementById("proj-" + cssId(root));
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1200);
  }
}

// ---------------- sessions table ----------------
function sessFilter(s) {
  if (!UI.archived && s.archived) return false;
  const r = UI.sessRange;
  if (r === "live" && s.status === "closed") return false;
  const span = { "24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400 }[r];
  if (span && (s.last_ts || 0) < Date.now() / 1000 - span) return false;
  if (UI.q) {
    const hay = [s.provider, s.model, s.title, s.project, s.cwd, s.last_prompt, s.first_prompt, s.branch, s.status_detail, s.away_summary].join(" ").toLowerCase();
    if (!UI.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

function renderSessions() {
  const { k, asc } = UI.sort;
  const rows = STATE.sessions.filter(sessFilter).sort((a, b) => {
    const va = a[k] ?? "", vb = b[k] ?? "";
    const c = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    return asc ? c : -c;
  });
  $("#sess-count").textContent = `${rows.length} session${rows.length === 1 ? "" : "s"}`;
  $$("#sess-table th").forEach((th) => {
    th.classList.toggle("sorted", th.dataset.k === k);
    th.classList.toggle("asc", th.dataset.k === k && asc);
  });
  $("#sess-table tbody").innerHTML = rows.map((s) => `<tr>
    <td>${statusPill(s)}${providerTag(s)}${s.archived ? ` <span class="pill arch">archived</span>` : ""}</td>
    <td><div class="ttl" data-detail="${s.id}" title="${esc(s.title)}">${esc(s.title)}</div><div class="sub" title="${esc(doingText(s))}">${esc((s.project || "").split("/").pop())} · ${esc(doingText(s))}</div></td>
    <td>${modelTag(s.model, s.effort)}</td>
    <td style="min-width:110px">${ctxBar(s)}</td>
    <td class="r num">${fmtTok(s.tokens)}</td>
    <td class="r num" title="main ${fmtUsd(s.cost)} + subagents ${fmtUsd(s.sub_cost)}">${fmtUsd(s.total_cost)}</td>
    <td class="r num">${s.subagents || ""}</td>
    <td class="r num">${s.active_h ? fmtH(s.active_h) : ""}</td>
    <td class="r muted">${ago(s.last_ts)}</td>
    <td><div class="actions">${actionButtons(s, true)}</div></td></tr>`).join("") || `<tr><td colspan="10" class="muted" style="text-align:center;padding:24px">No sessions match.</td></tr>`;
}

// ---------------- breakdowns ----------------
function barRows(items, { name, value, parts, label, color, title }) {
  const max = Math.max(...items.map(value), 0) || 1;
  return `<div class="bars">${items.map((it) => {
    const ps = parts ? parts(it) : [[value(it), color ? color(it) : "var(--accent)"]];
    const segs = ps.filter(([v]) => v > 0).map(([v, c]) => `<span style="width:${(v / max) * 100}%;background:${c}"></span>`).join("");
    return `<div class="brow" title="${esc(title ? title(it) : "")}"><span class="name">${name(it)}</span><div class="track">${segs}</div><span class="val">${label(it)}</span></div>`;
  }).join("")}</div>`;
}

function renderBreakdowns() {
  const b = STATE.breakdowns[UI.useRange];
  $("#use-note").textContent = `${b.sessions} sessions · ${b.subagents} subagent runs`;
  // Compare like units when a range includes unpriced Codex models.
  const byTokens = b.models.some(m => m.provider === "codex");
  const value = m => byTokens ? m.tokens : m.cost;
  const models = byTokens ? [...b.models].sort((a, b) => b.tokens - a.tokens) : b.models;
  $("#models").innerHTML = models.length ? barRows(models, {
    name: (m) => `${m.provider === "codex" ? "Codex · " : ""}<span class="mdot" style="background:${famColor(famOf(m.model))}"></span>${esc(shortModel(m.model))}`,
    value,
    parts: (m) => {
      const sub = byTokens ? m.sub_tokens : m.sub_cost;
      const color = m.provider === "codex" ? "#a77bff" : famColor(famOf(m.model));
      return [[value(m) - sub, color], [sub, `color-mix(in srgb, ${color} 45%, var(--bar-bg))`]];
    },
    label: (m) => m.provider === "codex" ? `<b>${fmtTok(m.tokens)} tok</b>` : `<b>${fmtUsd(m.cost)}</b> · ${fmtTok(m.tokens)} tok`,
    title: (m) => m.provider === "codex" ? `Codex · ${fmtTok(m.out)} output tokens · unpriced` : `${m.model}: ${fmtUsd(m.cost - m.sub_cost)} in main sessions, ${fmtUsd(m.sub_cost)} in subagents (lighter segment); ${m.msgs} API calls, ${fmtTok(m.out)} output tokens`,
  }) + `<p class="fine">Bars show ${byTokens ? "tokens" : "Claude API estimates"}. Darker segments show main sessions and lighter segments show subagents.</p>` + (b.session_models.length ? `<div class="chips" style="display:flex;gap:6px;flex-wrap:wrap;font-size:12px"><span class="muted">main-loop model by session:</span>${b.session_models.map(([m, n]) => `<span class="tag"><span class="mdot" style="background:${famColor(famOf(m))}"></span>${esc(shortModel(m))} <span class="muted">${n}</span></span>`).join("")}</div>` : "") : `<div class="muted">No usage in range.</div>`;
  $("#agents").innerHTML = b.agents.length ? barRows(b.agents, {
    name: (a) => (a.provider === "codex" ? "Codex · " : "") + esc(a.type) + (a.builtin ? ` <span class="muted">(built-in)</span>` : ""),
    value: (a) => a.count,
    color: (a) => famColor(famOf(Object.keys(a.models)[0])),
    label: (a) => a.provider === "codex" ? `<b>${a.count}</b> runs · ${fmtTok(a.tokens)} tok` : `<b>${a.count}</b> runs · ${fmtUsd(a.cost)}`,
    title: (a) => `${a.type}: ${a.count} runs (${a.workflow} inside workflows), ${fmtTok(a.tokens)} tokens, models: ${Object.entries(a.models).map(([m, n]) => `${shortModel(m)}×${n}`).join(", ")}`,
  }) : `<div class="muted">No subagents in range.</div>`;
  $("#tools").innerHTML = b.tools.length ? barRows(b.tools, { name: ([k]) => esc(k), value: ([, v]) => v, label: ([, v]) => `<b>${v}</b>` }) : `<div class="muted">None.</div>`;
  $("#skills").innerHTML = b.skills.length ? barRows(b.skills, { name: ([k]) => esc(k), value: ([, v]) => v, label: ([, v]) => `<b>${v}</b>` }) : `<div class="muted">No Skill tool calls in range.</div>`;
  const assumed = STATE.pricing_assumed;
  $("#pricing-note").innerHTML = `Dollar figures cover Claude only and are <b>API-list-price equivalents</b> computed from token counts (cache reads at 0.1×, cache writes at 1.25× / 2× input). They show relative weight, not what your plan charges. ` +
    (assumed.length ? `No listed price for ${assumed.map(esc).join(", ")}; those use their family's current price. ` : "") +
    `Prices live in config.json.`;
}

// ---------------- drawer ----------------
async function openDrawer(id) {
  const s = STATE.sessions.find((x) => x.id === id);
  if (!s) return;
  UI.drawer = id;
  $("#drawer").classList.add("on");
  $("#scrim").classList.add("on");
  $("#drawer-body").innerHTML = drawerHead(s) + `<p class="muted">Loading timeline…</p>`;
  try {
    const r = await fetch("/api/session/" + id);
    const d = await r.json();
    if (UI.drawer !== id) return;
    $("#drawer-body").innerHTML = drawerHead(s) + drawerBody(s, d);
    const el = $("#ctx-chart");
    if (el && d.ctx_series.length > 1) ctxChart(el, d.ctx_series, s.ctx_window);
  } catch (e) {
    $("#drawer-body").innerHTML = drawerHead(s) + `<p class="muted">Couldn't load the timeline.</p>`;
  }
}
function closeDrawer() {
  UI.drawer = null;
  $("#drawer").classList.remove("on");
  $("#scrim").classList.remove("on");
}
function drawerHead(s) {
  return `<h2>${esc(s.title)}</h2>
  <div class="row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">${statusPill(s)}${providerTag(s)}${modelTag(s.model, s.effort)}
    <span class="tag">${esc(s.entrypoint || "")}</span>${s.permission_mode ? `<span class="tag">${esc(s.permission_mode)}</span>` : ""}
    ${s.pr ? `<a class="tag" href="${esc(s.pr.url)}" target="_blank" rel="noopener">PR #${s.pr.number}</a>` : ""}</div>
  <div class="muted" style="font-family:var(--mono);font-size:11.5px;margin-top:6px">${esc(shortPath(s.cwd))}${s.branch ? " · " + esc(s.branch) : ""} · ${esc(s.id)}</div>
  <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap">${actionButtons(s, false, true)}
    ${s.project ? `<button class="btn" data-proj="${esc(s.project)}">Project →</button>` : ""}</div>
  <div class="kv">
    <div><b>${s.ctx_tokens ? fmtTok(s.ctx_tokens) : "–"}</b><span>context${s.ctx_window ? ` (${s.ctx_pct == null ? "–" : s.ctx_pct.toFixed(0) + "%"} of ${fmtTok(s.ctx_window)})` : ""}</span></div>
    <div><b>${fmtTok(s.tokens)}</b><span>tokens, main loop</span></div>
    <div><b>${fmtUsd(s.total_cost)}</b><span>${s.provider === "codex" ? "Codex unpriced" : `API-equiv. (${fmtUsd(s.sub_cost)} subagents)`}</span></div>
    <div><b>${s.active_h ? fmtH(s.active_h) : "–"}</b><span>active · ${s.human_turns} prompts</span></div>
  </div>
  ${s.status_detail || s.needs_action ? `<div class="box"><span class="k">Status</span>${esc(s.status_detail || "")}${s.needs_action ? `<br><b>Needs you:</b> ${esc(s.needs_action)}` : ""}</div>` : ""}
  ${s.wrap_up ? `<div class="box"><span class="k">Last wrap-up</span>${esc(s.wrap_up)}</div>` : ""}
  ${s.away_summary ? `<div class="box"><span class="k">Recap</span>${esc(s.away_summary)}</div>` : ""}`;
}
function drawerBody(s, d) {
  const subs = d.subagents.length ? `<h4>Subagents (${d.subagents.length})</h4><div class="subs">${d.subagents.map((a) => `
    <div class="sr"><span class="ty"><span class="mdot" style="background:${famColor(famOf(a.model))}"></span>${esc(a.type)}</span>
      <span class="ds" title="${esc(a.last_activity ? a.last_activity.text : "")}">${esc(a.desc || "")}</span>
      <span class="num muted">${a.finished === false ? "running · " : ""}${fmtTok(a.tokens)} · ${fmtUsd(a.cost)} · ${ago(a.last_ts)}</span></div>`).join("")}</div>` : "";
  const ctx = d.ctx_series.length > 1 ? `<h4>Context over time</h4><div id="ctx-chart" class="chart" style="height:120px"></div>` : "";
  let lastDay = "";
  const tl = d.timeline.map((it) => {
    const day = it.ts ? new Date(it.ts * 1000).toLocaleDateString() : "";
    const dayHdr = day && day !== lastDay ? `<div class="day">${day}</div>` : "";
    lastDay = day || lastDay;
    return `${dayHdr}<div class="it ${it.kind}"><span class="ts">${it.ts ? clockTime(it.ts) : ""}</span><span class="tx">${esc(it.text)}</span></div>`;
  }).join("");
  const tools = d.tools.length ? `<h4>Tools</h4><div class="chips" style="display:flex;flex-wrap:wrap;gap:5px">${d.tools.slice(0, 16).map(([k, v]) => `<span class="tag">${esc(k)} <span class="muted">${v}</span></span>`).join("")}</div>` : "";
  return `${ctx}${subs}${tools}<h4>Timeline ${d.timeline_total > d.timeline.length ? `(last ${d.timeline.length} of ${d.timeline_total})` : ""}</h4><div class="tl">${tl}</div>`;
}
function ctxChart(el, series, window) {
  const W = el.clientWidth || 600, H = el.clientHeight || 120;
  const m = { l: 40, r: 6, t: 6, b: 18 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const t0 = series[0][0], t1 = series[series.length - 1][0];
  const max = Math.max(window || 1, ...series.map((p) => p[1]));
  // x by index (sessions span days with long idle gaps; index keeps turns readable)
  const x = (i) => m.l + (i / (series.length - 1)) * iw;
  const y = (v) => m.t + ih - (v / max) * ih;
  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
  [0, 0.5, 1].forEach((f) => { svg += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y(max * f)}" y2="${y(max * f)}"/><text class="axis" x="${m.l - 6}" y="${y(max * f) + 3}" text-anchor="end">${fmtTok(max * f)}</text>`; });
  svg += `<path d="${series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join("")}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>`;
  svg += `<text class="axis" x="${m.l}" y="${H - 3}">${new Date(t0 * 1000).toLocaleDateString()}</text><text class="axis" x="${W - m.r}" y="${H - 3}" text-anchor="end">${new Date(t1 * 1000).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</text>`;
  svg += `<line id="ctx-x" class="gridline" y1="${m.t}" y2="${m.t + ih}" style="display:none;stroke:var(--text-muted)"/><rect id="ctx-hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" fill="transparent"/></svg>`;
  el.innerHTML = svg;
  const hit = $("#ctx-hit", el), cross = $("#ctx-x", el);
  hit.addEventListener("mousemove", (e) => {
    const r = hit.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (series.length - 1));
    const p = series[Math.max(0, Math.min(series.length - 1, i))];
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.style.display = "";
    showTip(e, `<div class="t">${new Date(p[0] * 1000).toLocaleString()}</div><div class="r"><span>context</span><span>${fmtTok(p[1])}</span></div>`);
  });
  hit.addEventListener("mouseleave", () => { cross.style.display = "none"; hideTip(); });
}

// ---------------- events ----------------
function setTab(t) {
  UI.tab = t;
  localSet("tab", t);
  $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  $$(".tab").forEach((s) => s.classList.toggle("on", s.id === "tab-" + t));
  if (t === "overview" && STATE) renderDaily();
  if (window.floorSetActive) window.floorSetActive(t === "floor");
}

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-tab],[data-detail],[data-open],[data-copy],[data-pin],[data-proj],[data-goto],[data-cal]");
  if (!t) return;
  if (t.dataset.tab) return setTab(t.dataset.tab);
  if (t.dataset.goto) { e.preventDefault(); return setTab(t.dataset.goto); }
  if (t.dataset.detail) return openDrawer(t.dataset.detail);
  if (t.dataset.proj) { closeDrawer(); return gotoProject(t.dataset.proj); }
  if (t.hasAttribute("data-cal")) return openCal();
  if (t.dataset.copy) {
    try { await navigator.clipboard.writeText(t.dataset.copy); toast("Resume command copied"); } catch { prompt("Copy:", t.dataset.copy); }
    return;
  }
  if (t.dataset.open) {
    try { await post("/api/open", { id: t.dataset.id, what: t.dataset.open }); toast(t.dataset.open === "app" ? "Opening in Claude…" : "Opening folder…"); }
    catch (err) { toast("Couldn't open: " + err.message); }
    return;
  }
  if (t.dataset.pin) {
    try { await post("/api/pin", { root: t.dataset.pin }); await load(); } catch (err) { toast(err.message); }
  }
});

$$(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  $$("button", seg).forEach((x) => x.classList.toggle("on", x === b));
  if (seg.id === "sess-range") { UI.sessRange = b.dataset.v; localSet("sessRange", b.dataset.v); renderSessions(); }
  if (seg.id === "use-range") { UI.useRange = b.dataset.v; localSet("useRange", b.dataset.v); renderBreakdowns(); }
}));
$("#sess-q").addEventListener("input", (e) => { UI.q = e.target.value.trim(); renderSessions(); });
$("#sess-archived").addEventListener("change", (e) => { UI.archived = e.target.checked; renderSessions(); });
$$("#sess-table th[data-k]").forEach((th) => th.addEventListener("click", () => {
  const k = th.dataset.k;
  UI.sort = UI.sort.k === k ? { k, asc: !UI.sort.asc } : { k, asc: k === "title" || k === "model" };
  renderSessions();
}));
$("#drawer-close").addEventListener("click", closeDrawer);
$("#scrim").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

$("#theme").addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localSet("theme", next);
  if (STATE) renderDaily();
});

function openCal() {
  $("#cal-msg").textContent = "";
  $("#cal-form").reset();
  $("#cal-dialog").showModal();
}
$("#cal-save").addEventListener("click", async (e) => {
  e.preventDefault();
  const f = $("#cal-form");
  const msgs = [];
  for (const key of ["five_hour", "weekly", "weekly_fable"]) {
    const v = f.elements[key].value;
    if (v === "") continue;
    try { await post("/api/calibrate", { window: key, pct: +v }); msgs.push(`${key}: saved`); }
    catch (err) { msgs.push(`${key}: ${err.message}`); }
  }
  $("#cal-msg").textContent = msgs.join(" · ") || "Nothing entered.";
  await load();
  if (msgs.length && msgs.every((m) => m.endsWith("saved"))) setTimeout(() => $("#cal-dialog").close(), 700);
});

// init
(function init() {
  const th = localGet("theme", null);
  if (th) document.documentElement.dataset.theme = th;
  setTab(UI.tab);
  $$("#sess-range button").forEach((b) => b.classList.toggle("on", b.dataset.v === UI.sessRange));
  $$("#use-range button").forEach((b) => b.classList.toggle("on", b.dataset.v === UI.useRange));
  load();
  setInterval(() => { if (!document.hidden) load(); }, 5000);
  let rz;
  addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => STATE && renderDaily(), 150); });
})();
