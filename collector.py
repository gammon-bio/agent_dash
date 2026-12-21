"""Incremental indexer for Claude Code session data.

Reads (never writes) these sources:
  ~/.claude/projects/<dir>/<sid>.jsonl                 main session transcripts
  ~/.claude/projects/<dir>/<sid>/subagents/agent-*.jsonl (+ .meta.json)  subagent transcripts
  ~/.claude/sessions/<pid>.json                        live CLI processes (busy/idle, desktop id)
  ~/Library/Application Support/Claude/claude-code-sessions/*/*/local_*.json  desktop session records
  ~/.claude/settings.json                              per-model context windows

Transcripts are parsed incrementally: each file remembers the byte offset it was
read to, so a refresh only parses appended lines. The per-file aggregates are
persisted to .cache/index.json so a restart doesn't re-read ~0.5 GB of logs.

Token accounting: Claude Code writes one assistant record per content block, and
every one of them repeats the same `usage`. Usage is therefore counted once per
unique message.id.
"""

from __future__ import annotations

import glob
import json
import os
import re
import time
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
CLAUDE_DIR = os.path.join(HOME, ".claude")
PROJECTS_DIR = os.path.join(CLAUDE_DIR, "projects")
LIVE_DIR = os.path.join(CLAUDE_DIR, "sessions")
DESKTOP_GLOB = os.path.join(
    HOME, "Library", "Application Support", "Claude", "claude-code-sessions", "*", "*", "local_*.json"
)

CACHE_VERSION = 6
SKIP_MARKERS = (b'"type":"api-request', b'"type":"file-history', b'"type":"queue-operation"')
# queue-operation lines are otherwise skipped, but the ones carrying a task notification end a background run
KEEP_MARKER = b"<task-notification>"
QOP_MARKER = b'"type":"queue-operation"'
TASK_ID_RE = re.compile(r"<task-id>([A-Za-z0-9_.-]+)</task-id>")
KILL_TOOLS = ("TaskStop", "KillShell", "KillBash")
BG_PENDING_CAP = 40  # recent Bash tool_use briefs kept to label a background start
BG_OPEN_CAP = 50  # open background runs remembered per transcript (oldest dropped first)


