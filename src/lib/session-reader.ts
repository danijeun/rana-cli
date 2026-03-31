import { join } from 'path'
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'fs'
import chokidar from 'chokidar'
import { CLAUDE_DIR, DISMISSED_SESSIONS_FILE } from './config.js'
import { priceForModel } from './usage-reader.js'

export type AgentStatus = 'active' | 'done' | 'blocked' | 'idle'

export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  result?: string
  timestamp: string
}

export interface AgentMessage {
  from: string
  to: string
  content: string
  timestamp: string
}

export interface AgentTask {
  id: string
  description: string
  assignedTo: string
  status: 'pending' | 'running' | 'done'
  updatedAt: string
}

export interface AgentInfo {
  role: string
  type: 'orchestrator' | 'teammate'
  model: string
  status: AgentStatus
  sessionId: string
  parentSessionId?: string  // set for subagents — the main session that spawned them
  pid?: number              // live process PID if session is still running
  projectPath: string
  startedAt: string
  lastActiveAt: string      // timestamp of most recent event in this session
  tokensIn: number
  tokensOut: number
  cacheCreationTokens: number
  cacheReadTokens: number
  costUsd: number
  currentTask?: string
  lastAction?: string
  toolCalls: ToolCall[]
  messages: AgentMessage[]
  tasks: AgentTask[]
}

// Real Claude Code JSONL event schema
interface RawEvent {
  type?: string
  timestamp?: string
  sessionId?: string
  cwd?: string
  uuid?: string
  parentUuid?: string
  permissionMode?: string
  message?: {
    role?: string
    model?: string
    id?: string
    content?: unknown
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_creation_input_tokens?: number
      cache_read_input_tokens?: number
    }
  }
  toolUseResult?: unknown
  [key: string]: unknown
}

// ── Dismissed sessions ────────────────────────────────────────────────────────
export function loadDismissed(): Set<string> {
  if (!existsSync(DISMISSED_SESSIONS_FILE)) return new Set()
  try {
    return new Set(JSON.parse(readFileSync(DISMISSED_SESSIONS_FILE, 'utf-8')) as string[])
  } catch { return new Set() }
}

export function dismissSession(sessionId: string): void {
  const set = loadDismissed()
  set.add(sessionId)
  writeFileSync(DISMISSED_SESSIONS_FILE, JSON.stringify([...set], null, 2))
}

export function dismissWithSubagents(sessionId: string): void {
  // Dismiss main session + any subagent whose path is under <sessionId>/subagents/
  const all    = readAllAgentsRaw()
  const set    = loadDismissed()
  set.add(sessionId)
  for (const a of all) {
    if (a.parentSessionId === sessionId) set.add(a.sessionId)
  }
  writeFileSync(DISMISSED_SESSIONS_FILE, JSON.stringify([...set], null, 2))
}

// ── Live session PID map ──────────────────────────────────────────────────────
// Reads ~/.claude/sessions/*.json → { sessionId: pid }
function loadLiveSessionPids(): Map<string, number> {
  const map = new Map<string, number>()
  const sessionsDir = join(CLAUDE_DIR, 'sessions')
  if (!existsSync(sessionsDir)) return map
  try {
    for (const f of readdirSync(sessionsDir)) {
      if (!f.endsWith('.json')) continue
      try {
        const data = JSON.parse(readFileSync(join(sessionsDir, f), 'utf-8')) as {
          sessionId?: string
          pid?: number
        }
        if (data.sessionId && data.pid) {
          // Verify the process is actually alive
          try { process.kill(data.pid, 0); map.set(data.sessionId, data.pid) } catch { /* dead */ }
        }
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return map
}

// ── JSONL file discovery ──────────────────────────────────────────────────────
// Find all .jsonl files under ~/.claude/projects/
function findJsonlFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const results: string[] = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        results.push(...findJsonlFiles(full))
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        results.push(full)
      }
    }
  } catch { /* skip unreadable */ }
  return results
}

