#!/usr/bin/env node
/**
 * gen-docs.mjs
 *
 * Generates docs/REFERENCE.md from TypeScript source files.
 * Run via: npm run gen-docs
 *
 * The script walks src/, extracts exported symbols (interfaces, types,
 * functions, constants), and writes a structured reference document.
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'fs'
import { join, relative, dirname, basename } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const SRC  = join(ROOT, 'src')
const OUT  = join(ROOT, 'docs', 'REFERENCE.md')
const pkg  = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

// ---------------------------------------------------------------------------
// File walker
// ---------------------------------------------------------------------------

function walkTs(dir) {
  const results = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      results.push(...walkTs(full))
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      results.push(full)
    }
  }
  return results
}

// ---------------------------------------------------------------------------
// TypeScript export extractor
// ---------------------------------------------------------------------------

/**
 * Extract the full block between the first { and its matching }.
 * Returns the content between the braces (exclusive).
 */
function extractBlock(src, startIdx) {
  let depth = 0
  let start = -1
  for (let i = startIdx; i < src.length; i++) {
    if (src[i] === '{') {
      if (start === -1) start = i
      depth++
    } else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(start + 1, i).trim()
    }
  }
  return ''
}

/**
 * Extract everything up to (but not including) the first { or ;
 * Used for function signatures.
 */
function extractSignature(src, startIdx) {
  let result = ''
  let parenDepth = 0
  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i]
    if (ch === '(') parenDepth++
    if (ch === ')') parenDepth--
    if (ch === '{' && parenDepth === 0) break
    if (ch === ';' && parenDepth === 0) break
    result += ch
  }
  return result.trim().replace(/\s+/g, ' ')
}

/**
 * Strip inline comments from a line so signatures render cleanly.
 */
function stripComment(line) {
  return line.replace(/\/\/.*$/, '').trim()
}

/**
 * Parse a TypeScript source file and return extracted exports.
 */
