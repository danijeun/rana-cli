import { join } from 'path'
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'fs'
import { spawn } from 'child_process'
import { SCHEDULER_STATE_PATH, RANA_DIR } from './config.js'
import { listAccounts, isSubscription } from './accounts.js'
import { upsertUsage } from './usage-db.js'
import { readLocalUsage, readClaudeWindowCap, readCodexUsage, currentPeriod } from './usage-reader.js'

export interface AccountUsageSnapshot {
  tokensIn: number
  tokensOut: number
  cacheCreationTokens: number
  cacheReadTokens: number
  costUsd: number           // current billing period
  budgetUsd: number         // monthly budget ceiling (API accounts)
  remainingUsd: number      // budgetUsd - costUsd, floored at 0
  windowCostUsd: number     // current 5-hour window cost
  windowTokensIn: number
  windowTokensOut: number
  windowTotalTokens: number  // tokensIn + tokensOut in current 5h window
  windowUsedPct: number      // 0-100, windowTotalTokens / tokenCap (subscription accounts)
  tokenCap: number           // 5h window token cap (0 if not set / API account)
  weeklyTotalTokens: number  // tokensIn + tokensOut in last 7 days
  weeklyUsedPct: number      // 0-100, weeklyTotalTokens / weeklyTokenCap (subscription accounts)
  weeklyTokenCap: number     // weekly token cap (0 if not set / API account)
  remainingFraction: number  // 0-1, min of window and weekly remaining fractions
  windowResetAt: string      // ISO
  minutesUntilReset: number
  lastUpdated: string
}

export interface SchedulerState {
  activeAccount: string
  previousAccount?: string  // account that was active before the current one
  reason: string
  lastUpdated: string
  usage: Record<string, AccountUsageSnapshot>
}

const PID_FILE = join(RANA_DIR, 'scheduler.pid')
const HEARTBEAT_FILE = join(RANA_DIR, 'scheduler-heartbeat.json')
const INTERVAL_MS = 5 * 60 * 1000
// 3 missed ticks = daemon is hung or PID was reused
const STALE_THRESHOLD_MS = 3 * INTERVAL_MS

interface SchedulerHeartbeat {
  pid: number
  startedAt: string
  lastHeartbeat: string
}

function readHeartbeat(): SchedulerHeartbeat | null {
  if (!existsSync(HEARTBEAT_FILE)) return null
  try {
    return JSON.parse(readFileSync(HEARTBEAT_FILE, 'utf-8')) as SchedulerHeartbeat
  } catch {
    return null
  }
}

function writeHeartbeat(): void {
  const existing = readHeartbeat()
  const now = new Date().toISOString()
  writeFileSync(HEARTBEAT_FILE, JSON.stringify({
    pid: process.pid,
    startedAt: existing?.pid === process.pid ? existing.startedAt : now,
    lastHeartbeat: now,
  } satisfies SchedulerHeartbeat))
}

export function loadSchedulerState(): SchedulerState | null {
  if (!existsSync(SCHEDULER_STATE_PATH)) return null
  try {
    return JSON.parse(readFileSync(SCHEDULER_STATE_PATH, 'utf-8')) as SchedulerState
  } catch {
    return null
  }
}

function saveSchedulerState(state: SchedulerState): void {
  writeFileSync(SCHEDULER_STATE_PATH, JSON.stringify(state, null, 2))
}

