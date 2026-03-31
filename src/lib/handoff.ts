import { join } from 'path'
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync, copyFileSync } from 'fs'
import { HANDOFFS_DIR } from './config.js'
import type { AgentInfo } from './session-reader.js'

// Encode a cwd the same way Claude Code does: replace all '/' with '-'
function encodeCwd(cwd: string): string {
  return cwd.replaceAll('/', '-')
}

/**
 * Find the most recently modified session JSONL for the given cwd inside an authPath.
 * Returns sessionId + filePath, or null if nothing found within the last 2 hours.
 */
export function findRecentSession(
  cwd: string,
  authPath: string,
): { sessionId: string; filePath: string } | null {
  const encoded = encodeCwd(cwd)
  const projectDir = join(authPath, 'projects', encoded)
  if (!existsSync(projectDir)) return null

  const cutoff = Date.now() - 2 * 60 * 60 * 1000
  let bestMtime = 0
  let bestFile: string | null = null

  try {
    for (const entry of readdirSync(projectDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const full = join(projectDir, entry.name)
      try {
        const mtime = statSync(full).mtimeMs
        if (mtime > cutoff && mtime > bestMtime) {
          bestMtime = mtime
          bestFile = full
        }
      } catch { /* skip */ }
    }
  } catch { /* skip */ }

  if (!bestFile) return null

  const sessionId = bestFile.split('/').pop()!.replace('.jsonl', '')
  return { sessionId, filePath: bestFile }
}

/**
 * Copy a CC session JSONL to a different account's profile dir (same relative path).
 * Returns true on success.
 */
export function copySessionToProfile(
  filePath: string,
  sessionId: string,
  cwd: string,
  dstAuthPath: string,
): boolean {
  try {
    const encoded = encodeCwd(cwd)
    const dstDir = join(dstAuthPath, 'projects', encoded)
    mkdirSync(dstDir, { recursive: true })
    const dstFile = join(dstDir, `${sessionId}.jsonl`)
    copyFileSync(filePath, dstFile)
    return true
  } catch {
    return false
  }
}

/**
 * Build a structured markdown handoff document from an AgentInfo object.
 */
export function generateHandoffDoc(agent: AgentInfo): string {
  const lines: string[] = [
    '# Agent Handoff Document',
    '',
    `**Generated:** ${new Date().toISOString()}`,
    `**Session:** ${agent.sessionId}`,
    `**Project:** ${agent.projectPath}`,
    `**Model:** ${agent.model}`,
    `**Role:** ${agent.role}`,
    `**Cost so far:** $${agent.costUsd.toFixed(4)}`,
    '',
    '## Current Task',
    '',
    agent.currentTask ?? '(no task description extracted)',
    '',
    '## Last Action',
    '',
    agent.lastAction ?? '(none)',
    '',
    '## Recent Tool Calls',
    '',
  ]

  const recent = agent.toolCalls.slice(-5)
  if (recent.length === 0) {
    lines.push('(none)')
  } else {
    for (const tc of recent) {
      const inputStr = JSON.stringify(tc.input).slice(0, 120)
      lines.push(`- **${tc.name}**: ${inputStr}`)
      if (tc.result) {
        lines.push(`  → ${tc.result.slice(0, 100)}`)
      }
    }
  }

  lines.push(
    '',
    '## Instructions for Resuming',
    '',
    'You are picking up work that was in progress. Read the above context carefully.',
    `The project directory is: \`${agent.projectPath}\``,
    'Continue from where the previous agent left off. Do not re-do completed work.',
    '',
  )

  return lines.join('\n')
}

/**
 * Write handoff doc to ~/.rana/handoffs/<sessionId>.md.
 * Returns the path to the written file.
 */
export function saveHandoffDoc(agent: AgentInfo): string {
  mkdirSync(HANDOFFS_DIR, { recursive: true })
  const doc = generateHandoffDoc(agent)
  const path = join(HANDOFFS_DIR, `${agent.sessionId}.md`)
  writeFileSync(path, doc, 'utf-8')
  return path
}

/**
 * Find a handoff doc for the given cwd that was written within the last 24 hours.
 * Returns the file path or null.
 */
export function findHandoffDoc(cwd: string): string | null {
  if (!existsSync(HANDOFFS_DIR)) return null

  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  let bestMtime = 0
  let bestFile: string | null = null

  try {
    for (const entry of readdirSync(HANDOFFS_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const full = join(HANDOFFS_DIR, entry.name)
      try {
        const mtime = statSync(full).mtimeMs
        if (mtime < cutoff) continue
        // Check if this handoff is for our cwd
        const content = readFileSync(full, 'utf-8')
        if (content.includes(`**Project:** ${cwd}`) && mtime > bestMtime) {
          bestMtime = mtime
          bestFile = full
        }
      } catch { /* skip */ }
    }
  } catch { /* skip */ }

  return bestFile
}
