import { homedir } from 'os'
import { join } from 'path'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs'

export const RANA_DIR = join(homedir(), '.rana')
export const CONFIG_PATH = join(RANA_DIR, 'config.json')
export const ACCOUNTS_DIR = join(RANA_DIR, 'accounts')
export const USAGE_DIR = join(RANA_DIR, 'usage')
export const LOGS_DIR = join(RANA_DIR, 'logs')
export const SCHEDULER_STATE_PATH = join(RANA_DIR, 'scheduler-state.json')
export const DB_PATH = join(RANA_DIR, 'usage.db')
export const PROFILES_DIR = join(RANA_DIR, 'profiles')
export const DASH_PID_FILE        = join(RANA_DIR, 'dash.pid')
export const DISMISSED_SESSIONS_FILE = join(RANA_DIR, 'dismissed-sessions.json')
export const HANDOFFS_DIR = join(RANA_DIR, 'handoffs')
export const CLAUDE_DIR = join(homedir(), '.claude')

export interface RanaConfig {
  schemaVersion?: number    // migration version; absent means v0
  defaultClaudeAccount?: string
  defaultCodexAccount?: string
  dashPort?: number
  summarizeWithClaude?: boolean
}

export function ensureRanaDir(): void {
  for (const dir of [RANA_DIR, ACCOUNTS_DIR, USAGE_DIR, LOGS_DIR, PROFILES_DIR, HANDOFFS_DIR]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
}

export function loadConfig(): RanaConfig {
  ensureRanaDir()
  if (!existsSync(CONFIG_PATH)) return {}
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as RanaConfig
  } catch {
    return {}
  }
}

export function saveConfig(config: RanaConfig): void {
  ensureRanaDir()
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2))
}

export function isBannerShown(): boolean {
  return process.env['RANA_BANNER_SHOWN'] === '1'
}

export function markBannerShown(): void {
  process.env['RANA_BANNER_SHOWN'] = '1'
}
