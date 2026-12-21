#!/usr/bin/env python3
"""Agent Dash: local dashboard for Claude Code sessions. Standard library only.

    python3 server.py            # http://127.0.0.1:8765
    python3 server.py --port 9000 --no-browser

Binds to localhost only. Every API request must carry a localhost Host header (blocks
DNS-rebinding reads), and POSTs must come from this page's own origin.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import analytics as A  # noqa: E402
import collector as C  # noqa: E402

STATIC = os.path.join(HERE, "static")
CACHE = os.path.join(HERE, ".cache", "index.json")


class Hub:
    def __init__(self):
        self.lock = threading.Lock()
        self.index = C.Index(CACHE)
        self.state = None
        self.last = 0.0
        self.cfg = A.load_config()

    def get_state(self, force=False):
        with self.lock:
            if force or self.state is None or time.time() - self.last >= self.cfg["refresh_min_seconds"]:
                self.cfg = A.load_config()
                changed = self.index.refresh()
                if changed:
                    self.index.save()
                self.state = A.build_state(self.index, self.cfg)
                self.last = time.time()
            return self.state


HUB: Hub | None = None
UUID_RE = re.compile(r"^[0-9a-f-]{36}$")


def session_detail(sid):
    """Timeline for one session, parsed on demand from its transcript."""
    # Snapshot everything needed from the index under the lock (refresh() mutates it in place);
    # the slow transcript parse below runs outside it.
    with HUB.lock:
        path = None
        for p, e in HUB.index.files.items():
            if e["agg"]["kind"] == "main" and (e["agg"]["sid"] == sid or os.path.basename(p) == sid + ".jsonl"):
                path = p
                break
        if not path:
            return None
        agg = HUB.index.files[path]["agg"]
        cfg = HUB.cfg
        ctx = [[e[0], A.ctx_tokens(e)] for e in agg["events"] if not e[7]]
        subs = [
            {"type": m.get("agentType") or ("workflow-agent" if m.get("_workflow") else "unknown"),
             "desc": m.get("description"), "finished": m.get("finished"), "workflow": m.get("_workflow"),
             "model": (a["events"][-1][1] if a["events"] else m.get("pickedEffortModel")),
             "cost": sum(A.event_cost(e, cfg) for e in a["events"]),
             "tokens": sum(A.tok_total(e) for e in a["events"]),
             "first_ts": a["first_ts"], "last_ts": a["last_ts"], "last_activity": a["last_activity"]}
            for _, parent, m, a in HUB.index.subs() if parent == sid
        ]
        tools = sorted(agg["tools"].items(), key=lambda kv: -kv[1])
        skills = sorted(agg["skills"].items(), key=lambda kv: -kv[1])
    items = []
    seen_text = set()
    try:
        f = open(path, "rb")
    except OSError:
        return None
    with f:
        for line in f:
            if any(m in line[:120] for m in C.SKIP_MARKERS):
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            if not C.line_ok(d):
                continue
            t = d.get("type")
            ts = C.parse_ts(d.get("timestamp"))
            if t == "user" and not d.get("isMeta") and not d.get("isSidechain"):
                txt = C.human_text((d.get("message") or {}).get("content"))
                if txt:
                    items.append({"ts": ts, "kind": "prompt", "text": C.clip(txt, 600)})
            elif t == "assistant" and not d.get("isSidechain"):
                for c in (d.get("message") or {}).get("content") or []:
                    if not isinstance(c, dict):
                        continue
                    if c.get("type") == "text" and c.get("text", "").strip():
                        key = c["text"][:200]
                        if key in seen_text:
                            continue
                        seen_text.add(key)
                        items.append({"ts": ts, "kind": "text", "text": C.clip(c["text"], 600)})
                    elif c.get("type") == "tool_use":
                        name = c.get("name") or "?"
                        kind = "agent" if name in ("Agent", "Task") else "tool"
                        items.append({"ts": ts, "kind": kind, "text": C.tool_brief(name, c.get("input") or {})})
            elif t == "system" and d.get("subtype") in ("compact_boundary", "away_summary"):
                items.append({"ts": ts, "kind": d["subtype"], "text": C.clip(d.get("content") or "context compacted", 400)})
    subs.sort(key=lambda s: s["first_ts"] or 0, reverse=True)
    return {
        "id": sid, "path": path, "timeline": items[-150:], "timeline_total": len(items),
        "ctx_series": ctx[-400:], "subagents": subs,
        "tools": tools,
        "skills": skills,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "AgentDash/1.0"

    def log_message(self, fmt, *args):
        if os.environ.get("AGENT_DASH_VERBOSE"):
            super().log_message(fmt, *args)

    # ---- guards ----
    def _host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost", "[::1]")

    def _origin_ok(self):
        origin = self.headers.get("Origin")
        if not origin:
            return False
        o = urlparse(origin)
        # same origin as this page: http scheme and host:port identical to the Host header
        return o.scheme == "http" and o.netloc == (self.headers.get("Host") or "")

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    # ---- routes ----
    def do_GET(self):
        if not self._host_ok():
            return self._send(403, {"error": "bad host"})
        path = urlparse(self.path).path
        if path == "/api/state":
            return self._send(200, HUB.get_state())
        if path.startswith("/api/session/"):
            sid = path.rsplit("/", 1)[-1]
            if not UUID_RE.match(sid):
                return self._send(400, {"error": "bad id"})
            HUB.get_state()
            d = session_detail(sid)
            return self._send(200, d) if d else self._send(404, {"error": "not found"})
        if path == "/" or path == "/index.html":
            path = "/index.html"
        fp = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not fp.startswith(STATIC + os.sep) or not os.path.isfile(fp):
            return self._send(404, {"error": "not found"})
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
                 ".svg": "image/svg+xml"}.get(os.path.splitext(fp)[1], "application/octet-stream")
        with open(fp, "rb") as f:
            self._send(200, f.read(), ctype)

    def do_POST(self):
        if not self._host_ok() or not self._origin_ok():
            return self._send(403, {"error": "forbidden"})
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n < 0:
                raise ValueError("negative Content-Length")
            body = json.loads(self.rfile.read(min(n, 65536)) or b"{}")
        except Exception:
            return self._send(400, {"error": "bad json"})
        path = urlparse(self.path).path
        state = HUB.get_state()
        known = {s["id"]: s for s in state["sessions"]}

        if path == "/api/open":
            # Only ever opens a claude:// link or folder that belongs to a known session.
            s = known.get(body.get("id"))
            if not s:
                return self._send(404, {"error": "unknown session"})
            what = body.get("what")
            if what == "app" and s.get("local_id"):
                target = f"claude://claude.ai/epitaxy/{s['local_id']}"
            elif what == "folder" and s.get("cwd") and os.path.isdir(s["cwd"]):
                target = s["cwd"]
            else:
                return self._send(400, {"error": "nothing to open"})
            subprocess.Popen(["open", target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return self._send(200, {"ok": True})

        if path == "/api/calibrate":
            key = body.get("window")
            if key not in ("five_hour", "weekly", "weekly_fable"):
                return self._send(400, {"error": "bad window"})
            try:
                pct = float(body.get("pct"))
                with HUB.lock:
                    cap = A.calibrate(HUB.index, A.load_config(), key, pct)
            except (TypeError, ValueError) as e:
                return self._send(400, {"error": str(e)})
            HUB.get_state(force=True)
            return self._send(200, {"ok": True, "cap_cost": cap})

        if path == "/api/pin":
            root = body.get("root")
            if root not in {p["root"] for p in state["projects"]}:
                return self._send(404, {"error": "unknown project"})
            cfg = A.load_config()
            pins = list(cfg.get("pinned_projects") or [])
            if root in pins:
                pins.remove(root)
            else:
                pins.append(root)
            A.save_local({"pinned_projects": pins})
            HUB.get_state(force=True)
            return self._send(200, {"ok": True, "pinned": root in pins})

        return self._send(404, {"error": "not found"})


def main():
    global HUB
    cfg = A.load_config()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=cfg["port"])
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    HUB = Hub()
    t = time.time()
    HUB.get_state(force=True)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Agent Dash: indexed {len(HUB.index.files)} transcripts in {time.time() - t:.1f}s -> {url}")
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
