/**
 * Local-first usage reader — no API calls.
 * Reads ~/.claude/projects/**\/*.jsonl directly, same approach as ccusage.
 * Also reads per-account caps from .claude.json (tengu_hawthorn_window).
 */
import { join } from 'path'
import { readdirSync, readFileSync, existsSync } from 'fs'
import { createRequire } from 'module'

const _require = createRequire(import.meta.url)

/**
 * Read the 5h window token cap from <authPath>/.claude.json.
 * Claude Code stores this as cachedGrowthBookFeatures.tengu_hawthorn_window.
 * Returns null if the file doesn't exist or the field is missing.
 */
export function readClaudeWindowCap(authPath: string): number | null {
  const configPath = join(authPath, '.claude.json')
  if (!existsSync(configPath)) return null
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf-8')) as Record<string, unknown>
    const features = config?.cachedGrowthBookFeatures as Record<string, unknown> | undefined
    const cap = features?.tengu_hawthorn_window
    return typeof cap === 'number' && cap > 0 ? cap : null
  } catch {
    return null
  }
}

// ── Pricing (per million tokens) ──────────────────────────────────────────────
// Cache write = 1.25x input rate, cache read = 0.10x input rate
const PRICING: Array<{ match: string; in: number; out: number; cacheWrite: number; cacheRead: number }> = [
  { match: 'opus-4',    in: 15.00, out: 75.00, cacheWrite: 18.75, cacheRead: 1.50 },
  { match: 'sonnet-4',  in:  3.00, out: 15.00, cacheWrite:  3.75, cacheRead: 0.30 },
  { match: 'haiku-4',   in:  0.80, out:  4.00, cacheWrite:  1.00, cacheRead: 0.08 },
]
const DEFAULT_PRICE = PRICING[1] // sonnet as fallback

export function priceForModel(model: string) {
  return PRICING.find(p => model.includes(p.match)) ?? DEFAULT_PRICE
}

/** @internal — alias kept for internal callers */
const priceFor = priceForModel

// ── Types ─────────────────────────────────────────────────────────────────────
export interface UsageEvent {
  timestamp: Date
  model: string
  inputTokens: number
  outputTokens: number
  cacheCreationTokens: number
  cacheReadTokens: number
  costUsd: number
  sessionId: string
  projectPath: string
}

export interface WindowStats {
  tokensIn: number
  tokensOut: number
  cacheCreationTokens: number
  cacheReadTokens: number
  costUsd: number
  windowStart: Date       // oldest event in the 5h window
  windowResetAt: Date     // windowStart + 5h = when those tokens free up
  minutesUntilReset: number
  eventsInWindow: number
}

export interface PeriodStats {
  period: string          // YYYY-MM
  tokensIn: number
  tokensOut: number
  cacheCreationTokens: number
  cacheReadTokens: number
  costUsd: number
  totalEvents: number
}

export interface RangeStats {
  tokensIn: number
  tokensOut: number
  cacheCreationTokens: number
  cacheReadTokens: number
  costUsd: number
}

export interface LocalUsageStats {
  window: WindowStats
  period: PeriodStats
  daily:  RangeStats      // last 24 h
  weekly: RangeStats      // last 7 d
  events: UsageEvent[]    // all events, newest first
}

// ── JSONL scanning ────────────────────────────────────────────────────────────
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
  } catch { /* skip unreadable dirs */ }
  return results
}

interface RawEvent {
  type?: string
  timestamp?: string
  sessionId?: string
  cwd?: string
  message?: {
    model?: string
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_creation_input_tokens?: number
      cache_read_input_tokens?: number
    }
  }
}

function parseJsonlFile(path: string): RawEvent[] {
  try {
    return readFileSync(path, 'utf-8')
      .split('\n')
      .filter(l => l.trim())
      .map(l => {
        try { return JSON.parse(l) as RawEvent } catch { return null }
      })
      .filter((x): x is RawEvent => x !== null)
  } catch {
    return []
  }
}

function extractUsageEvents(files: string[]): UsageEvent[] {
  const events: UsageEvent[] = []

  for (const file of files) {
    const raw = parseJsonlFile(file)
    for (const e of raw) {
      if (e.type !== 'assistant') continue
      const usage = e.message?.usage
      if (!usage) continue
      const model = e.message?.model ?? 'unknown'
      const ts    = e.timestamp ? new Date(e.timestamp) : null
      if (!ts || isNaN(ts.getTime())) continue

      const inputTokens        = usage.input_tokens                ?? 0
      const outputTokens       = usage.output_tokens               ?? 0
      const cacheCreationTokens = usage.cache_creation_input_tokens ?? 0
      const cacheReadTokens    = usage.cache_read_input_tokens      ?? 0

      const p      = priceFor(model)
      const costUsd =
        (inputTokens        / 1_000_000) * p.in +
        (outputTokens       / 1_000_000) * p.out +
        (cacheCreationTokens / 1_000_000) * p.cacheWrite +
        (cacheReadTokens    / 1_000_000) * p.cacheRead

      events.push({
        timestamp: ts,
        model,
        inputTokens,
        outputTokens,
        cacheCreationTokens,
        cacheReadTokens,
        costUsd,
        sessionId:   e.sessionId   ?? '',
        projectPath: e.cwd         ?? '',
      })
    }
  }

  return events.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
}