def parse_ts(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def clip(s, n=240):
    if s is None:
        return None
    s = re.sub(r"\s+", " ", str(s)).strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def human_text(content):
    """Return the text of a human prompt, or None if this user record is a tool result / meta."""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        if any(isinstance(c, dict) and c.get("type") == "tool_result" for c in content):
            return None
        parts = [c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text"]
        text = "\n".join(parts)
    else:
        return None
    t = text.strip()
    if not t or t.startswith("<") or t.startswith("[Request interrupted"):
        return None
    return t


def pretty_tool(name):
    """mcp__Claude_Browser__preview_start -> Claude_Browser · preview_start"""
    if name.startswith("mcp__"):
        parts = name.split("__")
        server = re.sub(r"^[0-9a-f]{8}-[0-9a-f-]{27}$", "connector", parts[1]) if len(parts) > 1 else "mcp"
        return f"{server} · {'__'.join(parts[2:]) or '?'}"
    return name


def tool_brief(name, inp):
    name = pretty_tool(name)
    if not isinstance(inp, dict):
        return name
    for k in ("description", "file_path", "path", "pattern", "query", "skill", "url", "command", "prompt"):
        v = inp.get(k)
        if isinstance(v, str) and v:
            return f"{name}: {clip(v, 120)}"
    return name


def new_agg(kind):
    return {
        "kind": kind,
        "sid": None,
        "cwd": None,
        "branch": None,
        "custom_title": None,
        "ai_title": None,
        "first_prompt": None,
        "last_prompt": None,
        "last_prompt_ts": None,
        "first_ts": None,
        "last_ts": None,
        "effort": None,
        "events": [],  # [ts, model, in, out, cache_read, cache_write_5m, cache_write_1h, sidechain]
        "tools": {},
        "skills": {},
        "agents_spawned": {},
        "last_activity": None,  # {ts, text}
        "last_text": None,
        "away_summary": None,
        "away_ts": None,
        "human_turns": 0,
        "active_ms": 0,
        "turns": [],  # [ts, duration_ms] from turn_duration records
        "compactions": 0,
        "pr": None,
        "seen": [],
        # background runs (Bash run_in_background, or a command moved to the background):
        # START = user record whose toolUseResult has backgroundTaskId; FINISH = that id inside a
        # <task-notification> (queue-operation or user record), or a TaskStop/KillShell call naming it.
        "bg_open": {},  # id -> {"brief", "ts"}
        "bg_pending": {},  # tool_use_id -> brief of a recent Bash call (to label its START)
    }


def _bg_finish(agg, ids):
    for i in ids:
        agg["bg_open"].pop(i, None)


def track_background(agg, d, ts):
    """Open/close background runs from one record. Returns True if the record is consumed here
    (a queue-operation, which must not touch any other aggregate)."""
    t = d.get("type")
    if t == "queue-operation":
        c = d.get("content")
        if isinstance(c, str) and "<task-notification>" in c:
            _bg_finish(agg, TASK_ID_RE.findall(c))
        return True
    if d.get("isSidechain"):
        return False
    if t == "assistant":
        for c in (d.get("message") or {}).get("content") or []:
            if not isinstance(c, dict) or c.get("type") != "tool_use":
                continue
            name, inp = c.get("name") or "", c.get("input") or {}
            if name in KILL_TOOLS and isinstance(inp, dict):
                _bg_finish(agg, [v for v in inp.values() if isinstance(v, str)])
            elif name == "Bash" and c.get("id"):
                pend = agg["bg_pending"]
                pend[c["id"]] = clip(tool_brief(name, inp), 60)
                while len(pend) > BG_PENDING_CAP:
                    pend.pop(next(iter(pend)))
    elif t == "user":
        tur = d.get("toolUseResult")
        if isinstance(tur, dict) and tur.get("backgroundTaskId"):
            brief = None
            content = (d.get("message") or {}).get("content")
            if isinstance(content, list):
                for c in content:
                    if isinstance(c, dict) and c.get("type") == "tool_result":
                        brief = agg["bg_pending"].pop(c.get("tool_use_id"), None) or brief
            agg["bg_open"][str(tur["backgroundTaskId"])] = {"brief": brief or "Bash: background command", "ts": ts}
            while len(agg["bg_open"]) > BG_OPEN_CAP:
                agg["bg_open"].pop(next(iter(agg["bg_open"])))
        elif agg["bg_open"]:
            content = (d.get("message") or {}).get("content")
            texts = [content] if isinstance(content, str) else [
                c.get("text") for c in content or [] if isinstance(c, dict) and isinstance(c.get("text"), str)
            ] if isinstance(content, list) else []
            for s in texts:
                if "<task-notification>" in s:
                    _bg_finish(agg, TASK_ID_RE.findall(s))
    return False


def line_ok(d):
    """True if a decoded record has the shapes ingest_line relies on (checked before any mutation)."""
    if not isinstance(d, dict):
        return False
    if d.get("type") in ("assistant", "user"):
        msg = d.get("message")
        if msg and not isinstance(msg, dict):
            return False
        if d.get("type") == "assistant" and msg:
            if msg.get("content") and not isinstance(msg["content"], list):
                return False
            if msg.get("usage") and not isinstance(msg["usage"], dict):
                return False
            if (msg.get("usage") or {}).get("cache_creation") and not isinstance((msg["usage"])["cache_creation"], dict):
                return False
            for c in msg.get("content") or []:
                if isinstance(c, dict) and c.get("type") == "tool_use" and c.get("input") and not isinstance(c["input"], dict):
                    return False
    return True


def ingest_line(agg, d, seen):
    t = d.get("type")
    ts = parse_ts(d.get("timestamp"))
    if track_background(agg, d, ts):
        return
    if ts:
        if agg["first_ts"] is None or ts < agg["first_ts"]:
            agg["first_ts"] = ts
        if agg["last_ts"] is None or ts > agg["last_ts"]:
            agg["last_ts"] = ts
    if d.get("sessionId") and not agg["sid"]:
        agg["sid"] = d["sessionId"]
    if d.get("cwd"):
        agg["cwd"] = d["cwd"]
    if d.get("gitBranch"):
        agg["branch"] = d["gitBranch"]

    if t == "assistant":
        msg = d.get("message") or {}
        model = msg.get("model")
        if d.get("effort"):
            agg["effort"] = d["effort"]
        for c in msg.get("content") or []:
            if not isinstance(c, dict):
                continue
            ct = c.get("type")
            if ct == "tool_use":
                name = c.get("name") or "?"
                inp = c.get("input") or {}
                if name.startswith("mcp__"):
                    key = "mcp: " + pretty_tool(name).split(" · ")[0]
                else:
                    key = name
                agg["tools"][key] = agg["tools"].get(key, 0) + 1
                if name in ("Agent", "Task"):
                    st = inp.get("subagent_type") or "general-purpose"
                    agg["agents_spawned"][st] = agg["agents_spawned"].get(st, 0) + 1
                if name == "Skill" and inp.get("skill"):
                    sk = inp["skill"]
                    agg["skills"][sk] = agg["skills"].get(sk, 0) + 1
                agg["last_activity"] = {"ts": ts, "text": tool_brief(name, inp)}
            elif ct == "text" and c.get("text", "").strip():
                agg["last_text"] = clip(c["text"], 400)
                agg["last_activity"] = {"ts": ts, "text": clip(c["text"], 160)}
        mid = msg.get("id")
        u = msg.get("usage")
        if mid and u and model and model != "<synthetic>" and mid not in seen:
            seen.add(mid)
            agg["seen"].append(mid)
            cc = u.get("cache_creation") or {}
            cw_total = u.get("cache_creation_input_tokens") or 0
            cw1h = cc.get("ephemeral_1h_input_tokens") or 0
            cw5 = cc.get("ephemeral_5m_input_tokens")
            if cw5 is None:
                cw5 = max(cw_total - cw1h, 0)
            agg["events"].append([
                round(ts or 0, 1), model,
                u.get("input_tokens") or 0, u.get("output_tokens") or 0,
                u.get("cache_read_input_tokens") or 0, cw5, cw1h,
                1 if d.get("isSidechain") else 0,
            ])
    elif t == "user":
        if d.get("isMeta") or d.get("isSidechain"):
            return
        txt = human_text((d.get("message") or {}).get("content"))
        if txt:
            agg["human_turns"] += 1
            if not agg["first_prompt"]:
                agg["first_prompt"] = clip(txt, 300)
            agg["last_prompt"] = clip(txt, 300)
            agg["last_prompt_ts"] = ts
    elif t == "custom-title":
        agg["custom_title"] = d.get("customTitle")
    elif t == "ai-title":
        agg["ai_title"] = d.get("aiTitle")
    elif t == "relocated":
        agg["cwd"] = d.get("relocatedCwd") or agg["cwd"]
    elif t == "pr-link":
        agg["pr"] = {"url": d.get("prUrl"), "number": d.get("prNumber"), "repo": d.get("prRepository")}
    elif t == "system":
        st = d.get("subtype")
        if st == "turn_duration":
            ms = int(d.get("durationMs") or 0)
            agg["active_ms"] += ms
            agg["turns"].append([round(ts or 0, 1), ms])
        elif st == "compact_boundary":
            agg["compactions"] += 1
        elif st == "away_summary":
            agg["away_summary"] = clip(re.sub(r"\(disable recaps.*?\)", "", d.get("content") or ""), 500)
            agg["away_ts"] = ts


class Index:
    def __init__(self, cache_path):
        self.cache_path = cache_path
        self.files = {}  # path -> {size, mtime, offset, agg}
        self._load()

    def _load(self):
        try:
            with open(self.cache_path) as f:
                data = json.load(f)
            if data.get("version") == CACHE_VERSION:
                self.files = data["files"]
        except Exception:
            self.files = {}

    def save(self):
        os.makedirs(os.path.dirname(self.cache_path), exist_ok=True)
        tmp = self.cache_path + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"version": CACHE_VERSION, "files": self.files}, f, separators=(",", ":"))
        os.replace(tmp, self.cache_path)

    def refresh(self):
        """Parse new bytes in every transcript. Returns number of files that changed."""
        paths = glob.glob(os.path.join(PROJECTS_DIR, "*", "*.jsonl"))
        # subagents/agent-*.jsonl, plus workflow agents under subagents/workflows/wf_*/agent-*.jsonl
        paths += glob.glob(os.path.join(PROJECTS_DIR, "*", "*", "subagents", "**", "agent-*.jsonl"), recursive=True)
        live = set(paths)
        changed = 0
        for p in paths:
            try:
                st = os.stat(p)
            except FileNotFoundError:
                continue
            ent = self.files.get(p)
            if ent and ent["size"] == st.st_size and ent["mtime"] == st.st_mtime:
                continue
            kind = "sub" if "/subagents/" in p else "main"
            if not ent or st.st_size < ent["offset"]:
                ent = {"size": 0, "mtime": 0, "offset": 0, "agg": new_agg(kind)}
            try:
                self._parse_from(p, ent)
            except OSError:
                continue  # vanished or unreadable since stat: retry (or drop) on the next refresh
            ent["size"], ent["mtime"] = st.st_size, st.st_mtime
            self.files[p] = ent
            changed += 1
        for p in list(self.files):
            if p not in live:
                del self.files[p]
                changed += 1
        return changed

    def _parse_from(self, path, ent):
        agg = ent["agg"]
        seen = set(agg["seen"])
        with open(path, "rb") as f:
            f.seek(ent["offset"])
            data = f.read()
        end = data.rfind(b"\n")
        if end < 0:
            return
        for line in data[: end + 1].split(b"\n"):
            if not line:
                continue
            head = line[:120]
            if any(m in head for m in SKIP_MARKERS) and not (QOP_MARKER in head and KEEP_MARKER in line):
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            if not line_ok(d):
                continue
            try:
                ingest_line(agg, d, seen)
            except Exception:
                continue  # backstop: one bad record must not stop the offset advancing
        ent["offset"] += end + 1

    # ---- accessors ----
    def mains(self):
        return {p: e["agg"] for p, e in self.files.items() if e["agg"]["kind"] == "main"}

    def subs(self):
        out = []
        for p, e in self.files.items():
            if e["agg"]["kind"] != "sub":
                continue
            rel = os.path.relpath(p, PROJECTS_DIR).split(os.sep)  # <projdir>/<sid>/subagents/...
            parent_sid = rel[1]
            meta = read_json(p[: -len(".jsonl")] + ".meta.json") or {}
            meta["_workflow"] = "/workflows/" in p
            out.append((p, parent_sid, meta, e["agg"]))
        return out


