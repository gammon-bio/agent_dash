"""Turn indexed transcript aggregates into the dashboard's JSON payload."""

from __future__ import annotations

import json
import math
import os
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone

import collector as C

HERE = os.path.dirname(os.path.abspath(__file__))
DAY = 86400
RANGES = {"24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, "all": None}


# ---------------- config ----------------

def load_config():
    with open(os.path.join(HERE, "config.json")) as f:
        cfg = json.load(f)
    local = C.read_json(os.path.join(HERE, "config.local.json")) or {}
    for k, v in local.items():
        if isinstance(v, dict) and isinstance(cfg.get(k), dict):
            cfg[k] = {**cfg[k], **v}
        else:
            cfg[k] = v
    return cfg


def save_local(patch):
    path = os.path.join(HERE, "config.local.json")
    cur = C.read_json(path) or {}
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(cur.get(k), dict):
            cur[k] = {**cur[k], **v}
        else:
            cur[k] = v
    with open(path, "w") as f:
        json.dump(cur, f, indent=2)


# ---------------- pricing ----------------

def family(model):
    m = (model or "").lower()
    for fam in ("fable", "opus", "sonnet", "haiku"):
        if fam in m:
            return fam
    return "other"


def price_for(model, cfg):
    """Returns (price dict, exact?)"""
    p = cfg["pricing"].get(model)
    if p:
        return p, True
    fb = cfg["pricing_family_fallback"].get(family(model))
    if fb and fb in cfg["pricing"]:
        return cfg["pricing"][fb], False
    return {"in": 0.0, "out": 0.0}, False


def event_cost(e, cfg):
    _, model, i, o, cr, cw5, cw1h = e[:7]
    p, _ = price_for(model, cfg)
    pin, pout = p["in"], p["out"]
    if p.get("long_threshold") and (i + cr + cw5 + cw1h) > p["long_threshold"]:
        pin, pout = p.get("long_in", pin), p.get("long_out", pout)
    m = cfg["cache_multipliers"]
    return (i * pin + cr * pin * m["read"] + cw5 * pin * m["write_5m"] + cw1h * pin * m["write_1h"] + o * pout) / 1e6


def tok_total(e):
    return e[2] + e[3] + e[4] + e[5] + e[6]


def ctx_tokens(e):
    return e[2] + e[4] + e[5] + e[6]


# ---------------- usage windows ----------------

def week_start(now, cfg):
    wr = cfg["weekly_reset"]
    dt = datetime.fromtimestamp(now, timezone.utc)
    anchor = dt.replace(hour=wr["hour_utc"], minute=0, second=0, microsecond=0)
    anchor -= timedelta(days=(anchor.weekday() - wr["weekday"]) % 7)
    if anchor > dt:
        anchor -= timedelta(days=7)
    return anchor.timestamp()


def five_hour_block(times, now, floor_min):
    """Replays 5-hour blocks: a block opens at the first message after the previous one expired.
    Returns (start, end) of the block containing `now`, or None if idle."""
    start = None
    step = floor_min * 60
    for t in times:
        if t > now:
            break
        if start is None or t >= start + 5 * 3600:
            start = math.floor(t / step) * step
    if start is not None and now < start + 5 * 3600:
        return start, start + 5 * 3600
    return None


def window_costs(all_events, now, cfg):
    """API-equivalent cost and tokens inside the current 5h block and the plan week, as of `now`."""
    times = sorted(e[0] for e in all_events)
    blk = five_hour_block(times, now, cfg["five_hour_block_floor_minutes"])
    ws = week_start(now, cfg)
    out = {
        "five_hour": {"cost": 0.0, "tokens": 0, "start": blk[0] if blk else None, "resets": blk[1] if blk else None},
        "weekly": {"cost": 0.0, "tokens": 0, "start": ws, "resets": ws + 7 * DAY},
        "weekly_fable": {"cost": 0.0, "tokens": 0, "start": ws, "resets": ws + 7 * DAY},
    }
    for e in all_events:
        t = e[0]
        if t > now:
            continue
        c, n = event_cost(e, cfg), tok_total(e)
        if blk and blk[0] <= t < blk[1]:
            out["five_hour"]["cost"] += c
            out["five_hour"]["tokens"] += n
        if t >= ws:
            out["weekly"]["cost"] += c
            out["weekly"]["tokens"] += n
            if family(e[1]) == "fable":
                out["weekly_fable"]["cost"] += c
                out["weekly_fable"]["tokens"] += n
    return out


def usage_block(all_events, now, cfg):
    win = window_costs(all_events, now, cfg)
    cal = cfg.get("calibration") or {}
    labels = {"five_hour": "5-hour block", "weekly": "Weekly, all models", "weekly_fable": "Weekly, Fable"}
    # burn rate over the last hour
    hour_cost = sum(event_cost(e, cfg) for e in all_events if now - 3600 <= e[0] <= now)
    rows = []
    for key, w in win.items():
        c = cal.get(key) or {}
        cap = c.get("cap_cost")
        est = (w["cost"] / cap * 100) if cap else None
        rows.append({
            "key": key, "label": labels[key], "cost": w["cost"], "tokens": w["tokens"],
            "start": w["start"], "resets": w["resets"], "est_pct": est,
            "calibrated_at": c.get("at"), "calibrated_pct": c.get("pct"),
        })
    return {"windows": rows, "burn_per_hour": hour_cost}


def calibrate(index, cfg, key, pct, at=None):
    at = at or time.time()
    ev = all_events(index)
    win = window_costs(ev, at, cfg)[key]
    if pct <= 0 or win["cost"] <= 0:
        raise ValueError("need a positive percentage and some usage in the window")
    cap = win["cost"] / (pct / 100.0)
    save_local({"calibration": {key: {"pct": pct, "at": at, "window_cost": win["cost"], "cap_cost": cap}}})
    return cap


# ---------------- aggregation ----------------

def all_events(index):
    ev = []
    for e in index.files.values():
        ev.extend(e["agg"]["events"])
    return ev


def bump(d, k, v=1):
    d[k] = d.get(k, 0) + v


def build_state(index, cfg):
    now = time.time()
    live = C.live_sessions()
    desk = C.desktop_sessions()
    cwin = C.context_windows({**cfg.get("context_windows", {})})
    cw_default = cfg["context_window_default"]

    # subagents grouped by parent session
    subs_by_parent = defaultdict(list)
    sub_rows = []
    for path, parent, meta, agg in index.subs():
        models = defaultdict(int)
        cost = 0.0
        toks = 0
        for e in agg["events"]:
            models[e[1]] += 1
            cost += event_cost(e, cfg)
            toks += tok_total(e)
        main_model = max(models, key=models.get) if models else meta.get("pickedEffortModel")
        row = {
            "id": os.path.basename(path)[: -len(".jsonl")] if path.endswith(".jsonl") else os.path.basename(path),
            "type": meta.get("agentType") or ("workflow-agent" if meta.get("_workflow") else "unknown"),
            "builtin": meta.get("isBuiltIn"),
            "workflow": meta.get("_workflow"),
            "desc": meta.get("description"),
            "finished": meta.get("finished"),
            "model": main_model,
            "parent": parent,
            "first_ts": agg["first_ts"], "last_ts": agg["last_ts"],
            "cost": cost, "tokens": toks,
            "last_activity": agg["last_activity"],
            "_times": [e[0] for e in agg["events"] if e[0] >= now - 30 * DAY],
            # A subagent writes nothing to its transcript during a long tool call or a long
            # generation, so 120 s of silence alone is not "stopped". While the parent CLI
            # process is alive and the meta file has no finished flag, allow a longer quiet window.
            "running": bool(
                agg["last_ts"] and not meta.get("finished")
                and (now - agg["last_ts"] < 120
                     or (parent in live and now - agg["last_ts"] < cfg.get("subagent_quiet_seconds", 1800)))
            ),
        }
        subs_by_parent[parent].append(row)
        sub_rows.append(row)

    sessions = []
    for path, agg in index.mains().items():
        sid = agg["sid"] or os.path.basename(path)[:-6]
        if not agg["events"] and not agg["first_prompt"]:
            continue
        d = desk.get(sid) or {}
        l = live.get(sid) or {}
        main_ev = [e for e in agg["events"] if not e[7]]
        last = max(main_ev, key=lambda e: e[0]) if main_ev else None
        model = (last[1] if last else None) or d.get("model")
        ctx = ctx_tokens(last) if last else 0
        window = cwin.get(model) or cw_default
        subs = subs_by_parent.get(sid, [])
        own_cost = sum(event_cost(e, cfg) for e in agg["events"])
        sub_cost = sum(s["cost"] for s in subs)
        models = defaultdict(int)
        for e in agg["events"]:
            models[e[1]] += 1
        local_id = l.get("hostSessionId") or d.get("sessionId")
        if local_id and not str(local_id).startswith("local_"):
            local_id = None
        pts = d.get("postTurnSummary") or {}
        last_ts = max(filter(None, [agg["last_ts"], (d.get("lastActivityAt") or 0) / 1000 or None,
                                    (l.get("updatedAt") or 0) / 1000 or None]), default=None)
        status = l.get("status") if l else "closed"
        cwd = agg["cwd"] or d.get("cwd") or l.get("cwd")
        sessions.append({
            "id": sid,
            "local_id": local_id,
            "link": f"claude://claude.ai/epitaxy/{local_id}" if local_id else None,
            "title": d.get("title") or l.get("name") or agg["custom_title"] or agg["ai_title"] or agg["first_prompt"] or sid[:8],
            "cwd": cwd,
            "project": C.repo_root(cwd),
            "branch": agg["branch"],
            "status": status if status in ("busy", "idle") else "closed",
            "entrypoint": l.get("entrypoint") or ("claude-desktop" if d else "cli"),
            "archived": bool(d.get("isArchived")),
            "first_ts": agg["first_ts"], "last_ts": last_ts,
            "model": model, "models": dict(models),
            "effort": agg["effort"] or d.get("effort"),
            "permission_mode": d.get("permissionMode"),
            "ctx_tokens": ctx, "ctx_window": window, "ctx_pct": (ctx / window * 100) if window else None,
            "compactions": agg["compactions"],
            "tokens": sum(tok_total(e) for e in agg["events"]),
            "out_tokens": sum(e[3] for e in agg["events"]),
            "cost": own_cost, "sub_cost": sub_cost,
            "cost_24h": sum(event_cost(e, cfg) for e in agg["events"] if e[0] >= now - DAY)
                        + sum(s["cost"] for s in subs if (s["last_ts"] or 0) >= now - DAY),
            "human_turns": agg["human_turns"],
            "active_h": active_seconds([e[0] for e in agg["events"]] + [t for s_ in subs for t in s_["_times"]]) / 3600,
            "subagents": len(subs),
            "subagents_running": sum(1 for s in subs if s["running"]),
            # running subagents only, oldest first, for the Lab floor tab (capped at 12)
            "subagents_live": [
                {"id": s_["id"], "type": s_["type"], "model": s_["model"], "first_ts": s_["first_ts"],
                 "last_activity": s_["last_activity"]}
                for s_ in sorted((x for x in subs if x["running"]), key=lambda x: (x["first_ts"] or 0, x["id"]))
            ][:12],
            # background runs still open (started, no task-notification / stop yet), oldest first,
            # for the Lab floor run bay; empty for closed sessions and runs older than the max age
            "bg_tasks": bg_tasks(agg, status, now, cfg),
            "status_detail": pts.get("status_detail"),
            "status_category": pts.get("status_category"),
            "needs_action": pts.get("needs_action") or None,
            "wrap_up": (d.get("turnWrapUp") or {}).get("description"),
            "away_summary": agg["away_summary"],
            "last_prompt": agg["last_prompt"],
            "first_prompt": agg["first_prompt"],
            "last_activity": agg["last_activity"],
            "last_text": agg["last_text"],
            "pr": agg["pr"],
            "tools": agg["tools"], "skills": agg["skills"], "agents_spawned": agg["agents_spawned"],
        })
    sessions.sort(key=lambda s: s["last_ts"] or 0, reverse=True)

    ev = all_events(index)
    return {
        "generated_at": now,
        "usage": usage_block(ev, now, cfg),
        "sessions": [{k: v for k, v in s.items() if k not in ("tools", "skills", "agents_spawned")} for s in sessions],
        "projects": build_projects(index, sessions, sub_rows, cfg, now),
        "breakdowns": build_breakdowns(index, sessions, sub_rows, cfg, now),
        "daily": build_daily(index, cfg, now),
        "pricing_assumed": sorted({e[1] for e in ev if not price_for(e[1], cfg)[1]}),
    }


BG_TASKS_CAP = 6


def bg_tasks(agg, status, now, cfg):
    """Open background runs of a main session: [{id, brief, started_ts}], oldest first, capped at 6.
    Only for sessions that are not closed; runs older than bg_task_max_age_seconds are dropped."""
    if status not in ("busy", "idle"):
        return []
    max_age = cfg.get("bg_task_max_age_seconds", DAY)
    rows = [
        {"id": tid, "brief": t.get("brief"), "started_ts": t.get("ts")}
        for tid, t in (agg.get("bg_open") or {}).items()
        if t.get("ts") and now - t["ts"] <= max_age
    ]
    rows.sort(key=lambda r: (r["started_ts"], r["id"]))
    return rows[:BG_TASKS_CAP]


IDLE_GAP = 300  # seconds; a gap longer than this between assistant messages counts as idle


def active_seconds(times, since=None):
    """Wall-clock seconds of activity: sum of gaps between consecutive message times, each capped
    at IDLE_GAP. Overlapping sessions are merged (times are pooled), not double-counted."""
    ts = sorted(t for t in times if since is None or t >= since)
    total = 0.0
    for a, b in zip(ts, ts[1:]):
        total += min(b - a, IDLE_GAP)
    return total


def active_by_day(times, days):
    """Per-day active hours for the given day keys, attributing each gap to the day it starts in."""
    ts = sorted(times)
    out = {d: 0.0 for d in days}
    for a, b in zip(ts, ts[1:]):
        k = day_key(a)
        if k in out:
            out[k] += min(b - a, IDLE_GAP) / 3600
    return out


def in_range(ts, now, rng):
    span = RANGES[rng]
    return span is None or (ts or 0) >= now - span


def build_breakdowns(index, sessions, sub_rows, cfg, now):
    sess_by_id = {s["id"]: s for s in sessions}
    out = {}
    mains = list(index.mains().values())
    for rng in RANGES:
        models = {}
        for agg in mains:
            for e in agg["events"]:
                if in_range(e[0], now, rng):
                    m = models.setdefault(e[1], {"model": e[1], "cost": 0.0, "tokens": 0, "out": 0, "msgs": 0, "sub_cost": 0.0})
                    m["cost"] += event_cost(e, cfg); m["tokens"] += tok_total(e); m["out"] += e[3]; m["msgs"] += 1
        for _, _, _, agg in index.subs():
            for e in agg["events"]:
                if in_range(e[0], now, rng):
                    m = models.setdefault(e[1], {"model": e[1], "cost": 0.0, "tokens": 0, "out": 0, "msgs": 0, "sub_cost": 0.0})
                    c = event_cost(e, cfg)
                    m["cost"] += c; m["sub_cost"] += c; m["tokens"] += tok_total(e); m["out"] += e[3]; m["msgs"] += 1
        agents = {}
        for r in sub_rows:
            if not in_range(r["first_ts"], now, rng):
                continue
            a = agents.setdefault(r["type"], {"type": r["type"], "count": 0, "cost": 0.0, "tokens": 0, "models": {},
                                               "builtin": r["builtin"], "workflow": 0})
            a["count"] += 1; a["cost"] += r["cost"]; a["tokens"] += r["tokens"]
            a["workflow"] += 1 if r["workflow"] else 0
            if r["model"]:
                bump(a["models"], r["model"])
        tools, skills = {}, {}
        for s in sessions:
            if not in_range(s["last_ts"], now, rng):
                continue
            for k, v in s["tools"].items():
                bump(tools, k, v)
            for k, v in s["skills"].items():
                bump(skills, k, v)
        mains_model = {}
        for s in sessions:
            if in_range(s["last_ts"], now, rng) and s["model"]:
                bump(mains_model, s["model"])
        out[rng] = {
            "models": sorted(models.values(), key=lambda m: -m["cost"]),
            "agents": sorted(agents.values(), key=lambda a: -a["count"]),
            "tools": sorted(tools.items(), key=lambda kv: -kv[1])[:20],
            "skills": sorted(skills.items(), key=lambda kv: -kv[1])[:15],
            "session_models": sorted(mains_model.items(), key=lambda kv: -kv[1]),
            "sessions": sum(1 for s in sessions if in_range(s["last_ts"], now, rng)),
            "subagents": sum(a["count"] for a in agents.values()),
        }
    return out


def day_key(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d")


def build_daily(index, cfg, now):
    days = [day_key(now - i * DAY) for i in range(29, -1, -1)]
    start = now - 30 * DAY
    by = {d: defaultdict(float) for d in days}
    times = []
    for e in index.files.values():
        agg = e["agg"]
        for ev in agg["events"]:
            if ev[0] >= start:
                times.append(ev[0])
                k = day_key(ev[0])
                if k in by:
                    by[k][family(ev[1])] += event_cost(ev, cfg)
    active = active_by_day(times, days)
    return [{"day": d, "cost": dict(by[d]), "active_h": active[d]} for d in days]


def build_projects(index, sessions, sub_rows, cfg, now):
    sid_project = {s["id"]: s["project"] for s in sessions}
    projects = {}

    def proj(root):
        if root not in projects:
            projects[root] = {
                "root": root, "name": os.path.basename(root or "?") or root,
                "sessions": [], "cost_7d": 0.0, "cost_30d": 0.0, "cost_all": 0.0,
                "active_h_7d": 0.0, "active_h_30d": 0.0, "tokens_30d": 0,
                "spark": [0.0] * 30, "models": {}, "agents": {}, "skills": {},
                "last_ts": 0, "live": 0, "busy": 0, "_times": [],
            }
        return projects[root]

    start30 = now - 30 * DAY
    for path, agg in index.mains().items():
        sid = agg["sid"] or os.path.basename(path)[:-6]
        root = sid_project.get(sid) or C.repo_root(agg["cwd"])
        if not root:
            continue
        p = proj(root)
        for e in agg["events"]:
            c = event_cost(e, cfg)
            p["cost_all"] += c
            if e[0] >= start30:
                p["cost_30d"] += c
                p["tokens_30d"] += tok_total(e)
                idx = 29 - int((now - e[0]) // DAY)
                if 0 <= idx < 30:
                    p["spark"][idx] += c
                bump(p["models"], e[1])
            if e[0] >= now - 7 * DAY:
                p["cost_7d"] += c
        p["_times"].extend(e[0] for e in agg["events"] if e[0] >= start30)
        for k, v in agg["skills"].items():
            bump(p["skills"], k, v)
    for r in sub_rows:
        root = sid_project.get(r["parent"])
        if not root or root not in projects:
            continue
        p = projects[root]
        p["cost_all"] += r["cost"]
        p["_times"].extend(r["_times"])
        if (r["last_ts"] or 0) >= start30:
            p["cost_30d"] += r["cost"]
            p["tokens_30d"] += r["tokens"]
            bump(p["agents"], r["type"])
            idx = 29 - int((now - r["last_ts"]) // DAY)
            if 0 <= idx < 30:
                p["spark"][idx] += r["cost"]
        if (r["last_ts"] or 0) >= now - 7 * DAY:
            p["cost_7d"] += r["cost"]
    for s in sessions:
        if s["project"] in projects:
            p = projects[s["project"]]
            p["sessions"].append(s["id"])
            p["last_ts"] = max(p["last_ts"], s["last_ts"] or 0)
            if s["status"] != "closed":
                p["live"] += 1
            if s["status"] == "busy":
                p["busy"] += 1

    hidden = set(cfg.get("hidden_projects") or [])
    pinned = cfg.get("pinned_projects") or []
    out = [p for p in projects.values() if p["root"] not in hidden]
    for p in out:
        t = p.pop("_times")
        p["active_h_30d"] = active_seconds(t, start30) / 3600
        p["active_h_7d"] = active_seconds(t, now - 7 * DAY) / 3600
        p.update(C.project_meta(p["root"]))
        p["models"] = sorted(p["models"].items(), key=lambda kv: -kv[1])[:4]
        p["agents"] = sorted(p["agents"].items(), key=lambda kv: -kv[1])[:5]
        p["skills"] = sorted(p["skills"].items(), key=lambda kv: -kv[1])[:5]
        p["pinned"] = p["root"] in pinned
    out.sort(key=lambda p: (-(p["root"] in pinned), -p["active_h_30d"], -p["cost_30d"]))
    n = cfg.get("main_projects_count", 6)
    main = [p for p in out if p["pinned"]] or []
    for p in out:
        if len(main) >= max(n, len(main)):
            break
        if p not in main and (p["active_h_30d"] > 0 or p["cost_30d"] > 0):
            main.append(p)
    for p in out:
        p["main"] = p in main
    return out