export async function runSchedulerTick(): Promise<void> {
  const accounts = listAccounts()
  if (accounts.length === 0) return

  const usage: Record<string, AccountUsageSnapshot> = {}
  const period = currentPeriod()
  const now = new Date().toISOString()

  for (const acct of accounts) {
    const sub = isSubscription(acct)
    if (acct.tool === 'claude') {
      try {
        const stats = readLocalUsage(acct.authPath)
        const costUsd = stats.period.costUsd
        const remainingUsd = Math.max(0, acct.budgetUsd - costUsd)
        const windowTotalTokens = stats.window.tokensIn + stats.window.tokensOut
        const weeklyTotalTokens = stats.weekly.tokensIn + stats.weekly.tokensOut

        // Auto-detect cap from .claude.json (tengu_hawthorn_window); fall back to user-configured
        const tokenCap     = readClaudeWindowCap(acct.authPath) ?? acct.tokenCap ?? 0
        const weeklyTokenCap = acct.weeklyTokenCap ?? 0

        const windowUsedPct = sub && tokenCap > 0
          ? Math.min(100, (windowTotalTokens / tokenCap) * 100)
          : 0
        const weeklyUsedPct = sub && weeklyTokenCap > 0
          ? Math.min(100, (weeklyTotalTokens / weeklyTokenCap) * 100)
          : 0
        // Use the tightest constraint for account selection
        const remainingFraction = sub
          ? Math.max(0, Math.min(1 - windowUsedPct / 100, weeklyTokenCap > 0 ? 1 - weeklyUsedPct / 100 : 1))
          : (acct.budgetUsd > 0 ? remainingUsd / acct.budgetUsd : 0)

        usage[acct.name] = {
          tokensIn: stats.period.tokensIn,
          tokensOut: stats.period.tokensOut,
          cacheCreationTokens: stats.period.cacheCreationTokens,
          cacheReadTokens: stats.period.cacheReadTokens,
          costUsd,
          budgetUsd: acct.budgetUsd,
          remainingUsd,
          windowCostUsd: stats.window.costUsd,
          windowTokensIn: stats.window.tokensIn,
          windowTokensOut: stats.window.tokensOut,
          windowTotalTokens,
          windowUsedPct,
          tokenCap,
          weeklyTotalTokens,
          weeklyUsedPct,
          weeklyTokenCap,
          remainingFraction,
          windowResetAt: stats.window.windowResetAt.toISOString(),
          minutesUntilReset: stats.window.minutesUntilReset,
          lastUpdated: now,
        }

        upsertUsage({
          accountName: acct.name,
          period,
          tokensIn: stats.period.tokensIn,
          tokensOut: stats.period.tokensOut,
          costUsd,
          recordedAt: now,
        })
      } catch {
        const existing = loadSchedulerState()?.usage[acct.name]
        usage[acct.name] = existing ?? zeroSnapshot(acct.budgetUsd, acct.tokenCap ?? 0, acct.weeklyTokenCap ?? 0, sub, now)
      }
    } else {
      // Codex: read token usage from state_5.sqlite
      try {
        const codexStats = readCodexUsage(acct.authPath)
        const tokenCap     = acct.tokenCap       ?? 0
        const weeklyTokenCap = acct.weeklyTokenCap ?? 0
        const windowUsedPct = sub && tokenCap > 0
          ? Math.min(100, (codexStats.windowTokens / tokenCap) * 100)
          : 0
        const weeklyUsedPct = sub && weeklyTokenCap > 0
          ? Math.min(100, (codexStats.weeklyTokens / weeklyTokenCap) * 100)
          : 0
        const remainingFraction = sub
          ? Math.max(0, Math.min(1 - windowUsedPct / 100, weeklyTokenCap > 0 ? 1 - weeklyUsedPct / 100 : 1))
          : 1

        usage[acct.name] = {
          tokensIn: codexStats.weeklyTokens,
          tokensOut: 0,
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          costUsd: 0,
          budgetUsd: acct.budgetUsd,
          remainingUsd: acct.budgetUsd,
          windowCostUsd: 0,
          windowTokensIn: codexStats.windowTokens,
          windowTokensOut: 0,
          windowTotalTokens: codexStats.windowTokens,
          windowUsedPct,
          tokenCap,
          weeklyTotalTokens: codexStats.weeklyTokens,
          weeklyUsedPct,
          weeklyTokenCap,
          remainingFraction,
          windowResetAt: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString(),
          minutesUntilReset: 300,
          lastUpdated: now,
        }
      } catch {
        const existing = loadSchedulerState()?.usage[acct.name]
        usage[acct.name] = existing ?? zeroSnapshot(acct.budgetUsd, acct.tokenCap ?? 0, acct.weeklyTokenCap ?? 0, sub, now)
      }
    }
  }

  // Pick account with least usage (highest remainingFraction)
  let bestAccount = accounts[0].name
  let bestFraction = -Infinity
  for (const acct of accounts) {
    const snap = usage[acct.name]
    if (snap && snap.remainingFraction > bestFraction) {
      bestFraction = snap.remainingFraction
      bestAccount = acct.name
    }
  }

  const bestSnap = usage[bestAccount]
  const reason = isSubscription(accounts.find(a => a.name === bestAccount)!)
    ? `Least used: ${(bestSnap.windowUsedPct).toFixed(1)}% of 5h window`
    : `Most remaining budget: $${bestSnap.remainingUsd.toFixed(2)}`

  const prevState = loadSchedulerState()
  saveSchedulerState({
    activeAccount: bestAccount,
    previousAccount: prevState?.activeAccount !== bestAccount ? prevState?.activeAccount : prevState?.previousAccount,
    reason,
    lastUpdated: now,
    usage,
  })
}

