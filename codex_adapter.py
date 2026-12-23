"""Read-only Codex rollout adapter. Only normalized fields enter the local index."""
from __future__ import annotations

import json
import os
import re
import stat
from uuid import UUID

from telemetry import clip, parse_ts


def _string(value):
    return value if isinstance(value, str) and "\0" not in value else ""


def _dict(value):
    return value if isinstance(value, dict) else {}


def _id(value):
    try:
        return "codex-" + str(UUID(_string(value)))
    except ValueError:
        return None


def _count(value):
    return type(value) is int and 0 <= value < 2**63


def _usage(value):
    """Disjoint categories. Cached input and reasoning are already in input and output."""
    u = _dict(value)
    i, o, cached = u.get("input_tokens"), u.get("output_tokens"), u.get("cached_input_tokens", 0)
    if all(map(_count, (i, o, cached))) and cached <= i:
        return [i - cached, o, cached]
    return None


def _tokens(a, ts, total, last, window):
    # Both token_usage_record and token_count can describe the same response.
    # Never sum last_token_usage snapshots, even across cache reloads.
    current = _usage(total)
    previous = a.get("counters", [0, 0, 0])
    if current is not None:
        delta = [v - old for v, old in zip(current, previous)]
        if min(delta) < 0:
            # A stale snapshot may be replayed by a second event stream. Do not
            # roll back the cursor or context unless the thread explicitly resets.
            if not any(current):
                a["counters"] = current
            return
    if _count(window) and window:
        a["window"] = window
    last = _usage(last)
    if last:
        ctx = sum(last)  # latest request plus output, never the cumulative count
        series = a.setdefault("context", [])
        if not series or series[-1][1] != ctx:
            series.append([ts, ctx])
            del series[:-400]
    if current is None:
        return
    if any(delta):
        a["counters"] = current
        a["events"].append([round(ts, 1), a.get("model") or "codex-unknown", *delta, 0, 0, 0])


def _message(p):
    content = p.get("content")
    if not isinstance(content, list):
        return ""
    return "\n".join(_string(c.get("text")) for c in content if isinstance(c, dict)
                     and c.get("type") in ("input_text", "output_text", "text", "Text")).strip()


def _metadata(a, p):
    sid = _id(p.get("id"))
    if not sid or a["sid"]:
        return
    a["sid"] = sid
    a["branch"] = _string(_dict(p.get("git")).get("branch")) or None
    source = p.get("source")
    a["source"] = clip(_string(source), 48) or "local"
    spawn = _dict(_dict(_dict(source).get("subagent")).get("thread_spawn"))
    parent = _id(spawn.get("parent_thread_id") or p.get("parent_thread_id"))
    if parent and parent != sid:
        role = _string(spawn.get("agent_role")) or _string(spawn.get("agent_type")) or _string(p.get("agent_role"))
        a.update(kind="sub", parent=parent, role=clip(role or "codex", 60))