def read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return None


def pid_alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except Exception:
        return False


def live_sessions():
    """CLI processes that are running right now, keyed by CLI session id."""
    out = {}
    for f in glob.glob(os.path.join(LIVE_DIR, "*.json")):
        d = read_json(f)
        if not d or not d.get("sessionId") or not pid_alive(d.get("pid")):
            continue
        out[d["sessionId"]] = d
    return out


DESKTOP_FIELDS = (
    "sessionId", "cliSessionId", "lastAssistantCliSessionId", "cwd", "title", "isArchived", "model",
    "effort", "permissionMode", "lastActivityAt", "createdAt", "completedTurns", "postTurnSummary",
    "turnWrapUp", "interruptedAwaitingPerson",
)


def desktop_sessions():
    """Desktop-app session records, keyed by every CLI session id they refer to."""
    out = {}
    for f in glob.glob(DESKTOP_GLOB):
        d = read_json(f)
        if not d:
            continue
        rec = {k: d.get(k) for k in DESKTOP_FIELDS}
        for k in ("cliSessionId", "lastAssistantCliSessionId"):
            if d.get(k):
                out.setdefault(d[k], rec)
    return out


def context_windows(defaults):
    """Model -> context window, from settings.json modelSettings.autoCompactWindow, else config defaults."""
    out = dict(defaults)
    s = read_json(os.path.join(CLAUDE_DIR, "settings.json")) or {}
    for model, cfg in (s.get("modelSettings") or {}).items():
        if isinstance(cfg, dict) and cfg.get("autoCompactWindow"):
            out[model] = int(cfg["autoCompactWindow"])
    return out


