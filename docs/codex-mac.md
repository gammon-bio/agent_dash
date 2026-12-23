# Validate Agent Dash on your Mac

## 1. Run the synthetic tests

Start from an Agent Dash checkout containing the Codex adapter. To keep your existing configuration and cache untouched, you can run the tests and local server in a separate worktree.

```bash
git worktree add --detach ../agent-dash-validation HEAD
cd ../agent-dash-validation
python3 -m unittest discover -s tests -v
```

The tests use temporary synthetic homes and ephemeral loopback ports. If you have Node, run `node tests/floor.cjs` for the optional layout and action checks. Node is unnecessary for the dashboard. The test worktree uses the default pricing and settings. It will lack your existing pins and calibration.

## 2. Choose your data scope

The default includes **all readable plaintext rollouts under one Codex home**, including archives. If work and personal sessions share that directory, both may appear. There is no account filter. The server reads session files without altering them. Its ignored `.cache/index.json` contains private paths, prompt and reply excerpts, and normalized activity. Anyone who can reach the loopback API on this Mac can read dashboard data. Keep the worktree off shared drives and do not forward the port or share raw payloads.

In Terminal, check the number of available local files without printing their names.

```bash
home="${CODEX_HOME:-$HOME/.codex}"
find "$home/sessions" "$home/archived_sessions" -type f -name 'rollout-*.jsonl' 2>/dev/null | wc -l
```

If you use a custom location, export `CODEX_HOME` with its absolute path in **both** dashboard and checker terminals. Choose a separate home containing only approved rollouts if you want isolation. To run Claude alone, use `AGENT_DASH_CODEX=0 ./run.sh --port 8799 --no-browser`.

## 3. Check a real turn

1. In the test worktree, start `./run.sh --port 8799 --no-browser`. Open [the local dashboard](http://127.0.0.1:8799/). The first index rebuilds the old cache format. Allow extra time for large histories.
2. Start a fresh local Codex CLI or desktop conversation in a disposable repo. Try “Agent Dash smoke test. Run pwd, then run sleep 20, then summarize. Do not edit files.” Use a fresh thread so previous activity and historical resets do not affect the comparison.
3. Check **Overview** and **Lab floor** while the command runs. Allow a five-second poll and any client write delay. An active shell call should appear at the Sequencer if flushed while running. A patch call belongs at the Bench. A short turn may finish before the next refresh. Click the unit to verify the correct drawer, project, model if present, prompt and tool name. The Codex action copies a CLI resume command. It never executes one. Check that the UUID has no dashboard prefix and that no Claude app button appears.
4. After completion, expect idle in B1 for about five minutes, then closed in **Sessions → All**. Busy threads without an end event age out after 15 minutes of silence. Those defaults are configurable with `codex_idle_seconds` and `codex_busy_seconds`. Waiting for an explicit `request_user_input` tool routes to the airlock. Background runs still use Claude's existing task IDs.
5. After one more poll, run the command below in a second terminal from the test worktree. It only reads the local API and local rollout files.

```bash
python3 check_codex.py --port 8799
```

A match means the newest indexed, non-archived main thread resolves to a file in the chosen home and its main-loop token total matches the last logged cumulative input plus output. Confirm your unique prompt in the UI as well. A match alone cannot prove that every session was found. The checker prints counts and flags without paths, prompts, IDs or tool material.

6. With no new activity, run the check twice and again after restarting the test server. Totals should remain stable. Resume the same thread, submit another short turn, and check that the same session updates. Keep a Claude Code session open alongside it. Verify Claude Open, details, model estimates and the Lab Floor still work. Codex usage must leave Claude's plan estimates unchanged unless Claude itself is active or its windows roll over.

## If results differ

- **No local files or no row** — Check the selected home, client profile, file permissions, opt-out setting and archive filter. Try a fresh CLI turn. Cloud-only, ephemeral, compressed `.jsonl.zst` and unrecognized formats are outside this adapter. A valid `session_meta.payload.id` UUID is required. It never reads auth, SQLite databases or the global prompt history.
- **Different counts** — Wait for the writer and dashboard to finish, then retry. Counter resets, inherited fork history and multiple physical rollouts can make older threads ambiguous. One active rollout per UUID wins over archives, then the latest timestamp wins. An explicit zero counter resets the baseline. Lower nonzero snapshots are ignored as possible replays, which can undercount a real reset without a zero marker. Per-response snapshots without cumulative counters can populate context but add no usage. Cached input and reasoning are already included. The context figure uses the last reported input plus output and window, which may differ from the client's usable-context meter.
- **Activity looks stale** — Status comes from logged events and recency. A quiet command may age out. A completed thread can remain visible briefly after the app quits. The dashboard does not inspect Codex processes or infer background jobs from arbitrary shell output.
- **Troubleshooting privately** — Keep raw transcripts, API responses and the cache local. For a bug report use synthetic examples, the client version and checker counts.

## Clean up

Stop the server with Control-C. To return to Claude-only monitoring, restart with `AGENT_DASH_CODEX=0`. This also drops previously indexed Codex records from the dashboard cache on refresh. If you created the optional test worktree, review `git status --short` there before removing it from your original checkout with `git worktree remove ../agent-dash-validation`. Removing the worktree also removes its ignored cache and local overrides.