function parseFile(filePath) {
  const src = readFileSync(filePath, 'utf8')
  const relPath = relative(ROOT, filePath).replace(/\\/g, '/')

  const exports = {
    interfaces: [],
    types:      [],
    functions:  [],
    constants:  [],
  }

  // --- Exported interfaces -------------------------------------------------
  const ifaceRe = /export\s+interface\s+(\w+)(?:<[^>]*>)?(?:\s+extends\s+[^{]+)?\s*\{/g
  let m
  while ((m = ifaceRe.exec(src)) !== null) {
    const name    = m[1]
    const body    = extractBlock(src, m.index + m[0].length - 1)
    const fields  = body
      .split('\n')
      .map(l => stripComment(l))
      .filter(l => l.length > 0 && !l.startsWith('//'))
      .map(l => '  ' + l)
    exports.interfaces.push({ name, fields })
  }

  // --- Exported type aliases -----------------------------------------------
  const typeRe = /export\s+type\s+(\w+)(?:<[^>]*>)?\s*=\s*([^;\n]+(?:\n\s*\|[^\n]+)*)/g
  while ((m = typeRe.exec(src)) !== null) {
    const name = m[1]
    const def  = m[2].trim().replace(/\s*\/\/.*$/mg, '').trim()
    exports.types.push({ name, def })
  }

  // --- Exported functions --------------------------------------------------
  const fnRe = /export\s+(async\s+)?function\s+(\w+)\s*(<[^>]*>)?\s*\(/g
  while ((m = fnRe.exec(src)) !== null) {
    const isAsync = !!m[1]
    const name    = m[2]
    const sig     = extractSignature(src, m.index)
      .replace(/^export\s+(async\s+)?/, '')
      .replace(/\s+/g, ' ')
    exports.functions.push({ name, sig, isAsync })
  }

  // --- Exported constants --------------------------------------------------
  const constRe = /export\s+const\s+(\w+)\s*(?::\s*([^=\n]+))?\s*=/g
  while ((m = constRe.exec(src)) !== null) {
    const name    = m[1]
    const typeAnn = m[2] ? m[2].trim() : null
    // Grab the first line of the value
    const afterEq = src.slice(m.index + m[0].length).split('\n')[0].trim()
    const value   = afterEq.replace(/\/\/.*$/, '').replace(/,$/, '').trim()
    // Skip function-valued consts (covered by functions) and large objects
    if (value.startsWith('(') || value.startsWith('async')) continue
    exports.constants.push({ name, typeAnn, value })
  }

  return { relPath, exports }
}

// ---------------------------------------------------------------------------
// Markdown rendering helpers
// ---------------------------------------------------------------------------

function renderInterface(iface) {
  const lines = [
    `#### \`interface ${iface.name}\``,
    '',
    '```typescript',
    `interface ${iface.name} {`,
    ...iface.fields,
    '}',
    '```',
    '',
  ]
  return lines.join('\n')
}

function renderType(t) {
  return [
    `#### \`type ${t.name}\``,
    '',
    '```typescript',
    `type ${t.name} = ${t.def}`,
    '```',
    '',
  ].join('\n')
}

function renderFunction(fn) {
  return [
    `#### \`${fn.sig}\``,
    '',
  ].join('\n')
}

function renderConstant(c) {
  const decl = c.typeAnn
    ? `const ${c.name}: ${c.typeAnn}`
    : `const ${c.name}`
  return [
    `#### \`${decl}\``,
    '',
    c.value.length < 80 ? `Value: \`${c.value}\`` : '',
    '',
  ].join('\n').replace(/\n{3,}/g, '\n\n')
}

function renderModule(parsed) {
  const { relPath, exports } = parsed
  const hasContent =
    exports.interfaces.length > 0 ||
    exports.types.length > 0 ||
    exports.functions.length > 0 ||
    exports.constants.length > 0

  if (!hasContent) return ''

  const lines = [`### \`${relPath}\``, '']

  if (exports.interfaces.length > 0) {
    lines.push('**Interfaces**', '')
    for (const iface of exports.interfaces) {
      lines.push(renderInterface(iface))
    }
  }

  if (exports.types.length > 0) {
    lines.push('**Types**', '')
    for (const t of exports.types) {
      lines.push(renderType(t))
    }
  }

  if (exports.functions.length > 0) {
    lines.push('**Functions**', '')
    for (const fn of exports.functions) {
      lines.push(renderFunction(fn))
    }
  }

  if (exports.constants.length > 0) {
    lines.push('**Constants**', '')
    for (const c of exports.constants) {
      lines.push(renderConstant(c))
    }
  }

  lines.push('---', '')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// File tree renderer
// ---------------------------------------------------------------------------

function renderTree(dir, prefix = '', rootDir = dir) {
  const lines = []
  const entries = readdirSync(dir).filter(e => !['node_modules', 'dist', '.git', '.claude'].includes(e))
  entries.sort((a, b) => {
    const aDir = statSync(join(dir, a)).isDirectory()
    const bDir = statSync(join(dir, b)).isDirectory()
    if (aDir && !bDir) return -1
    if (!aDir && bDir) return 1
    return a.localeCompare(b)
  })
  entries.forEach((entry, i) => {
    const isLast = i === entries.length - 1
    const full   = join(dir, entry)
    const branch = isLast ? '└── ' : '├── '
    const stat   = statSync(full)
    lines.push(`${prefix}${branch}${entry}`)
    if (stat.isDirectory()) {
      const childPrefix = prefix + (isLast ? '    ' : '│   ')
      lines.push(...renderTree(full, childPrefix, rootDir))
    }
  })
  return lines
}

// ---------------------------------------------------------------------------
// Module ordering: entry point first, then commands, then lib, then server
// ---------------------------------------------------------------------------

function moduleOrder(relPath) {
  if (relPath === 'src/index.ts') return 0
  if (relPath.startsWith('src/commands/')) return 1
  if (relPath.startsWith('src/lib/')) return 2
  if (relPath.startsWith('src/server/')) return 3
  return 4
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function generate() {
  const files  = walkTs(SRC).sort((a, b) => {
    const ra = relative(ROOT, a).replace(/\\/g, '/')
    const rb = relative(ROOT, b).replace(/\\/g, '/')
    return moduleOrder(ra) - moduleOrder(rb) || ra.localeCompare(rb)
  })

  const parsed = files.map(parseFile)

  const toc = parsed
    .filter(p => {
      const e = p.exports
      return e.interfaces.length + e.types.length + e.functions.length + e.constants.length > 0
    })
    .map(p => {
      const anchor = p.relPath.replace(/[/.]/g, '-').toLowerCase()
      return `- [\`${p.relPath}\`](#${anchor})`
    })
    .join('\n')

  const moduleSection = parsed.map(renderModule).filter(Boolean).join('\n')

  const treeLines = renderTree(ROOT)
  const tree      = treeLines.join('\n')

  const now = new Date().toISOString()

  const doc = `# rana — Technical Reference

> **Auto-generated.** Do not edit this file manually.
> Run \`npm run gen-docs\` to regenerate, or edit a source file — the hook rebuilds it automatically.
>
> Last updated: \`${now}\`

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Runtime Data Layout](#runtime-data-layout)
- [Environment Variables](#environment-variables)
- [Command Reference](#command-reference)
- [Scheduler](#scheduler)
- [Module Reference](#module-reference)
  ${toc}
- [Build and Development](#build-and-development)

---

## Overview

**${pkg.name}** v${pkg.version} — ${pkg.description}

| Field | Value |
|-------|-------|
| Name | \`${pkg.name}\` |
| Version | \`${pkg.version}\` |
| License | ${pkg.license} |
| Min Node | \`${pkg.engines?.node ?? 'unspecified'}\` |
| Entry point | \`${pkg.bin?.rana ?? 'dist/index.js'}\` |

### Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
${Object.entries(pkg.dependencies ?? {}).map(([k, v]) => `| \`${k}\` | \`${v}\` | — |`).join('\n')}

### Dev Dependencies

| Package | Version |
|---------|---------|
${Object.entries(pkg.devDependencies ?? {}).map(([k, v]) => `| \`${k}\` | \`${v}\` |`).join('\n')}

---

## Architecture

\`\`\`
${pkg.name}/
${tree}
\`\`\`

### Component Overview

| Layer | Path | Responsibility |
|-------|------|---------------|
| Entry point | \`src/index.ts\` | CLI bootstrap, command registration, daemon dispatch |
| Commands | \`src/commands/\` | User-facing subcommands (switch, agent, dash, help) |
| Libraries | \`src/lib/\` | Core logic: accounts, config, scheduler, usage, sessions, summarization |
| Server | \`src/server/\` | Express + WebSocket dashboard, HTML frontend |

### Data Flow

\`\`\`
User invokes rana
        |
        v
  src/index.ts  ──── registers commands ──── starts scheduler daemon
        |
        v
  src/commands/<cmd>.ts
        |
        +──── reads ~/.rana/accounts/        (via src/lib/accounts.ts)
        +──── reads ~/.rana/scheduler-state  (via src/lib/scheduler.ts)
        +──── reads ~/.claude/projects/**/*.jsonl  (via src/lib/usage-reader.ts)
        +──── reads ~/.claude/projects/**/*.jsonl  (via src/lib/session-reader.ts)
        +──── writes ~/.rana/usage.db        (via src/lib/usage-db.ts)
        +──── calls Claude API               (via src/lib/summarizer.ts, optional)
        +──── serves dashboard               (via src/server/index.ts)
\`\`\`

---

## Runtime Data Layout

All runtime data is stored under \`~/.rana/\`.

| Path | Description |
|------|-------------|
| \`~/.rana/\` | Root data directory |
| \`~/.rana/config.json\` | Global rana settings |
| \`~/.rana/accounts/\` | One JSON file per configured account (\`chmod 600\`) |
| \`~/.rana/accounts/<name>.json\` | Single account definition |
| \`~/.rana/usage.db\` | SQLite3 usage history (monthly period aggregates) |
| \`~/.rana/scheduler-state.json\` | Latest scheduler recommendation and usage snapshots |
| \`~/.rana/scheduler.pid\` | PID of the background scheduler daemon |
| \`~/.rana/profiles/\` | rana-managed Claude Code auth profiles |
| \`~/.rana/profiles/<name>/\` | Isolated \`CLAUDE_CONFIG_DIR\` for a managed account |
| \`~/.rana/logs/\` | Summary cache and CSV exports |
| \`~/.rana/logs/summary-cache.json\` | Tool call summaries keyed by SHA-256 hash |
| \`~/.rana/logs/usage-YYYY-MM.csv\` | Monthly usage export |

### Account Schema

\`\`\`json
{
  "name": "personal",
  "tool": "claude",
  "authPath": "/home/user/.claude",
  "profileDir": "/home/user/.rana/profiles/personal",
  "loginType": "claudeai",
  "budgetUsd": 50,
  "createdAt": "2026-01-01T00:00:00.000Z"
}
\`\`\`

\`tool\` is \`"claude"\` or \`"codex"\`. For Codex accounts \`authPath\` holds the OpenAI API key.

### Scheduler State Schema

\`\`\`json
{
  "activeAccount": "personal",
  "reason": "Lowest usage at 31.0%",
  "lastUpdated": "2026-01-01T00:05:00.000Z",
  "usage": {
    "personal": {
      "tokensIn": 123456,
      "tokensOut": 654321,
      "cacheCreationTokens": 0,
      "cacheReadTokens": 0,
      "costUsd": 15.42,
      "budgetUsd": 50,
      "usedPct": 30.84,
      "windowCostUsd": 0.08,
      "windowTokensIn": 1200,
      "windowTokensOut": 3400,
      "windowResetAt": "2026-01-01T05:00:00.000Z",
      "minutesUntilReset": 285,
      "lastUpdated": "2026-01-01T00:05:00.000Z"
    }
  }
}
\`\`\`

### SQLite Schema

\`\`\`sql
CREATE TABLE usage_records (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  account_name TEXT    NOT NULL,
  period       TEXT    NOT NULL,   -- YYYY-MM
  tokens_in    INTEGER DEFAULT 0,
  tokens_out   INTEGER DEFAULT 0,
  cost_usd     REAL    DEFAULT 0,
  recorded_at  TEXT    NOT NULL,
  UNIQUE(account_name, period)
);
CREATE INDEX idx_usage_account ON usage_records(account_name, period);
\`\`\`

### JSONL Session Format

Claude Code writes session data to \`~/.claude/projects/**/*.jsonl\`. rana reads
the \`"assistant"\` type entries:

\`\`\`json
{
  "type": "assistant",
  "timestamp": "2026-01-01T14:22:09Z",
  "sessionId": "abc123",
  "message": {
    "model": "claude-sonnet-4-20250514",
    "usage": {
      "input_tokens": 1234,
      "output_tokens": 5678,
      "cache_creation_input_tokens": 0,
      "cache_read_input_tokens": 0
    }
  }
}
\`\`\`

---

## Environment Variables

| Variable | Effect |
|----------|--------|
| \`ANTHROPIC_API_KEY\` | Enables Claude API summarization in \`rana agent log\`. Without this variable, rule-based summaries are used. |
| \`RANA_BANNER_SHOWN\` | Set to \`1\` to suppress the startup banner. Automatically set by rana after first print in each shell session. |
| \`CLAUDE_CONFIG_DIR\` | Overrides the Claude Code configuration directory. Set by \`rana switch claude\` when the chosen account uses an isolated profile. |
| \`OPENAI_API_KEY\` | OpenAI API key for Codex accounts. Set by \`rana switch codex\` from the account's \`authPath\` field. |

---

## Command Reference

### \`rana switch\`

Selects and activates an AI account. Prints \`export\` statements suitable for \`eval\`.

\`\`\`
rana switch <tool> [--force]

Arguments:
  tool          "claude" or "codex"

Options:
  --force       Open interactive account selector instead of auto-picking
\`\`\`

**Usage:**
\`\`\`bash
# Auto-pick account with lowest budget usage
eval $(rana switch claude)

# Interactive selector
rana switch claude --force

# Codex
eval $(rana switch codex)
\`\`\`

**Auto-pick logic:** Reads \`~/.rana/scheduler-state.json\` and selects the account
recorded as \`activeAccount\`. Falls back to the first account if no state exists.

**First run:** When no accounts are configured, the setup wizard launches automatically.

**Interactive selector columns:**

| Column | Description |
|--------|-------------|
| Name | Account name |
| Tool | \`Claude Code\` or \`Codex\` |
| Budget bar | Visual 5-segment ASCII bar |
| % | \`costUsd / budgetUsd * 100\` |
| Cost | \`$used/$total\` |
| Tag | \`recommended\` if this is the scheduler's choice |

---

### \`rana agent\`

Reads and displays Claude Code agent sessions from \`~/.claude/projects/\`.

\`\`\`
rana agent <subcommand> [options]

Subcommands:
  list                   Tree view of all agents active in the last 24 hours
  tasks                  Shared task board across all sessions
  log <role>             Live-tail the summarized log for a named agent
  status <role>          Full detail card for a named agent
  watch                  Compact team view, auto-refreshes every 2 seconds

Options (log):
  --last <n>             Print N most recent entries and exit
  --raw                  Skip summarization; show raw tool call JSON
\`\`\`

**Agent detection:** rana infers agent identity from:
1. \`"you are <role> agent"\` patterns in user messages
2. \`.meta.json\` files written by Claude Code sub-agent spawning
3. The decoded project directory name (fallback)

**Agent type classification:**
- **Orchestrator:** session contains a tool call named \`Agent\`
- **Teammate:** all other sessions

**Status values:**

| Value | Meaning |
|-------|---------|
| \`active\` | Last event was an assistant turn or a tool result |
| \`idle\` | Session exists but no recent activity |
| \`done\` | Final tool call has completed |
| \`blocked\` | Waiting on an external input |

**Log labels:**

| Label | Tool names matched |
|-------|--------------------|
| \`READ\` | Read, Glob, Grep, Bash (read-only), LS |
| \`WRITE\` | Write, Edit, NotebookEdit |
| \`MESSAGE\` | Agent, TodoWrite |
| \`BLOCKED\` | any wait/sleep pattern |

---

### \`rana dash\`

Starts an Express server and opens the web dashboard in the default browser.

\`\`\`
rana dash [options]

Options:
  --port <n>     Port to listen on (default: 4242)
  --export       Write usage CSV to ~/.rana/logs/usage-YYYY-MM.csv and exit
\`\`\`

**Dashboard panels:**

| Panel | Contents |
|-------|---------|
| Agent Tree | Live list with status dot, model, runtime, token count |
| Task Board | Kanban columns: Pending / Running / Done |
| Log Feed | Summarized tool call stream for the selected agent |
| Agent Detail | Model, tokens in/out, cache tokens, cost, task list |

The usage strip at the bottom shows per-account monthly consumption and the
current 5-hour window countdown.

**Real-time updates:** The browser connects via WebSocket on the same port.
The server watches \`~/.claude/projects/**/*.jsonl\` with chokidar and broadcasts
new payloads on any file change. A 5-second heartbeat ensures the UI stays current
even if file-watch events are missed.

**CSV export format:**
\`\`\`csv
account,tool,period,tokens_in,tokens_out,cost_usd,budget_usd
personal,claude,2026-01,123456,654321,42.10,50
\`\`\`

---

### \`rana help\`

\`\`\`
rana help [command]

Arguments:
  command     One of: switch, agent, dash
\`\`\`

---

## Scheduler

A background daemon starts automatically after the first \`rana\` command and
runs indefinitely, polling every 5 minutes.

### Daemon lifecycle

\`\`\`
rana <any command>
        |
        v
  startSchedulerDaemon()  ──── isSchedulerRunning()?
                                      | no
                                      v
                          spawn(node dist/index.js --scheduler, detached)
                                      |
                                      v
                          runSchedulerLoop():
                            writeFileSync(PID_FILE, pid)
                            runSchedulerTick()        // immediate
                            setInterval(tick, 5 min)  // recurring
\`\`\`

### Scheduler tick

For each configured account:
- **Claude accounts:** Parses \`~/.claude/projects/**/*.jsonl\` locally (no API calls).
  Aggregates \`input_tokens\`, \`output_tokens\`, \`cache_creation_input_tokens\`,
  \`cache_read_input_tokens\` for the current calendar month and the trailing
  5-hour window.
- **Codex accounts:** Preserves the previous snapshot (no local files available).

Selects the account with the lowest \`usedPct = costUsd / budgetUsd * 100\`.

Writes result to \`~/.rana/scheduler-state.json\` and upserts a row in
\`~/.rana/usage.db\`.

### 5-hour sliding window

Mirrors the Claude API rate-limit window:

1. Collect all usage events with \`timestamp >= now - 5h\`.
2. If events exist: \`windowStart\` = oldest event; \`windowResetAt\` = \`windowStart + 5h\`.
3. If no events: \`windowStart\` = now; \`windowResetAt\` = now + 5h.
4. \`minutesUntilReset = max(0, (windowResetAt - now) / 60_000)\`.

### Token pricing table

| Model match | Input ($/M) | Output ($/M) | Cache write ($/M) | Cache read ($/M) |
|-------------|-------------|--------------|-------------------|-----------------|
| \`opus-4\` | 15.00 | 75.00 | 18.75 | 1.50 |
| \`sonnet-4\` | 3.00 | 15.00 | 3.75 | 0.30 |
| \`haiku-4\` | 0.80 | 4.00 | 1.00 | 0.08 |

Model matching uses \`String.includes()\` against the \`model\` field in JSONL events.

---

## Module Reference

${moduleSection}

---

## Build and Development

### Scripts

| Script | Command | Description |
|--------|---------|-------------|
| \`dev\` | \`tsx src/index.ts\` | Run without compiling (uses tsx) |
| \`build\` | \`tsc && cp index.html dist/...\` | Compile TypeScript and copy static assets |
| \`start\` | \`node dist/index.js\` | Run compiled output |
| \`typecheck\` | \`tsc --noEmit\` | Type-check without emitting |
| \`gen-docs\` | \`node scripts/gen-docs.mjs\` | Regenerate this reference document |

### TypeScript configuration

| Option | Value |
|--------|-------|
| Target | \`ES2022\` |
| Module | \`NodeNext\` |
| Strict | enabled |
| Source maps | enabled |
| Declaration maps | enabled |
| Output directory | \`dist/\` |

### Installation from source

\`\`\`bash
git clone <repo>
cd rana
npm install
npm run build
npm link          # makes rana available globally
\`\`\`

### Updating the documentation

Documentation is generated automatically. To trigger a manual rebuild:

\`\`\`bash
npm run gen-docs
\`\`\`

The Claude Code hook in \`.claude/settings.json\` runs this command automatically
after any source file is edited within this project.

---

*Generated by \`scripts/gen-docs.mjs\` — ${pkg.name} v${pkg.version}*
`

  writeFileSync(OUT, doc)
  const sizeKb = (doc.length / 1024).toFixed(1)
  console.log(`docs/REFERENCE.md  ${sizeKb} KB  (${new Date().toISOString()})`)
}

generate()