# ---------------- repo / project metadata ----------------

_repo_cache = {}


def repo_root(cwd):
    if not cwd:
        return None
    if cwd in _repo_cache:
        return _repo_cache[cwd]
    path = cwd.split("/.claude/worktrees/")[0].rstrip("/")
    root = None
    p = path
    while p and p != "/" and p != HOME:
        if os.path.exists(os.path.join(p, ".git")):
            root = p
            break
        p = os.path.dirname(p)
    root = root or path
    _repo_cache[cwd] = root
    return root


_meta_cache = {}


def _first_paragraph(md):
    lines = md.splitlines()
    para, in_code, in_comment = [], False, False
    for ln in lines:
        s = ln.strip()
        if s.startswith("```"):
            in_code = not in_code
            continue
        if "<!--" in s:
            in_comment = "-->" not in s
            continue
        if in_comment:
            in_comment = "-->" not in s
            continue
        if in_code or s.startswith("#") or s.startswith("![") or s.startswith("[!") or s.startswith("|") \
                or re.match(r"^\[!\[", s) or s.startswith("---"):
            if para:
                break
            continue
        if not s:
            if para:
                break
            continue
        para.append(s.lstrip("> "))
    txt = " ".join(para)
    txt = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", txt)
    txt = re.sub(r"[*_`]", "", txt)
    return clip(txt, 420)


