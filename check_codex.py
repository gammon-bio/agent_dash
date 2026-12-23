#!/usr/bin/env python3
"""Compare a recent plaintext Codex rollout with the dashboard on loopback.

Read-only. Prints counts and flags only. No proxy, redirects, prompts, paths or IDs.
"""
from __future__ import annotations

import argparse
import http.client
import json
import sys

from codex_adapter import CodexAdapter


def get(port, route):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        conn.request("GET", route)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("unexpected HTTP status")
        return json.loads(response.read())
    finally:
        conn.close()


def last_total(path):
    """Independent cross-check against the latest logged cumulative input + output."""
    result = None
    with open(path, "rb") as f:
        for line in f:
            if not line.endswith(b"\n"):
                continue
            try:
                d = json.loads(line)
                p = d["payload"]
                if d["type"] == "event_msg" and p["type"] == "token_count":
                    totals = p["info"]["total_token_usage"]
                elif d["type"] == "token_usage_record":
                    totals = p["thread_token_usage"]
                else:
                    continue
                i, o = totals["input_tokens"], totals["output_tokens"]
                if type(i) is int and type(o) is int and min(i, o) >= 0:
                    result = i + o
            except (ValueError, TypeError, KeyError, RecursionError):
                continue
    return result


def check(port):
    paths = {p for p, _, archived in CodexAdapter.discover() if not archived}
    state = get(port, "/api/state")
    rows = [s for s in state["sessions"] if s.get("provider") == "codex" and not s["archived"]]
    print("Active-directory rollouts", len(paths), " | Indexed main threads", len(rows))
    if not rows or not paths:
        print("No match. Check CODEX_HOME, opt-out and local plaintext rollout availability.")
        return 1
    s = max(rows, key=lambda row: row["last_ts"] or 0)
    detail = get(port, "/api/session/" + s["id"])
    if detail.get("provider") != "codex" or detail["id"] != s["id"] or detail["path"] not in paths:
        print("Session source mismatch. Check the port and CODEX_HOME of both processes.")
        return 1
    total = last_total(detail["path"])
    print("Latest status", s["status"], "| Has model", bool(s["model"]), "| Has context", bool(s["ctx_window"]))
    print("Prompts", s["human_turns"], "| Timeline items", detail["timeline_total"], "| Tools", len(detail["tools"]))
    print("Dashboard tokens", s["tokens"], "| Latest cumulative tokens", total)
    if total is None or total != s["tokens"]:
        print("Inconclusive. Retry after a completed turn and refresh. Resets can change this comparison.")
        return 2
    print("Matched the latest indexed main thread and cumulative token count.")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8799)
    args = parser.parse_args()
    try:
        sys.exit(check(args.port))
    except (OSError, http.client.HTTPException, ValueError, TypeError, KeyError, OverflowError):
        sys.exit("Could not compare the local dashboard and rollout. Check the port and retry after a refresh.")
