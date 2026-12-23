"""Synthetic only. No access to personal telemetry, configuration, or apps."""
import contextlib
import http.client
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import analytics as A
import collector as C
import check_codex
import server

SID = "01945678-abcd-7000-8000-012345678901"
CHILD = "01945678-abcd-7000-8000-012345678902"
CID = "codex-" + SID


def stamp(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace("+00:00", "Z")


def event(kind, **kw):
    return {"type": "event_msg", "payload": {"type": kind, **kw}}


def item(kind, **kw):
    return {"type": "response_item", "payload": {"type": kind, **kw}}


def usage(i, o, cached=0):
    return dict(input_tokens=i, output_tokens=o, cached_input_tokens=cached,
                total_tokens=i + o, reasoning_output_tokens=o // 2)


def count(total, last=None):
    return event("token_count", info=dict(total_token_usage=total, last_token_usage=last,
                                          model_context_window=1000))


class Providers(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.repo = self.root / "Tester's repo"
        (self.repo / ".git").mkdir(parents=True)
        self.codex = self.root / "private-codex"
        self.path = self.codex / "sessions/2026/12/21" / ("rollout-date-" + SID + ".jsonl")
        self.cl = self.root / ".claude"
        self.clfile = self.cl / "projects/test" / (SID + ".jsonl")
        self.cache = self.root / ".cache/index.json"
        self.now = int(time.time())
        # Ignore config.local.json even if the developer has a calibrated dashboard.
        (self.root / "config.json").write_bytes((Path(A.HERE) / "config.json").read_bytes())
        for mock in (patch.dict(os.environ, CODEX_HOME=str(self.codex), AGENT_DASH_CODEX="1"),
                     patch.multiple(C, CLAUDE_DIR=str(self.cl), PROJECTS_DIR=str(self.cl / "projects"),
                                    LIVE_DIR=str(self.cl / "sessions"), HOME=str(self.root),
                                    DESKTOP_GLOB=str(self.root / "desktop/local_*.json")),
                     patch.object(A, "HERE", str(self.root)),
                     patch.object(server, "CACHE", str(self.cache)), patch.object(server, "HUB", None)):
            mock.start()
            self.addCleanup(mock.stop)
        self.hub = server.HUB = server.Hub()

    def append(self, *records, path=None):
        path = path or self.path
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("ab") as f:
            for r in records:
                f.write(r if isinstance(r, bytes) else
                        (json.dumps({"timestamp": stamp(self.now - 10), **r}) + "\n").encode())

    def meta(self, sid=SID, **kw):
        return {"type": "session_meta", "payload": dict(id=sid, cwd=str(self.repo),
                git={"branch": "test"}, base_instructions="SECRET", **kw)}

    def seed(self, model="gpt-test"):
        self.append(self.meta(), event("task_started"), {"type": "turn_context",
                    "payload": {"model": model, "effort": "high"}}, event("user_message", message="Check tests"))

    def claude(self):
        msg = {"type": "assistant", "sessionId": SID, "cwd": str(self.repo),
               "message": {"model": "claude-fable-5-2", "id": "msg1",
                           "usage": {"input_tokens": 100, "output_tokens": 10},
                           "content": [{"type": "text", "text": "Claude reply"}]}}
        self.append({"type": "assistant", "message": "bad"}, msg, msg, path=self.clfile)
        self.append({"sessionId": SID, "pid": os.getpid(), "status": "busy"},
                    path=self.cl / "sessions/123.json")
        self.append({"cliSessionId": SID, "sessionId": "local_test", "title": "Claude title"},
                    path=self.root / "desktop/local_test.json")

    def state(self):
        return self.hub.get_state(force=True)

    def session(self, sid=CID):
        return next(s for s in self.state()["sessions"] if s["id"] == sid)

    def test_claude_only_background_and_workflow(self):
        self.claude()
        self.append({"type": "user", "toolUseResult": {"backgroundTaskId": "run-1"}}, path=self.clfile)
        self.append({"type": "user", "message": {"content": "task"}},
                    path=self.clfile.parent / SID / "subagents/workflows/wf_x/agent-1.jsonl")
        s = self.session(SID)
        self.assertEqual((s["tokens"], s["subagents_running"], s["bg_tasks"][0]["id"]), (110, 1, "run-1"))
        self.assertEqual(s["ctx_window"], 400000)
        self.assertAlmostEqual(s["cost"], .0012)
        self.assertEqual(server.session_detail(SID)["timeline"][0]["text"], "Claude reply")
        self.append({"type": "queue-operation", "content": "<task-notification><task-id>run-1</task-id>"},
                    path=self.clfile)
        self.assertEqual(self.session(SID)["bg_tasks"], [])

    def test_same_uuid_isolation_and_plan(self):
        self.claude()
        before = self.state()
        self.seed("claude-fable-5-2")  # provider, never model spelling, controls plan and pricing
        self.append(count(usage(500, 100), usage(200, 25)))
        both = self.state()
        self.assertEqual(before["usage"], both["usage"])
        self.assertEqual(before["daily"], both["daily"])
        self.assertEqual(len(both["sessions"]), 2)
        self.assertEqual(both["projects"][0]["tokens_30d"], 710)
        self.assertAlmostEqual(both["projects"][0]["cost_30d"], .0012)
        self.assertEqual(len(both["breakdowns"]["all"]["models"]), 2)
        self.assertEqual(self.session(SID)["local_id"], "local_test")
        s = self.session()
        self.assertEqual((s["title"], s["branch"], s["effort"]), ("Check tests", "test", "high"))
        self.assertIsNone(s["local_id"])
        self.assertIsNone(s["cost"])
        self.assertEqual(s["bg_tasks"], [])
        self.assertAlmostEqual(A.calibrate(self.hub.index, self.hub.cfg, "five_hour", 10), .012)

    def test_incremental_restart_and_snapshots(self):
        self.seed()
        total = usage(100, 20, 60)
        self.append(count(total, total), count(total, total))
        self.assertEqual(self.session()["tokens"], 120)
        self.hub = server.HUB = server.Hub()
        self.assertEqual(self.hub.index.refresh(), 0)
        self.append(count(total), event("token_count", info=None),
                    {"type": "token_usage_record", "payload": dict(thread_id=SID, usage=usage(70, 40, 20),
                       thread_token_usage=usage(180, 60, 80))},
                    count(usage(180, 60, 80), usage(70, 40, 20)))
        s = self.session()
        self.assertEqual((s["tokens"], s["out_tokens"], s["ctx_pct"]), (240, 60, 11))
        self.assertEqual([r[2:5] for r in self.hub.index.records[str(self.path)]["events"]],
                         [[40, 20, 60], [60, 40, 20]])
        self.assertEqual([v for _, v in server.session_detail(CID)["ctx_series"]], [120, 110])
        self.assertEqual(self.state()["usage"]["windows"][0]["start"], None)
        with self.assertRaises(ValueError):
            A.calibrate(self.hub.index, self.hub.cfg, "five_hour", 10)
        self.append(count(usage(0, 0)), count(usage(20, 10)))
        self.assertEqual(self.session()["tokens"], 270)

    def test_replayed_snapshot_does_not_rewind_usage(self):
        self.seed()
        older, newer = usage(100, 10), usage(200, 20)
        self.append(count(older, older), count(newer, usage(90, 10)), count(older, older))
        self.assertEqual(self.session()["ctx_tokens"], 100)
        self.hub = server.HUB = server.Hub()
        self.append(count(newer, usage(90, 10)))
        self.assertEqual(self.session()["tokens"], 220)
        self.append(count(usage(210, 30)))
        self.assertEqual(self.session()["tokens"], 240)

    def test_partial_corrupt_rotate_and_remove(self):
        self.seed()
        row = json.dumps(dict(event("turn_complete"), timestamp=stamp(self.now))).encode()
        self.append(b'bad\n[]\n{"type":"event_msg","payload":42}\n', count(usage(-5, 3)),
                    count({"input_tokens": 100, "output_tokens": "oops"}), item("function_call", name=[]), row[:-2])
        self.assertEqual(self.session()["status"], "busy")
        self.assertEqual(self.hub.index.refresh(), 0)
        self.append(row[-2:] + b"\n")
        self.assertEqual(self.session()["status"], "idle")
        self.path.write_bytes(b"")
        self.assertEqual(self.state()["sessions"], [])
        self.seed()
        self.assertEqual(self.session()["human_turns"], 1)
        other = self.path.with_suffix(".tmp")
        self.append(self.meta(), event("user_message", message="New" * 500), path=other)
        other.replace(self.path)
        self.assertTrue(self.session()["title"].startswith("New"))
        self.path.write_bytes(b"")
        self.append(self.meta(), event("user_message", message="Rewritten" * 500))
        self.assertTrue(self.session()["title"].startswith("Rewritten"))
        self.path.unlink()
        self.assertEqual(self.state()["sessions"], [])

    def test_sanitized_timeline(self):
        self.seed()
        call = item("function_call", name="exec_command", arguments="SECRET", call_id="call-1")
        self.append(item("message", role="user", content=[dict(type="input_text", text="Check tests")]),
                    item("message", role="developer", content=[dict(type="input_text", text="SECRET")]),
                    item("reasoning", summary="SECRET"), item("function_call_output", output="SECRET"),
                    event("agent_message", message="I will check"), call, call,
                    item("message", role="assistant", content=[dict(type="output_text", text="I will check")]))
        self.assertEqual(self.session()["last_activity"]["text"], "exec_command")
        detail = server.session_detail(CID)
        self.assertEqual(detail["tools"], [("exec_command", 1)])
        self.assertEqual([x["kind"] for x in detail["timeline"]], ["prompt", "text", "tool"])
        self.assertNotIn("SECRET", self.cache.read_text() + json.dumps([detail, self.state()]))
        self.assertEqual(self.cache.stat().st_mode & 0o077, 0)

    def test_lifecycle(self):
        self.seed()
        self.append(item("function_call", name="request_user_input", call_id="ask"))
        self.assertTrue(self.session()["needs_action"])
        self.append(item("function_call_output", call_id="ask"))
        self.assertIsNone(self.session()["needs_action"])
        self.append(event("turn_aborted"))
        self.assertEqual(self.session()["status"], "idle")
        with patch("time.time", return_value=self.now + 301):
            self.assertEqual(self.session()["status"], "closed")
        self.append(event("turn_started"), item("custom_tool_call", name="apply_patch"))
        self.assertEqual(self.session()["status"], "busy")
        with patch("time.time", return_value=self.now + 901):
            self.assertEqual(self.session()["status"], "closed")

    def test_explicit_subagent(self):
        self.seed()
        child = self.path.with_name("rollout-child.jsonl")
        source = {"subagent": {"thread_spawn": {"parent_thread_id": SID, "agent_role": "reviewer"}}}
        self.append(self.meta(CHILD, source=source), event("task_started"), count(usage(30, 10)), path=child)
        s = self.session()
        self.assertEqual(s["subagents_live"][0]["type"], "reviewer")
        self.assertEqual(len(self.state()["sessions"]), 1)
        self.assertEqual(server.session_detail(CID)["subagents"][0]["tokens"], 40)
        model = self.state()["breakdowns"]["all"]["models"][0]
        self.assertEqual((model["sub_tokens"], model["cost"]), (40, None))
        self.append(event("task_complete"), path=child)
        self.assertEqual(self.session()["subagents_running"], 0)

    def test_archive_opt_out_and_unrelated_files(self):
        self.seed()
        self.append(count(usage(55, 5)))
        archive = self.codex / "archived_sessions/rollout-old.jsonl"
        archive.parent.mkdir()
        archive.write_bytes(self.path.read_bytes())
        self.append(self.meta(CHILD), event("task_started"), path=self.codex / "sessions/history.jsonl")
        (self.path.parent / "rollout-link.jsonl").symlink_to(self.codex / "sessions/history.jsonl")
        self.assertEqual(len(self.state()["sessions"]), 1)
        self.assertEqual(self.state()["projects"][0]["tokens_30d"], 60)
        self.path.unlink()
        self.assertTrue(self.session()["archived"])
        self.assertEqual(self.session()["status"], "closed")
        with patch.dict(os.environ, AGENT_DASH_CODEX="0"):
            self.assertEqual(self.state()["sessions"], [])
            self.assertEqual(self.hub.index.files, {})

    def test_latest_rollout_diagnostic(self):
        self.seed()
        self.append(count(usage(123, 7, 90)))
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.addCleanup(httpd.server_close)
        threading.Thread(target=httpd.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(httpd.shutdown)
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            self.assertEqual(check_codex.check(httpd.server_port), 0)
            self.append(count(usage(200, 14)))
            self.assertEqual(check_codex.check(httpd.server_port), 2)  # API cached, file advanced
        for private in (SID, "Check tests", "SECRET", str(self.root)):
            self.assertNotIn(private, log.getvalue())

    def test_previous_cache_and_no_sources(self):
        self.cache.parent.mkdir()
        self.cache.write_text('{"version":6,"files":{"old":{}}}')
        self.hub = server.HUB = server.Hub()
        self.assertEqual(self.state()["sessions"], [])
        self.seed()
        self.assertEqual(self.session()["status"], "busy")
        self.assertIsNone(self.session()["ctx_pct"])

    def test_response_only_and_late_usage(self):
        self.append(self.meta(), item("message", role="user", content=[
            dict(type="input_text", text="# AGENTS.md instructions for SECRET")]),
            item("message", role="user", content=[dict(type="input_text", text="Hello")]),
            item("message", role="assistant", content=[dict(type="output_text", text="All done")]),
            event("task_complete", last_agent_message="All done"),
            event("token_count", info={"last_token_usage": usage(75, 5)}))
        s = self.session()
        self.assertEqual((s["title"], s["human_turns"], s["status"]), ("Hello", 1, "idle"))
        self.assertEqual(s["tokens"], 0)
        self.assertIsNone(s["ctx_pct"])
        self.assertEqual(server.session_detail(CID)["timeline_total"], 2)
        self.assertNotIn("SECRET", self.cache.read_text())

    def test_http_guards_and_details(self):
        self.seed()
        self.claude()
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.addCleanup(httpd.server_close)
        threading.Thread(target=httpd.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(httpd.shutdown)
        host = "127.0.0.1:%d" % httpd.server_port

        def request(path, body=None, **headers):
            conn = http.client.HTTPConnection(host, timeout=5)
            try:
                conn.request("POST" if body else "GET", path, body, headers)
                res = conn.getresponse()
                return res.status, json.loads(res.read())
            finally:
                conn.close()

        self.assertEqual(request("/api/state", Host="evil.invalid")[0], 403)
        for sid, label in [(SID, "claude"), (CID, "codex")]:
            self.assertEqual(request("/api/session/" + sid)[1]["provider"], label)
        self.assertEqual(request("/api/session/codex-..%2Fauth.json")[0], 400)
        self.assertEqual(request("/api/session/codex-" + CHILD)[0], 404)
        body = json.dumps({"id": CID, "what": "app"})
        origin = {"Origin": "http://" + host}
        with patch.object(server.subprocess, "Popen") as run:
            self.assertEqual(request("/api/open", body, Origin="http://127.0.0.1:1")[0], 403)
            self.assertEqual(request("/api/open", body, **origin, **{"Content-Length": "-1"})[0], 400)
            self.assertEqual(request("/api/open", body, **origin)[0], 400)
            run.assert_not_called()
            self.assertEqual(request("/api/open", body.replace(CID, SID), **origin)[0], 200)
            self.assertEqual(run.call_args[0][0], ["open", "claude://claude.ai/epitaxy/local_test"])


if __name__ == "__main__":
    unittest.main()
