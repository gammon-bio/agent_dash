# Agent Dash

A local dashboard for every Claude Code session on this Mac: what each one is doing, which repo it's in and what that repo is for, context and token use, plan-limit estimates, main projects, and which models and subagents get used most. Each session has a button that opens it in the Claude desktop app.

![Lab floor demo: two sessions orchestrating subagents across the planning deck and worker floor](docs/lab-floor-demo.gif)

*The Lab floor tab during a live review: sessions on the planning deck hand work to subagents on the worker floor. Hovering a unit shows what it is doing. The three waiting-session cards are blurred in this clip.*

Python 3 standard library only: nothing to install, no environment changes. It reads Claude Code's local files and never writes to them.

## Run

```bash
./run.sh
```

This opens http://127.0.0.1:8765. Use `./run.sh --port 9000` for another port, or `--no-browser` to skip opening a tab. The page refreshes every 5 seconds. A refresh parses only bytes appended since the last one, and the index is cached in `.cache/`, so restarts are instant. The first full index of about 0.5 GB of transcripts takes around 1 second.

## What's on it

| Tab | Shows |
|---|---|
| **Overview** | Usage-limit cards (5-hour block, weekly, weekly Fable, burn rate); counts of open, working and waiting-on-you sessions; one card per open session (status, what it's doing, your last prompt, context bar, cost, subagents, Open / Folder / Details); 30-day usage by model and active hours; main-project strip |
| **Sessions** | Every session on record, filterable (live / 24h / 7d / 30d / all, search, archived) and sortable. Click a title for the detail drawer: context over time, subagents, tools, and a timeline of prompts, replies and tool calls |
| **Projects** | Sessions grouped by git repo (worktrees fold into their parent). Main projects get a card with the README/CLAUDE.md purpose, latest CHANGELOG heading, open-question count from `OPEN_QUESTIONS.md`, active hours and cost over 7/30 days, models, subagents, skills, and live/recent sessions. ★ pins a project |
| **Models & agents** | By time range: cost and tokens per model (main loop vs subagents), subagent runs by agent type, top tools, top skills |
| **Lab floor** | A live isometric map of every open session, placed by what it is doing: the planning deck (delegating or thinking), the worker floor (running its own tools, plus every subagent), the run bay (idle with a background command still open), the airlock (waiting on you), and a B1 basement strip for idle sessions (click the strip to open it). Hover a unit for its card, or switch **Labels** to keep cards on; click a unit for the detail drawer |

## Where the data comes from

| Source | Used for |
|---|---|
| `~/.claude/projects/*/<session>.jsonl` | prompts, replies, tool calls, token usage, branch, PR links, recaps |
| `~/.claude/projects/*/<session>/subagents/**/agent-*.jsonl` + `.meta.json` | subagent type, model, description, tokens |
| `~/.claude/sessions/<pid>.json` | which sessions have a running process, busy vs idle |
| `~/Library/Application Support/Claude/claude-code-sessions/…/local_*.json` | desktop titles, archive state, the app's status line / needs-you flag / wrap-up, and the `local_…` id behind the **Open ↗** link (`claude://claude.ai/epitaxy/<id>`) |
| `~/.claude/settings.json` | per-model context window (`modelSettings.<model>.autoCompactWindow`) |
| each repo's `README.md`, `CLAUDE.md`, `CHANGELOG.md`, `OPEN_QUESTIONS.md`, `.git/config` | project purpose, latest change, open questions, GitHub link |

History only goes back as far as Claude Code keeps transcripts.

## How the numbers are computed, and their limits

- **Tokens** are counted once per API message. Claude Code writes one transcript record per content block, each repeating the same `usage`, so counting records would roughly double the totals. All 27,389 records checked on 2026-11-07 carried a message id.
- **Context** is input + cache-read + cache-write tokens of the session's latest main-loop call. Checked against the app's own context meter: 52% vs 52%.
- **API $ est.** weights tokens by API list price (`config.json`; cache reads 0.1×, cache writes 1.25×/2× input). It shows relative weight across models and projects. It is not what the Max plan charges. Models with no listed price (older ones such as `claude-opus-5`) use their family's current price, and the page lists which ones.
- **Plan limits are estimates.** Anthropic doesn't write limit percentages locally, and this dashboard deliberately doesn't read your login token to ask for them. It sums API-equivalent usage in each window and divides by a cap you calibrate once: type the percentages from the app's usage card into the **calibrate** form. Known gaps:
  - usage from claude.ai chat, the phone, other machines and cloud sessions isn't in local transcripts, so the estimate runs low if you use those (on 2026-11-07, Fable was at 5% weekly with zero Fable usage on this Mac);
  - the 5-hour block start is a guess (first local message, floored to the hour), so its reset time can be off by tens of minutes;
  - treating plan usage as cost-weighted is an assumption. One check so far: calibrated at 21:27 UTC, the estimate read 34% (5-hour) and 18% (weekly) at 21:48, and the app read 34% and 18%. Re-calibrate whenever it drifts.
- **Active time** is the sum of gaps between consecutive assistant messages, with any gap over 5 minutes counted as idle. Overlapping sessions in one project are merged, not added. Desktop sessions don't write `turn_duration` records, so those can't be used.
- **"Subagents running"** is a heuristic: a subagent with no `finished` flag and a message in the last 2 minutes.
- **Open background runs** (the Lab floor run bay, `bg_tasks` in `/api/state`) are also a heuristic: a run starts at a tool result carrying a background task id and ends when that id shows up in a completion notification or a stop call. A run that never sends one, such as a session killed mid-run, is dropped after `bg_task_max_age_seconds` (24 hours by default).

## Config

`config.json` holds the defaults (port, prices, weekly reset time, how many main projects to show). Personal overrides go in `config.local.json`, which is gitignored and written by the calibrate form and the ★ button. Keys:

```json
{
  "pinned_projects": ["/Users/you/workflows/scheduler"],
  "hidden_projects": ["/Users/you"],
  "main_projects_count": 6,
  "context_windows": {"claude-sonnet-5-5": 400000}
}
```

## Safety

- Listens on `127.0.0.1` only. API requests with a non-localhost `Host` header get 403, which blocks DNS-rebinding reads. POSTs must come from the page's own origin.
- The only actions are `open claude://claude.ai/epitaxy/<id>` and `open <folder>`, and only for ids and folders of sessions the dashboard already knows about. It never reads credentials and never sends data off the machine.