function zeroSnapshot(budgetUsd: number, tokenCap: number, weeklyTokenCap: number, sub: boolean, now: string): AccountUsageSnapshot {
  const resetAt = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()
  return {
    tokensIn: 0,
    tokensOut: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    costUsd: 0,
    budgetUsd,
    remainingUsd: budgetUsd,
    windowCostUsd: 0,
    windowTokensIn: 0,
    windowTokensOut: 0,
    windowTotalTokens: 0,
    windowUsedPct: 0,
    tokenCap,
    weeklyTotalTokens: 0,
    weeklyUsedPct: 0,
    weeklyTokenCap,
    remainingFraction: 1,
    windowResetAt: resetAt,
    minutesUntilReset: 300,
    lastUpdated: now,
  }
}

export function isSchedulerRunning(): boolean {
  if (!existsSync(PID_FILE)) return false
  let pid: number
  try {
    pid = parseInt(readFileSync(PID_FILE, 'utf-8').trim(), 10)
    if (isNaN(pid)) {
      try { unlinkSync(PID_FILE) } catch { /* ignore */ }
      return false
    }
    process.kill(pid, 0) // throws if process is dead
  } catch {
    // Process is dead — clean up stale PID file so next caller respawns cleanly
    try { unlinkSync(PID_FILE) } catch { /* ignore */ }
    return false
  }

  // PID liveness check passed, but guard against PID reuse:
  // if the heartbeat belongs to this PID yet hasn't been updated in a long
  // time, the daemon is hung (or the OS recycled the PID for another process).
  // Safe action: remove the PID + heartbeat files and return false so a fresh
  // daemon is spawned. We do NOT force-kill to avoid harming an unrelated process.
  const hb = readHeartbeat()
  if (hb && hb.pid === pid) {
    const msSince = Date.now() - new Date(hb.lastHeartbeat).getTime()
    if (msSince > STALE_THRESHOLD_MS) {
      try { unlinkSync(PID_FILE) } catch { /* ignore */ }
      try { unlinkSync(HEARTBEAT_FILE) } catch { /* ignore */ }
      return false
    }
  }

  return true
}

export function startSchedulerDaemon(): void {
  if (isSchedulerRunning()) return
  const child = spawn(process.execPath, [process.argv[1], '--scheduler'], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env },
  })
  child.unref()
  writeFileSync(PID_FILE, String(child.pid))
}

export async function runSchedulerLoop(): Promise<void> {
  const myPid = process.pid
  writeFileSync(PID_FILE, String(myPid))
  writeHeartbeat()

  await runSchedulerTick()

  setInterval(() => {
    // Self-eviction: if the PID file no longer names us, a newer daemon has
    // taken over (e.g. we were detected as stale and respawned). Exit cleanly
    // so we don't run as a zombie alongside the replacement.
    try {
      const currentPid = parseInt(readFileSync(PID_FILE, 'utf-8').trim(), 10)
      if (currentPid !== myPid) process.exit(0)
    } catch {
      // PID file gone — another daemon owns the slot, exit
      process.exit(0)
    }

    writeHeartbeat()
    runSchedulerTick().catch(() => undefined)
  }, INTERVAL_MS)

  process.stdin.resume()
}
