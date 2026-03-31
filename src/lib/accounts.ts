import { join } from 'path'
import { readFileSync, writeFileSync, readdirSync, unlinkSync, existsSync, chmodSync } from 'fs'
import { ACCOUNTS_DIR, ensureRanaDir } from './config.js'

export interface Account {
  schemaVersion?: number    // migration version; absent means v0
  name: string
  tool: 'claude' | 'codex'
  authPath: string          // effective CLAUDE_CONFIG_DIR / CODEX_HOME for the profile
  profileDir?: string       // set when rana manages this profile (~/.rana/profiles/<name>/)
  loginType?: 'claudeai' | 'console' | 'sso' | 'chatgpt' | 'apikey'
  tokenCap?: number         // subscription accounts: max tokens per 5h window (for % display)
  weeklyTokenCap?: number   // subscription accounts: max tokens per 7-day week (for % display)
  budgetUsd: number         // API accounts: monthly spend ceiling in USD
  createdAt: string
}

/** True for browser-OAuth subscription accounts (not pay-per-token API accounts). */
export function isSubscription(account: Account): boolean {
  const t = account.loginType
  return t === 'claudeai' || t === 'sso' || t === 'chatgpt'
}

export function listAccounts(): Account[] {
  ensureRanaDir()
  if (!existsSync(ACCOUNTS_DIR)) return []
  return readdirSync(ACCOUNTS_DIR)
    .filter(f => f.endsWith('.json'))
    .flatMap(f => {
      try {
        return [JSON.parse(readFileSync(join(ACCOUNTS_DIR, f), 'utf-8')) as Account]
      } catch {
        return []
      }
    })
}

export function getAccount(name: string): Account | null {
  const path = join(ACCOUNTS_DIR, `${name}.json`)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as Account
  } catch {
    return null
  }
}

export function saveAccount(account: Account): void {
  ensureRanaDir()
  const path = join(ACCOUNTS_DIR, `${account.name}.json`)
  writeFileSync(path, JSON.stringify(account, null, 2))
  chmodSync(path, 0o600)
}

export function deleteAccount(name: string): boolean {
  const path = join(ACCOUNTS_DIR, `${name}.json`)
  if (!existsSync(path)) return false
  unlinkSync(path)
  return true
}

export function validateAuthPath(account: Account): boolean {
  if (account.tool === 'claude') {
    if (!existsSync(account.authPath)) return false
    // For rana-managed profiles, also verify credentials were actually written
    if (account.profileDir) {
      return existsSync(join(account.profileDir, '.credentials.json'))
    }
    return true
  }
  // Codex: authPath is the CODEX_HOME profile dir
  if (!existsSync(account.authPath)) return false
  // Check codex wrote at least one file into the profile dir
  try {
    return readdirSync(account.authPath).length > 0
  } catch {
    return false
  }
}