def _ingest(a, d, seen, items=None):
    t, ts, p = d
    kind = p.get("type")

    def emit(label, text):
        if items is not None:
            items.append({"ts": ts, "kind": label, "text": clip(text, 600)})

    if t in ("session_meta", "turn_context"):
        if t == "session_meta":
            _metadata(a, p)
        cwd = _string(p.get("cwd"))
        if cwd.startswith("/") and not cwd.startswith("//"):
            a["cwd"] = os.path.normpath(cwd)
        if _string(p.get("model")):
            a["model"] = clip(p["model"], 128)
        if _string(p.get("effort")):
            a["effort"] = clip(p["effort"], 32)
    elif t == "compacted":
        a["compactions"] += 1
        emit("compact_boundary", "Context compacted")
    elif t == "token_usage_record":
        if p.get("thread_id") and _id(p["thread_id"]) != a["sid"]:
            return
        if _string(p.get("model")):
            a["model"] = clip(p["model"], 128)
        _tokens(a, ts, p.get("thread_token_usage"), p.get("usage"), None)
    elif t == "event_msg" and kind == "token_count":
        info = _dict(p.get("info"))
        if not info:
            return
        _tokens(a, ts, info.get("total_token_usage"), info.get("last_token_usage"),
                info.get("model_context_window"))
    elif t == "event_msg" and kind in ("task_started", "turn_started"):
        a.update(phase="busy", waiting=None, mirror=None, last_activity=None)
        if _count(p.get("model_context_window")) and p["model_context_window"]:
            a["window"] = p["model_context_window"]
    elif t == "event_msg" and kind in ("task_complete", "turn_complete", "turn_aborted", "task_aborted"):
        a.update(phase="idle", waiting=None, mirror=None)
        text = _string(p.get("last_agent_message"))
        if text and clip(text, 400) != a["last_text"]:
            a["last_text"] = clip(text, 400)
            a["last_activity"] = {"ts": ts, "text": clip(text, 160)}
            emit("text", text)
    elif t == "response_item" and kind in ("function_call", "custom_tool_call", "local_shell_call",
                                          "web_search_call", "tool_search_call"):
        name = _string(p.get("name")) if kind in ("function_call", "custom_tool_call") else kind
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,180}", name):
            return
        call = _string(p.get("call_id")) or _string(p.get("id"))
        if call:
            if call in seen:
                return
            seen.add(call)
            a["seen"].append(call)
        a["tools"][name] = a["tools"].get(name, 0) + 1
        a.update(phase="busy", last_activity={"ts": ts, "text": name})
        if name == "request_user_input" and call:
            a["waiting"] = call
        emit("agent" if name == "spawn_agent" else "tool", name)
    elif t == "response_item" and kind in ("function_call_output", "custom_tool_call_output"):
        if a.get("waiting") and p.get("call_id") == a["waiting"]:
            a["waiting"] = None
            a["last_activity"] = None
    else:
        # Some versions mirror chat messages across the event and response streams.
        # Exclude setup, developer messages, reasoning, tool payloads and outputs.
        if t == "event_msg" and kind in ("user_message", "agent_message"):
            user, text = kind == "user_message", _string(p.get("message"))
        elif t == "response_item" and kind in ("message", "agent_message"):
            role = "assistant" if kind == "agent_message" else p.get("role")
            if role not in ("user", "assistant"):
                return
            user, text = role == "user", _message(p)
        elif t == "event_msg" and kind == "item_completed":
            item = _dict(p.get("item"))
            if item.get("type") not in ("UserMessage", "AgentMessage"):
                return
            user, text = item["type"] == "UserMessage", _message(item)
            t = "item_completed"
        else:
            return
        if user and t != "event_msg" and text.startswith(("<", "# AGENTS.md instructions")):
            return
        if not text.strip():
            return
        key = [user, clip(text, 400)]
        mirror = a.get("mirror")
        if mirror and mirror[0] == key and t not in mirror[1]:
            mirror[1].append(t)
            return
        a["mirror"] = [key, [t]]
        if user:
            a.update(phase="busy", waiting=None, last_activity=None)
            a["first_prompt"] = a["first_prompt"] or clip(text, 300)
            a["last_prompt"], a["last_prompt_ts"] = clip(text, 300), ts
            a["human_turns"] += 1
            emit("prompt", text)
        else:
            a["last_text"] = clip(text, 400)
            a["last_activity"] = {"ts": ts, "text": clip(text, 160)}
            emit("text", text)
    a["first_ts"] = min(a["first_ts"] or ts, ts)
    a["last_ts"] = max(a["last_ts"] or ts, ts)


def status(a, now, cfg):
    """Recency inference only. An indexed rollout is not proof of a running process."""
    phase = a.get("phase", "idle")
    age = now - (a["last_ts"] or 0)
    limit = cfg.get("codex_busy_seconds", 900) if phase == "busy" else cfg.get("codex_idle_seconds", 300)
    return phase if not a["archived"] and 0 <= age < limit else "closed"


class CodexAdapter:
    name = "codex"
    ingest = staticmethod(_ingest)
    timeline = staticmethod(_ingest)

    @staticmethod
    def discover():
        if os.environ.get("AGENT_DASH_CODEX") == "0":
            return
        home = os.path.expanduser(os.environ.get("CODEX_HOME") or "~/.codex")
        for folder in ("sessions", "archived_sessions"):
            root = os.path.join(home, folder)
            if os.path.islink(root):
                continue
            for directory, _, files in os.walk(root):
                for name in files:
                    if name.startswith("rollout-") and name.endswith(".jsonl"):
                        path = os.path.join(directory, name)
                        try:
                            if stat.S_ISREG(os.lstat(path).st_mode):
                                yield path, "main", folder == "archived_sessions"
                        except OSError:
                            continue

    @staticmethod
    def decode(line):
        d = _dict(json.loads(line))
        ts = parse_ts(d.get("timestamp"))
        if ts and isinstance(d.get("payload"), dict):
            return d.get("type"), ts, d["payload"]

    @staticmethod
    def sub_info(path, agg):
        return agg["parent"], {"agentType": agg["role"], "pickedEffortModel": agg.get("model"),
                               "finished": agg.get("phase") == "idle", "_workflow": False}

    @staticmethod
    def running(agg, parent, meta, now, cfg, live):
        return status(agg, now, cfg) == "busy"

    @staticmethod
    def session(agg, sid, now, cfg, live, desk, windows):
        phase = status(agg, now, cfg)
        waiting = phase == "busy" and agg.get("waiting")
        return {
            "local_id": None, "link": None, "cwd": agg["cwd"],
            "title": agg["first_prompt"] or "Codex " + sid[6:14],
            "status": phase, "entrypoint": "codex-" + agg["source"],
            "archived": agg["archived"], "last_ts": agg["last_ts"],
            "model": agg.get("model"), "effort": agg["effort"], "permission_mode": None,
            "ctx_tokens": agg["context"][-1][1] if agg.get("context") else None,
            "ctx_window": agg.get("window"),
            "status_detail": None, "status_category": None, "wrap_up": None,
            "needs_action": "Codex requested input" if waiting else None,
        }