// ── Public API ────────────────────────────────────────────────────────────────
function makeRangeStats(events: UsageEvent[]): RangeStats {
  return sumEvents(events)
}

export function readLocalUsage(authPath: string): LocalUsageStats {
  const projectsDir = join(authPath, 'projects')
  const files = findJsonlFiles(projectsDir)
  const events = extractUsageEvents(files)

  const now            = new Date()
  const fiveHoursAgo   = new Date(now.getTime() -  5 * 60 * 60 * 1000)
  const oneDayAgo      = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const sevenDaysAgo   = new Date(now.getTime() -  7 * 24 * 60 * 60 * 1000)
  const currentPeriod  = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const periodStart    = new Date(`${currentPeriod}-01T00:00:00.000Z`)

  // 5-hour sliding window
  const windowEvents = events.filter(e => e.timestamp >= fiveHoursAgo)
  const windowOldest = windowEvents.length > 0
    ? windowEvents.reduce((oldest, e) => e.timestamp < oldest.timestamp ? e : oldest)
    : null

  const windowResetAt = windowOldest
    ? new Date(windowOldest.timestamp.getTime() + 5 * 60 * 60 * 1000)
    : new Date(now.getTime() + 5 * 60 * 60 * 1000)

  const minutesUntilReset = Math.max(0, Math.round((windowResetAt.getTime() - now.getTime()) / 60_000))

  const sumWindow = sumEvents(windowEvents)
  const window: WindowStats = {
    ...sumWindow,
    windowStart:       windowOldest?.timestamp ?? now,
    windowResetAt,
    minutesUntilReset,
    eventsInWindow:    windowEvents.length,
  }

  // Current billing period (calendar month)
  const periodEvents = events.filter(e => e.timestamp >= periodStart)
  const sumPeriod    = sumEvents(periodEvents)
  const period: PeriodStats = {
    period:             currentPeriod,
    ...sumPeriod,
    totalEvents:        periodEvents.length,
  }

  const daily  = makeRangeStats(events.filter(e => e.timestamp >= oneDayAgo))
  const weekly = makeRangeStats(events.filter(e => e.timestamp >= sevenDaysAgo))

  return { window, period, daily, weekly, events }
}

function sumEvents(events: UsageEvent[]) {
  let tokensIn = 0, tokensOut = 0, cacheCreationTokens = 0, cacheReadTokens = 0, costUsd = 0
  for (const e of events) {
    tokensIn             += e.inputTokens
    tokensOut            += e.outputTokens
    cacheCreationTokens  += e.cacheCreationTokens
    cacheReadTokens      += e.cacheReadTokens
    costUsd              += e.costUsd
  }
  return { tokensIn, tokensOut, cacheCreationTokens, cacheReadTokens, costUsd }
}

export function currentPeriod(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export interface CodexUsageStats {
  windowTokens: number  // tokens used in the last 5h
  weeklyTokens: number  // tokens used in the last 7 days
}

/**
 * Read Codex token usage from state_5.sqlite.
 * The threads table has a tokens_used column and a created_at TEXT column (ISO8601).
 */
export function readCodexUsage(authPath: string): CodexUsageStats {
  const dbPath = join(authPath, 'state_5.sqlite')
  if (!existsSync(dbPath)) return { windowTokens: 0, weeklyTokens: 0 }

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Database = _require('better-sqlite3') as any
    const db = new Database(dbPath, { readonly: true })

    const now = new Date()
    const windowStart = new Date(now.getTime() - 5 * 60 * 60 * 1000).toISOString()
    const weekStart   = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()

    const windowRow = db.prepare(
      `SELECT COALESCE(SUM(tokens_used), 0) AS total FROM threads WHERE created_at >= ?`
    ).get(windowStart) as { total: number } | undefined

    const weeklyRow = db.prepare(
      `SELECT COALESCE(SUM(tokens_used), 0) AS total FROM threads WHERE created_at >= ?`
    ).get(weekStart) as { total: number } | undefined

    db.close()
    return { windowTokens: windowRow?.total ?? 0, weeklyTokens: weeklyRow?.total ?? 0 }
  } catch {
    return { windowTokens: 0, weeklyTokens: 0 }
  }
}