def project_meta(root):
    """Purpose / remote / changelog / open questions for a repo root. Cached by mtimes."""
    if not root or not os.path.isdir(root):
        return {"exists": False}
    files = {n: os.path.join(root, n) for n in ("README.md", "CLAUDE.md", "CHANGELOG.md", "OPEN_QUESTIONS.md")}
    key = tuple((n, os.path.getmtime(p) if os.path.exists(p) else 0) for n, p in files.items())
    hit = _meta_cache.get(root)
    if hit and hit[0] == key:
        return hit[1]
    meta = {"exists": True, "purpose": None, "purpose_src": None, "remote": None,
            "changelog": None, "open_questions": 0}
    for n in ("README.md", "CLAUDE.md"):
        try:
            with open(files[n], errors="replace") as f:
                para = _first_paragraph(f.read(20000))
            if para:
                meta["purpose"], meta["purpose_src"] = para, n
                break
        except Exception:
            pass
    try:
        with open(files["CHANGELOG.md"], errors="replace") as f:
            for ln in f:
                if ln.startswith("## "):
                    meta["changelog"] = clip(ln[3:], 160)
                    break
    except Exception:
        pass
    try:
        with open(files["OPEN_QUESTIONS.md"], errors="replace") as f:
            body = re.sub(r"<!--.*?-->", "", f.read(), flags=re.S)
        meta["open_questions"] = len(re.findall(r"^## .*\(status:\s*open\)", body, flags=re.M | re.I))
    except Exception:
        pass
    try:
        with open(os.path.join(root, ".git", "config")) as f:
            m = re.search(r'\[remote "origin"\][^\[]*?url\s*=\s*(\S+)', f.read())
        if m:
            url = m.group(1)
            gh = re.search(r"github\.com[:/](.+?)(?:\.git)?$", url)
            meta["remote"] = f"https://github.com/{gh.group(1)}" if gh else url
    except Exception:
        pass
    _meta_cache[root] = (key, meta)
    return meta


def now_utc():
    return time.time()