function parseJsonl(path: string): RawEvent[] {
  try {
    return readFileSync(path, 'utf-8')
      .split('\n')
      .filter(l => l.trim())
      .flatMap(l => { try { return [JSON.parse(l) as RawEvent] } catch { return [] } })
  } catch {
    return []
  }
}

function extractModel(events: RawEvent[]): string {
  for (const e of events) {
    if (e.type === 'assistant' && e.message?.model) return e.message.model
  }
  return 'unknown'
}

function extractRole(events: RawEvent[], filePath: string): string {
  // Look for role declaration in system messages
  for (const e of events) {
    if (e.type === 'user' && e.message?.role === 'user') {
      const content = typeof e.message.content === 'string'
        ? e.message.content
        : JSON.stringify(e.message.content ?? '')
      const m = content.match(/you are (?:the |an? )?([a-zA-Z0-9_-]+) agent/i)
      if (m) return m[1].toLowerCase()
    }
  }

  // Subagent files: path contains /subagents/
  if (filePath.includes('/subagents/')) {
    const meta = filePath.replace('.jsonl', '.meta.json')
    if (existsSync(meta)) {
      try {
        const m = JSON.parse(readFileSync(meta, 'utf-8')) as { agentType?: string; description?: string }
        if (m.agentType) return m.agentType.toLowerCase()
      } catch { /* skip */ }
    }
    return 'subagent'
  }

  // Fall back to project dir name (decoded path)
  const parts = filePath.split('/')
  const projIdx = parts.findIndex(p => p === 'projects')
  if (projIdx >= 0 && parts[projIdx + 1]) {
    // e.g. "-home-jeun-tools-rana" → "rana"
    const segments = parts[projIdx + 1].split('-').filter(Boolean)
    return segments[segments.length - 1]?.slice(0, 16) ?? 'agent'
  }
  return 'agent'
}

function extractToolCalls(events: RawEvent[]): ToolCall[] {
  const calls: ToolCall[] = []

  for (const e of events) {
    // Real format: type=assistant, message.content is array of blocks
    if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
      for (const block of e.message!.content as Array<Record<string, unknown>>) {
        if (block['type'] === 'tool_use') {
          calls.push({
            id:        String(block['id'] ?? calls.length),
            name:      String(block['name'] ?? ''),
            input:     (block['input'] as Record<string, unknown>) ?? {},
            timestamp: e.timestamp ?? new Date().toISOString(),
          })
        }
      }
    }

    // Tool results: type=user, message.content[].type=tool_result
    if (e.type === 'user' && Array.isArray(e.message?.content)) {
      for (const block of e.message!.content as Array<Record<string, unknown>>) {
        if (block['type'] === 'tool_result') {
          const id = String(block['tool_use_id'] ?? '')
          const tc = calls.find(c => c.id === id)
          if (tc) {
            tc.result = typeof block['content'] === 'string'
              ? block['content']
              : JSON.stringify(block['content']).slice(0, 200)
          }
        }
      }
    }
  }

  return calls
}

function extractTokens(events: RawEvent[]): { tokensIn: number; tokensOut: number; cacheCreationTokens: number; cacheReadTokens: number; costUsd: number } {
  let tokensIn = 0, tokensOut = 0, cacheCreationTokens = 0, cacheReadTokens = 0, costUsd = 0
  for (const e of events) {
    if (e.type !== 'assistant') continue
    const usage = e.message?.usage
    if (!usage) continue
    const model = e.message?.model ?? 'unknown'
    const p     = priceForModel(model)
    const i     = usage.input_tokens                ?? 0
    const o     = usage.output_tokens               ?? 0
    const cw    = usage.cache_creation_input_tokens ?? 0
    const cr    = usage.cache_read_input_tokens     ?? 0
    tokensIn            += i
    tokensOut           += o
    cacheCreationTokens += cw
    cacheReadTokens     += cr
    costUsd += (i / 1_000_000) * p.in + (o / 1_000_000) * p.out +
               (cw / 1_000_000) * p.cacheWrite + (cr / 1_000_000) * p.cacheRead
  }
  return { tokensIn, tokensOut, cacheCreationTokens, cacheReadTokens, costUsd }
}

