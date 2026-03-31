import { createHash } from 'crypto'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { LOGS_DIR } from './config.js'
import type { ToolCall } from './session-reader.js'

export type LogLabel = 'READ' | 'WRITE' | 'MESSAGE' | 'BLOCKED'

export interface LogEntry {
  timestamp: string
  label: LogLabel
  action: string   // max 12 words
  why?: string     // WRITE entries only, max 12 words
  raw?: string
}

const CACHE_FILE = join(LOGS_DIR, 'summary-cache.json')

function loadCache(): Record<string, LogEntry> {
  if (!existsSync(LOGS_DIR)) mkdirSync(LOGS_DIR, { recursive: true })
  if (!existsSync(CACHE_FILE)) return {}
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf-8')) as Record<string, LogEntry>
  } catch {
    return {}
  }
}

function saveCache(cache: Record<string, LogEntry>): void {
  writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2))
}

function chunkHash(toolCall: ToolCall): string {
  return createHash('sha256')
    .update(toolCall.id + toolCall.name + JSON.stringify(toolCall.input))
    .digest('hex')
    .slice(0, 16)
}

// Rule-based label assignment
function detectLabel(toolName: string): LogLabel {
  const name = toolName.toLowerCase()
  if (['read', 'glob', 'grep', 'ls', 'bash'].some(t => name.includes(t))) return 'READ'
  if (['write', 'edit', 'notebookedit'].some(t => name.includes(t))) return 'WRITE'
  if (['agent', 'sendmessage', 'message'].some(t => name.includes(t))) return 'MESSAGE'
  if (['askuserquestion', 'wait', 'sleep'].some(t => name.includes(t))) return 'BLOCKED'
  return 'READ'
}

// Rule-based summary (no API call)
function ruleBasedSummary(toolCall: ToolCall): LogEntry {
  const label = detectLabel(toolCall.name)
  const input = toolCall.input
  let action = ''
  let why: string | undefined

  switch (toolCall.name) {
    case 'Read':
      action = `Read ${truncatePath(String(input['file_path'] ?? ''))}`
      break
    case 'Write':
      action = `Wrote ${truncatePath(String(input['file_path'] ?? ''))}`
      why = 'Modified file contents'
      break
    case 'Edit':
      action = `Edited ${truncatePath(String(input['file_path'] ?? ''))}`
      why = 'Applied targeted edit to file'
      break
    case 'Bash':
      action = `Ran: ${String(input['command'] ?? '').slice(0, 50)}`
      break
    case 'Glob':
      action = `Searched files matching ${String(input['pattern'] ?? '')}`
      break
    case 'Grep':
      action = `Searched for "${String(input['pattern'] ?? '')}" in code`
      break
    case 'Agent':
      action = `Spawned sub-agent: ${String(input['description'] ?? '')}`
      break
    case 'WebSearch':
      action = `Searched web for "${String(input['query'] ?? '')}"`
      break
    case 'WebFetch':
      action = `Fetched URL: ${String(input['url'] ?? '').slice(0, 60)}`
      break
    default:
      action = `Called ${toolCall.name}`
  }

  return {
    timestamp: toolCall.timestamp,
    label,
    action: truncateWords(action, 12),
    why: why ? truncateWords(why, 12) : undefined,
  }
}

function truncatePath(p: string): string {
  const home = process.env['HOME'] ?? '/home'
  return p.replace(home, '~').split('/').slice(-2).join('/')
}

function truncateWords(s: string, maxWords: number): string {
  const words = s.split(' ')
  if (words.length <= maxWords) return s
  return words.slice(0, maxWords).join(' ') + '…'
}

// Claude API summarization (when ANTHROPIC_API_KEY is available)
async function claudeSummary(toolCall: ToolCall): Promise<LogEntry | null> {
  if (!process.env['ANTHROPIC_API_KEY']) return null
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk')
    const client = new Anthropic()
    const label = detectLabel(toolCall.name)

    const prompt = `You are summarizing a Claude Code agent tool call for a developer log.
Tool: ${toolCall.name}
Input: ${JSON.stringify(toolCall.input).slice(0, 500)}
Result: ${String(toolCall.result ?? '').slice(0, 200)}

Generate a log entry with:
1. "action": one line, max 12 words, what was done
2. "why": one line, max 12 words, the reasoning (ONLY for WRITE/EDIT operations, omit for others)

Respond with JSON only: {"action": "...", "why": "..."} or {"action": "..."}`

    const response = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 128,
      messages: [{ role: 'user', content: prompt }],
    })

    const text = response.content[0].type === 'text' ? response.content[0].text : ''
    const parsed = JSON.parse(text) as { action: string; why?: string }
    return {
      timestamp: toolCall.timestamp,
      label,
      action: truncateWords(parsed.action, 12),
      why:    parsed.why ? truncateWords(parsed.why, 12) : undefined,
    }
  } catch {
    return null
  }
}

export async function summarizeToolCalls(
  toolCalls: ToolCall[],
  opts: { useClaudeApi?: boolean; raw?: boolean } = {}
): Promise<LogEntry[]> {
  const cache = loadCache()
  const entries: LogEntry[] = []
  let cacheChanged = false

  for (const tc of toolCalls) {
    const hash = chunkHash(tc)

    if (opts.raw) {
      entries.push({
        timestamp: tc.timestamp,
        label: detectLabel(tc.name),
        action: `${tc.name}(${JSON.stringify(tc.input).slice(0, 80)})`,
        raw: JSON.stringify(tc),
      })
      continue
    }

    if (cache[hash]) {
      entries.push(cache[hash])
      continue
    }

    let entry: LogEntry | null = null
    if (opts.useClaudeApi !== false) {
      entry = await claudeSummary(tc)
    }
    if (!entry) {
      entry = ruleBasedSummary(tc)
    }

    cache[hash] = entry
    cacheChanged = true
    entries.push(entry)
  }

  if (cacheChanged) saveCache(cache)
  return entries
}
