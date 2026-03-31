# Changelog

## 0.1.0 — 2026-03-30

### Initial release

**Multi-account switching**
- `rana switch claude` — auto-picks the account with most budget headroom via scheduler daemon
- `rana switch claude --force` — interactive selector with budget bars, inline add/delete
- Each account gets an isolated profile dir at `~/.rana/profiles/<name>/`
- `claude auth login` integration: rana prints the exact command to run, waits for credentials, validates `.credentials.json`
- `--dangerously-skip-permissions` applied automatically on launch

**Agent monitoring**
- `rana agent list` — tree view of all active Claude Code sessions (reads `~/.claude/projects/**/*.jsonl` directly, no API)
- `rana agent tasks` — shared task board across sessions
- `rana agent log <role>` — live-tail summarized log with READ / WRITE / MESSAGE / BLOCKED labels
- `rana agent status <role>` — full detail card: model, tokens, cost, current task
- `rana agent watch` — compact 2s-refresh team view for a side pane
- Phantom sessions filtered: queue-operation-only files are skipped

**Usage tracking (local-first)**
- Reads JSONL files directly — no API calls, works offline
- 5-hour sliding billing window (the window developers actually care about for session planning)
- Monthly budget tracking per account with progress bars
- Per-model pricing: Opus 4, Sonnet 4, Haiku 4 (with cache write/read rates)
- SQLite persistence at `~/.rana/usage.db`
- Scheduler daemon polls every 5 minutes, ranks accounts by remaining headroom

**Web dashboard** (`rana dash`)
- Runs as a background daemon — returns prompt immediately
- Four panels: Agent Tree, Task Board, Log Feed, Agent Detail
- Always-visible usage strip: monthly progress bar + 5-hour window cost + minutes until reset
- Live updates via WebSocket, 5s heartbeat fallback
- `rana dash --stop` to kill the daemon
- `rana dash --export` to dump usage CSV

**CLI polish**
- Frog ASCII banner with orange→yellow→green gradient (shown once per session)
- `rana docs` — full in-terminal reference
- `rana help <command>` — per-command detailed help
- All errors: what happened, why, what to do — no stack traces
- Account files stored at `chmod 600`