function deriveStatus(events: RawEvent[]): AgentStatus {
  if (events.length === 0) return 'idle'
  const last = events[events.length - 1]
  if (last.type === 'assistant') return 'active'
  if (last.type === 'user' && last.toolUseResult) return 'active'  // just ran a tool
  return 'idle'
}

// Extract parent session ID from a subagent file path:
// .../projects/<proj>/<parentSessionId>/subagents/<agentId>.jsonl
function extractParentSessionId(filePath: string): string | undefined {
  const m = filePath.match(/\/([0-9a-f-]{36})\/subagents\//)
  return m ? m[1] : undefined
}

function extractLastActiveAt(events: RawEvent[]): string {
  // Most recent event that has a timestamp
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].timestamp) return events[i].timestamp!
  }
  return new Date().toISOString()
}

// Internal: parse all agents without filtering dismissed (used by cascade dismiss)
function readAllAgentsRaw(): AgentInfo[] {
  return _parseAgentFiles(new Set(), loadLiveSessionPids())
}

function _parseAgentFiles(dismissed: Set<string>, pidMap: Map<string, number>): AgentInfo[] {
  const projectsDir = join(CLAUDE_DIR, 'projects')
  const files       = findJsonlFiles(projectsDir)
  const agents: AgentInfo[] = []
  const cutoff      = Date.now() - 24 * 60 * 60 * 1000

  for (const filePath of files) {
    try {
      if (statSync(filePath).mtimeMs < cutoff) continue
      const events = parseJsonl(filePath)
      if (events.length === 0) continue

      const parts     = filePath.split('/')
      const fileName  = parts[parts.length - 1]
      const sessionId = fileName.replace('.jsonl', '')
      if (dismissed.has(sessionId)) continue

      const hasAssistantTurn = events.some(e => e.type === 'assistant')
      if (!hasAssistantTurn) continue

      const projectPath     = events[0]?.cwd ?? filePath
      const tokens          = extractTokens(events)
      const toolCalls       = extractToolCalls(events)
      const lastTool        = toolCalls[toolCalls.length - 1]
      const startedAt       = events[0]?.timestamp ?? new Date().toISOString()
      const lastActiveAt    = extractLastActiveAt(events)
      const parentSessionId = extractParentSessionId(filePath)

      agents.push({
        role:               extractRole(events, filePath),
        type:               toolCalls.some(t => t.name === 'Agent') ? 'orchestrator' : 'teammate',
        model:              extractModel(events),
        status:             deriveStatus(events),
        sessionId,
        parentSessionId,
        pid:                pidMap.get(sessionId),
        projectPath,
        startedAt,
        lastActiveAt,
        tokensIn:           tokens.tokensIn,
        tokensOut:          tokens.tokensOut,
        cacheCreationTokens: tokens.cacheCreationTokens,
        cacheReadTokens:    tokens.cacheReadTokens,
        costUsd:            tokens.costUsd,
        lastAction:         lastTool
          ? `${lastTool.name}: ${JSON.stringify(lastTool.input).slice(0, 60)}`
          : undefined,
        toolCalls,
        messages:           [],
        tasks:              [],
      })
    } catch { /* skip unreadable */ }
  }

  return agents
}

export function readAllAgents(): AgentInfo[] {
  return _parseAgentFiles(loadDismissed(), loadLiveSessionPids())
}

export function watchSessions(onChange: (agents: AgentInfo[]) => void): () => void {
  const pattern = join(CLAUDE_DIR, 'projects', '**', '*.jsonl')
  const watcher = chokidar.watch(pattern, {
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
  })

  const notify = () => { try { onChange(readAllAgents()) } catch { /* ignore */ } }
  watcher.on('add', notify).on('change', notify).on('unlink', notify)
  return () => { watcher.close().catch(() => undefined) }
}
